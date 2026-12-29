// Character Identity's durable notification Outbox (Iteration 07, Notification).
// The single writer of the `outbox` table and of its `outbox-source:` rows in
// identity_state; no other module writes delivery state. Rows keep their ids,
// columns and history; statuses are pending → sending → sent | unknown |
// partial | not-sent, or pending → cancelled. External delivery goes only
// through the Gateway's Agent I/O notifier (stable target, the notification
// authority's own check before every part), never a direct Gateway send.
//   - A row is claimed (pending → sending) durably before it is handed over.
//   - A row left 'sending' by an earlier owner may have reached the platform:
//     on start it becomes 'unknown' and is never resent.
//   - Only a provably unsent attempt (not-sent before the platform, or a rate
//     limit) returns to 'pending'; a platform refusal stays 'not-sent'.
//   - Terminal writes apply only to the row this owner still holds ('sending').
import {createHash,randomUUID} from 'node:crypto';
// A pending row older than this has neither been delivered nor settled; it is
// reported for Owner attention (often held: unverified source or no Gateway).
export const STALE_PENDING_MS=15*60_000;
// proactive_message: the character writes on its own; sent only while its source still allows it.
// task_activity: a non-terminal Long Task activity report; same at-most-once handoff, never a terminal result.
const KINDS=['scheduled_reminder','task_completed','task_failed','task_timeout','task_activity','maintenance_result','configured_alert','proactive_message'];
// One owner per state file in a process (HMR may overlap an old and a new
// instance): a new owner recovers and pumps only after the previous one closed.
const leases=globalThis[Symbol.for('dsh.character.outbox.v1')]??=new Map();

export function createOutbox({db,key,logger,now=Date.now,retryAfterMs=60_000,diagnostics}){
 const previous=leases.get(key);let release;
 const lease={released:new Promise(r=>{release=r;})};leases.set(key,lease);
 // One lane per conversation: two platforms deliver side by side without superseding each other.
 let closed=false,closing,holdEpoch=0;const lanes=new Map();
 const instance=randomUUID(),controller=new AbortController(),attempts=new Map(),held=new Map();
 const warn=message=>{try{logger?.warn?.('Character Outbox: '+message);}catch{}};
 const trace=(event,fields)=>{try{diagnostics?.emit('notification',event,fields);}catch{}};
 const ready=(previous?.released??Promise.resolve()).then(()=>{
  if(closed)return;
  const recovered=db.prepare("UPDATE outbox SET status='unknown' WHERE status='sending'").run().changes;
  if(recovered)warn(`${recovered} interrupted deliveries recorded as unknown; they are not resent`);
  if(recovered)trace('recover',{status:'unknown',count:recovered});
 });
 ready.catch(()=>{});
 const sourceOf=id=>db.prepare('SELECT value FROM identity_state WHERE key=?').get('outbox-source:'+id)?.value;
 // Page past held rows as well as deliverable ones; a fixed first page would
 // let twenty legacy/unauthorized reminders block every newer notification.
 function* pending(conversation){
  let cursor;
  while(true){
   // Equal timestamps keep SQLite insertion order (including a reminder batch),
   // not hash/id order. rowid already exists; no schema or event-id migration.
   const page=db.prepare("SELECT *,rowid AS queue_order FROM outbox WHERE status='pending' AND conversation=?"+(cursor?' AND (at,rowid)>(?,?)':'')+' ORDER BY at,rowid LIMIT 20').all(conversation,...(cursor?[cursor.at,cursor.queue_order]:[]));
   yield* page;if(page.length<20)return;cursor=page.at(-1);
  }
 }

 /** One explicit, Host-validated event; idempotent by id. source: the Session a reminder came from. */
 function enqueue({eventId,kind,text,conversation,source,missedDueAt}){
  if(closed)throw Error('Identity disposed');
  if(!KINDS.includes(kind)||typeof eventId!=='string'||!eventId||eventId.length>256||typeof text!=='string'||!text.trim()||text.length>3000)throw Error('Invalid explicit event');
  const old=db.prepare('SELECT * FROM outbox WHERE id=?').get(eventId);
  if(old){if(old.kind!==kind||old.conversation!==conversation||old.text!==text)throw Error('Notification id conflict');return false;}
  db.exec('BEGIN IMMEDIATE');
  try{
   const inserted=db.prepare("INSERT OR IGNORE INTO outbox VALUES(?,?,?,?, 'pending',?)").run(eventId,kind,conversation,text,new Date(now()).toISOString()).changes===1;
   if(inserted&&typeof source==='string'&&source)db.prepare('INSERT OR IGNORE INTO identity_state VALUES(?,?)').run('outbox-source:'+eventId,source);
   if(inserted&&missedDueAt)db.prepare('INSERT OR IGNORE INTO identity_state VALUES(?,?)').run('missed-reminder:'+eventId,missedDueAt);
   db.exec('COMMIT');if(inserted)trace('enqueue',{notificationId:eventId,status:'pending'});return inserted;
  }catch(error){db.exec('ROLLBACK');throw error;}
 }
 // The status a terminal or retryable result leaves the row in.
 function outcome(result){
  if(result?.status==='sent')return 'sent';
  if(result?.status==='partial')return 'partial';
  if(result?.status==='not-sent'){
   if(result.stage==='before-platform')return 'pending';
   if(result.reason==='rate-limited')return 'pending';
   return 'not-sent';
  }
  return 'unknown';
 }
 async function round(options,lane){
  const {notifier,conversation,target,eligible,authorize}=options;
  let claimed=0;
  for(const row of pending(conversation)){
   if(closed||options!==lane.latest)break;
   if((held.get(row.id)??0)>now())continue;
   const source=sourceOf(row.id);
   if(!eligible(row,source)){held.set(row.id,Infinity);trace('hold',{notificationId:row.id,status:'pending',reason:'unverified-source'});warn('an unverified notification stays pending');continue;}
   // Durable claim before the hand-over; a failed write sends nothing.
   try{if(!db.prepare("UPDATE outbox SET status='sending' WHERE id=? AND status='pending'").run(row.id).changes)continue;}
   catch{trace('reject',{notificationId:row.id,status:'pending',reason:'storage-error'});warn('claim not recorded; nothing sent');continue;}
   claimed++;
   // A new I/O id per attempt: the I/O remembers ids in memory, and a provably
   // unsent attempt must not be answered with its own earlier result.
   const attempt=(attempts.get(row.id)??0)+1;attempts.set(row.id,attempt);
   const releasedAt=holdEpoch,eventKey=createHash('sha256').update(row.id).digest('hex');
   const logicalId=`notify:${eventKey}:${instance}:${attempt}`;
   trace('send',{notificationId:row.id,logicalId,status:'sending'});
   let result;
   try{result=await notifier.send({id:logicalId,conversation:target,text:row.text,signal:controller.signal,authorize:t=>!closed&&authorize(row,source,t)});}
   catch{result={status:'unknown'};}
   const next=outcome(result);
   if(next==='pending'){
    // Not authorized now, not admitted, Gateway closing, queue full or rate limited: retried later, not hammered.
    const attachmentHold=['unauthorized','invalid-target','closed','adapter-unavailable'].includes(result.reason);
    // A new attachment may have released authorization holds while this old
    // handoff was still queued. Its late refusal must not hold the new owner.
    if(!attachmentHold||releasedAt===holdEpoch)held.set(row.id,attachmentHold?Infinity:now()+retryAfterMs);
   }
   try{db.prepare('UPDATE outbox SET status=? WHERE id=? AND status=?').run(next,row.id,'sending');trace('settle',{notificationId:row.id,logicalId,status:next});}
   catch{trace('state',{notificationId:row.id,logicalId,status:'sending',reason:'storage-error'});warn('delivery result not recorded; the row stays sending and becomes unknown on restart');}
  }
  return claimed;
 }
 /**
  * Deliver pending rows of one Conversation, one at a time (chat sent meanwhile
  * keeps its place in the same I/O queue). Serialized: a call while a pump runs
  * schedules another pass and resolves after it, so an event enqueued before
  * the call has been attempted (or held) when the returned promise settles.
  */
 function pump(options){
  if(closed||!options?.notifier)return Promise.resolve();
  let lane=lanes.get(options.conversation);if(!lane)lanes.set(options.conversation,lane={});
  lane.latest=options;
  if(lane.running){lane.again=true;return lane.running;}
  lane.running=(async()=>{
   try{await ready;do{lane.again=false;const active=lane.latest;if(!closed&&(await round(active,lane)>0||active!==lane.latest))lane.again=true;}while(lane.again&&!closed);}
   finally{lane.running=undefined;}
  })();
  return lane.running;
 }
 const conversationOf=id=>db.prepare('SELECT conversation FROM outbox WHERE id=?').get(id)?.conversation;
 /** Rows held back by an authorization failure are tried again (a new Gateway attachment). */
 const releaseHeld=()=>{holdEpoch++;for(const [id,until] of held)if(until===Infinity)held.delete(id);};
 const status=(id,conversation)=>db.prepare('SELECT status FROM outbox WHERE id=?'+(conversation?' AND conversation=?':'')).get(...(conversation?[id,conversation]:[id]))?.status??null;
 const cancel=(id,conversation)=>db.prepare("UPDATE outbox SET status='cancelled' WHERE id=? AND conversation=? AND status='pending'").run(id,conversation).changes===1;
 const inspect=conversation=>db.prepare('SELECT id,kind,status,at FROM outbox WHERE conversation=? ORDER BY at DESC LIMIT 30').all(conversation);
 // Read-only delivery views over the existing columns: id, kind, status and the
 // enqueue time only, never the text. Nothing here retries or changes a row;
 // an uncertain delivery stays uncertain until a separate resend contract exists.
 const classify=(row,cutoff)=>({...row,attention:['unknown','partial','not-sent'].includes(row.status)?row.status:row.status==='pending'&&row.at<cutoff?'stale-pending':null,...(row.status==='pending'&&held.get(row.id)===Infinity?{held:'authorization'}:{})});
 const cutoffOf=ms=>new Date(now()-ms).toISOString();
 function record(id,conversation,{stalePendingMs=STALE_PENDING_MS}={}){
  const row=db.prepare('SELECT id,kind,status,at FROM outbox WHERE id=? AND conversation=?').get(id,conversation);
  return row?classify(row,cutoffOf(stalePendingMs)):null;
 }
 function attention(conversation,{stalePendingMs=STALE_PENDING_MS}={}){
  const cutoff=cutoffOf(stalePendingMs);
  return db.prepare("SELECT id,kind,status,at FROM outbox WHERE conversation=? AND (status IN ('unknown','partial','not-sent') OR (status='pending' AND at<?)) ORDER BY at DESC LIMIT 100").all(conversation,cutoff).map(row=>classify(row,cutoff));
 }
 // Deliveries still on their way, and reminders that came up late (delivered once, marked as missed).
 const waiting=conversation=>db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE conversation=? AND status IN ('pending','sending')").get(conversation).n;
 const missed=conversation=>db.prepare("SELECT o.id,o.status,o.at,s.value AS dueAt FROM outbox o JOIN identity_state s ON s.key='missed-reminder:'||o.id WHERE o.conversation=? ORDER BY o.at DESC LIMIT 20").all(conversation).map(r=>({...r}));
 /** Stop: queued hand-overs are cancelled (provably unsent → pending), an in-flight part completes; then the lease is released. */
 function close(){
  if(closing)return closing;
  closed=true;controller.abort();
  const pending=[...lanes.values()].map(lane=>lane.running);
  // Abort is only cancellation of queued parts, not proof that an in-flight
  // platform call stopped. Keep SQLite and the ownership fence until it settles.
  // A closed successor must also wait for its predecessor (chained HMR).
  closing=(async()=>{await ready.catch(()=>{});await Promise.allSettled(pending);
   release();if(leases.get(key)===lease)leases.delete(key);
  })();return closing;
 }
 return Object.freeze({ready,enqueue,pump,releaseHeld,status,conversationOf,record,attention,waiting,missed,cancel,inspect,sourceOf,close,size:()=>({held:held.size,attempts:attempts.size})});
}

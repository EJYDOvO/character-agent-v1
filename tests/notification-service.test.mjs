// Iteration 07 Notification: the Character Identity Outbox (single durable writer)
// delivering through an Agent I/O notifier stand-in with the real contract
// (authorize(target) before the part, SendResult back). Real SQLite in temp
// directories; nothing touches production state or QQ.
import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {apply} from '../packages/character-identity/index.mjs';
import {createOutbox} from '../packages/character-identity/outbox.mjs';
import {managerFixture} from './qq-manager-fixture.mjs';

const tick=async(n=10)=>{for(let i=0;i<n;i++)await new Promise(r=>setImmediate(r));};
const SCHEMA=`CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,kind TEXT NOT NULL,conversation TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS identity_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);`;
function database(file=join(mkdtempSync(join(tmpdir(),'outbox-')),'state.sqlite')){const db=new DatabaseSync(file);db.exec(SCHEMA);return {db,file};}
// The notifier contract: authorize(target) is checked before the part, then the platform outcome.
// queued: awaited while the hand-over still waits in the I/O queue (cancellable); inFlight: after it reached the platform.
function notifier({outcome=()=>({status:'sent'}),before,inFlight}={}){
 const n={sent:[],requests:[],async send(request){n.requests.push(request);if(before)await before(request);
  if(request.signal?.aborted)return {status:'not-sent',reason:'cancelled',stage:'before-platform',parts:[]};
  if(request.authorize({type:request.conversation.type,id:request.conversation.id})!==true)return {status:'not-sent',reason:'unauthorized',stage:'before-platform',parts:[]};
  if(inFlight)await inFlight(request);
  const r=outcome(request);if(r.status==='sent'||r.status==='unknown'||r.status==='partial')n.sent.push(request.text);return r;}};
 return n;
}
const options=(n,extra={})=>({notifier:n,conversation:'qq-c',target:{type:'direct',id:'owner'},eligible:()=>true,authorize:()=>true,...extra});
const event=(id,kind='task_completed',text='[测试] '+id)=>({eventId:id,kind,text,conversation:'qq-c'});
const rows=db=>Object.fromEntries(db.prepare('SELECT id,status FROM outbox').all().map(r=>[r.id,r.status]));
test('diagnostics correlate persistent events and unique I/O attempts, and observation faults never change delivery',async()=>{
 const {db,file}=database(),events=[],n=notifier(),o=createOutbox({db,key:file,diagnostics:{emit(component,event,fields){events.push({component,event,...fields});if(event==='settle')throw Error('diagnostic only');}}});
 o.enqueue(event('private-event'));await o.pump(options(n));assert.equal(o.status('private-event'),'sent');
 const sending=events.find(r=>r.event==='send'),settled=events.find(r=>r.event==='settle');assert.equal(sending.notificationId,'private-event');assert.equal(sending.logicalId,n.requests[0].id);assert.equal(settled.logicalId,sending.logicalId);
 assert(!JSON.stringify(events).includes('[测试]'));await o.close();db.close();
});

test('pending → sending → sent once; the same event enqueued twice or concurrently is one row and one send',async()=>{
 const {db,file}=database(),o=createOutbox({db,key:file}),n=notifier();
 assert.equal(o.enqueue(event('e1')),true);assert.equal(o.enqueue(event('e1')),false,'same id and content: no second row');
 assert.throws(()=>o.enqueue({...event('e1'),text:'other'}),/id conflict/);
 await Promise.all([o.pump(options(n)),o.pump(options(n)),o.pump(options(n))]);
 assert.deepEqual(rows(db),{e1:'sent'});assert.deepEqual(n.sent,['[测试] e1']);
 assert.match(n.requests[0].id,/^notify:[a-f0-9]{64}:[a-f0-9-]{36}:1$/);assert.deepEqual(n.requests[0].conversation,{type:'direct',id:'owner'});
 await o.pump(options(n));assert.equal(n.sent.length,1,'a sent row is never sent again');
 await o.close();db.close();
});
test('outcomes: unknown and partial are kept and never resent; a platform refusal is not-sent; provably unsent attempts return to pending',async()=>{
 const {db,file}=database();let now=1000;const o=createOutbox({db,key:file,now:()=>now,retryAfterMs:60_000});
 const results={u:{status:'unknown',reason:'timeout-or-network'},p:{status:'partial',reason:'platform-rejected'},r:{status:'not-sent',reason:'platform-rejected',stage:'platform'},l:{status:'not-sent',reason:'rate-limited',stage:'platform'},q:{status:'not-sent',reason:'queue-full',stage:'before-platform'}};
 for(const id of Object.keys(results))o.enqueue(event(id));
 const n=notifier({outcome:r=>results[r.text.slice('[测试] '.length)]});
 await o.pump(options(n));
 assert.deepEqual(rows(db),{u:'unknown',p:'partial',r:'not-sent',l:'pending',q:'pending'});
 await o.pump(options(n));assert.equal(n.requests.length,5,'held: the rate-limited and queue-full rows are not hammered');
 now+=61_000;results.l={status:'sent'};results.q={status:'sent'};
 await o.pump(options(n));
 assert.deepEqual(rows(db),{u:'unknown',p:'partial',r:'not-sent',l:'sent',q:'sent'});
 const retryIds=n.requests.filter(r=>r.text==='[测试] l').map(r=>r.id);assert.equal(retryIds.length,2);assert.equal(new Set(retryIds).size,2,'a retry is a new I/O id');
 assert.equal(n.requests.filter(r=>['[测试] u','[测试] p','[测试] r'].includes(r.text)).length,3,'unknown, partial and refused rows were attempted exactly once');
 await o.close();db.close();
 const reopened=new DatabaseSync(file),next=createOutbox({db:reopened,key:file});await next.pump(options(n));
 assert.equal(n.requests.length,7,'restart preserves unknown/partial/refused and sent rows without handover');await next.close();reopened.close();
});
test('an attempt refused by authorization stays pending and held until the next Gateway attachment',async()=>{
 const {db,file}=database(),o=createOutbox({db,key:file});let allowed=false;const n=notifier();
 o.enqueue(event('a'));
 await o.pump(options(n,{authorize:()=>allowed}));await o.pump(options(n,{authorize:()=>allowed}));
 assert.deepEqual(rows(db),{a:'pending'});assert.equal(n.requests.length,1);assert.equal(n.sent.length,0);
 allowed=true;o.releaseHeld();await o.pump(options(n,{authorize:()=>allowed}));
 assert.deepEqual(rows(db),{a:'sent'});await o.close();db.close();
});
test('twenty held legacy reminders do not starve later legal notifications or create a retry loop',async()=>{
 const {db,file}=database(),o=createOutbox({db,key:file}),n=notifier();
 for(let i=0;i<20;i++)o.enqueue(event('legacy-'+i,'scheduled_reminder'));
 o.enqueue(event('legal'));const opts=options(n,{eligible:r=>r.kind!=='scheduled_reminder'});
 try{await o.pump(opts);assert.equal(o.status('legal'),'sent');assert.equal(o.size().held,20);await o.pump(opts);assert.equal(n.requests.length,1,'held rows are neither sent nor retried in a busy loop');}
 finally{await o.close();db.close();}
});
test('same-millisecond events retain durable insertion order across held pages, not event-id order',async()=>{
 const {db,file}=database(),o=createOutbox({db,key:file,now:()=>0}),n=notifier();
 for(let i=0;i<20;i++)o.enqueue(event('held-'+i,'scheduled_reminder'));
 o.enqueue(event('z-first'));o.enqueue(event('a-second'));
 try{await o.pump(options(n,{eligible:r=>r.kind!=='scheduled_reminder'}));assert.deepEqual(n.sent,['[测试] z-first','[测试] a-second']);}
 finally{await o.close();db.close();}
});
test('a crash while sending: the next owner records unknown and never resends; a failed claim or result write sends nothing again',async()=>{
 const {db,file}=database();
 db.prepare("INSERT INTO outbox VALUES('c','task_completed','qq-c','[测试] c','sending',?)").run(new Date().toISOString());
 const o=createOutbox({db,key:file}),n=notifier();await o.ready;
 await o.pump(options(n));assert.deepEqual(rows(db),{c:'unknown'});assert.equal(n.requests.length,0);
 await o.close();
 // Claim write fails (disk, lock): nothing is handed over.
 const failing=new Proxy(db,{get(target,key){if(key==='prepare')return sql=>{if(/SET status='sending'/.test(sql))throw Error('disk full');return target.prepare(sql);};const v=target[key];return typeof v==='function'?v.bind(target):v;}});
 const o2=createOutbox({db:failing,key:file+'#2'});o2.enqueue(event('d'));await o2.pump(options(n));
 assert.equal(n.requests.length,0,'no send without a durable claim');assert.equal(rows(db).d,'pending');await o2.close();
 // Result write fails after the send: the row stays sending → unknown at the next start, never resent.
 const after=new Proxy(db,{get(target,key){if(key==='prepare')return sql=>{if(/SET status=\? WHERE id=\? AND status=\?/.test(sql))throw Error('disk full');return target.prepare(sql);};const v=target[key];return typeof v==='function'?v.bind(target):v;}});
 const o3=createOutbox({db:after,key:file+'#3'});await o3.pump(options(n));assert.equal(rows(db).d,'sending');assert.equal(n.sent.length,1);await o3.close();
 const o4=createOutbox({db,key:file+'#3'});await o4.ready;await o4.pump(options(n));assert.equal(rows(db).d,'unknown');assert.equal(n.sent.length,1);await o4.close();
 db.close();
});
test('native SQLite writer lock and read-only failure preserve the claim and interrupted-send fences',async()=>{
 const {db,file}=database(),o=createOutbox({db,key:file});await o.ready;db.exec('PRAGMA busy_timeout=0');o.enqueue(event('locked'));
 const other=new DatabaseSync(file),n=notifier();other.exec('BEGIN IMMEDIATE');
 try{await o.pump(options(n));assert.equal(n.requests.length,0,'SQLITE_BUSY claim sends nothing');assert.equal(o.status('locked'),'pending');}
 finally{other.exec('ROLLBACK');other.close();}
 const fault=notifier({outcome:()=>{db.exec('PRAGMA query_only=ON');return {status:'sent'};}});
 await o.pump(options(fault));assert.equal(o.status('locked'),'sending','failed terminal write retains durable sending');await o.close();db.close();
 const reopened=new DatabaseSync(file),next=createOutbox({db:reopened,key:file});
 try{await next.pump(options(n));assert.equal(next.status('locked'),'unknown');assert.equal(n.requests.length,0,'native write failure never replays on restart');assert.equal(fault.sent.length,1);}
 finally{await next.close();reopened.close();}
});
test('HMR overlap: a new owner waits for the old one; an in-flight send of the old owner is recorded, not clobbered to unknown',async()=>{
 const {db,file}=database();let release;const gate=new Promise(r=>{release=r;});
 const old=createOutbox({db,key:file}),slow=notifier({inFlight:()=>gate});old.enqueue(event('h'));
 const inFlight=old.pump(options(slow));await tick();assert.equal(rows(db).h,'sending');
 const next=createOutbox({db,key:file});let recovered=false;next.ready.then(()=>{recovered=true;});await tick();
 assert.equal(recovered,false,'the new owner does not recover while the old one is open');
 const closing=old.close();release();await inFlight;await closing;await next.ready;
 assert.equal(rows(db).h,'sent');assert.equal(slow.sent.length,1);await next.close();db.close();
});
test('close: a hand-over still queued is cancelled and returns to pending; nothing is lost or resent',async()=>{
 const {db,file}=database();let release;const gate=new Promise(r=>{release=r;});
 const o=createOutbox({db,key:file}),n=notifier({before:async request=>{await gate;}});o.enqueue(event('k'));
 const p=o.pump(options(n));await tick();const closing=o.close();release();await p;await closing;
 assert.deepEqual(rows(db),{k:'pending'});assert.equal(n.sent.length,0);
 const again=createOutbox({db,key:file}),m=notifier();await again.pump(options(m));assert.deepEqual(rows(db),{k:'sent'});await again.close();db.close();
});

test('HMR keeps I/O dedup but a proven-unsent retry gets a fresh bounded id; ambiguous rows never replay',async()=>{
 const {db,file}=database(),cache=new Map();let admitted=false,physical=0;
 const n={async send(r){if(cache.has(r.id))return cache.get(r.id);const result=admitted?{status:'sent'}:{status:'not-sent',reason:'unauthorized',stage:'before-platform'};cache.set(r.id,result);if(result.status==='sent')physical++;return result;}};
 let o=createOutbox({db,key:file});o.enqueue(event('retry'));await o.pump(options(n));assert.equal(rows(db).retry,'pending');await o.close();
 admitted=true;o=createOutbox({db,key:file});
 try{await o.pump(options(n));assert.equal(rows(db).retry,'sent');assert.equal(physical,1);assert.equal(cache.size,2,'new attempt cannot reuse the old I/O result');
  o.enqueue(event('x'.repeat(256)));await o.pump(options(n));assert([...cache.keys()].every(id=>id.length<=256),'I/O ids obey its native length limit');
 }finally{await o.close();db.close();}
});

test('close never releases an owner or SQLite before an in-flight send settles, including chained HMR and repeated close',async t=>{
 const {db,file}=database();let finish;const gate=new Promise(r=>{finish=r;});const timers=[];
 const original=setTimeout;t.mock.method(globalThis,'setTimeout',(fn,ms,...args)=>ms===10_000?(timers.push(fn),{unref(){}}):original(fn,ms,...args));
 const a=createOutbox({db,key:file}),n=notifier({inFlight:()=>gate});a.enqueue(event('slow'));const p=a.pump(options(n));await tick();
 const b=createOutbox({db,key:file});let bReady=false;b.ready.then(()=>{bReady=true;});
 const closingA=a.close(),closingAgain=a.close(),closingB=b.close();
 const c=createOutbox({db,key:file});let cReady=false;c.ready.then(()=>{cReady=true;});
 try{for(const fire of timers)fire();await tick();assert.equal(bReady,false,'10s is not proof of a completed platform handoff');assert.equal(cReady,false,'closing a waiting owner must preserve the predecessor fence');
  let closedAgain=false;closingAgain.then(()=>{closedAgain=true;});await tick();assert.equal(closedAgain,false,'all close callers await the same drain');
 }finally{finish();await Promise.all([p,closingA,closingAgain,closingB]);await c.ready;await c.close();db.close();}
});

// ── Character Identity: entry points, historical reminders and the send-time checks ──
function identity(directory=mkdtempSync(join(tmpdir(),'notify-service-')),{notify}={}){
 const bindingFile=join(directory,'binding.json'),stateFile=join(directory,'state.sqlite');writeFileSync(bindingFile,JSON.stringify({appId:'app',ownerId:'owner'}));
 let service,dispose;const events=new Map(),host={agents:new Map(),agentPresets:{composedPreset:()=>'qq-character'}};
 const makeAgent=id=>{const a={id,session:{header:{id},seq:1},guards:[],gates:new Map()};a.ctx={get:n=>n==='characterIdentity'?service:n==='tools'?{guard:f=>a.guards.push(f)}:undefined,on:(n,f)=>a.gates.set(n,f)};host.agents.set(id,a);return a;};
 apply({get:n=>host[n],on:(n,fn)=>events.set(n,fn),provide:(n,s)=>{if(n==='characterIdentity')service=s;},effect:f=>dispose=f()},{bindingFile,stateFile});
 const manager=managerFixture(),n=notifier(notify);
 manager.commit({sessionId:'old',scope:'c2c',peerId:'owner',senderId:'owner',agentPreset:'qq-character',agent:makeAgent('old')});
 const runtime={manager,config:{appId:'app',preset:'qq-character',access:{c2cMode:'allowlist',c2cAllow:['owner'],groupMode:'disabled'}},sender:{sendMarkdown:async()=>{throw Error('no direct Gateway send');}},notifications:n};
 return {directory,stateFile,service,runtime,manager,n,events,makeAgent,host,dispose:()=>dispose()};
}
const reminder=(scheduleId,at=new Date().toISOString(),prompt='喝水')=>({type:'user/message',data:{message:{source:{kind:'schedule'},content:[{type:'text',text:`[SCHEDULE REMINDER]\nschedule_id_json: ${JSON.stringify(scheduleId)}\noccurrence_at: ${at}\nreminder_prompt_json: ${JSON.stringify(prompt)}`}]}}});
async function scheduleOn(f,agent,message){f.events.get('session/event')(agent.session,message);await tick(30);}

test('Gateway reattachment switches pump authority after the old result, without stale holds or duplicate sends',async t=>{
 for(const status of ['sent','refused-before-platform','unknown','partial','throw','cancelled'])await t.test(status,async()=>{
  let finish;const gate=new Promise(r=>{finish=r;});
  const f=identity(undefined,{notify:{inFlight:()=>gate,outcome:()=>{if(status==='throw')throw Error('synthetic timeout');return status==='refused-before-platform'||status==='cancelled'?{status:'not-sent',reason:status==='cancelled'?'closed':'unauthorized',stage:'before-platform'}:{status};}}});
  const stop=f.service.attach(f.runtime),scope=f.service.conversationScope();
  const p=f.service.notifyConversation(scope,{eventId:'long-task:old',kind:'task_completed',text:'old'});await tick();stop();
  const fresh=notifier();f.service.attach({...f.runtime,notifications:fresh});stop();
  assert.equal(f.n.requests[0].authorize({type:'direct',id:'owner'}),false,'old attachment cannot authorize further parts');
  const q=Promise.all(Array.from({length:3},()=>f.service.notifyConversation(scope,{eventId:'long-task:new',kind:'task_completed',text:'new'})));finish();
  try{await Promise.all([p,q]);await tick();const db=new DatabaseSync(f.stateFile);try{
   const retry=['refused-before-platform','cancelled'].includes(status);assert.equal(rows(db)['long-task:old'],retry?'sent':status==='throw'?'unknown':status);
   assert.deepEqual(fresh.sent,retry?['old','new']:['new'],'only new Gateway handles pending rows; ambiguous old attempts are not retried');
  }finally{db.close();}}finally{finish();await f.dispose();}
 });
});

test('a reminder from a rotated (historical) Session with its persisted binding is delivered; the chat route of that Session stays refused',async()=>{
 const f=identity();try{
  f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});
  const old=f.host.agents.get('old');f.manager.commit({...f.manager.record,sessionId:'new',agent:f.makeAgent('new')});
  assert.throws(()=>f.service.forSession('old'),/not bound|Historical/,'the old Session has no chat authority any more');
  const due=reminder('s-1');await scheduleOn(f,old,due);
  assert.deepEqual(f.n.sent,['[提醒到期]\n喝水']);
  const db=new DatabaseSync(f.stateFile);assert.equal(db.prepare("SELECT value FROM identity_state WHERE key LIKE 'outbox-source:%'").get().value,'old');db.close();
  await scheduleOn(f,old,due);assert.equal(f.n.sent.length,1,'the same occurrence is one event');
  await scheduleOn(f,old,{type:'user/message',data:{message:{source:{kind:'schedule'},content:[{type:'text',text:'[SCHEDULE REMINDER BATCH]\nreminders_json: '+JSON.stringify([{schedule_id:'s-2',occurrence_at:'2026-11-01T09:00:00.000Z',reminder_prompt:'一'},{schedule_id:'s-3',occurrence_at:'2026-11-01T09:00:00.000Z',reminder_prompt:'二'}])}]}}});
  assert.deepEqual(f.n.sent.slice(1).map(text=>text.replace(/^\[提醒已错过，原定 .+\]/,'[错过]')),['[错过]\n一','[错过]\n二'],'a batch is one event per reminder, in order');
 }finally{await f.dispose();}
});
test('a reminder that came up late is delivered once, marked, and stays on record; one seen in time keeps its text when it is seen again late',async t=>{
 const f=identity();try{
  const detach=f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});detach();
  const old=f.host.agents.get('old');await scheduleOn(f,old,reminder('late','2026-11-01T08:00:00.000Z'));assert.equal(f.service.pendingDeliveries(),1,'no Gateway yet');assert.equal(f.service.missedReminders()[0].status,'pending');
  f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});await tick(30);
  assert.equal(f.n.sent.length,1);assert.match(f.n.sent[0],/^\[提醒已错过，原定 .+\]\n喝水$/);assert.equal(f.service.pendingDeliveries(),0);
  assert.deepEqual(f.service.missedReminders().map(r=>[r.status,r.dueAt]),[['sent','2026-11-01T08:00:00.000Z']]);await scheduleOn(f,old,reminder('late','2026-11-01T08:00:00.000Z'));assert.equal(f.n.sent.length,1);
  const now=Date.now(),due=reminder('again',new Date(now).toISOString());await scheduleOn(f,old,due);t.mock.method(Date,'now',()=>now+3600000);await scheduleOn(f,old,due);assert.equal(f.n.sent.length,2);assert.equal(f.service.missedReminders().length,1);
  const at=new Date(now).toISOString(),batch={type:'user/message',data:{message:{source:{kind:'schedule'},content:[{type:'text',text:'[SCHEDULE REMINDER BATCH]\nreminders_json: '+JSON.stringify([{schedule_id:'again',occurrence_at:at,reminder_prompt:'喝水'},{schedule_id:'other',occurrence_at:at,reminder_prompt:'吃药'}])}]}}};
  await scheduleOn(f,old,batch);assert.equal(f.n.sent.length,3,'one already seen does not hold back the rest');assert.match(f.n.sent[2],/吃药/);
 }finally{await f.dispose();}
});
test('reminders still to come are those of this character, and /switch belongs to the Owner\'s private chat',async()=>{
 const f=identity();try{
  f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});
  const entry=(id,sessionId,status='active')=>({id,title:id,status,scheduledAt:'2026-12-28T00:00:00Z',target:{kind:'session',sessionId}});
  assert.deepEqual(await f.service.reminders(),[],'without native Schedule there are none');
  f.host.schedule={catalog:async()=>[entry('mine','old'),entry('done','old','ended'),entry('other','foreign'),{...entry('task','old'),target:{kind:'new',create:{}}}]};
  assert.deepEqual(await f.service.reminders(),[{id:'mine',title:'mine',nextAt:'2026-12-28T00:00:00Z'}]);
  const [spec]=f.service.commands(),call=(sender,conversation=sender)=>({sender:{id:sender},conversation:{type:'direct',id:conversation},args:['b']});assert.deepEqual([spec.name,spec.scopes],['switch',['direct']]);
  assert.deepEqual([call('owner'),call('friend'),call('owner','friend'),call('friend','owner')].map(spec.authorize),[true,false,false,false]);
  assert.match(await spec.execute(call('owner')),/没有启用/);f.host.characterManager={command:async c=>'to '+c.args[0]};assert.equal(await spec.execute(call('owner')),'to b','the plugin is found when it is used');
 }finally{await f.dispose();}
});
test('an unproven or forged reminder root is refused; a binding revoked before the send and an Owner revoked by policy are refused at send time',async()=>{
 const f=identity();try{
  f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});
  const ghost=f.makeAgent('ghost');await scheduleOn(f,ghost,reminder('forged'));
  assert.equal(f.n.requests.length,0,'no binding, no audit evidence: nothing enqueued, nothing sent');
  // Binding removed between enqueue and hand-over (the send-time re-check).
  let release;const gate=new Promise(r=>{release=r;});const slow=notifier({before:()=>gate});f.runtime.notifications=slow;
  const old=f.host.agents.get('old');const pending=scheduleOn(f,old,reminder('s-9'));await tick(5);
  const db=new DatabaseSync(f.stateFile);db.prepare("DELETE FROM qq_bindings WHERE session='old'").run();release();await pending;await tick(10);
  assert.equal(slow.sent.length,0);assert.equal(db.prepare("SELECT status FROM outbox WHERE kind='scheduled_reminder'").get().status,'pending','refused, kept for review, not sent');
  db.close();
  // Owner revoked by the Gateway policy: an explicit task event is refused as well.
  const n=notifier();f.runtime.notifications=n;f.runtime.config.access.c2cAllow=['someone-else'];
  const status=await f.service.notifyConversation(f.service.conversationScope(),{eventId:'long-task:r1',kind:'task_completed',text:'[长期任务] 完成'});
  assert.deepEqual(status,{status:'pending'});assert.equal(n.sent.length,0);
 }finally{await f.dispose();}
});
test('a legacy pending reminder without its recorded source stays pending; other legacy rows are delivered once',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'notify-legacy-'));let f=identity(directory);await f.dispose();
 const conversation=f.service.conversationScope().conversationId,db=new DatabaseSync(f.stateFile);
 for(const [id,kind] of [['legacy-reminder','scheduled_reminder'],['legacy-task','task_completed']])db.prepare("INSERT INTO outbox VALUES(?,?,?,?,'pending',?)").run(id,kind,conversation,'[旧] '+id,new Date().toISOString());db.close();
 f=identity(directory);try{
  f.service.attach(f.runtime);await tick(30);
  assert.deepEqual(f.n.sent,['[旧] legacy-task']);
  const after=new DatabaseSync(f.stateFile);assert.equal(after.prepare("SELECT status FROM outbox WHERE id='legacy-reminder'").get().status,'pending');after.close();
 }finally{await f.dispose();}
});
test('notifySystem waits for its own row even while another pump runs, and reports a non-sent Outbox status with the error',async()=>{
 const f=identity();try{
  f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});
  let release;const gate=new Promise(r=>{release=r;});
  f.runtime.notifications=notifier({before:r=>r.text.includes('first')?gate:undefined});
  const trusted=f.service.forSession('old');
  const first=f.service.notify(trusted,{eventId:'t1',kind:'task_completed',text:'first'});await tick(5);
  const system=f.service.notifySystem({eventId:'qqtk:job:1',kind:'maintenance_result',text:'维护 完成',target:{scope:'c2c',targetId:'owner'}});
  await tick(5);release();
  assert.deepEqual(await first,{status:'sent'});assert.deepEqual(await system,{status:'sent'},'not a false failure while another pump ran');
  f.runtime.notifications=notifier({outcome:()=>({status:'unknown',reason:'timeout'})});
  await assert.rejects(f.service.notifySystem({eventId:'qqtk:job:2',kind:'maintenance_result',text:'维护 2',target:{scope:'c2c',targetId:'owner'}}),e=>e.status==='unknown');
 }finally{await f.dispose();}
});

test('the Host console reads the connection and abnormal deliveries without a current QQ Session',async()=>{
 const {EventEmitter}=await import('node:events');
 const f=identity(undefined,{notify:{outcome:()=>({status:'unknown'})}}),bot=new EventEmitter();try{
  assert.deepEqual(f.service.gateway(),{attached:false,connection:'detached',changedAt:null});
  f.manager.records=()=>[].values(); // nobody has written yet
  const stop=f.service.attach({...f.runtime,bot});
  assert.equal(f.service.gateway().connection,'connecting');
  bot.emit('ready');const ready=f.service.gateway();assert.equal(ready.connection,'ready');assert.equal(typeof ready.changedAt,'string');
  bot.emit('disconnected');assert.equal(f.service.gateway().connection,'disconnected');
  await f.service.notifyConversation(f.service.conversationScope(),{eventId:'long-task:x',kind:'task_completed',text:'私密正文'});await tick();
  assert.throws(()=>f.service.current(),/No active/,'there is no Owner Session to borrow');
  const [row,...rest]=f.service.deliveryAttention();assert.deepEqual([row.id,row.attention,rest.length],['long-task:x','unknown',0]);
  assert(!JSON.stringify(row).includes('私密正文'));
  stop();assert.equal(f.service.gateway().connection,'detached');
  assert.deepEqual([bot.listenerCount('ready'),bot.listenerCount('disconnected')],[0,0]);
  bot.emit('ready');assert.equal(f.service.gateway().attached,false,'a detached Gateway reports nothing');
  f.service.attach(f.runtime);assert.equal(f.service.gateway().connection,'unknown','a Gateway without connection events');
 }finally{await f.dispose();}
});
test('a proactive message goes to the Owner only while its one source allows it, and never beside it',async()=>{
 const f=identity();try{
  let allow=true;const asked=[],port=f.service.proactive(id=>{asked.push(id);if(allow==='throw')throw Error('broken');return allow;});
  assert.equal(port.attached(),false);f.service.attach(f.runtime);await f.manager.getOrCreate('c2c','owner','owner',{scope:'c2c',targetId:'owner'});assert.equal(port.attached(),true);assert.equal(typeof port.session(),'string');
  assert.throws(()=>f.service.proactive(()=>true),/one source/);await assert.rejects(port.send({eventId:'long-task:x',text:'x'}),/event id/);assert.throws(()=>port.status('scheduled:x'),/event id/);
  assert.equal(await port.send({eventId:'attention:a:1',text:'面试怎么样？'}),'sent');assert.equal(await port.send({eventId:'attention:a:1',text:'面试怎么样？'}),'sent');
  assert.deepEqual(f.n.sent,['面试怎么样？']);assert(asked.length>=2,'asked before the claim and again at the hand-over');
  // Refused at the claim, or by a source that fails: nothing leaves, and the source can take it back.
  for(const [answer,id] of [[false,'attention:b:1'],['throw','attention:c:1'],['yes','attention:d:1']]){allow=answer;assert.equal(await port.send({eventId:id,text:id}),'pending');assert.equal(port.withdraw(id),true);assert.equal(port.status(id),'cancelled');}
  // Allowed at the claim, refused at the hand-over.
  allow=true;let release;const gate=new Promise(r=>{release=r;});const slow=notifier({before:()=>gate});f.runtime.notifications=slow;const sending=port.send({eventId:'attention:e:1',text:'e'});await tick(5);allow=false;release();
  assert.equal(await sending,'pending');assert.equal(slow.sent.length,0);assert.equal(port.withdraw('attention:e:1'),true);
  // The other kinds do not ask this source; without it a proactive message stays where it is.
  asked.length=0;assert.deepEqual(await f.service.notifyConversation(f.service.conversationScope(),{eventId:'long-task:r1',kind:'task_completed',text:'完成'}),{status:'sent'});assert.deepEqual(asked,[]);
  await assert.rejects(f.service.notifyConversation(f.service.conversationScope(),{eventId:'attention:f:1',kind:'proactive_message',text:'x'}),/event id/i);
  allow=true;port.close();await assert.rejects(port.send({eventId:'attention:g:1',text:'g'}),/closed/);const next=f.service.proactive(()=>true);assert.equal(await next.send({eventId:'attention:g:1',text:'g'}),'sent');
 }finally{await f.dispose();}
});
test('a finished message of a tool goes to the conversation its Agent holds now, once per turn, and to nobody else',async()=>{
 const f=identity(),agent=f.manager.record.agent,sent=[];
 try{
  await assert.rejects(f.service.reply(agent,{text:'x'},{key:'a'}),'no gateway yet');f.service.attach(f.runtime);
  await assert.rejects(f.service.reply(agent,{text:'x'},{key:'a'}),/No current QQ conversation/,'an older gateway');
  f.manager.latestTurn=()=>4;f.manager.submitOutput=async(record,message,options)=>{sent.push({peer:record.peerId,message,...options});return {status:'sent'};};const {signal}=new AbortController();
  assert.deepEqual(await f.service.reply(agent,{text:'x'},{key:'voice:1',signal}),{status:'sent'});
  assert.deepEqual(sent,[{peer:'owner',message:{text:'x'},id:'qq:old:4:voice:1',turn:4,signal,delivery:{kind:'tool-or-error'}}]);
  await assert.rejects(f.service.reply(f.makeAgent('web'),{text:'x'},{key:'a'}));assert.equal(sent.length,1);
  f.manager.commit({sessionId:'new',scope:'c2c',peerId:'owner',senderId:'owner',agentPreset:'qq-character',agent:f.makeAgent('new')});await assert.rejects(f.service.reply(agent,{text:'x'},{key:'a'}));assert.equal(sent.length,1,'a replaced Session sends nothing');
 }finally{await f.dispose();}
});

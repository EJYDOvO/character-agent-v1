import { Identity } from './identity.mjs';
import { QQ, isQQ, liveOwner, loadOwner, sameAccount } from './owner-accounts.mjs';
import { scheduledEvents } from './schedule.mjs';
import { confirmationEvidence, sharePermission, writtenAt } from './confirmation.mjs';
import { auditBindings, scheduleTargetSession } from './bindings.mjs';
import { protectSession } from './boundary.mjs';
import { scheduleToolDenial, verifyScheduleCall, UNAVAILABLE } from './schedule-scope.mjs';
import { createOutbox } from './outbox.mjs';
import { successSampler } from './diagnostics.mjs';
import { ownerHttp } from './owner-http.mjs';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
export const name='character-identity';
const digest=s=>createHash('sha256').update(s).digest('hex');
export function apply(ctx,config) {
  const presetId=config.presetId??'qq-character';
 // Owner Presets: the current id plus reviewed legacy ids of the same Owner
 // composition (e.g. qq-character after the move to character). Historical
 // Sessions, reminder bindings and Outbox sources of these ids stay the Owner's.
 const legacyPresetIds=config.legacyPresetIds??[];
 if(!Array.isArray(legacyPresetIds)||legacyPresetIds.some(id=>typeof id!=='string'||!id||id===presetId))throw Error('Invalid legacy Owner Preset ids');
 const ownerPresets=new Set([presetId,...legacyPresetIds]),isOwnerPreset=id=>ownerPresets.has(id),presetList=[...ownerPresets],presetIn='preset IN ('+presetList.map(()=>'?').join(',')+')';
 // Optional roles (Identity & Access): other admitted accounts use their own
 // role Presets and never receive Owner identity, Memory, reminders or Outbox.
 const roles=config.roles?.enabled===true,rolePresets=new Set(roles?config.roles.presets??[]:[]);
 if(roles&&(!rolePresets.size||[...rolePresets].some(id=>typeof id!=='string'||!id||ownerPresets.has(id))))throw Error('Role Presets must be explicit and distinct from Owner Presets');
 const binding=JSON.parse(readFileSync(config.bindingFile,'utf8').replace(/^\uFEFF/,''));
 if(config.ownerFile!==undefined&&(typeof config.ownerFile!=='string'||!isAbsolute(config.ownerFile)))throw Error('Owner account file must be absolute');
 const owner=loadOwner(binding,config.ownerFile),bindings=liveOwner(owner,config.ownerFile);
 const identity=new Identity(binding,owner);mkdirSync(dirname(config.stateFile),{recursive:true});
 const db=new DatabaseSync(config.stateFile);
 db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS routes(conversation TEXT PRIMARY KEY,session TEXT NOT NULL,generation INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS outbox(id TEXT PRIMARY KEY,kind TEXT NOT NULL,conversation TEXT NOT NULL,text TEXT NOT NULL,status TEXT NOT NULL,at TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS qq_bindings(session TEXT PRIMARY KEY,conversation TEXT NOT NULL,preset TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS identity_state(key TEXT PRIMARY KEY,value TEXT NOT NULL);`);
 const conversationScope=identity.conversationScope();
 const fingerprint=digest(JSON.stringify({...conversationScope,presetId})),previous=db.prepare("SELECT value FROM identity_state WHERE key='scope'").get();
 // Explicitly configured legacy Owner Preset ids are the reviewed migration: the same
 // Owner/App/Character/project scope moves to the new Preset id; anything else stops.
 const migrated=!!previous&&previous.value!==fingerprint&&legacyPresetIds.some(id=>previous.value===digest(JSON.stringify({...conversationScope,presetId:id})));
 if(previous&&previous.value!==fingerprint&&!migrated){db.close();throw Error('Identity scope changed; use a separate state directory or an explicit reviewed migration');}
 if(migrated){db.prepare("UPDATE identity_state SET value=? WHERE key='scope'").run(fingerprint);ctx.logger?.info?.('Character Identity scope moved to the configured Owner Preset id; legacy Owner Sessions remain bound');}
 db.prepare("INSERT OR IGNORE INTO identity_state VALUES('scope',?)").run(fingerprint);
 for(const {key} of owner.accounts)db.prepare('INSERT OR IGNORE INTO qq_bindings SELECT session,conversation,? FROM routes WHERE conversation=?').run(presetId,key);
 // One connection per bound account. A new object per attachment: a closure of an
 // earlier one never matches, even when the same Gateway object attaches again.
 const connections=new Map(),states=new Map(),accountKeys=owner.accounts.map(a=>a.key),primary=owner.accounts.find(a=>a.status==='active'&&isQQ(a))??owner.accounts.find(a=>a.status==='active');
 let closed=false,auditing,proactive,gatewayEpoch=0;const listeners=new Set(),spoken=new Set(),inputs=new Map();
 // I/O is optional and may activate or reload after Identity. Never capture an
 // absent/stale service at apply time, and never turn diagnostics into a dependency.
 function observe(account,component,event,fields){try{const conversation={type:'direct',id:account.conversation.id},view=connections.get(account.key)?.value.diagnostics??ctx.get?.('agentIO')?.diagnostics?.scope({platform:account.platform,adapter:account.adapter,accountId:account.accountId,conversation});view?.emit(component,event,{conversation,...fields});}catch{}}
 // The durable Outbox (single writer); interrupted 'sending' rows become unknown once the previous owner closed.
 const outbox=createOutbox({db,key:resolve(config.stateFile),logger:ctx.logger,diagnostics:{emit:(...args)=>observe(primary,...args)}});
 const successfulAuthorization=successSampler();
 const live=connection=>!closed&&!!connection&&connections.get(connection.account.key)===connection;
 const connectionOf=id=>connections.get(identity.accountKey(id));
 const recordOf=(c,id)=>[...c.manager.records()].find(r=>r.scope===c.scope&&r.peerId===c.account.conversation.id&&r.sessionId===id);
 function isCurrentId(id){
  const connection=connectionOf(id);
  if(!live(connection)||!gatewayValid(connection))return false;
  const record=recordOf(connection,id);
  if(!record||!connection.manager.isCurrentSession(record))return false;
  try{record.agent.ctx?.fiber?.assertActive?.();}catch{return false;}
  return true;
 }
 function authorize(c,a){
  const account=owner.accounts.find(x=>x.key===identity.accountKey(c?.sessionId))??primary;
  let trusted;try{trusted=identity.authorize(c,a);if(!isCurrentId(trusted.sessionId))throw Error('Historical QQ Session is not authorized');}
  catch(error){observe(account,'identity','authorize',{status:'rejected',reason:'unauthorized'});throw error;}
  if(successfulAuthorization.take(trusted.sessionId))observe(account,'identity','authorize',{sessionId:trusted.sessionId,status:'accepted'});return trusted;
 }
 function forSession(id){const trusted=identity.forSession(id);authorize(trusted,'read');return trusted;}
 /** The account a Session's reminders belong to; undefined when none is proven. */
 function bindingKey(id){const keys=bindings.keys();return keys.length?db.prepare('SELECT conversation FROM qq_bindings WHERE session=? AND conversation IN ('+keys.map(()=>'?').join(',')+') AND '+presetIn).get(id,...keys,...presetList)?.conversation:undefined;}
 function hasReminderBinding(id){return bindingKey(id)!==undefined;}
 const composed=agent=>ctx.get?.('agentPresets')?.composedPreset(agent.ctx);
 function protect(agent){if(isOwnerPreset(composed(agent)))protectSession(agent);}
 const stateOf=c=>c.manager.ownershipState(c.manager.sessionKey(c.scope,c.account.conversation.id));
 // Per account: qq_bindings and routes, the Manager's own state. A matching Preset
 // without this chain grants nothing.
 function evidence(){
  return bindings.keys().map(key=>{
   const connection=connections.get(key),state=connection&&stateOf(connection);
   return {key,bindings:db.prepare('SELECT session FROM qq_bindings WHERE conversation=? AND '+presetIn).all(key,...presetList).map(r=>r.session),
    roots:[db.prepare('SELECT session FROM routes WHERE conversation=?').get(key)?.session,state?.sessionId,state?.previousSessionId].filter(Boolean)};
  });
 }
 const lineage=(entries,schedules,persistence)=>auditBindings({bindings:entries.flatMap(e=>e.bindings),roots:entries.flatMap(e=>e.roots),schedules,presetId,presetIds:presetList,readHeader:async id=>(await persistence.stat(id))?.header});
 async function auditSchedules(){
  if(closed)throw Error('Identity disposed');
  const state=evidence(),schedule=ctx.get?.('schedule'),persistence=ctx.get?.('sessionPersistence');
  if(!schedule||!persistence)throw Error('Native Schedule/persistence audit unavailable');
  return {...await lineage(state,await schedule.catalog(),persistence),state};
 }
 async function reconcile(){
  if(auditing)return auditing;
  auditing=(async()=>{
   const epoch=gatewayEpoch,result=await auditSchedules(),persistence=ctx.get('sessionPersistence'),found=[];
   for(const entry of result.state)for(const id of result.state.length===1?result.missing:(await lineage([entry],[],persistence)).missing)found.push([id,entry.key]);
   // A Session that two accounts lead to belongs to neither of them provably.
   const repairs=found.filter(([id])=>found.filter(([other])=>other===id).length===1);
   // A concurrent rotation/reload invalidates the observation; never apply a
   // stale audit or replace the main route. The next restore audits afresh.
   if(closed||gatewayEpoch!==epoch||JSON.stringify(evidence())!==JSON.stringify(result.state))throw Error('QQ ownership evidence changed during audit');
   db.exec('BEGIN IMMEDIATE');try{for(const [id,key] of repairs)db.prepare('INSERT OR IGNORE INTO qq_bindings VALUES(?,?,?)').run(id,key,presetId);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
   if(result.anomalies.length||result.issues.length)ctx.logger?.warn(`QQ Schedule ownership audit: ${result.rows.filter(r=>['unproven','unverifiable_binding','untrusted_target'].includes(r.binding)).length} unproven tasks; ${repairs.length} evidenced reminder bindings recovered; ${result.issues.length} header issues`);
   return result;
  })();try{return await auditing;}finally{auditing=undefined;}
 }
 const qqAccount=()=>owner.accounts.find(a=>a.status==='active'&&isQQ(a));
 // Without roles the Gateway admits exactly the Owner. With roles it may admit
 // more private accounts, but only behind QQ's Identity & Access gate.
 function validateGateway(c){
  const qq=qqAccount(),id=qq?.conversation.id,allow=c?.access?.c2cAllow,base=bindings.active(qq)&&c?.appId===qq.accountId&&c.preset===presetId&&c.access?.c2cMode==='allowlist'&&c.access.groupMode==='disabled';
  const ok=roles?base&&c.identityAccess?.enabled===true&&Array.isArray(allow)&&allow.includes(id):base&&c.identityAccess?.enabled!==true&&allow?.length===1&&allow[0]===id;
  if(!ok)throw Error('Owner gateway policy mismatch');
 }
 // Another platform: its adapter states what it admits now; exactly the Owner's private chat passes.
 function checkConnection({qq,value,account}){
  if(qq)return validateGateway(value.config);
  const p=value.policy();
  if(!bindings.active(account)||p?.preset!==presetId||p.groups!==false||!Array.isArray(p.direct)||p.direct.length!==1||p.direct[0]!==account.conversation.id)throw Error('Owner channel policy mismatch');
 }
 function gatewayValid(connection){try{checkConnection(connection);return true;}catch{return false;}}
 function bind(connection,record){
  const {account,manager,bound}=connection,preset=ctx.get?.('agentPresets')?.composedPreset(record.agent.ctx)??record.agentPreset??record.agent.session.header?.agentPreset;
  if(record.scope!==connection.scope||record.peerId!==account.conversation.id||record.senderId!==account.senderId||!isOwnerPreset(preset))throw Error('Untrusted restored QQ record');
  if(!manager.isCurrentSession(record))throw Error('Superseded QQ Session admission');
  const held=db.prepare('SELECT conversation,preset FROM qq_bindings WHERE session=?').get(record.sessionId);if(held&&(held.conversation!==account.key||!isOwnerPreset(held.preset)))throw Error('Session belongs to another Owner account');
  protect(record.agent);
  for(const id of bound)if(id!==record.sessionId){identity.revoke(id);bound.delete(id);inputs.delete(id);}
  const trusted=identity.bindAccount({...account,sessionId:record.sessionId});bound.add(record.sessionId);
  db.prepare('INSERT OR IGNORE INTO qq_bindings VALUES(?,?,?)').run(record.sessionId,account.key,preset);
  db.prepare('INSERT INTO routes VALUES(?,?,1) ON CONFLICT(conversation) DO UPDATE SET generation=generation+CASE WHEN session!=excluded.session THEN 1 ELSE 0 END,session=excluded.session').run(account.key,record.sessionId);return trusted;
 }
 function restoreBinding(agent){
  if(closed)return;protect(agent);
  // Persisted bindings authorize only the Host reminder bridge. Full identity
  // must be issued by current, live manager admission, never cold restore.
  if(hasReminderBinding(agent.id)&&!isOwnerPreset(composed(agent)))throw Error('Restored QQ Schedule preset mismatch');
 }
 // Pending rows of one account through its own notifier. Before every part this is
 // checked again: the same attachment, the account still bound and admitted, the
 // Owner's private chat, and for a reminder the binding of the Session it came from.
 function pumpAccount(connection){
  if(!live(connection)||!connection.value.notifications)return Promise.resolve();
  const {account}=connection;
  return outbox.pump({notifier:connection.value.notifications,conversation:account.key,target:{type:'direct',id:account.conversation.id},
   // A reminder without its recorded source Session cannot be re-verified: it stays pending, explicitly.
   eligible:(row,source)=>row.kind==='proactive_message'?proactiveAllowed(row.id):row.kind!=='scheduled_reminder'||!!source,
   authorize:(row,source,target)=>live(connection)&&gatewayValid(connection)&&target.type==='direct'&&target.id===account.conversation.id
    &&row.conversation===account.key&&(row.kind!=='scheduled_reminder'||hasReminderBinding(source))&&(row.kind!=='proactive_message'||proactiveAllowed(row.id))});
 }
 const pump=key=>key===undefined?Promise.all([...connections.values()].map(pumpAccount)):pumpAccount(connections.get(key));
 // A message the character starts on its own has one source, which is asked again
 // before every part. Without that source, or on any error, it is not sent.
 function proactiveAllowed(id){try{return proactive?.(id)===true;}catch{return false;}}
 // One event has one row, so one destination: a repeated event keeps the account of its row.
 const holder=id=>{const key=typeof id==='string'?outbox.conversationOf(id):undefined;return accountKeys.includes(key)?key:undefined;};
 function notificationKey(){
  const to=bindings.notify();
  if(!to)throw Error('Owner notification account unavailable');
  return to.key;
 }
 const enqueue=({conversation=notificationKey(),...event})=>{const key=holder(event.eventId)??conversation;outbox.enqueue({...event,conversation:key});return key;};
 // A reminder goes back to where it was set; from a retired account, to the notification account.
 const reminderKey=id=>{const key=bindingKey(id);return bindings.active(owner.accounts.find(a=>a.key===key))?key:notificationKey();};
 const statusOf=id=>({status:outbox.status(id)});
 const statusIn=id=>{const key=holder(id);return key===undefined?null:outbox.status(id,key);};
 const across=view=>accountKeys.flatMap(key=>view(key)).sort((a,b)=>a.at<b.at?1:a.at>b.at?-1:0);
 const service=Object.freeze({
  authorize,forSession,validateGateway,
  isCurrentAgent(agent){return !!agent&&ctx.get?.('agents')?.get(agent.id)===agent&&isCurrentId(agent.id)&&!!forSession(agent.id);},
  canDeliverReminder(agent){return !closed&&!!agent&&ctx.get?.('agents')?.get(agent.id)===agent&&isOwnerPreset(composed(agent))&&hasReminderBinding(agent.id);},
  // Native tool guard input (argument rules); undefined allows.
  scheduleToolDenial(exec){return closed?UNAVAILABLE:scheduleToolDenial(exec);},
  // Execution-time ownership: a fresh native view, accepted for the caller's own
  // Session or an Owner Session holding a persisted reminder binding (the same
  // evidence canDeliverReminder uses); task roots, role/foreign and unproven
  // Sessions are refused.
  async verifyScheduleCall(exec){
   if(closed)return {denied:UNAVAILABLE};
   const caller=exec?.agent,native=ctx.get?.('schedule');
   return verifyScheduleCall(exec,{sessionId:caller?.session?.id??caller?.id,trusted:id=>!closed&&hasReminderBinding(id),
    view:async id=>{if(!native)throw Error('Native Schedule unavailable');return native.view({id});}});
  },
  // Commands of Host plugins for one account's command router (default: QQ), that
  // account's Owner in the private chat only. The plugin is looked up when the command is used.
  commands(name){
   const account=name===undefined?qqAccount():owner.accounts.find(a=>a.status==='active'&&sameAccount(a,name));if(!account)return [];
   const authorize=call=>!closed&&bindings.active(account)&&call?.conversation?.type==='direct'&&call.sender?.id===account.senderId&&call.conversation.id===account.conversation.id;
   return [Object.freeze({name:'switch',scopes:['direct'],category:'character',description:'切换角色',usage:'/switch [角色 id] [wait|cancel]',
    authorize,
    execute:call=>{if(!authorize(call))throw Error('Owner command denied');return ctx.get?.('characterManager')?.command(call)??'多角色管理没有启用。';}})];
  },
  // Host composition: the Presets a Gateway may compose (Owner ids, then role ids).
  allowedPresets:()=>Object.freeze({owner:Object.freeze([...ownerPresets]),roles:Object.freeze([...rolePresets])}),
  auditSchedules:async()=>{const {state:_,...report}=await auditSchedules();return report;},
  // Host-only stable scope descriptors are not Memory capabilities.
  conversationScope:()=>conversationScope,
  validateConversation(scope){if(closed||['principalId','characterId','projectId','conversationId'].some(k=>scope?.[k]!==conversationScope[k]))throw Error('Foreign task conversation');return conversationScope;},
  current(){if(!connections.size)throw Error('Gateway unavailable');for(const connection of connections.values())for(const record of connection.manager.records()){try{return forSession(record.sessionId);}catch{}}throw Error('No active trusted owner session');},
  latestInput(trusted){authorize(trusted,'read');return inputs.get(trusted.sessionId);},
  route(trusted){authorize(trusted,'read');const connection=connectionOf(trusted.sessionId),state=stateOf(connection);return {conversation:connection.account.key,session:state.sessionId,generation:state.generation,automaticRotation:connection.value.config?.sessionLifecycle?.enabled===true,scheduleTarget:'original_session',blockers:state.blocker?[state.blocker]:[]};},
  onIngress(fn){listeners.add(fn);return()=>listeners.delete(fn);},
  // Every message the Owner sends, a picture without words too: only that it came, and when.
  onOwnerInput(fn){spoken.add(fn);return()=>spoken.delete(fn);},
  // Host-preregistered accounts for a platform's own wiring (channel.mjs).
  ownerAccount(name){const account=owner.accounts.find(a=>a.status==='active'&&sameAccount(a,name));if(closed||!bindings.active(account))throw Error('Owner account is not registered');return account;},
  isActiveAccount(name){return !closed&&bindings.active(owner.accounts.find(a=>a.status==='active'&&sameAccount(a,name)));},
  attach(value){
   if(closed)throw Error('Identity disposed');
   const legacy=value.platform===undefined,qq=legacy||isQQ(value);if(qq)validateGateway(value.config);
   const account=owner.accounts.find(a=>a.status==='active'&&sameAccount(a,legacy?{...QQ,accountId:value.config.appId}:value));
   if(!account)throw Error('Foreign Gateway identity');
   const manager=value.manager;if(connections.has(account.key)||[...connections.values()].some(c=>c.manager===manager))throw Error('Duplicate Character gateway');
   if(!['sessionKey','currentSessionId','isCurrentSession','ownershipState','records'].every(k=>typeof manager[k]==='function'))throw Error('Conversation Manager ownership contract required');
   // Another platform brings its own admission policy and target reader; without them it is refused.
   if(!qq&&(typeof value.scope!=='string'||!value.scope||typeof value.policy!=='function'||typeof value.targetOf!=='function'))throw Error('Owner channel contract required');
   const peer=account.conversation.id,connection={account,value,manager,qq,scope:qq?'c2c':value.scope,bound:new Set()};checkConnection(connection);
   connections.set(account.key,connection);gatewayEpoch++;const original=manager.getOrCreate,rebuild=manager.rebuildSession;
   const connect=state=>states.set(account.key,{state,at:new Date().toISOString()}),online=()=>connect('ready'),offline=()=>connect('disconnected'),bot=value.bot;
   const revokeAll=()=>{for(const id of connection.bound){identity.revoke(id);inputs.delete(id);}connection.bound.clear();};
   const owns=target=>{if(qq)return target?.scope==='c2c'&&target.targetId===peer;try{return value.targetOf(target)===peer;}catch{return false;}};
   observe(account,'identity','attach',{status:'active'});
   const wrap=async function(scope,peerId,senderId,target,options){
    if(!live(connection)||!bindings.active(account))throw Error('Owner-only gateway');
    const args=options===undefined?[scope,peerId,senderId,target]:[scope,peerId,senderId,target,options];
    if(peerId!==peer){
     // Another admitted QQ account (roles only): its own private Conversation with the role
     // Presets chosen by the Identity & Access gate; no Owner binding or capability.
     if(!qq||!roles||scope!=='c2c'||senderId!==peerId||target?.scope!=='c2c'||target.targetId!==peerId||!Array.isArray(options?.presets)||!options.presets.length||options.presets.some(id=>!rolePresets.has(id)))throw Error('Owner-only gateway');
     const record=await original.apply(this,args);if(!live(connection))throw Error('Gateway detached during restore');
     if(!rolePresets.has(record.agentPreset)||record.peerId!==peerId)throw Error('Role Session Preset mismatch');
     return record;
    }
    if(scope!==connection.scope||senderId!==account.senderId||!owns(target)||options?.presets!==undefined&&(!Array.isArray(options.presets)||options.presets.some(id=>!ownerPresets.has(id))))throw Error('Owner-only gateway');
    const record=await original.apply(this,args);if(!live(connection)||!bindings.active(account))throw Error('Gateway detached during restore');bind(connection,record);return record;
   };
   manager.getOrCreate=wrap;
   const wrapRebuild=async function(record,options){if(!live(connection))throw Error('Gateway detached before model switch');const old=record.sessionId;const result=await rebuild.call(this,record,options);if(!live(connection))throw Error('Gateway detached during model switch');identity.revoke(old);connection.bound.delete(old);if(manager.isCurrentSession(record))bind(connection,record);return result;};
   if(rebuild)manager.rebuildSession=wrapRebuild;
   try{for(const record of manager.records())if(!qq||!roles||record.peerId===peer)bind(connection,record);for(const row of db.prepare('SELECT session FROM qq_bindings WHERE conversation=?').all(account.key)){const agent=ctx.get?.('agents')?.get(row.session);if(agent)restoreBinding(agent);}}catch(e){manager.getOrCreate=original;manager.rebuildSession=rebuild;connections.delete(account.key);gatewayEpoch++;revokeAll();throw e;}
   // Shared trusted ingress for the ordinary pipeline and explicit correction.
   // The early correction adapter must not bypass Owner binding or L1 evidence.
   const previousAdmission=manager.admitInteractionInput,previousInput=manager.admitInput,previousScheduleBridge=manager.preserveScheduledSession;
   const preserve=id=>!closed&&hasReminderBinding(id);
   manager.preserveScheduledSession=preserve;
   const admit=async m=>{
    if(!live(connection))throw Error('Gateway detached');
    const msg=m.message;
    if(msg.kind!=='c2c'||msg.senderId!==account.senderId)throw Error('Owner ingress required');
    return manager.getOrCreate('c2c',peer,account.senderId,{scope:'c2c',targetId:peer,msgId:msg.messageId});
   };
   const capture=(record,input)=>{
    if(!live(connection))throw Error('Gateway detached');
    if(!input||!sameAccount(input,account)||input.conversation?.type!=='direct')throw Error('Untrusted Owner input');
    // A role account's own input is never Owner evidence (no L1/Memory capture).
    if(qq&&roles&&input.conversation.id!==peer&&record.peerId===input.conversation.id&&input.sender?.id===input.conversation.id)return;
    if(input.conversation.id!==peer||input.sender?.id!==account.senderId)throw Error('Untrusted Owner input');
    if(!manager.isCurrentSession(record))throw Error('Superseded QQ input');
    if(identity.accountKey(record.sessionId)!==account.key)throw Error('Untrusted Owner input');
    const trusted=forSession(record.sessionId),msg=input.message;
    for(const fn of spoken)try{fn(Date.now());}catch{ctx.logger?.warn('Owner input time not recorded');}
    if(typeof msg?.text==='string'&&msg.text.trim()&&msg.id){
     const receivedAt=Date.now(),sentAt=writtenAt(input.timestamp,receivedAt);
     const proof=Object.freeze({sessionId:record.sessionId,eventSeq:record.agent.session.seq,origin:'direct_user',receivedAt,...(sentAt===undefined?{}:{sentAt}),messageId:msg.id,text:msg.text.slice(0,8000)});
     inputs.set(record.sessionId,proof);
     for(const fn of listeners)try{fn(trusted,proof);}catch{ctx.logger?.warn('Character ingress capture rejected');}
    }
   };
   if(qq)manager.admitInteractionInput=admit;
   manager.admitInput=capture;
   connect(bot?.on?'connecting':'unknown');bot?.on?.('ready',online);bot?.on?.('disconnected',offline);
   connection.detach=()=>{
    if(connections.get(account.key)!==connection)return;
    connections.delete(account.key);gatewayEpoch++;bot?.off?.('ready',online);bot?.off?.('disconnected',offline);connect('detached');
    if(manager.admitInput===capture){if(previousInput===undefined)delete manager.admitInput;else manager.admitInput=previousInput;}
    if(manager.admitInteractionInput===admit){if(previousAdmission===undefined)delete manager.admitInteractionInput;else manager.admitInteractionInput=previousAdmission;}
    if(manager.preserveScheduledSession===preserve){if(previousScheduleBridge===undefined)delete manager.preserveScheduledSession;else manager.preserveScheduledSession=previousScheduleBridge;}
    if(manager.getOrCreate===wrap)manager.getOrCreate=original;if(manager.rebuildSession===wrapRebuild)manager.rebuildSession=rebuild;
    // Only this account's Sessions: another platform keeps working.
    revokeAll();successfulAuthorization.clear();
   };
   // A running audit saw the accounts before this one: look again after it.
   void (auditing?auditing.then(()=>{},()=>{}).then(reconcile):reconcile()).catch(()=>ctx.logger?.warn('QQ Schedule ownership audit blocked; unproven Sessions remain unauthorized'));
   outbox.releaseHeld();void pump(account.key).catch(()=>ctx.logger?.warn('Character Outbox pump blocked; durable state retained'));return connection.detach;
  },
  // A message the character's own tool finished, into the conversation the Agent holds now.
  // The caller names it by `key`: the same one in the same turn is never sent twice.
  async reply(agent,message,{key,signal}={}){
   const trusted=forSession(agent.id);authorize(trusted,'send');const connection=connectionOf(trusted.sessionId),{manager}=connection,record=recordOf(connection,trusted.sessionId);
   if(!record||typeof manager.submitOutput!=='function')throw Error(connection.qq?'No current QQ conversation':'No current Owner conversation');const turn=manager.latestTurn?.(record);
   return manager.submitOutput(record,message,{id:(connection.qq?'qq:':'account:')+record.sessionId+':'+(Number.isSafeInteger(turn)?turn:'-')+':'+key,turn,signal,delivery:{kind:'tool-or-error'}});
  },
  async notify(trusted,event){authorize(trusted,'send');await pump(enqueue({...event,conversation:identity.accountKey(trusted.sessionId),source:trusted.sessionId}));return statusOf(event.eventId);},
  async notifySystem({eventId,kind,text,target}){
   const qq=qqAccount();
   if(!qq||!live(connections.get(qq.key))||!bindings.active(qq)||target!==undefined&&(target?.scope!=='c2c'||target?.targetId!==qq.conversation.id))throw Error('Owner notification required');
   // Existing QQTK ledger provides stable event text (maintenance job id / task status).
   if(typeof eventId!=='string'||!eventId.startsWith('qqtk:'))throw Error('Stable QQTK event id required');
   await pump(enqueue({eventId,kind,text,conversation:qq.key}));const result=statusOf(eventId);
   // The status travels with the error: Remote Ops records the Outbox status, not a guess.
   if(result.status!=='sent')throw Object.assign(Error('Notification delivery '+result.status),{status:result.status});return result;
  },
  async notifyConversation(scope,event){service.validateConversation(scope);if(typeof event.eventId!=='string'||!event.eventId.startsWith('long-task:'))throw Error('Stable task event id required');const {conversation:_,...rest}=event;await pump(enqueue(rest));return statusOf(event.eventId);},
  // The one source of proactive messages (Host plugin character-attention). It sends to
  // the Owner's notification account only and cannot touch any other kind of notification.
  proactive(allowed){
   if(closed||proactive||typeof allowed!=='function')throw Error('Proactive messages have one source');
   proactive=allowed;const own=id=>{if(proactive!==allowed)throw Error('Proactive source closed');if(typeof id!=='string'||!id.startsWith('attention:'))throw Error('Stable attention event id required');return id;};
   const connection=()=>connections.get(bindings.notify()?.key);
   return Object.freeze({attached:()=>{const c=connection();return live(c)&&gatewayValid(c);},
    // The Owner conversation's current Session, for reading; no capability.
    session:()=>{const c=connection();return c&&stateOf(c)?.sessionId;},
    async send({eventId,text}){await pump(enqueue({eventId:own(eventId),kind:'proactive_message',text}));return statusIn(eventId);},
    status:id=>statusIn(own(id)),withdraw:id=>{const key=holder(own(id));return key!==undefined&&outbox.cancel(id,key);},
    close(){if(proactive===allowed)proactive=undefined;}});
  },
  notificationStatus(scope,id){service.validateConversation(scope);return statusIn(id);},
  notificationRecord(scope,id){service.validateConversation(scope);const key=holder(id);return key===undefined?null:outbox.record(id,key);},
  inspect(trusted){authorize(trusted,'read');return across(outbox.inspect).slice(0,30);},
  // Host console reads (Owner-authenticated by its page): no current Session needed,
  // no capability returned, and only ids, kinds, states and times.
  gateway:()=>{const state=states.get(primary.key);return {attached:connections.has(primary.key),connection:state?.state??'detached',changedAt:state?.at??null};},
  channels:()=>owner.accounts.map(a=>({platform:a.platform,adapter:a.adapter,active:bindings.active(a),attached:connections.has(a.key),connection:states.get(a.key)?.state??'detached'})),
  // For a character switch: reminders of this character that are still to come, deliveries
  // on their way, and reminders that came up late and were delivered once, marked as missed.
  async reminders(){return (await ctx.get?.('schedule')?.catalog()??[]).filter(s=>s.status==='active'&&hasReminderBinding(scheduleTargetSession(s)??'')).map(s=>({id:s.id,title:s.title??null,nextAt:s.scheduledAt}));},
  pendingDeliveries:()=>accountKeys.reduce((n,key)=>n+outbox.waiting(key),0),
  missedReminders:()=>across(outbox.missed).slice(0,20),
  deliveryAttention:()=>across(key=>outbox.attention(key)),
  attention(trusted){authorize(trusted,'read');return across(key=>outbox.attention(key));},
  cancel(trusted,eventId){authorize(trusted,'write');const key=holder(eventId);return key!==undefined&&outbox.cancel(eventId,key);}
 });
 // Retired/unknown Character roots cannot run tools or an LLM, including Web
 // followups. Cold Schedule recovery only installs the fail-closed boundary.
 ctx.on?.('agent/created',async({agent,source})=>{
  restoreBinding(agent);
  if(!closed&&isOwnerPreset(composed(agent))&&!hasReminderBinding(agent.id)){
   await reconcile().catch(()=>{});
   // Native Schedule awaits resume before inbox/receipt publication. Refusing
   // an unproven cold root preserves the original active task, rather than
   // consuming its occurrence and merely rejecting the subsequent model step.
   if(source==='resume'&&!hasReminderBinding(agent.id))throw Error('Unproven QQ reminder Session: cold recovery blocked; inspect ownership audit');
  }
 });
 ctx.on?.('agent/disposed',({agent})=>{
  const active=ctx.get?.('agents')?.get?.(agent.id);
  if(active&&active!==agent)return;
  identity.revoke(agent.id);for(const connection of connections.values())connection.bound.delete(agent.id);inputs.delete(agent.id);});
 ctx.on?.('session/event',(session,event)=>{
  const messages=event.type==='user/message'?[event.data?.message??event.data]:event.type==='agent/inbox/spliced'?event.data?.inserted??[]:[];
  for(const message of messages){if(message?.source?.kind!=='schedule')continue;
   void (async()=>{try{
    const id=session.header.id,agent=ctx.get?.('agents')?.get(id);
    if(!agent||agent.session!==session||!isOwnerPreset(composed(agent)))throw Error('Untrusted reminder root');
    if(!hasReminderBinding(id))await reconcile();
    if(closed||!hasReminderBinding(id))throw Error('Unproven reminder ownership');
    // The Session the reminder came from is recorded with the row, so the binding is checked again at send time.
    // The same occurrence can be seen twice, and later than the first time: its row then stays as it is.
    for(const notification of scheduledEvents(message))if(statusOf(notification.eventId).status===null)enqueue({...notification,conversation:reminderKey(id),source:id});await pump();
   }catch{ctx.logger?.warn('Schedule notification blocked: ownership or native framing not verified');}})();}
 });
 ctx.provide('characterIdentity',service);
 // The one HTTP boundary for Owner pages; optional page plugins use it instead of their own copy.
 ctx.provide('ownerHttp',Object.freeze({handler:ownerHttp}));
 // HMR may retain roots created by a previous provider, including legacy
 // roots missing qq_bindings. Guard all actual Character roots, not just rows.
 for(const agent of ctx.get?.('agents')?.list?.()??[])restoreBinding(agent);
  ctx.provide('memoryIdentity',Object.freeze({
   contractVersion:1,
   authorize(c,a){const trusted=authorize(c,a);return Object.freeze({...trusted,namespaceId:trusted.characterId,agentId:config.memoryAgentId??presetId,memoryMode:config.memoryMode??'off',l3Tokens:config.l3Tokens});},
   forSession,
   current(scope){const trusted=service.current();if(scope&&JSON.stringify([trusted.principalId,trusted.characterId,trusted.projectId])!==JSON.stringify(scope))throw Error('No current session for memory scope');return trusted;},
   onEvidence:fn=>service.onIngress(fn),
   confirmationEvidence(c,{memory,quote}){authorize(c,'write');return confirmationEvidence(service.latestInput(c),memory,quote);},
   // Permission of the Owner to let every character know this memory until then. The question goes through the native
   // approval in the Owner's own current turn; afterwards the caller must still be the Owner's Session.
   async shareEvidence(c,{memory,until,category,agent,callId,signal,toolName}){
    authorize(c,'write');const approval=ctx.get?.('approval'),asking=approval&&agent?.id===c.sessionId&&service.isCurrentAgent(agent);
    const source=await sharePermission(service.latestInput(c),memory,asking?reason=>approval.request({agent,toolName,reason,...(callId===undefined?{}:{callId}),...(signal?{signal}:{})}):undefined,{until,category});
    authorize(c,'write');if(!service.isCurrentAgent(agent))throw Error('The Owner Session changed while waiting; nothing was shared');
    return {...source,sessionId:c.sessionId,eventSeq:agent.session.seq,messageId:'approval:'+(callId??randomUUID())};
   }
  }));
 // Close order: no new pumps, Gateway detached, queued hand-overs cancelled and
 // their rows returned to pending, in-flight parts settled, then the database.
 ctx.effect(()=>{const timer=setInterval(()=>void pump().catch(()=>ctx.logger?.warn('Character Outbox pump blocked; durable state retained')),5000);return async()=>{clearInterval(timer);for(const connection of [...connections.values()])connection.detach();closed=true;await outbox.close();identity.clear();listeners.clear();db.close();};});
}

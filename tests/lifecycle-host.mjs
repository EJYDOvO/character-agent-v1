import fs from 'node:fs';
import {openOwnerChannel} from '../packages/character-identity/channel.mjs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createUserMessage} from '@deepseek-ai/dsh-llm';
import {DatabaseSync} from 'node:sqlite';
import {defineTool} from '@deepseek-ai/dsh-tools';
import {notifierFixture} from './notifier-fixture.mjs';
import {verifySubagentLifecycle} from './subagent-lifecycle-host.mjs';
import {callTool,denied} from './tool-call-fixture.mjs';
import {verifyConsole} from './console-gate.mjs';
import {toolNames,visibleTools} from './host-tools.mjs';
export const name='isolated-lifecycle-probe';
export const inject=['agentIO','agents','agentPresets','tools','skills','sessions','schedule','characterIdentity','memoryIdentity','dshMemory','longTasks','lifecycleFixture','characterConsole','sessionProjections'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export function apply(ctx,config){
 const control=ctx.lifecycleFixture;
 // Cold resumes per Session: every attempt (prepended listener) and the ones
 // accepted. DSH enters an Agent into the registry before the serial
 // agent/created listeners run, and native Schedule retries a due delivery on
 // every drive request, so an unproven target is briefly in ctx.agents while
 // Identity refuses it (observed ~20 refused resumes per run, 15-55 ms each).
 // This listener is registered after Identity's, so a refused resume never
 // reaches it: an entry in `accepted` is a resume that passed the boundary.
 const resumes={attempted:new Map(),accepted:new Map()},count=(map,id)=>map.get(id)??0;
 ctx.on('agent/created',({agent,source})=>{if(source==='resume')resumes.attempted.set(agent.id,count(resumes.attempted,agent.id)+1);},{prepend:true});
 ctx.on('agent/created',({agent,source})=>{if(source==='resume')resumes.accepted.set(agent.id,count(resumes.accepted,agent.id)+1);});
 ctx.effect(()=>{const timer=setTimeout(()=>void run(),1000);return()=>clearTimeout(timer);});
 async function run(){
  const checkpoint=config.cwd+'/checkpoint.json',restart=fs.existsSync(checkpoint),state=restart?JSON.parse(fs.readFileSync(checkpoint)):null,report={ok:false,runId:config.runId,restart,host:config.version,provenance:config.provenance,qqNetwork:false,provider:'deterministic fixture',checks:[]};let manager,detach;
  try{
   report.phase='subagent-disposal-hmr';
   const cycles=await verifySubagentLifecycle(ctx,{cwd:config.cwd,native:config.nativeSubagent===true});
   report.checks.push(`Native Spawn reload during Context disposal: ${cycles} cycles; live/new Agents keep tools`);
   report.phase='conversation-recovery';
   const conversations=ctx.get('conversationManager');assert(conversations);
   const fakeOptions={context:ctx,preset:'cordis',cwd:config.cwd,provider:'task-fixture',model:'fixture',sessionIdleTimeout:0,sessionLifecycle:{enabled:false},adapter:{
    key:(scope,peer)=>'mock:tenant:'+JSON.stringify([scope,peer]),lifecycleScope:()=>true,acceptActivity:()=>true,isUserInput:t=>!!t?.inputId,inputId:t=>t?.inputId,
   }};
   const mock=conversations.openAdapter('mock:tenant',fakeOptions);
   assert.throws(()=>conversations.openAdapter('mock:tenant',fakeOptions));
   try{
    const [a,b]=await Promise.all([mock.getOrCreate('direct','user','user',{inputId:'mock-1'}),mock.getOrCreate('direct','user','user',{inputId:'mock-2'})]);assert.equal(a,b);assert(mock.isCurrentSession(a));assert(!mock.isCurrentSession({...a}));
    assert.throws(()=>ctx.memoryIdentity.forSession(a.sessionId));
    const saved=config.cwd+'/mock-session.json';if(restart)assert.equal(a.sessionId,JSON.parse(fs.readFileSync(saved)).id);else fs.writeFileSync(saved,JSON.stringify({id:a.sessionId}));
    assert.equal(mock.ownershipState(a.sessionKey).sessionId,a.sessionId);
    await a.handle.dispose();assert.equal(mock.size,0);
    const nativeCtx=mock.ctx,nativeAgents=mock.agents;let unexpectedCreates=0;
    mock.ctx={get:n=>n==='sessionPersistence'?{async open(){throw Object.assign(Error('fixture persistence ENOENT'),{code:'ENOENT'});}}:nativeCtx.get(n)};
    await assert.rejects(mock.getOrCreate('direct','user','user',{}),/persistence ENOENT/);assert.equal(mock.size,0);mock.ctx=nativeCtx;
    mock.agents=new Proxy(nativeAgents,{get(target,key){if(key==='resume')return async()=>{throw Object.assign(Error('fixture Preset dependency ENOENT'),{code:'ENOENT'});};if(key==='create')return async()=>{unexpectedCreates++;throw Error('Must not create');};const v=Reflect.get(target,key);return typeof v==='function'?v.bind(target):v;}});
    await assert.rejects(mock.getOrCreate('direct','user','user',{}),/dependency ENOENT/);assert.equal(unexpectedCreates,0);mock.agents=nativeAgents;
    assert.equal((await mock.getOrCreate('direct','user','user',{})).sessionId,a.sessionId);
   }finally{await mock.disposeAll();}
   report.checks.push('Second non-QQ Adapter: namespace lease, concurrent root, cold resume and Memory denial');
   const {SessionManager}=await import(pathToFileURL(config.qqFixture+'/dist/session/session-manager.js').href),deliveries=[];
   manager=new SessionManager(ctx,ctx.agents,{appId:'fixture-app',preset:'qq-character',cwd:config.cwd,provider:'task-fixture',model:'fixture',sessionIdleTimeout:600000,sessionLifecycle:{enabled:true,freshOnHostRestart:true,inactivityMs:43200000}},ctx.logger);
   detach=ctx.characterIdentity.attach({manager,config:{appId:'fixture-app',preset:'qq-character',sessionLifecycle:manager.config.sessionLifecycle,access:{c2cMode:'allowlist',c2cAllow:['fixture-owner'],groupMode:'disabled'}},sender:{sendMarkdown:async()=>{throw Error('no direct Gateway send');}},notifications:notifierFixture(async(target,text)=>{deliveries.push({target,text});})});
   const get=id=>manager.getOrCreate('c2c','fixture-owner','fixture-owner',{scope:'c2c',targetId:'fixture-owner',msgId:id});
   const warm=await manager.getOrCreate('c2c','fixture-owner','fixture-owner',{scope:'c2c',targetId:'fixture-owner'});
   const warmState=manager.modelResolver.prefs.getLifecycle(warm.sessionKey);
   if(restart){assert.equal(warm.sessionId,state.session,'Startup restore must preserve the route until QQ input');assert.equal(warmState.lastUserAt,state.lastUserAt,'Startup restore must not refresh user activity');}else assert.equal(warmState,undefined);
   let record=await get(restart?'after-restart':'first-input');
   assert.notEqual(record.sessionId,warm.sessionId,'First actual user input creates the blank Session');
   assert.equal(ctx.agentPresets.composedPreset(record.agent.ctx),'qq-character');assert.equal(record.agent.options.provider,'task-fixture');assert.equal(record.agent.options.model,'fixture');
   if(!restart){
    record.agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'OLD_QQ_HISTORY_FIXTURE'}]}));await record.agent.whenIdle();
    const trusted=ctx.characterIdentity.forSession(record.sessionId),fact=ctx.dshMemory.remember(trusted,{kind:'semantic',statement:'SAFE_MEMORY_CONTINUES'},{sessionId:record.sessionId,eventSeq:1,messageId:'safe-memory',origin:'direct_user',quote:'SAFE_MEMORY_CONTINUES'});
    report.phase='owner-second-channel';
    const sent=[];
    const second=openOwnerChannel(ctx,{platform:'mock-chat',adapter:'mock-direct',accountId:'test',
     session:{cwd:config.cwd,provider:'task-fixture',model:'fixture',sessionIdleTimeout:600000},
     split:text=>[text],send:async(target,text)=>{sent.push([target.conversation.id,text]);return {receipt:'test'};}});
    try{
     const incoming=id=>({conversation:{type:'direct',id:'room'},sender:{id},message:{id:'msg-'+id,text:'Synthetic check'}});
     assert.equal((await second.receive(incoming('stranger'))).status,'rejected');
     const accepted=await second.receive(incoming('peer'));
     assert.equal(accepted.status,'accepted',accepted.error?.message??accepted.reason);
     const other=second.manager.getSessionRecord('direct','room');
     assert.notEqual(other.sessionId,record.sessionId);
     await other.agent.whenIdle();
     const handle=ctx.characterIdentity.forSession(other.sessionId);
     assert.equal(handle.principalId,trusted.principalId);
     assert(ctx.dshMemory.recall(handle,'SAFE_MEMORY_CONTINUES').some(m=>m.id===fact.id));
     await ctx.characterIdentity.reply(other.agent,{text:'reply'},{key:'one'});
     assert.deepEqual(sent,[['room','reply']]);
     report.checks.push('Two concurrent Owner channels use separate native Sessions and one memory, reject a stranger and route the reply to its source');
    }finally{await second.close();}
    assert(ctx.characterIdentity.forSession(record.sessionId));
    const oldReminder=await ctx.schedule.create({title:'Legacy root reminder',prompt:'Legacy reminder still reaches owner.',timing:{kind:'after',after_seconds:40},target:{kind:'session',sessionId:record.sessionId}},record.sessionId);
    assert.deepEqual(oldReminder.target,{kind:'session',sessionId:record.sessionId});
    const unproven=await ctx.agents.create({sessionId:crypto.randomUUID(),agentOptions:{provider:'task-fixture',model:'fixture'},meta:{cwd:config.cwd,agentPreset:'qq-character'},setup:async c=>{await ctx.agentPresets.mount(c,'qq-character');}});
    const unknownReminder=await ctx.schedule.create({title:'Unproven ownership fixture',prompt:'Must never execute or notify.',timing:{kind:'after',after_seconds:25},target:{kind:'session',sessionId:unproven.agent.id}});await unproven.dispose();
    // Owner reminders of this root that stay active across rotation, for management from a later Owner root.
    const historical=title=>ctx.schedule.create({title,prompt:title+' prompt.',timing:{kind:'after',after_seconds:3600},target:{kind:'session',sessionId:record.sessionId}},record.sessionId);
    const historyReminder=await historical('Historical owner reminder'),moveReminder=await historical('Historical move fixture'),raceReminder=await historical('Historical race fixture');
    const reminderSession=record.sessionId,retiredCapability=trusted;
    await manager.setModelOverride('c2c','fixture-owner',{provider:'task-fixture',model:'fixture'});
    assert.notEqual(record.sessionId,reminderSession);assert.equal(record.agent.session.header.parentSession,reminderSession);
    assert.throws(()=>ctx.memoryIdentity.authorize(retiredCapability,'read'));assert.throws(()=>ctx.characterIdentity.forSession(reminderSession));
    // D (restart gate), part 1: native Schedule delivers, the DSH loop claims the
    // receipt out of the inbox, the step is parked ahead of the long-task
    // admission, the claim is flushed, then the Host is stopped.
    const claimed=await ctx.longTasks.create(record.agent,{title:'Restart claimed',prompt:'Synthetic restart work.',after_seconds:1});
    const held=await Promise.race([control.holdPreStep(claimed.scheduleId),sleep(30000).then(()=>null)]);assert(held,'the per-run delivery reached the pre-step');
    const heldMessage=held.messages.find(m=>m.source?.kind==='schedule');assert(heldMessage);assert.equal(ctx.agentPresets.composedPreset(held.agent.ctx),'long-task');
    for(let i=0;i<100&&(await ctx.schedule.view({id:claimed.scheduleId})).lastDelivery?.messageId!==heldMessage.id;i++)await sleep(50);
    assert.equal((await ctx.schedule.view({id:claimed.scheduleId})).lastDelivery?.targetSessionId,held.agent.id,'native lastDelivery committed to the parked Session');
    assert(![...held.agent.inbox.nextTurn,...held.agent.inbox.nextStep].some(m=>m.id===heldMessage.id),'the receipt is no longer pending in the inbox');
    assert(await ctx.sessions.flush(held.agent.session),'claim persisted');
    assert.equal((await ctx.longTasks.list(record.agent)).find(t=>t.id===claimed.id).runs.length,0,'no run admitted before the stop');
    const once=await ctx.longTasks.create(record.agent,{title:'Once',prompt:'Synthetic one-time work.',after_seconds:8});
    const error=await ctx.longTasks.create(record.agent,{title:'Tool-error',prompt:'read-tool-fixture',after_seconds:3600});
    const modified=await ctx.longTasks.update(record.agent,{id:error.id,revision:1,prompt:'read-tool-fixture updated',change:{kind:'at',at:new Date(Date.now()+10000).toISOString()}});assert.equal(modified.revision,2);
    const cancelled=await ctx.longTasks.create(record.agent,{title:'Cancelled',prompt:'must not execute',after_seconds:3600});await ctx.longTasks.cancel(record.agent,{id:cancelled.id,revision:1});
    // Historical fixed-root task (target kind session), created the pre-C1 way, beside per-run tasks.
    const periodic=await ctx.longTasks.create(record.agent,{title:'Periodic',prompt:'Synthetic recurring work.',every_seconds:60},undefined,undefined,{sessionMode:'task-root'});
    const perRunTarget={kind:'new',create:{agentPreset:'long-task',cwd:config.cwd}};
    for(const task of [once,error,cancelled])assert.equal(task.delivery,'new','new tasks default to one Session per run');
    assert.equal(once.sessionId,undefined);assert.deepEqual((await ctx.schedule.view({id:once.scheduleId})).target,perRunTarget);
    // daily/weekly/cron through Long Tasks: native time_zone mapping, create, update, restart and one delivery.
    const due=Math.ceil((Date.now()+40000)/60000)*60000,at=new Date(due),clock=at.toISOString().slice(11,19),isoDay=(at.getUTCDay()+6)%7+1;
    const daily=await ctx.longTasks.create(record.agent,{title:'Daily',prompt:'Synthetic daily work.',daily:{time:'03:00:00',timeZone:'UTC'}});
    const weekly=await ctx.longTasks.create(record.agent,{title:'Weekly',prompt:'Synthetic weekly work.',weekly:{time:clock,timeZone:'UTC',weekdays:[isoDay]}});
    const cron=await ctx.longTasks.create(record.agent,{title:'Cron',prompt:'Synthetic cron work.',cron:{expression:'0 3 * * *',timeZone:'UTC'}});
    for(const [task,kind] of [[daily,'daily'],[weekly,'weekly'],[cron,'cron']]){const row=await ctx.schedule.view({id:task.scheduleId});assert.equal(row.kind,kind);assert.equal(row.timeZone,'UTC');assert.deepEqual(row.target,perRunTarget);}
    assert.equal((await ctx.longTasks.update(record.agent,{id:daily.id,revision:1,change:{kind:'daily',daily:{time:clock,timeZone:'UTC'}}})).revision,2);
    assert.equal((await ctx.longTasks.update(record.agent,{id:cron.id,revision:1,change:{kind:'cron',cron:{expression:`${at.getUTCMinutes()} ${at.getUTCHours()} * * *`,timeZone:'UTC'}}})).revision,2);
    await assert.rejects(ctx.longTasks.update(record.agent,{id:weekly.id,revision:1,change:{kind:'daily',weekly:{time:clock,timeZone:'UTC',weekdays:[isoDay]}}}),/kind must match/);
    for(const task of [daily,weekly,cron])assert.equal(Date.parse((await ctx.schedule.view({id:task.scheduleId})).scheduledAt),due,'Next occurrence at the updated clock time');
    const zonedTasks={daily:{id:daily.id,schedule:daily.scheduleId,period:86400000},weekly:{id:weekly.id,schedule:weekly.scheduleId,period:604800000},cron:{id:cron.id,schedule:cron.scheduleId,period:86400000}};
    const taskAgent=ctx.agents.get(periodic.sessionId);assert(taskAgent);assert(!taskAgent.session.header.parentSession);assert.equal(ctx.agentPresets.composedPreset(taskAgent.ctx),'long-task');
    assert.throws(()=>ctx.characterIdentity.forSession(taskAgent.id));assert.throws(()=>ctx.memoryIdentity.forSession(taskAgent.id));
    await assert.rejects(async()=>ctx.longTasks.create(taskAgent,{title:'forged',prompt:'x',after_seconds:1}));
    const ownerTools=visibleTools(ctx,record.agent);assert(['create','run_now','supplement','result','cancel'].every(n=>ownerTools.has('long_task_'+n)));assert(ownerTools.has('schedule_create'));
    // DSH 0.2.2 Schedule tools are Host-wide; the Owner root must not reach a task root's Schedule through them.
    const catalog=await ctx.schedule.catalog(),onceRow=catalog.find(r=>r.id===once.scheduleId);assert.deepEqual(onceRow.target,perRunTarget);assert(onceRow.involvedSessionIds.includes(record.sessionId),'Owner Session is the recorded actor');
    for(const [name,args] of [['schedule_edit',{id:once.scheduleId,action:'delete'}],['schedule_edit',{id:periodic.scheduleId,action:'update',target:'this_session'}],['schedule_view',{id:once.scheduleId}]]){
     const result=await callTool(ctx,record.agent,name,args,{signal:AbortSignal.timeout(5000)});assert(denied(result),name+' on a task root Schedule must be denied');}
    assert.deepEqual((await ctx.schedule.view({id:periodic.scheduleId})).target,{kind:'session',sessionId:periodic.sessionId});assert((await ctx.schedule.view({id:once.scheduleId})).target);
    report.checks.push('Owner root cannot view, delete or retarget per-run or fixed-root task Schedules through native tools');
    assert.deepEqual(toolNames(ctx,taskAgent).sort(),['task_fixture_read','task_fixture_slow']);
    assert((await ctx.skills.list({scope:record.agent,cwd:config.cwd})).some(s=>s.name==='long-tasks'));
    await ctx.sessions.flush(record.agent.session);
    // Deliberate pre-upgrade missing binding in this synthetic DB only. The
    // persisted native fork header is the only evidence for its ownership.
    const db=new DatabaseSync(config.cwd+'/coordination.sqlite');db.prepare('DELETE FROM qq_bindings WHERE session=?').run(reminderSession);db.close();
    const audit=await ctx.characterIdentity.auditSchedules();assert.equal(audit.rows.find(r=>r.id===oldReminder.id).binding,'verified_missing');
    // D, part 2: native Schedule reserves the per-run Session id (pendingDelivery)
    // and creates the Session, then activation is parked: nothing delivered.
    // This holds the Schedule FIFO, so it is the last Schedule work of phase 0.
    const reservedHold=control.holdResolve(),reserved=await ctx.longTasks.create(record.agent,{title:'Restart reserved',prompt:'Synthetic restart work.',after_seconds:1});
    const reservedSession=await Promise.race([reservedHold,sleep(30000).then(()=>null)]);assert(reservedSession,'native Schedule reserved and created the run Session');
    assert.equal(ctx.agentPresets.composedPreset(ctx.agents.get(reservedSession).ctx),'long-task');
    const restartState={claimed:claimed.id,claimedSession:held.agent.id,claimedMessage:heldMessage.id,reserved:reserved.id,reservedSchedule:reserved.scheduleId,reservedSession};
    report.checks.push('Restart gate staged: one per-run receipt claimed and flushed but never admitted; one per-run Session reserved and created but never delivered');
    fs.writeFileSync(checkpoint,JSON.stringify({restartState,session:record.sessionId,reminderSession,unknownReminder:unknownReminder.id,unknownSession:unknownReminder.target.sessionId,unknownAt:unknownReminder.scheduledAt,lastUserAt:manager.modelResolver.prefs.getLifecycle(record.sessionKey).lastUserAt,fact:fact.id,oldReminder:oldReminder.id,historyReminder:historyReminder.id,moveReminder:moveReminder.id,raceReminder:raceReminder.id,onceSchedule:once.scheduleId,periodicSchedule:periodic.scheduleId,zonedTasks,zonedDue:due,once:once.id,error:error.id,periodic:periodic.id,cancelled:cancelled.id}));
    report.checks.push('Actual native Schedule create/update/cancel; per-run new-Session targets and a historical fixed root, tool allowlist, Memory/Owner ACL and Skill');
    report.phase='console';{// An ordinary Web Session with two model calls that nothing resumes after the restart.
     const web=await ctx.agents.create({sessionId:crypto.randomUUID(),agentOptions:{provider:'task-fixture',model:'fixture'},meta:{cwd:config.cwd,agentPreset:'cordis'},setup:async c=>{await ctx.agentPresets.mount(c,'cordis');}});
     for(const text of ['web one','web two']){web.agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}));await web.agent.whenIdle();}await web.dispose();
     // The binding of reminderSession was removed above: without that record it is nobody's.
     const seen=await verifyConsole(ctx,{unproven:[reminderSession,web.agent.id]});report.checks.push(...seen.lines);fs.writeFileSync(config.cwd+'/console-rows.json',JSON.stringify(seen.rows));}
   }else{
    const liveUnknown=await ctx.agents.create({sessionId:crypto.randomUUID(),agentOptions:{provider:'task-fixture',model:'fixture'},meta:{cwd:config.cwd,agentPreset:'qq-character'},setup:async c=>{await ctx.agentPresets.mount(c,'qq-character');}});
    const liveUnknownReminder=await ctx.schedule.create({title:'Unproven live fixture',prompt:'Must not consume a live unproven target.',timing:{kind:'after',after_seconds:1},target:{kind:'session',sessionId:liveUnknown.agent.id}});
    assert.notEqual(record.sessionId,state.session);assert(!JSON.stringify(record.agent.session.snapshotEvents()).includes('OLD_QQ_HISTORY_FIXTURE'));assert(!record.agent.session.header.parentSession);
    assert(ctx.dshMemory.recall(ctx.characterIdentity.forSession(record.sessionId),'SAFE_MEMORY_CONTINUES').some(m=>m.id===state.fact));report.checks.push('Real Host restart creates blank QQ Session; Identity, Memory, Preset and model retained');
    const first=record.sessionId,key=record.sessionKey,prefs=manager.modelResolver.prefs;
    const expire=()=>prefs.commitLifecycle(key,{...prefs.getLifecycle(key),lastUserAt:Date.now()-43200001,lastMessageId:'old',due:null});
    record.agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'owner-busy-fixture'}]}));const waitDeadline=Date.now()+5000;while(!control.waiting&&Date.now()<waitDeadline)await sleep(20);assert(control.waiting);
    expire();assert.equal((await get('busy-input')).sessionId,first);record.lastActivity=0;manager.evictor.check();assert(manager.sessions.has(key));control.release();await record.agent.whenIdle();
    report.phase='idle-session-rotation';record=await get('after-busy');assert.notEqual(record.sessionId,first);
    expire();const concurrent=await Promise.all(Array.from({length:5},(_,i)=>get('parallel-'+i)));assert.equal(new Set(concurrent.map(r=>r.sessionId)).size,1);assert.notEqual(concurrent[0].sessionId,record.sessionId);record=concurrent[0];report.checks.push('12h user inactivity, busy/eviction protection, no fork and concurrent rotation');
    // C1: a per-run periodic task. The native run-now delivery is the first
    // occurrence; the timed one follows after the 60 s new-Session floor. Each
    // creates its own Session through the Host Session controller.
    const twice=await ctx.longTasks.create(record.agent,{title:'Per-run periodic',prompt:'Synthetic per-run recurring work.',every_seconds:60});
    assert.equal(twice.delivery,'new');const now=await ctx.schedule.run({id:twice.scheduleId});assert.equal(now.code,undefined,'native run-now admits the first occurrence: '+now.code);assert.equal(now.lastDelivery?.targetSessionId?.length>0,true);
    const zoned=Object.entries(state.zonedTasks);let expected=11;
    for(const [kind,z] of zoned){const row=await ctx.schedule.view({id:z.schedule});assert.equal(row.kind,kind,'Restarted Host keeps the '+kind+' rule');assert.equal(row.timeZone,'UTC');assert(row.status==='active');}
    const deadline=Math.max(Date.now()+72000,state.zonedDue+30000);let tasks;
    const settledRuns=id=>(tasks.find(t=>t.id===id)?.runs??[]).filter(r=>r.status!=='running'&&r.notification==='sent');
    while(Date.now()<deadline){tasks=await ctx.longTasks.list(record.agent);if([state.once,state.error,state.periodic,...zoned.map(([,z])=>z.id)].every(id=>settledRuns(id).length>0)&&settledRuns(twice.id).length>=2&&settledRuns(state.restartState.claimed).length>0&&settledRuns(state.restartState.reserved).length>0&&deliveries.some(d=>d.text.includes('Legacy reminder')))break;await sleep(150);}
    for(const id of [state.once,state.error,state.periodic])assert.equal(tasks.find(t=>t.id===id)?.runs.length,1,'Exactly one executed occurrence per task');
    assert.equal(tasks.find(t=>t.id===state.once).runs[0].status,'completed');assert.equal(tasks.find(t=>t.id===state.periodic).runs[0].status,'completed');assert.equal(tasks.find(t=>t.id===state.error).runs[0].status,'needs_review');assert(globalThis[Symbol.for('fixture.tasks.read.calls')]>0);
    for(const [kind,z] of zoned){const run=tasks.find(t=>t.id===z.id)?.runs;assert.equal(run?.length,1,'Exactly one '+kind+' occurrence');assert.equal(run[0].status,'completed');
     assert.equal(Date.parse((await ctx.schedule.view({id:z.schedule})).scheduledAt),state.zonedDue+z.period,kind+' advances to its next period');}
    report.checks.push('Long Tasks daily/weekly/cron: native time_zone rules created, updated, kept across restart, delivered once, advanced one period');
    {// Per-run Sessions in the real Host: created by native Schedule through the Session controller.
     const runs=tasks.find(t=>t.id===twice.id).runs;assert.equal(runs.length,2,'exactly two occurrences of the per-run periodic task');
     assert(runs.every(r=>r.status==='completed'),'both runs settled independently: '+runs.map(r=>r.status));assert.notEqual(runs[0].id,runs[1].id);
     const sessions=runs.map(r=>r.sessionId);assert.equal(new Set(sessions).size,2,'each occurrence ran in its own Session');
     const qq=new Set([record.sessionId,state.session,state.reminderSession]);
     for(const id of [...sessions,tasks.find(t=>t.id===state.once).runs[0].sessionId,tasks.find(t=>t.id===state.error).runs[0].sessionId]){
      const a=ctx.agents.get(id);assert(a,'per-run Session is a live Host Agent');assert(!qq.has(id),'never a QQ Session');
      assert.equal(ctx.agentPresets.composedPreset(a.ctx),'long-task');assert(!a.session.header.parentSession);assert.equal(a.session.header.cwd,config.cwd);
      assert.throws(()=>ctx.characterIdentity.forSession(id));assert.throws(()=>ctx.memoryIdentity.forSession(id));
      assert.deepEqual(toolNames(ctx,a).sort(),['task_fixture_read','task_fixture_slow'],'only the task allowlist');
      const log=JSON.stringify(a.session.snapshotEvents());assert(!log.includes('OLD_QQ_HISTORY_FIXTURE'),'no QQ chat history');
      assert.equal(a.session.snapshotEvents().filter(e=>e.type==='user/message'&&(e.data?.message??e.data)?.source?.kind==='schedule').length,1,'one occurrence per Session, no earlier run history');}
     const row=await ctx.schedule.view({id:twice.scheduleId});assert.equal(row.target.kind,'new');assert(sessions.includes(row.lastDelivery.targetSessionId),'native lastDelivery names the run Session');
     assert.equal(deliveries.filter(d=>d.text.startsWith('[长期任务] Per-run periodic')).length,2,'one result notification per run');
     const [first]=runs,{title,report:words,records}=await ctx.longTasks.reviewable(record.agent,first.id);assert.equal(title,'Per-run periodic');assert(words.length>0);assert(Array.isArray(records)&&!records.includes(words),'what the run says is kept apart from what the Host recorded');
     await ctx.longTasks.setVerification(record.agent,first.id,{outcome:'passed',by:'character',evidence:words.slice(0,20),at:new Date().toISOString()});
     assert.equal((await ctx.longTasks.result(record.agent,{id:twice.id,run_id:first.id})).goalVerification,'passed','a checked run says so');
     await ctx.longTasks.cancel(record.agent,{id:twice.id,revision:1});
     report.checks.push('C1 per-run Sessions: native target new creates a fresh long-task Session per occurrence (run-now + timed), two Runs settle and notify independently; no QQ history, Memory identity or extra tools');}
    assert.equal(tasks.find(t=>t.id===state.cancelled).runs.length,0);{// D after a real Host restart.
     const rs=state.restartState,claimedRuns=tasks.find(t=>t.id===rs.claimed).runs,reservedRuns=tasks.find(t=>t.id===rs.reserved).runs;
     assert.equal(claimedRuns.length,1,'the claimed receipt is settled exactly once');const [c]=claimedRuns;
     assert.deepEqual([c.status,c.executed,c.reason,c.sessionId,c.messageId],['interrupted',false,'restart_unclaimed',rs.claimedSession,rs.claimedMessage]);
     const claimedLog=(await (async()=>{const h=await ctx.get('sessionPersistence').open(rs.claimedSession,'read');try{return (await h.read()).events;}finally{await h.close();}})());
     assert(!claimedLog.some(e=>['step/start','assistant/message','tool/call'].includes(e.type)),'the claimed occurrence never executed a step');
     const claimedNotes=deliveries.filter(d=>d.text.startsWith('[长期任务] Restart claimed'));assert.equal(claimedNotes.length,1);assert.match(claimedNotes[0].text,/未执行：Host 重启前已投递但尚未开始执行，未自动补跑/u);
     assert.equal(reservedRuns.length,1,'the reserved occurrence executes exactly once after the restart');const [r]=reservedRuns;
     assert.equal(r.status,'completed');assert.equal(r.sessionId,rs.reservedSession,'native Schedule reused the reserved Session id (pendingDelivery)');
     const reservedNotes=deliveries.filter(d=>d.text.startsWith('[长期任务] Restart reserved'));assert.equal(reservedNotes.length,1);assert.match(reservedNotes[0].text,/本轮执行结束/u);
     const row=await ctx.schedule.view({id:rs.reservedSchedule});assert.equal(row.lastDelivery.targetSessionId,rs.reservedSession);
     report.checks.push('Real Host restart: a per-run receipt claimed but not admitted before the stop is settled once as interrupted and unexecuted (no step ran) with one notification; a reserved but undelivered per-run Session is delivered after the restart under the same Session id and executes exactly once');}
    assert.equal(deliveries.length,expected,'Ten results plus one legacy reminder');assert(deliveries.every(d=>d.target.targetId==='fixture-owner'));
    assert(!deliveries.some(d=>d.text.includes('尚未观察到本轮结束事件')),'Short tasks send no activity report');
    const old=ctx.agents.get(state.reminderSession);assert(old,'Official Schedule cold-resumed its original Session');assert(count(resumes.accepted,state.reminderSession)>=1,'Accepted resumes are observed (control for the unproven-target check)');assert.equal(ctx.characterIdentity.route(ctx.characterIdentity.forSession(record.sessionId)).session,record.sessionId);
    assert.throws(()=>ctx.characterIdentity.forSession(old.id));assert.throws(()=>ctx.memoryIdentity.forSession(old.id));await assert.rejects(()=>ctx.longTasks.create(old,{title:'bypass',prompt:'no',after_seconds:1}));
    const audit=await ctx.characterIdentity.auditSchedules();assert.equal(audit.rows.find(r=>r.id===state.oldReminder).binding,'bound');
    assert.equal(audit.rows.find(r=>r.id===state.unknownReminder).binding,'unproven');const unknown=(await ctx.schedule.catalog()).find(r=>r.id===state.unknownReminder);assert.equal(unknown.status,'active');assert.equal(unknown.lastDelivery,undefined);assert.equal(unknown.scheduledAt,state.unknownAt);assert.equal(unknown.target.sessionId,state.unknownSession);assert.equal(count(resumes.accepted,state.unknownSession),0,'No cold resume of the unproven target is ever accepted');
    const unknownLive=(await ctx.schedule.catalog()).find(r=>r.id===liveUnknownReminder.id);assert.equal(unknownLive.status,'active');assert.equal(unknownLive.lastDelivery,undefined);
    // DSH 0.2.2 injects a "[SCHEDULE CHANGE] change: created" notice into involved live Sessions; it carries no
    // authority. The reminder itself must never reach the unproven inbox, and the root must not run.
    const pendingTexts=[...liveUnknown.agent.inbox.nextTurn,...liveUnknown.agent.inbox.nextStep].map(m=>m.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n')??'');
    assert(pendingTexts.every(t=>t.startsWith('[SCHEDULE CHANGE]\n')),'Only native change notices may be pending: '+JSON.stringify(pendingTexts.map(t=>t.split('\n')[0])));
    assert(!pendingTexts.some(t=>t.includes('Must not consume a live unproven target')),'Unproven reminder must not be in the inbox');
    assert.equal(liveUnknown.agent.status,'idle');await liveUnknown.dispose();
    report.phase='historical-reminder-management';
    // After restart and two rotations the current Owner root manages reminders of an earlier Owner Session
    // (binding recovered from the persisted fork header), never task-root, unproven or retargeted tasks.
    assert.notEqual(record.sessionId,state.reminderSession);assert(ctx.characterIdentity.isCurrentAgent(record.agent));
    const tool=(name,args)=>callTool(ctx,record.agent,name,args,{signal:AbortSignal.timeout(5000)}),value=r=>JSON.parse(r.content.find(b=>b.type==='text').text),why=r=>JSON.stringify(r.content);
    let r=await tool('schedule_view',{id:state.historyReminder});assert(!denied(r),'Owner views an earlier Owner reminder: '+why(r));assert.deepEqual(value(r).target,{kind:'session',sessionId:state.reminderSession});
    r=await tool('schedule_edit',{id:state.historyReminder,action:'update',title:'Historical owner reminder renamed'});assert(!denied(r),why(r));const renamed=value(r);assert.equal(renamed.title,'Historical owner reminder renamed');assert.equal(typeof renamed.updatedAt,'string');assert.deepEqual(renamed.target,{kind:'session',sessionId:state.reminderSession},'Update keeps the destination');
    r=await tool('schedule_edit',{id:state.historyReminder,action:'update',prompt:'stale write',expectedUpdatedAt:'2000-01-01T00:00:00.000Z'});assert(denied(r),'Stale caller revision is refused');
    assert.equal((await ctx.schedule.view({id:state.historyReminder})).prompt,'Historical owner reminder prompt.');
    r=await tool('schedule_edit',{id:state.moveReminder,action:'update',target:'this_session'});assert(!denied(r),why(r));assert.deepEqual(value(r).target,{kind:'session',sessionId:record.sessionId},'Historical reminder moves to the current Owner Session');
    for(const target of ['new_once','new']){r=await tool('schedule_edit',{id:state.historyReminder,action:'update',target});assert(denied(r),'retarget '+target);}
    // Concurrent retarget between verification and the native body: the pinned CAS (or the fresh view) refuses the Owner write.
    r=await tool('schedule_edit',{id:state.raceReminder,action:'update',title:'Historical race fixture v2'});assert(!denied(r),why(r));const verifiedRevision=value(r).updatedAt;
    let armed=true,race;const off=record.agent.ctx.on('tools/execute',async(exec,next)=>{
     if(armed&&exec.name==='schedule_edit'&&exec.arguments?.id===state.raceReminder){armed=false;race={pinned:exec.arguments.expectedUpdatedAt};await ctx.schedule.edit({id:state.raceReminder,action:'update',patch:{target:{kind:'session',sessionId:state.unknownSession}}},record.sessionId);}
     return next();});
    try{r=await tool('schedule_edit',{id:state.raceReminder,action:'update',prompt:'owner write after retarget'});}finally{off?.();}
    assert(race,'Race hook ran');const raced=await ctx.schedule.view({id:state.raceReminder});
    assert.deepEqual(raced.target,{kind:'session',sessionId:state.unknownSession});assert.equal(raced.prompt,'Historical race fixture prompt.','Owner write must not land on a retargeted task');
    if(race.pinned!==undefined){assert.equal(race.pinned,verifiedRevision,'CAS pinned to the verified revision');assert(!denied(r));assert.equal(value(r).code,'schedule_conflict');report.checks.push('Concurrent retarget after verification: native CAS pinned to the verified revision returned schedule_conflict');}
    else{assert(denied(r));report.checks.push('Concurrent retarget before verification: fresh execution-time view refused the Owner write');}
    for(const [name,args] of [['schedule_view',{id:state.raceReminder}],['schedule_edit',{id:state.raceReminder,action:'delete'}],['schedule_view',{id:state.unknownReminder}],['schedule_edit',{id:state.unknownReminder,action:'delete'}],['schedule_edit',{id:state.unknownReminder,action:'update',target:'this_session'}],['schedule_view',{id:state.periodicSchedule}],['schedule_edit',{id:state.periodicSchedule,action:'update',prompt:'hijack'}],['schedule_edit',{id:state.onceSchedule,action:'delete'}]])
     assert(denied(await tool(name,args)),name+' '+args.id+' must be denied');
    const unknownAfter=await ctx.schedule.view({id:state.unknownReminder});assert.equal(unknownAfter.status,'active');assert.equal(unknownAfter.target.sessionId,state.unknownSession);
    assert.equal(await ctx.schedule.edit({id:state.raceReminder,action:'delete'},record.sessionId).then(x=>x.deleted),true);
    for(const id of [state.historyReminder,state.moveReminder]){r=await tool('schedule_edit',{id,action:'delete'});assert(!denied(r),why(r));assert.equal(value(r).deleted,true);assert.equal((await ctx.schedule.view({id})).code,'schedule_not_found');}
    report.checks.push('After restart and rotation the Owner views, updates, moves and deletes earlier Owner reminders; task-root, unproven, retargeted and stale-revision writes are refused');
    const once=tasks.find(t=>t.id===state.once),agent=ctx.agents.get(once.runs[0].sessionId),before=once.runs.length,delivery=agent.session.snapshotEvents().find(e=>e.type==='user/message'&&(e.data?.message??e.data)?.source?.kind==='schedule'),duplicate=delivery?.data?.message??delivery?.data;
    assert(duplicate);agent.followup(duplicate);await agent.whenIdle();await sleep(100);assert.equal((await ctx.longTasks.list(record.agent)).find(t=>t.id===state.once).runs.length,before);assert.equal(deliveries.length,expected);
    await ctx.longTasks.cancel(record.agent,{id:state.periodic,revision:tasks.find(t=>t.id===state.periodic).revision});
    // C2 Lite: a task whose one tool call outlasts the first-report window gets
    // one activity report from native step/tool events through the same Outbox,
    // then its unchanged terminal notification. Runs after the periodic task is
    // cancelled so its 20 s cannot admit another periodic occurrence.
    // It is started by run_now an hour early and gets a supplement while its tool runs.
    const slow=await ctx.longTasks.create(record.agent,{title:'Activity',prompt:'slow-tool-fixture',after_seconds:3600}),slowEnd=Date.now()+60000;let slowRun;
    const early=await ctx.longTasks.runNow(record.agent,{id:slow.id,revision:1});assert.equal(early.nextScheduledAt,(await ctx.schedule.view({id:slow.scheduleId})).scheduledAt,'the later occurrence stays');assert(Date.parse(early.nextScheduledAt)>Date.now()+3500000);
    const slowNow=async()=>(await ctx.longTasks.list(record.agent)).find(t=>t.id===slow.id)?.runs[0];
    while(Date.now()<slowEnd&&(await slowNow())?.activity?.calls!==1)await sleep(100);
    assert.equal((await ctx.longTasks.supplement(record.agent,{id:slow.id,revision:1,text:'Synthetic supplement.'})).runId,early.runId);
    await assert.rejects(ctx.longTasks.runNow(record.agent,{id:slow.id,revision:1}),/already running/);
    while(Date.now()<slowEnd){slowRun=(await ctx.longTasks.list(record.agent)).find(t=>t.id===slow.id)?.runs[0];if(slowRun&&slowRun.status!=='running'&&slowRun.notification==='sent')break;await sleep(150);}
    assert.equal(slowRun?.status,'completed');assert.equal(slowRun.id,early.runId);assert.deepEqual(slowRun.supplements.map(s=>s.state),['read']);
    assert.equal(ctx.agents.get(slowRun.sessionId).session.snapshotEvents().filter(e=>e.type==='user/message'&&JSON.stringify(e.data).includes('[任务补充]')).length,1,'the supplement entered the run once');
    const got=await ctx.longTasks.result(record.agent,{id:slow.id});assert.equal(got.runId,early.runId);assert.equal(got.text,'Synthetic task result; goal not independently verified.');assert.equal(got.nextOffset,null);
    await assert.rejects(ctx.longTasks.runNow(record.agent,{id:slow.id,revision:1}),/60 seconds apart/);assert.deepEqual((await ctx.longTasks.cancel(record.agent,{id:slow.id,revision:1})).stopping,[]);
    const slowTexts=deliveries.filter(d=>d.text.startsWith('[长期任务] Activity')).map(d=>d.text);
    assert.equal(slowTexts.length,2,'one activity report, then the terminal notification');assert.match(slowTexts[1],/本轮执行结束/u);
    assert.match(slowTexts[0],/尚未观察到本轮结束事件[\s\S]*处于第 1 个执行步骤；发起 1 次工具调用（工具 task_fixture_slow）[\s\S]*正在等待工具 task_fixture_slow 返回/u);
    assert.equal(slowRun.report.count,1);assert(slowRun.report.eventId.startsWith('long-task:'+slowRun.id+':activity:'));assert.equal(slowRun.activity.calls,1);assert.equal(slowRun.activity.results,1);assert.deepEqual(slowRun.activity.open,[]);
    {const db=new DatabaseSync(config.cwd+'/coordination.sqlite');try{assert.deepEqual({...db.prepare('SELECT kind,status FROM outbox WHERE id=?').get(slowRun.report.eventId)},{kind:'task_activity',status:'sent'});}finally{db.close();}}
    expected+=2;
    {// A on the real Host: a delivered per-run receipt reaches the long-task
     // admission only after the task was updated (revision 2) or cancelled.
     const race=async(title,change,timing)=>{const task=await ctx.longTasks.create(record.agent,{title,prompt:'Synthetic race work.',...timing});
      const parked=control.holdPreStep(task.scheduleId,{release:true});if(timing.every_seconds)void ctx.schedule.run({id:task.scheduleId});
      const held=await Promise.race([parked,sleep(30000).then(()=>null)]);assert(held,title+' delivered');
      const msg=held.messages.find(m=>m.source?.kind==='schedule');for(let i=0;i<100&&(await ctx.schedule.view({id:task.scheduleId})).lastDelivery?.messageId!==msg.id;i++)await sleep(50);assert.equal((await ctx.schedule.view({id:task.scheduleId})).lastDelivery?.targetSessionId,held.agent.id,title+' committed before the change');
      await change(task);held.release();let run;const until=Date.now()+20000;
      while(Date.now()<until){run=(await ctx.longTasks.list(record.agent)).find(t=>t.id===task.id)?.runs[0];if(run?.notification==='sent')break;await sleep(100);}
      assert(run,title+' is in the ledger');assert.equal(run.executed,false);assert.equal(run.sessionId,held.agent.id);
      assert(!held.agent.session.snapshotEvents().some(e=>['step/start','assistant/message','tool/call'].includes(e.type)),title+' never executed a step');
      const notes=deliveries.filter(d=>d.text.startsWith('[长期任务] '+title));assert.equal(notes.length,1,title+' notified once');return {run,text:notes[0].text};};
     let raced;const updated=await race('Race update',async t=>{raced=await ctx.longTasks.update(record.agent,{id:t.id,revision:1,prompt:'Synthetic race work v2.'});},{every_seconds:60});
     await ctx.longTasks.cancel(record.agent,{id:raced.id,revision:raced.revision});
     assert.equal(updated.run.status,'needs_review');assert.equal(updated.run.review,'stale_revision');assert.equal(updated.run.revision,1);assert.match(updated.text,/未执行：投递的是旧版本指令/u);
     const cancelled=await race('Race cancel',t=>ctx.longTasks.cancel(record.agent,{id:t.id,revision:1}),{after_seconds:1});
     assert.equal(cancelled.run.status,'cancelled');assert.match(cancelled.text,/已取消（本次触发尚未开始执行）/u);
     expected+=2;report.checks.push('Real Host race: a delivered per-run receipt admitted only after an update or a cancel is settled once as needs_review(stale_revision) / cancelled, unexecuted, never lost');}
    report.checks.push('Long Task activity: native step/tool events give one report after the first window through the same Outbox, beside the unchanged terminal notification; short tasks send none');
    const llmCalls=globalThis[Symbol.for('fixture.tasks.llm.calls')],oldReads=globalThis[Symbol.for('fixture.tasks.read.calls')];
    old.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'read-tool-fixture'}]}));await old.whenIdle();await sleep(100);
    assert.equal(globalThis[Symbol.for('fixture.tasks.llm.calls')],llmCalls,'Retired root must not call the model');
    const refused=await callTool(ctx,old,'task_fixture_read',{},{id:'retired-tool',signal:AbortSignal.timeout(5000)});assert(denied(refused),'Native tool invoker must deny retired Session');assert.equal(globalThis[Symbol.for('fixture.tasks.read.calls')],oldReads);
    let lateExecuted=false;old.ctx.get('tools').register(defineTool({name:'retired_late_tool',description:'Synthetic late scoped tool',parameters:{},output:{schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]},execute(){lateExecuted=true;return 'not allowed';}}));
    const late=await callTool(ctx,old,'retired_late_tool',{},{id:'retired-late',signal:AbortSignal.timeout(5000)});assert(denied(late));assert.equal(lateExecuted,false);
    assert.equal(deliveries.length,expected);report.checks.push('Retired native root denies model, native tool dispatch, Memory and long-task creation; evidenced pre-upgrade fork reminder still notifies');
    const reads=globalThis[Symbol.for('fixture.tasks.read.calls')];
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:'read-tool-fixture'}]}));await agent.whenIdle();assert.equal(globalThis[Symbol.for('fixture.tasks.read.calls')],reads);
    const tools=ctx.tools;assert(tools.checkGuards({agent,name:'late_scoped_tool'}),'Late scoped tools cannot bypass the allowlist');
    report.checks.push('Per-run and cold fixed-root task Sessions, native periodic execution, result-vs-delivery ledger, tool-error review, stable outbox and replay rejection (a finished run Session admits nothing more)');
    report.checks.push('Old Session Schedule survives main rotation and cold restore without hijacking current QQ route');
    report.checks.push('Actual plugin disposal removes service and keeps retained root execution gates fail-closed');
    const previousService=ctx.get('conversationManager'),previousManager=manager,oldRecord=record,oldId=record.sessionId;
    record.typingKeepAlive=setInterval(()=>{},60000);detach();detach=undefined;
    await control.reloadConversations();assert.notEqual(ctx.get('conversationManager'),previousService);
    assert.throws(()=>previousService.openAdapter('late',{}));assert.equal(previousManager.isCurrentSession(oldRecord),false);assert.equal(oldRecord.typingKeepAlive,undefined);
    manager=new SessionManager(ctx,ctx.agents,previousManager.config,ctx.logger);
    detach=ctx.characterIdentity.attach({manager,config:{appId:'fixture-app',preset:'qq-character',access:{c2cMode:'allowlist',c2cAllow:['fixture-owner'],groupMode:'disabled'}},sender:{sendMarkdown:async()=>{throw Error('no direct Gateway send');}},notifications:notifierFixture(async(target,text)=>{deliveries.push({target,text});})});
    record=await manager.getOrCreate('c2c','fixture-owner','fixture-owner',{scope:'c2c',targetId:'fixture-owner'});assert.equal(record.sessionId,oldId);assert(ctx.characterIdentity.forSession(oldId));assert.equal(deliveries.length,expected);
    report.checks.push('Native Manager unload/remount revokes old leases, releases Typing, restores one authoritative route and rebinds Identity without outbox replay');
    report.phase='console';{const done=id=>[tasks.find(t=>t.id===id).runs[0].sessionId,id];
     report.checks.push(...(await verifyConsole(ctx,{/* bound again by the ownership audit */ownerSessions:[state.reminderSession],taskSessions:[done(state.once),done(state.periodic)],earlier:JSON.parse(fs.readFileSync(config.cwd+'/console-rows.json'))})).lines);}
    const consoleService=ctx.characterConsole;await control.disable();assert(!ctx.get('longTasks'));assert.deepEqual((await consoleService.status()).tasks,{state:'unavailable',reason:'not_loaded'});assert(tools.checkGuards({agent,name:'task_fixture_read'}),'Unloaded service must deny retained task tools');
    agent.followup(duplicate);await agent.whenIdle();assert.equal(globalThis[Symbol.for('fixture.tasks.read.calls')],reads);assert.equal(deliveries.length,expected);
   }
   if(restart){assert.equal(count(resumes.accepted,state.unknownSession),0,'The unproven target stayed refused for the whole restarted phase');report.checks.push(`Unproven reminder target: ${count(resumes.attempted,state.unknownSession)} native cold resumes attempted, 0 accepted, nothing delivered`);}
   report.phase='complete';report.ok=true;
  }catch(error){report.error=error.stack;}finally{control.release();detach?.();await manager?.disposeAll().catch(()=>{});fs.writeFileSync(config.result,JSON.stringify(report,null,2));}
 }
}

// Native Host with the character manager wiring (runtime persona for Owner,
// Contact and Guest; Identity, Memory and Conversation state behind the
// character-current link; role grants in data/account), the actual QQ
// Gateway/middleware, Agent I/O, Conversation Manager, Character Identity and
// Identity & Access; synthetic QQ transport and LLM only.
// Three fresh Host processes run as character A, then B, then A again.
// It is not QQ network delivery, a real model or the watchdog switch.
import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {LlmAdapter} from '@deepseek-ai/dsh-llm';
import {fixtureOwnerCookie} from './fixture-owner-cookie.mjs';
import {NEUTRAL_PERSONA,readCompiled,writeJsonAtomic} from '../packages/character-manager/compiled.mjs';
import {executorHarness,executorTurn} from './executor-scenarios.mjs';
import {approvePublic} from '../packages/character-manager/compile.mjs';
export const inject=['agents','agentPresets','agentIO','conversationManager','llm','tools','sessions','schedule','webServer','characterConsole','characterAttention','characterWork','subagents'];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const noYaml=()=>{throw Error('JSON cards only');};
// Text the Host must pass through verbatim: single braces and replacement patterns are not macros.
const HOT={prefix:'HOT_PREFIX_MARK：热更新后的开头 {single} $& $1',suffix:'HOT_SUFFIX_MARK：热更新后的结尾',reminder:'HOT_REMINDER_MARK：热更新后的末尾提醒'};
const REMINDER_PROMPT='A_SCHEDULED_REMINDER_MARK';
const MEMORY='A_PRIVATE_MEMORY_MARK 只属于 Ayla 的记忆';
const SHARED='SHAREDFACTMARK 我对花生过敏',WITHDRAWN='WITHDRAWN_FACT_MARK 我住在杭州';
export function apply(ctx,config){
 // Every model request: the system prompt, the whole request and how many tools it offered.
 const requests=[],contacts=[],ideas=[],called=new Set();
 class Fixture extends LlmAdapter{
 async resolveModel(provider,model){return {provider,id:model,name:model,inputModalities:['text','image'],context:{contextWindow:1000000}};}
 async *stream(request){
  const handed=await executorTurn(request);
  if(handed){let i=0;for(const {id,name,args} of handed)yield {type:'tool-call-delta',index:i++,id,name,argumentsDelta:JSON.stringify(args)};if(!i)yield {type:'text-delta',index:0,text:'{"worker":"worker-executor","status":"ok"}'};yield {type:'finish',reason:{kind:i?'tool-use':'stop'}};return;}
  // Alpha logs prompt deltas. Fold the source records to inspect the current
  // instructions, and retain the raw request for cross-audience privacy checks.
  const active=new Map(), notices=[];
  for(const message of request.messages.filter(m=>m.role==='system')){
   const {sections,reset}=message.source;
   if(reset)active.clear();
   for(const section of sections??[]){
    if(section.state==='active')active.set(section.name,message.content[section.contentIndex].text);
    else active.delete(section.name);
    for(const index of section.noticeIndex??[])notices.push(message.content[index].text);
   }
  }
  // The proactive decision: a call without Session or tools; it answers in the agreed form.
  if(request.messages.at(-1)?.source?.kind==='attention-contact'){contacts.push({system:typeof request.system==='string'?request.system:JSON.stringify(request.system??request.messages[0]),body:JSON.stringify(request),tools:(request.tools??[]).length});yield {type:'text-delta',index:0,text:'{"action":"send","text":"PROACTIVE_MARK_'+contacts.length+' 面试怎么样？"}'};yield {type:'finish',reason:{kind:'stop'}};return;}
  if(request.messages.at(-1)?.source?.kind==='attention-topic'){ideas.push({body:JSON.stringify(request),tools:(request.tools??[]).length});yield {type:'text-delta',index:0,text:'{"action":"topic","topic":"植物园","note":"新开","query":"植物园 开园"}'};yield {type:'finish',reason:{kind:'stop'}};return;}
  requests.push({system:[...active.values()].join('\n'),notices,body:JSON.stringify(request),tools:(request.tools??[]).length});
  // `CALL {"name":…,"args":…}` in a message makes the model call that tool once, also when a later process reads the message again.
  const call=request.messages.filter(m=>m.role==='user').flatMap(m=>m.content??[]).map(b=>/^CALL (\S+) (\{.*\})$/s.exec(b.text??'')).filter(Boolean).at(-1);
  if(call&&!called.has(call[1])&&!request.messages.some(m=>m.toolCallId===call[1])){called.add(call[1]);const {name,args}=JSON.parse(call[2]);yield {type:'tool-call-delta',index:0,id:call[1],name,argumentsDelta:JSON.stringify(args)};yield {type:'finish',reason:{kind:'tool-use'}};return;}
  yield {type:'text-delta',index:0,text:'reply '+requests.length};yield {type:'finish',reason:{kind:'stop'}};
 }}
 ctx.llm.registerAdapter(['character-manager-fixture'],new Fixture());
 // Cold resumes per Session: every attempt (prepended) and those Identity let through (see lifecycle-host).
 const resumes={attempted:new Map(),accepted:new Map()},count=(map,id)=>map.get(id)??0;
 ctx.on('agent/created',({agent,source})=>{if(source==='resume')resumes.attempted.set(agent.id,count(resumes.attempted,agent.id)+1);},{prepend:true});
 ctx.on('agent/created',({agent,source})=>{if(source==='resume')resumes.accepted.set(agent.id,count(resumes.accepted,agent.id)+1);});
 ctx.effect(()=>{const timer=setTimeout(()=>void run(),1200);return()=>clearTimeout(timer);});
 async function run(){
  const phase=config.phase,report={ok:false,runId:config.runId,host:config.version,phase,qqNetwork:false,realModel:false,checks:[],scenarios:{}},forks=[];
  const scenario=(id,text)=>{report.scenarios[id]='pass';report.checks.push(text);};
  try{
   const qq=pathToFileURL(config.qqFixture+'/dist/').href;
   const {bootstrapGateway}=await import(qq+'gateway/bootstrap.js'),{instances}=await import(qq+'gateway/synthetic-bot.mjs'),{ConfigSchema}=await import(qq+'config.js');
   const {activate}=await import('../packages/character-qq-adapter/lifecycle.mjs');
   const access=await import(pathToFileURL(config.toolkit+'/plugin-sources/dsh-identity-access/index.mjs').href);
   forks.push(await ctx.plugin(access,{stateFile:config.account+'/identity-access.json',ownerFile:config.account+'/identity-owner.json',legacyOwnerPresets:['qq-character']}));
   for(let i=0;i<100&&!ctx.get('identityAccess');i++)await sleep(20);assert(ctx.get('identityAccess'));
   const settings=ConfigSchema({appId:'mock-app',appSecret:'synthetic-not-a-credential',provider:'character-manager-fixture',model:'fixture',preset:'character',cwd:config.cwd,access:{c2cMode:'allowlist',c2cAllow:['mock-owner','mock-friend','mock-stranger','mock-visitor','mock-quiet'],groupMode:'disabled'},identityAccess:{enabled:true},debug:false,media:{enabled:false},vision:{enabled:false},hitl:{enabled:true},notifications:{enabled:true}});
   let runtime;
   forks.push(await ctx.plugin({name:'synthetic-qq-gateway',inject:['agents','agentIO','conversationManager'],async apply(inner){await activate(inner,settings,(g,c,options)=>bootstrapGateway(g,g.agents,c,g.logger,options));runtime=inner.get('qqGateway');}},{}));
   for(let i=0;i<200&&!runtime;i++){await sleep(25);runtime=ctx.get('qqGateway');}assert(runtime,'Gateway must become active');
   const bot=instances.at(-1),manager=runtime.manager,identity=ctx.get('characterIdentity'),memory=ctx.get('dshMemory');
   let n=0;
   const say=async(sender,content,{expect=true,messageId=`m-${phase}-${++n}`,timestamp}={})=>{
    const sent=bot.sent.length,asked=requests.length;
    const pushed=await bot.push({kind:'c2c',senderId:sender,senderIsBot:false,messageId,content,attachments:[],...(timestamp?{timestamp}:{})});assert.deepEqual(pushed.testErrors,[]);
    const r=manager.getSessionRecord('c2c',sender);if(r)await r.agent.whenIdle();
    for(let i=0;i<200&&bot.sent.length===sent&&expect;i++)await sleep(20);if(!expect)await sleep(400);
    return {out:bot.sent.slice(sent),requests:requests.slice(asked)};
   };
   const record=peer=>manager.getSessionRecord('c2c',peer);
   const one=turn=>{assert.equal(turn.requests.length,1,'one model request per turn');return turn.requests[0];};
   const noTools=(peer,request)=>{assert.equal(request.tools,0,peer+' request offers no tools');assert.equal(ctx.tools.getAll(record(peer).agent).length,0,peer+' sees no tools');};
   const health=()=>JSON.parse(fs.readFileSync(config.current+'/runtime-health.json','utf8'));
   const phaseFile=config.cwd+'/character-manager-phase1.json';
   // The Owner's Agent calling one of its own tools, as a model turn would.
   const tool=async(name,args)=>{const {agent}=record('mock-owner');return JSON.parse(await ctx.tools.get('character_'+name,agent).execute(args,{agent,signal:AbortSignal.timeout(5000)}));};

   // The Owner's verdict through the real ingress; the tool runs on what the Host kept of that very message.
   const judge=async(message,outcome)=>{await say('mock-owner',message.content,message);const {agent}=record('mock-owner');return JSON.parse(await ctx.tools.get('work_review',agent).execute({run:message.run,outcome,by:'owner',evidence:message.content},{agent,signal:AbortSignal.timeout(5000)}));};

   // Folder grants: real tool calls in real turns, the native approval and the native sandbox.
   const approvals=[],shares=[];let shareAnswer='rejected';ctx.on('approval/request',(req,next)=>{if(req.toolName==='character_share'){shares.push(req.reason);return Promise.resolve(shareAnswer);}if(req.toolName!=='work_grant')return next();approvals.push(req.reason);return Promise.resolve('allowed-once');},{prepend:true});
   const use=async(name,args)=>{const id=`call-${phase}-${++n}`;await say('mock-owner',`CALL ${id} ${JSON.stringify({name,args})}`);
    const event=record('mock-owner').agent.session.snapshotEvents().find(e=>e.type==='tool/result'&&JSON.stringify(e.data).includes(id));assert(event,name+' answered');return JSON.stringify(event.data);};
   const {granted,other}=config.outside;
   const canWrite=async(label,dir)=>{const wrote=[];
    await use('write',{file_path:`${dir}/${label}-tool.txt`,content:'x'});wrote.push(fs.existsSync(`${dir}/${label}-tool.txt`));
    if(process.platform!=='win32'){await use('bash',{command:`echo x > '${dir}/${label}-shell.txt'`,description:'probe'});wrote.push(fs.existsSync(`${dir}/${label}-shell.txt`));}
    assert.equal(new Set(wrote).size,1,'file tool and terminal agree: '+label+' '+wrote);return wrote[0];};

   const attention=ctx.get('characterAttention'),intent=topic=>attention.list().find(i=>i.topic===topic),after=ms=>new Date(Date.now()+ms).toISOString();
   const executor=executorHarness({ctx,config,use,owner:()=>record('mock-owner').agent});
   if(phase===1){
    const origin=ctx.webServer.getOrigin(),cookie=await fixtureOwnerCookie(ctx);
    const list=headers=>fetch(origin+'/character-manager/api',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({operation:'list'})});
    assert.equal((await list({origin})).status,401);
    const ownerList=await list({origin,cookie});assert.equal(ownerList.status,200);
    assert.deepEqual((await ownerList.json()).characters.map(c=>c.id).sort(),['a','b']);
    assert.equal((await list({origin:'http://foreign.invalid',cookie})).status,403);
    report.checks.push('Alpha.2 Token exchange authorizes Owner list; unauthenticated and foreign Origin requests denied');
    assert.deepEqual({...health(),at:0},{pid:process.pid,characterId:'a',personaSource:'compiled',compiledRevision:2,at:0});
    // Owner of A: the Owner version, rendered with the Owner's name and relationship.
    let request=one(await say('mock-owner','hello'));const ownerSession=record('mock-owner').sessionId;
    assert.equal(record('mock-owner').agentPreset,'character');assert(request.tools>0,'the Owner keeps its tools');
    for(const mark of ['A_CARD_MARK','A_USERNAME','A_OWNER_REL','A_RULES_MARK'])assert(request.system.includes(mark),'Owner system prompt has '+mark);
    assert(request.body.includes('A_REMINDER_MARK'),'the Owner request carries the reminder');assert(!request.system.includes('A_PUBLIC_REL'));

    // 3. Public version: neutral while only pending, then exactly the approved text.
    request=one(await say('mock-friend','hello'));assert.equal(record('mock-friend').agentPreset,'character-guest');
    assert(request.system.includes(NEUTRAL_PERSONA),'pending only: the neutral persona');
    for(const mark of ['A_CARD_MARK','A_USERNAME','A_OWNER_REL','A_PUBLIC_REL','A_REMINDER_MARK'])assert(!request.body.includes(mark),'pending only: no '+mark);
    noTools('mock-friend',request);
    const pending=readCompiled(config.current+'/compiled.json',{characterId:'a'});assert(pending.pendingPublic&&!pending.public);
    approvePublic({dir:config.current,characterId:'a',parseYaml:noYaml,hash:pending.pendingPublic.hash});
    request=one(await say('mock-friend','hello again'));
    for(const mark of ['A_CARD_MARK','A_PUBLIC_REL','A_RULES_MARK','对方'])assert(request.system.includes(mark),'Guest system prompt has '+mark);
    for(const mark of ['A_USERNAME','A_OWNER_REL'])assert(!request.body.includes(mark),'Guest request has no '+mark);
    assert(!request.system.includes(NEUTRAL_PERSONA),'neutral Persona is no longer active');
    assert(request.notices.some(text=>text.includes('先前同一部分的设定停止使用')),'the native update retires the neutral Persona');
    assert(request.body.includes('A_REMINDER_MARK'),'the approved reminder reaches the Guest');noTools('mock-friend',request);
    scenario('public','Public version: Guest gets the neutral persona while A has only a pending public version, then A\'s approved public version without the Owner relationship or userName');

    // 4. Grants before the switch: mock-friend becomes Contact, mock-stranger is blocked.
    let out=(await say('mock-owner','/role list')).out.join('\n');const friend=/principal-[a-f0-9]{64}/.exec(out)?.[0];assert(friend,'the Owner sees the guest Principal');
    assert.match((await say('mock-owner','/role grant contact '+friend)).out.join('\n'),/ contact/);
    request=one(await say('mock-friend','hello as contact'));const contactSession=record('mock-friend').sessionId;assert.equal(record('mock-friend').agentPreset,'character-contact');
    assert(request.system.includes('A_PUBLIC_REL'));assert(!request.body.includes('A_OWNER_REL'));noTools('mock-friend',request);
    request=one(await say('mock-stranger','hello'));assert.equal(record('mock-stranger').agentPreset,'character-guest');noTools('mock-stranger',request);
    out=(await say('mock-owner','/role list')).out.join('\n');const stranger=[...out.matchAll(/principal-[a-f0-9]{64}/g)].map(m=>m[0]).find(p=>p!==friend);assert(stranger);
    await say('mock-owner','/role block '+stranger);assert.deepEqual((await say('mock-stranger','hello',{expect:false})).out,[]);

    // 2 (setup). A Guest who stays a Guest: its first Session has the id Conversation
    // Manager derives from the conversation key (nothing recorded); a new Session,
    // as /new makes it, records a fresh id in A's conversations.json.
    one(await say('mock-visitor','VISITOR_A_HISTORY_MARK 第一次'));assert.equal(record('mock-visitor').agentPreset,'character-guest');
    const visitorDerived=record('mock-visitor').sessionId;
    await manager.remove('c2c','mock-visitor');
    one(await say('mock-visitor','VISITOR_A_HISTORY_MARK 第二次'));const visitorSession=record('mock-visitor').sessionId;
    assert.notEqual(visitorSession,visitorDerived,'the visitor moved to a new Session');assert.equal(record('mock-visitor').agentPreset,'character-guest');
    // A Guest nothing ever records: one message, no Session change, no lifecycle. Its
    // Session id is derived from the key alone in A (A's state file has no namespace).
    const {deriveSessionId}=await import(pathToFileURL(config.toolkit+'/plugin-sources/dsh-conversation-manager/session-id.mjs').href);
    one(await say('mock-quiet','QUIET_A_HISTORY_MARK 你好'));assert.equal(record('mock-quiet').agentPreset,'character-guest');
    const quietDerived=record('mock-quiet').sessionId;assert.equal(quietDerived,deriveSessionId('qqbot:mock-app:c2c:mock-quiet'),'derived without a namespace in A');

    // 1. Hot reload: an edit of compiled.json reaches the next request through the Host's own prompt assembly.
    const compiled=readCompiled(config.current+'/compiled.json',{characterId:'a'});
    writeJsonAtomic(config.current+'/compiled.json',{...compiled,owner:{prefix:HOT.prefix,suffix:HOT.suffix},reminder:HOT.reminder});
    request=one(await say('mock-owner','hello after edit'));
    assert(request.system.includes(HOT.prefix),'the new prefix verbatim in the system prompt');assert(request.system.includes(HOT.suffix),'the new suffix in the system prompt');
    // Earlier turns keep the reminder they were sent with in the Session history; the latest one is the new text.
    assert(request.body.lastIndexOf(HOT.reminder)>request.body.lastIndexOf('A_REMINDER_MARK'),'the new reminder is the current one');
    assert(!request.system.includes('A_OWNER_REL'),'the old Owner text is no longer active');
    assert(request.notices.some(text=>text.includes('先前同一部分的设定停止使用')),'the native update supersedes the old Owner Persona');
    assert.equal(record('mock-owner').sessionId,ownerSession,'the same Session, no restart');
    scenario('hotReload','Hot reload: rewriting compiled.json owner prefix/suffix/reminder changes the next request in the same Session; the text passes the Host prompt assembly verbatim');

    // 2 (setup). A memory and a reminder of A's Owner Session.
    await say('mock-owner','记住 '+MEMORY);
    const trusted=identity.forSession(ownerSession);
    memory.remember(trusted,{kind:'semantic',statement:MEMORY},{sessionId:ownerSession,eventSeq:1,messageId:'character-manager-memory',origin:'direct_user',quote:MEMORY});
    assert(JSON.stringify(memory.recall(identity.forSession(ownerSession),'A_PRIVATE_MEMORY_MARK')).includes('A_PRIVATE_MEMORY_MARK'),'A recalls its own memory');
    // Shared facts: the Owner sees text and end in a native approval, however plain the request was.
    await say('mock-owner','所有角色都记住我喜欢蓝色。还有 '+WITHDRAWN);const kept=await tool('remember',{kind:'semantic',statement:WITHDRAWN}),shareOne=(row,over={})=>use('character_share',{id:row.id,revision:row.revision,category:'basic',until:'forever',...over}),given=()=>memory.sharedFacts(identity.forSession(ownerSession)).map(f=>f.text);
    assert.match(await shareOne(kept),/Owner 拒绝了/);assert.equal(shares.length,1);assert(shares[0].includes(WITHDRAWN)&&shares[0].includes('你刚才说的是')&&shares[0].includes('长期有效'));assert.deepEqual(given(),[],'refused: nothing is shared');
    shareAnswer='allowed-once';assert.match(await shareOne(kept),/shared:/);assert.deepEqual([shares.length,given()],[2,[WITHDRAWN]]);
    await say('mock-owner','所有角色都记住：'+SHARED);const until=new Date(Date.now()+86400000).toISOString();const day=await shareOne(await tool('remember',{kind:'semantic',statement:SHARED}),{until});assert.match(day,/shared:/);assert.match(day,/expiresAt[\\":]+\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d/,'the model reads the end in local time');assert.doesNotMatch(day,/T[\d:.]+Z/);
    assert(record('mock-owner').agent.session.snapshotEvents().some(e=>e.type==='user/message'&&/今天是\d{4}年\d+月\d+日星期/.test(JSON.stringify(e.data))),'the model is told the local dates and weekdays');assert.equal(shares.length,3);assert(shares[2].includes(SHARED)&&shares[2].includes(new Date(until).toLocaleString('zh-CN',{dateStyle:'full',timeStyle:'medium'})));assert.deepEqual(memory.sharedFacts(identity.forSession(ownerSession)).map(f=>f.expiresAt).sort(),[until,null].sort());
    scenario('share','A shares two facts: each only after a native approval that shows its text and end (a refusal shares nothing), one of them for a day');
    assert.equal(await canWrite('before',granted),false,'control: refused before the grant');assert.equal(approvals.length,0);
    assert.match(await use('write',{file_path:granted+'/escalated.txt',content:'x',sandbox_permissions:'danger-full-access',justification:'gate'}),/work_grant/);assert.equal(approvals.length,0,'full access is not even asked for');assert(!fs.existsSync(granted+'/escalated.txt'));
    assert.match(await use('work_grant',{purpose:'门禁',folders:[config.data]}),/cannot be granted/);assert.equal(approvals.length,0,'the installation cannot even be asked for');
    assert.match(await use('work_grant',{purpose:'整理会议',folders:[granted]}),/granted/);assert.equal(approvals.length,1);assert(approvals[0].includes(granted)&&approvals[0].includes('整理会议'));
    assert.equal(await canWrite('after',granted),true,'written after one approval');assert.equal(approvals.length,1,'and not asked again');
    assert.equal(await canWrite('sibling',other),false,'the folder next to it stays closed');assert.equal(await canWrite('link',granted+'/way-out'),false,'so does a link that leads out');
    assert.deepEqual(fs.readdirSync(other),[]);
    scenario('grant','Folder grant: refused, then one native approval opens exactly that folder to the file tool and the terminal; its sibling, a link out and the installation stay closed');
    const refused=await executor.boundary();await executor.unbound();
    scenario('executor',`Executor: works on its inputs and output folder with the native file tools; ${refused} calls on every other way (absolute, .., links, letter case, another task, the character's data) are refused and nothing leaks; two tasks at once stay apart; without a task there is no file; the native subagent tool cannot start it`);
    // Attention intents: noted by a tool call, checked by the program, one message through the Outbox.
    const note=(topic,ms)=>use('character_attention',{action:'add',topic,note:'NOTE_MARK 第二轮',due_at:after(ms)});
    await note('面试',1500);await note('体检',1500);await note('复诊',30000);
    await use('character_attention',{action:'cancel',id:intent('体检').id,revision:1});
    const outbox=bot.sent.length,talked=requests.length;await sleep(1600);attention.act(record('mock-owner').agent,{action:'mode',mode:'silent',until:'none'});await attention.check();
    assert.deepEqual([intent('面试').lastReason,contacts.length,bot.sent.length],['silent',0,outbox],'silent: no model, no message');
    attention.act(record('mock-owner').agent,{action:'mode',mode:'active'});await attention.check();await attention.check();
    assert.deepEqual(['面试','体检','复诊'].map(t=>intent(t).status),['sent','cancelled','pending']);
    assert.deepEqual([contacts.length,requests.length,bot.sent.slice(outbox)],[1,talked,['PROACTIVE_MARK_1 面试怎么样？']],'one decision, one message, no turn of the conversation');
    for(const mark of ['HOT_PREFIX_MARK','HOT_SUFFIX_MARK','HOT_REMINDER_MARK','NOTE_MARK','面试'])assert(contacts[0].body.includes(mark),'the decision knows '+mark);assert.equal(contacts[0].tools,0);
    request=one(await say('mock-owner','还不错'));assert(request.body.includes('PROACTIVE_MARK_1'),'the conversation knows what was sent');
    assert(!one(await say('mock-friend','hello')).body.includes('PROACTIVE_MARK_1'),'a Contact does not');
    scenario('attention','Attention intents: noted through the model\'s tool; silent and cancelled ones send nothing; a due one asks the model once, outside every Session, and becomes exactly one message that the Owner\'s conversation knows about');
    const reminder=await ctx.schedule.create({title:'A reminder',prompt:REMINDER_PROMPT,timing:{kind:'after',after_seconds:60},target:{kind:'session',sessionId:ownerSession}},ownerSession);
    // The Host tells the Owner's Agent that the subagent has ended, which is a turn of its own. The next message waits for it.
    const told=()=>record('mock-owner').agent.session.snapshotEvents().filter(e=>e.type==='user/message'&&JSON.stringify(e.data).includes('"subagent-settled"')).length;
    const sample=await executor.busy('验收样例'),before=told(),replies=bot.sent.length;await sample.end();
    for(let i=0;i<500&&(told()===before||bot.sent.length===replies);i++)await sleep(20);assert.deepEqual([told(),bot.sent.length],[before+1,replies+1],'one turn about the end of the task');await record('mock-owner').agent.whenIdle();
    const run=ctx.get('characterWork').tasks.list().find(t=>t.title==='验收样例'),yes={run:run.id,content:run.title+'：通过',messageId:'verdict-yes',timestamp:new Date().toISOString()};
    const shown='「验收样例」 run '+run.id;assert(one(await say('mock-owner','先聊点别的')).body.includes(shown),'what has ended is before the character');assert(!one(await say('mock-friend','hello again')).body.includes(shown),'and before nobody else');
    const passed=(await judge(yes,'passed')).verification;assert.deepEqual([passed.by,passed.message.messageId,passed.message.sentAt],['owner','verdict-yes',yes.timestamp],'the platform\'s own id and time');
    // In any words: what the character understood, kept in the words that came through the ingress. The plain form cannot be turned.
    await assert.rejects(judge({...yes,content:run.title+'：不通过',messageId:'verdict-turned',timestamp:new Date().toISOString()},'passed'),/相反/);
    const no=await judge({...yes,content:'看完了，日期不对，重做吧',messageId:'verdict-no',timestamp:new Date().toISOString()},'failed');assert.deepEqual([no.verification.outcome,no.verification.evidence],['failed','看完了，日期不对，重做吧']);assert.match(no.tell,/已记为不通过，原来是通过/);
    fs.writeFileSync(phaseFile,JSON.stringify({yes,ownerSession,contactSession,visitorDerived,visitorSession,quietDerived,friend,stranger,reminder:reminder.id,dueAt:Date.now()+60000}));
    report.checks.push('Switch setup: A memory remembered and recalled; A reminder due in 60 s on the Owner Session');
    report.ok=true;return;
   }

   const previous=JSON.parse(fs.readFileSync(phaseFile,'utf8'));
   if(phase===2)assert.deepEqual(attention.list(),[],'B sees none of A\'s intents');
   if(phase===2)assert.equal(ctx.get('characterWork').tasks.list().length,0,'B sees none of A\'s handed-over tasks');
   if(phase===3){
    for(let i=0;i<100&&intent('复诊').status!=='sent';i++){await attention.check();await sleep(100);}
    assert.deepEqual(['面试','复诊'].map(t=>intent(t).status),['sent','sent']);assert.deepEqual(bot.sent.filter(t=>t.includes('PROACTIVE_MARK')).length,1,'only the missed one, once');assert(Date.parse(intent('复诊').checkedAt)>Date.now()-process.uptime()*1000,'looked at only after A came back');
    scenario('attentionReturn','Attention intents of A: nothing happens while B runs, the missed one is sent once after the return, the earlier one is not repeated');
    assert.equal(health().characterId,'a');
    // The reminder that fell due under B: native Schedule delivers it again after the return.
    const late=()=>bot.sent.filter(t=>t.includes(REMINDER_PROMPT));for(let i=0;i<150&&!late().length;i++)await sleep(100);
    assert.equal(late().length,1,'the missed reminder arrives');assert.match(late()[0],/^\[提醒(到期|已错过，原定 .+)\]\n/); // marked from two minutes on; this Host may be back sooner
    await say('mock-owner','hello again');const facts=(await tool('recall',{query:''})).filter(r=>r.shared).map(r=>r.statement);
    assert.deepEqual(facts,[SHARED],'back at A: what B withdrew stays withdrawn');
    // A topic of its own: the Host's web service (stand-in answer), then the same way out as any contact.
    const web=ctx.get('web'),searched=[],asked=requests.length;assert.equal(typeof web?.search,'function','the Host has a web service');web.search=async request=>{searched.push(request);return {sources:[{url:'https://example.org/garden',title:'FOUND_MARK',snippet:'周末开放'}],truncated:false};};
    const plan=topics=>{attention.dispatch({operation:'settings',mode:'active',topics,quietFrom:'00:00',quietTo:'00:00'});attention.intents.save({nextTopicAt:new Date(0).toISOString()});};
    plan('off');await attention.check();assert.equal(ideas.length,0,'turned off: the model is not asked');
    plan('search');for(let i=0;i<50&&intent('植物园')?.status!=='sent';i++){await attention.check();await sleep(100);}
    assert.deepEqual([ideas.length,searched,intent('植物园').status,requests.length],[1,[{query:'植物园 开园',maxResults:5}],'sent',asked],JSON.stringify(intent('植物园')));
    assert(ideas[0].body.includes('HOT_PREFIX_MARK')&&ideas[0].body.includes('hello again'));assert(!ideas[0].body.includes('B_CARD_MARK'));assert.equal(ideas[0].tools,0);assert(contacts.at(-1).body.includes('FOUND_MARK'));assert.equal(bot.sent.filter(t=>t.includes('PROACTIVE_MARK')).length,2);
    scenario('ownTopic','A topic of its own: off asks nothing; on asks the model once, searches the web service once and sends one message through the same checks');
    const quietTurn=await say('mock-quiet','QUIET_RETURN_MARK');
    const request=quietTurn.requests.find(r=>r.body.includes('QUIET_RETURN_MARK'));
    assert(request,'the Guest reaches the model after switching back');
    assert.equal(record('mock-quiet').sessionId,previous.quietDerived,'A resumes its original unrecorded Session');
    assert(request.body.includes('QUIET_A_HISTORY_MARK'),'the restored Session retains A’s history');
    assert(!request.body.includes('QUIET_B_HISTORY_MARK'),'the restored Session has no B history');
    noTools('mock-quiet',request);
    const visitorTurn=await say('mock-visitor','VISITOR_RETURN_MARK');
    const visitorRequest=visitorTurn.requests.find(r=>r.body.includes('VISITOR_RETURN_MARK'));
    assert(visitorRequest,'the Guest with an explicit route reaches the model after switching back');
    assert.equal(record('mock-visitor').sessionId,previous.visitorSession,'A resumes its explicit Session');
    assert(visitorRequest.body.includes('VISITOR_A_HISTORY_MARK'),'the explicit Session retains A’s history');
    assert.equal(await canWrite('return',granted),true,'the grant is in force again after two restarts');assert.equal(approvals.length,0,'without another approval');
    const lessons=async()=>(await tool('recall',{query:'整理门禁文件'})).filter(r=>r.statement.startsWith('草稿先改名再定稿')),checked=ctx.get('characterWork').tasks.list().find(t=>t.verification?.by==='character');
    assert.equal((await lessons()).length,1,'kept through two restarts');assert.match(await use('work_review',{run:checked.id,by:'character',outcome:'failed',evidence:'FINAL'}),/failed/);assert.equal((await lessons()).length,0,'the verdict changed');
    scenario('workExperience','Work experience: a lesson needs a checked run with evidence from its files, survives restarts, stays with A and goes when the verdict changes');
    // A new Host process has forgotten which messages QQ delivered; the record of the run has not.
    await assert.rejects(judge(previous.yes,'passed'),/以前用过/);const kept=ctx.get('characterWork').tasks.get(previous.yes.run);assert.deepEqual([kept.verification.outcome,kept.judged.length],['failed',2]);
    scenario('verdictReplay','Verdict of the Owner through the real ingress: changed once, and the first message delivered again after two restarts and a switch changes nothing');
    await executor.ends(granted,async()=>assert.match(await use('work_release',{}),/released/));
    scenario('executorEnds','Executor: loses its folder the moment the grant is withdrawn, and stops when the character cancels the task');
    assert.equal(await canWrite('released',granted),false,'released at once');
    scenario('grantReturn','Folder grant of A: restored in a new Host process without asking, closed at once by work_release');
    // Switching with running work, asked for in QQ. A supervised Host would really switch: the macOS switch gate covers that.
    assert.match((await say('mock-friend','/switch b')).out.join('\n'),/无权限/);assert.match((await say('mock-owner','/switch')).out.join('\n'),/当前角色：Ayla[\s\S]*b（Bryn）/);
    if(!config.supervised){
     const maintenance=config.data+'/maintenance',file=name=>maintenance+'/character-switch'+name+'.json',owner=async text=>(await say('mock-owner',text)).out.join('\n');fs.mkdirSync(maintenance,{recursive:true});
     assert.match(await owner('/switch b'),/watchdog/);fs.writeFileSync(maintenance+'/features.json',JSON.stringify({watchdog:{enabled:true}}));fs.writeFileSync(maintenance+'/watchdog-state.json',JSON.stringify({checkedAt:new Date().toISOString()}));
     const task=await executor.busy('还在整理');assert.match(await owner('/switch b'),/1 项任务[\s\S]*还在整理（执行者）/);assert.match(await owner('/switch b wait'),/完成后切换到 Bryn/);
     await sleep(6000);assert(fs.existsSync(file('-wait')));assert(!fs.existsSync(file('')),'not while the Executor works');await task.end();
     for(let i=0;i<200&&!fs.existsSync(file(''));i++)await sleep(100);assert.equal(JSON.parse(fs.readFileSync(file(''),'utf8')).target,'b');assert(!fs.existsSync(file('-wait')));fs.rmSync(file(''));
     const more=await executor.busy('再整理');assert.match(await owner('/switch b'),/再整理/);assert.match(await owner('/switch b cancel'),/正在切换到 Bryn/);assert.equal(more.status(),'cancelled');assert(fs.existsSync(file('')));
    }
    assert.equal(late().length,1,'the missed reminder came once');
    scenario('switchWork','Switch with running work: only the Owner may ask; waiting requests the switch after the Executor ended, stopping requests it after the Executor stopped; the reminder that fell due under B came once after the return');
    scenario('return','Guest conversations with derived and explicit routes return to their original Sessions and history');
    report.ok=true;return;
   }

   // Phase 2: a new Host process whose link points at B.
   assert.deepEqual({...health(),at:0,compiledRevision:0},{pid:process.pid,characterId:'b',personaSource:'compiled',compiledRevision:0,at:0});
   // 2. Switch isolation: B's Owner Session, persona and memory.
   let request=one(await say('mock-owner','hello B'));const ownerSession=record('mock-owner').sessionId;
   assert.notEqual(ownerSession,previous.ownerSession,'the Owner enters a new Session');
   assert.equal(ownerSession,config.seededOwnerSession,'the Session prepared for B');
   for(const mark of ['B_CARD_MARK','B_USERNAME'])assert(request.system.includes(mark),'B Owner system prompt has '+mark);
   for(const mark of ['A_CARD_MARK','HOT_PREFIX_MARK','HOT_REMINDER_MARK','A_OWNER_REL','A_USERNAME'])assert(!request.body.includes(mark),'nothing of A: '+mark);
   const recalled=JSON.stringify([memory.recall(identity.forSession(ownerSession),'A_PRIVATE_MEMORY_MARK'),memory.recall(identity.forSession(ownerSession),'')]);
   assert(!recalled.includes('A_PRIVATE_MEMORY_MARK'),'B recalls nothing of A');
   assert.throws(()=>identity.forSession(previous.ownerSession),undefined,'A\'s Owner Session has no identity under B');
   assert(request.body.includes(SHARED)&&request.body.includes(WITHDRAWN)&&request.body.includes('不是你亲历的'),'B is told the shared facts');
   assert(!request.body.includes('A_PRIVATE_MEMORY_MARK')&&!JSON.stringify(await tool('recall',{query:'A_PRIVATE_MEMORY_MARK'})).includes('A_PRIVATE_MEMORY_MARK'),'and nothing A kept to itself');
   const fact=(await tool('recall',{query:WITHDRAWN})).find(r=>r.statement===WITHDRAWN);assert(fact.shared);await tool('unshare',{id:fact.id});
   assert(!memory.context(identity.forSession(ownerSession)).includes('WITHDRAWN_FACT_MARK'));
   assert.equal(await canWrite('b',granted),false,'a folder granted to A is closed to B');
   // A Guest who keeps the Guest role across the switch: B's own new Session (the
   // one prepared for B), none of A's history, although Guest Sessions of A exist.
   request=one(await say('mock-visitor','hello B'));assert.equal(record('mock-visitor').agentPreset,'character-guest');
   assert(![previous.visitorDerived,previous.visitorSession].includes(record('mock-visitor').sessionId),'the Guest does not resume a Session of A');
   assert.equal(record('mock-visitor').sessionId,config.seededVisitorSession,'the Session prepared for B');
   for(const mark of ['VISITOR_A_HISTORY_MARK','A_CARD_MARK','A_PUBLIC_REL','SHAREDFACTMARK'])assert(!request.body.includes(mark),'Guest request has nothing of A: '+mark);
   assert(request.system.includes('B_CARD_MARK'));noTools('mock-visitor',request);
   // The unrecorded Guest: no preparation can know its key, so only B's session
   // namespace keeps it from deriving A's id and resuming A's history.
   const {deriveSessionId}=await import(pathToFileURL(config.toolkit+'/plugin-sources/dsh-conversation-manager/session-id.mjs').href);
   request=one(await say('mock-quiet','QUIET_B_HISTORY_MARK 你好'));assert.equal(record('mock-quiet').agentPreset,'character-guest');
   assert.notEqual(record('mock-quiet').sessionId,previous.quietDerived,'the unrecorded Guest does not resume the Session of A');
   assert.equal(record('mock-quiet').sessionId,deriveSessionId('qqbot:mock-app:c2c:mock-quiet','b'),'derived in the namespace of B');
   assert(!request.body.includes('QUIET_A_HISTORY_MARK'),'the unrecorded Guest sees nothing of A');

   // 4. Grants survive the switch; Contact enters B's own new Session with B's public version.
   request=one(await say('mock-friend','hello B'));assert.equal(record('mock-friend').agentPreset,'character-contact','the Contact grant survives');
   assert.notEqual(record('mock-friend').sessionId,previous.contactSession,'the Contact enters B\'s own Session');
   assert(request.system.includes('B_CARD_MARK'));for(const mark of ['A_CARD_MARK','A_PUBLIC_REL','B_USERNAME'])assert(!request.body.includes(mark),'Contact request has no '+mark);
   noTools('mock-friend',request);
   assert.deepEqual((await say('mock-stranger','hello B',{expect:false})).out,[],'the blocked account stays refused');
   assert.match((await say('mock-owner','/role show '+previous.stranger)).out.join('\n'),/ blocked/);
   assert.match((await say('mock-owner','/role show '+previous.friend)).out.join('\n'),/ contact/);
   scenario('grants','Grants across the switch: the blocked account stays refused and the Contact grant stays, now with B\'s public version in a new Session');
   scenario('tools','Contact and Guest requests offer no tools and their agents see no tool schemas (both characters)');

   // 2. A's reminder falls due under B: Identity refuses the cold resume; no model call, nothing to QQ.
   const asked=requests.length,sent=bot.sent.length;
   while(Date.now()<previous.dueAt+20000)await sleep(500);
   assert(count(resumes.attempted,previous.ownerSession)>=1,'control: the native Schedule did try to deliver the reminder');
   assert.equal(count(resumes.accepted,previous.ownerSession),0,'no cold resume of A\'s Session is accepted under B');
   assert.equal(requests.length,asked,'no model request after the reminder fell due');assert(!requests.some(r=>r.body.includes(REMINDER_PROMPT)),'the reminder never reached a model');
   assert.equal(bot.sent.length,sent,'nothing sent to QQ');assert(!bot.sent.some(t=>t.includes(REMINDER_PROMPT)||t.includes('[提醒到期]')));
   report.reminderResumeAttempts=count(resumes.attempted,previous.ownerSession);
   // Usage recorded under A stays A's after the switch; other accounts are told apart from the Owner.
   const used=await ctx.characterConsole.usage(),of=id=>{const rows=used.rows.filter(r=>r.sessionId===id);assert(rows.length,'usage of Session '+id);return rows;};
   assert.deepEqual([used.pending,used.unreadable],[0,0]);
   assert(of(previous.ownerSession).every(r=>r.characterId==='a'&&r.kind==='chat'),'usage of the Owner Session of A');
   assert(of(ownerSession).every(r=>r.characterId==='b'&&r.kind==='chat'),'usage of the Owner Session of B');
   for(const id of [previous.visitorSession,previous.contactSession,record('mock-visitor').sessionId,record('mock-friend').sessionId])assert(of(id).every(r=>r.kind==='visitor'),'usage of a Guest or Contact');
   assert.equal((await ctx.characterConsole.status()).character.id,'b');
   scenario('usage','Console after the switch: usage of A stays with A, new usage goes to B, Guests and Contacts are separate');
   scenario('switch','Switch isolation: new Owner Session (the one prepared for B), B persona only, B recalls nothing of A, A\'s Session has no identity; a Guest who stays a Guest enters B\'s prepared Session without A\'s history; A\'s due reminder: cold resume refused, no model request, nothing sent');
   report.ok=true;
  }catch(error){report.error=error.stack;}
  finally{for(const fork of forks.reverse())await fork.dispose().catch(()=>{});fs.writeFileSync(config.result,JSON.stringify(report,null,2));}
 }
}

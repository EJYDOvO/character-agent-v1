// Uses an explicit code-only SDK/QQ fixture; never instantiates QQBot or contacts QQ.
// Audits only QQTK's own sources. Delivery driven by Character's Interaction policy is
// audited in Character (tests/joint).
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import path from 'node:path';import {pathToFileURL} from 'node:url';import os from 'node:os';
import {createConversations,createAgentIO,sdk,StreamSession,MessageApi,ApiClient,ApiError,concurrencyGuard,ReplyLimiter,cacheMsgId,createReplyIdCache,ConfigSchema,createQQTextAdapter,classifyQQError,resolveReplyTarget,slice,makeSender,registerAdapter,micro,qq} from './gateway-source.mjs';
test('I08 passive reply candidates belong to one Gateway, not a shared peer namespace',async()=>{
 const module=await import(new URL('../qqbot-src/dist/transport/msgid-cache.js',import.meta.url));
 const {resolveReplyTarget:resolveScoped}=await import(pathToFileURL(path.join(qq,'transport/reply-target.js')));
 // Legacy module exports reproduce the old shared namespace on an unpatched checkout.
 const factory=module.createReplyIdCache??(()=>module),a=factory(),b=factory();
 a.cacheMsgId('c2c','same-peer','account-a-message');
 assert.deepEqual(b.getCachedReplyIds('c2c','same-peer'),[]);
 b.cacheEventId('c2c','same-peer','account-b-event');
 assert.deepEqual(a.getCachedReplyIds('c2c','same-peer'),[{kind:'msg',id:'account-a-message'}]);
 const target={scope:'c2c',targetId:'same-peer'};
 assert.equal(resolveScoped(target,new ReplyLimiter({limit:4}),true,a).msgId,'account-a-message');
 assert.equal(resolveScoped(target,new ReplyLimiter({limit:4}),true,b).eventId,'INTERACTION_CREATE:account-b-event');
 a.clear();assert.deepEqual(a.getCachedReplyIds('c2c','same-peer'),[]);
 assert.equal(b.getCachedReplyIds('c2c','same-peer').length,1);
});

test('missing stream receipt ID is observable without inventing association or retrying (SDK patch, unused by chat output)',async()=>{
 const events=[],stream=new StreamSession({sendC2CStreamMessage:async()=>({})},{openid:'fixture',msgId:'fixture',creds:{}}).observe(e=>events.push(e));
 await stream.update('fixture');await stream.complete();assert.equal(events.filter(e=>e.type==='request').length,2);assert(events.filter(e=>e.type==='receipt').every(e=>e.receiptId===undefined));assert(events.every(e=>!e.streamMsgId));
});

test('SDK observer failure cannot break sending or change retry policy (SDK patch, unused by chat output)',async()=>{
 let calls=0;const stream=new StreamSession({sendC2CStreamMessage:async()=>{calls++;return {id:'fixture'};}},{openid:'fixture',msgId:'fixture',creds:{}}).observe(()=>{throw Error('diagnostic error');});
 await stream.update('fixture');await stream.complete();assert.equal(calls,2);
});
test('Q03 explicit target remains expired rather than resurrecting on the next limit check',()=>{
 const limiter=new ReplyLimiter({ttlMs:10});limiter.record('expired-fixture');limiter.messages.get('expired-fixture').firstSeenAt=Date.now()-20;
 assert.equal(limiter.checkLimit('expired-fixture').allowed,false);assert.equal(limiter.checkLimit('expired-fixture').allowed,false);
});
test('Q04 expired explicit target duplicated in cache must not bypass fallback',()=>{
 const target={scope:'c2c',targetId:'expiry-fixture',msgId:'expired-twice'},limiter=new ReplyLimiter({ttlMs:10});cacheMsgId(target.scope,target.targetId,target.msgId);limiter.record(target.msgId);limiter.messages.get(target.msgId).firstSeenAt=Date.now()-20;
 assert.equal(resolveReplyTarget(target,limiter,true).msgId,undefined);
});
test('Q10 actual SDK request deadline must include reading a stalled response body',async()=>{
 const saved=globalThis.fetch;let release,signal;
 globalThis.fetch=async(_url,init)=>{signal=init.signal;return {ok:true,status:200,headers:new Headers(),text:()=>new Promise((resolve,reject)=>{release=resolve;signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true});})};};
 try{
  const client=new ApiClient({baseUrl:'https://no-network.invalid',defaultTimeoutMs:10});
  const request=client.request('synthetic-token','POST','/fixture',{});
  const observed=request.then(()=> 'resolved',()=> 'aborted');await micro();
  const result=await Promise.race([observed,new Promise(r=>setTimeout(()=>r('hung'),50))]);
  release('{}');await request.catch(()=>{});assert.equal(result,'aborted');assert.equal(signal.aborted,true);
 }finally{globalThis.fetch=saved;}
});
test('Q11 rate-limit recognition accepts the actual SDK ApiError fields',()=>{
 assert.equal(classifyQQError(new ApiError('请求过于频繁',429,'/fixture',50002)).outcome,'not-sent');
 assert.equal(classifyQQError(new ApiError('timeout',0,'/fixture',0)).outcome,'unknown');
});
test('Q12 merge survivor retains per-peer exclusion until its downstream completes',async()=>{
 const guard=concurrencyGuard({strategy:'merge',maxQueue:8});let releaseA,releaseB,active=0,peak=0;
 const context=n=>({message:{content:n,messageId:n,replyTarget:{scope:'c2c',targetId:'merge-fixture'}},state:{},log:{debug(){},warn(){}},stop(){},abort(){},signal:new AbortController().signal});
 const enter=async gate=>{active++;peak=Math.max(peak,active);if(gate)await gate;active--;};
 const a=guard(context('A'),()=>enter(new Promise(r=>releaseA=r)));const b=guard(context('B'),()=>enter(new Promise(r=>releaseB=r)));
 releaseA();await a;await micro();assert(releaseB,'Buffered survivor must have started');
 const c=guard(context('C'),()=>enter());await micro();releaseB();await Promise.all([b,c]);assert.equal(peak,1,'C entered while merged survivor B still executed');
});
// Reuse the existing deterministic middleware fixture, which evaluates the actual
// patched middleware body. The assertions below cover gaps in its original tests.
const support=fs.readFileSync(new URL('../interaction.test.mjs',import.meta.url),'utf8');
const wiringSource=support.slice(support.indexOf('const wiring='),support.indexOf('\n',support.indexOf('const wiring=')));
const fixtureSource=support.slice(support.indexOf('function middleware('),support.indexOf("test('explicit correction"));
const middlewareFixture=vm.runInNewContext(wiringSource+'\n'+fixtureSource+'\n;middleware;',{fs,vm,assert,URL,Math,createAgentIO,createConversations,base:new URL('../qqbot-src/dist/gateway/',import.meta.url)});
test('Q13 generic correction refreshes reply target without Character admission hook',async()=>{
 const f=middlewareFixture();f.record.replyTarget={scope:'c2c',targetId:'owner',msgId:'old'};
 await f.run('更正：保留文件',{message:{kind:'c2c',senderId:'owner',messageId:'new',content:'更正：保留文件'}});assert.equal(f.record.replyTarget.msgId,'new');
});
test('Q14 native stop remains available if a reloading policy service cannot resolve its Agent',async()=>{
 const f=middlewareFixture('throw');
 await assert.doesNotReject(()=>f.run('/stop'));assert(f.events.some(e=>e[0]==='native-stop'));
});
test('QQ lifecycle configuration parses through the installed Host schema and remains opt-in',()=>{
 const legacy=ConfigSchema({});assert.deepEqual(legacy.sessionLifecycle,{enabled:false,freshOnHostRestart:true,inactivityMs:43200000});
 const enabled=ConfigSchema({sessionLifecycle:{enabled:true}});assert.equal(enabled.sessionLifecycle.inactivityMs,43200000);assert.equal(enabled.sessionLifecycle.freshOnHostRestart,true);
 assert.throws(()=>ConfigSchema({sessionLifecycle:{enabled:true,inactivityMs:0}}));
});

// ── Iteration 05 basic media on the real SDK MediaApi (synthetic HTTP client, no network) ──
const {MediaApi}=await import(pathToFileURL(path.join(sdk,'protocol/api/media.js')));
const {verifyLocalFile}=await import(pathToFileURL(path.join(qq,'media/send-file-tool.js')));
const {sendMedia}=vm.runInNewContext(slice('const MEDIA_TYPES','export async function bootstrapGateway').replace(/^export (async )?function/gm,'$1function')+';({sendMedia});',{verifyLocalFile,resolveReplyTarget,MediaFileType:{IMAGE:1,VIDEO:2,VOICE:3,FILE:4},process});
function mediaFixture(t,{fail}={}){
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'qq-audit-media-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const requests=[],creds={appId:'fixture',clientSecret:'dummy'};
 const client={async request(_token,method,route,body){requests.push({method,route,body:structuredClone(body)});const f=fail?.(route,requests.length);if(f)throw f;return route.endsWith('/files')?{file_uuid:'synthetic-uuid',file_info:'synthetic-info',ttl:0}:{id:'synthetic-media-receipt'};}};
 const mediaApi=new MediaApi(client,{getAccessToken:async()=> 'synthetic-token'},{});
 const bot={creds,mediaApi,uploadMedia:o=>mediaApi.uploadMedia(o.target.scope,o.target.targetId,o.fileType,creds,{localPath:o.localPath,srvSendMsg:o.srvSendMsg,fileName:o.fileName}),sendMarkdown:async()=>({id:'text'})};
 const config={textChunkLimit:4500,sendFile:{restrictPaths:true,extraRoots:[dir]},cwd:dir};
 const record={agent:{status:'idle'},sessionKey:'fixture',sessionId:'fixture',scope:'c2c',peerId:'fixture-owner',replyTarget:{scope:'c2c',targetId:'fixture-owner',msgId:'fixture-message'}};
 const manager={getOrCreate:async()=>record,getSessionRecord:()=>record,isCurrentSession:r=>r===record};
 const io=createAgentIO(),limiter=new ReplyLimiter({limit:4});
 const conversation=createConversations(io,{createInput:m=>m,interactionPolicy:()=>undefined})({platform:'qq-official',adapter:'qq-official-gateway',accountId:'fixture',manager,scopes:{direct:'c2c',group:'group'},admits:()=>true});
 conversation.registerAdapter(createQQTextAdapter({send:async()=>({id:'text'}),split:t=>[t],sendMedia:(target,a)=>sendMedia(bot,limiter,config,target,a)}));
 const send=(attachments,id)=>io.sendMessage({...(id?{id}:{}),target:conversation.target(record),origin:{sessionId:'fixture'},message:{attachments}});
 const fileAt=(name,body='synthetic')=>{const p=path.join(dir,name);fs.writeFileSync(p,body);return p;};
 return {requests,send,fileAt,dir};
}
test('Q20 a file attachment is uploaded without sending, then sent as one media message replying to the input',async t=>{
 const f=mediaFixture(t),doc=f.fileAt('report.pdf','PDF');
 assert.equal(await fs.promises.realpath(doc),doc,'SDK fixture uses the native canonical path, including Windows temp aliases');
 const r=await f.send([{kind:'file',name:'report.pdf',resource:{type:'local',path:doc}}],'qq:fixture:1:file:x');
 assert.equal(r.status,'sent');assert.deepEqual({...r.parts[0]},{index:0,status:'sent',attachment:0,receipt:'synthetic-media-receipt',uploaded:'synthetic-uuid'});
 const [upload,message]=f.requests;
 assert.equal(upload.route,'/v2/users/fixture-owner/files');assert.equal(upload.body.srv_send_msg,false);assert.equal(upload.body.file_type,4);assert.equal(upload.body.file_name,'report.pdf');assert.equal(Buffer.from(upload.body.file_data,'base64').toString(),'PDF');
 assert.equal(message.route,'/v2/users/fixture-owner/messages');assert.equal(message.body.msg_type,7);assert.deepEqual(message.body.media,{file_info:'synthetic-info'});assert.equal(message.body.msg_id,'fixture-message');
 const again=await f.send([{kind:'file',name:'report.pdf',resource:{type:'local',path:doc}}],'qq:fixture:1:file:x');
 assert.equal(again.duplicate,true);assert.equal(f.requests.length,2,'the same logical message is not uploaded again');
});
test('Q21 real SDK errors: a refused upload is not-sent, a timed-out media message is unknown and not retried',async t=>{
 const refused=mediaFixture(t,{fail:route=>route.endsWith('/files')?new ApiError('API Error 400 Invalid file',400,route):undefined});
 const r=await refused.send([{kind:'image',resource:{type:'local',path:refused.fileAt('a.png')}}]);
 assert.deepEqual([r.status,r.reason],['not-sent','upload-failed']);assert(refused.requests.every(x=>x.route.endsWith('/files')),'no media message after a failed upload');
 const timeout=mediaFixture(t,{fail:route=>route.endsWith('/messages')?new ApiError('timeout',0,route):undefined});
 const u=await timeout.send([{kind:'image',resource:{type:'local',path:timeout.fileAt('b.png')}}]);
 assert.deepEqual([u.status,u.reason],['unknown','timeout-or-network']);assert.equal(timeout.requests.filter(x=>x.route.endsWith('/messages')).length,1,'the message request is never repeated');
 const outside=mediaFixture(t),elsewhere=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'qq-audit-out-')));t.after(()=>fs.rmSync(elsewhere,{recursive:true,force:true}));
 fs.writeFileSync(path.join(elsewhere,'x.txt'),'secret');
 const o=await outside.send([{kind:'file',resource:{type:'local',path:path.join(elsewhere,'x.txt')}}]);
 assert.deepEqual([o.status,o.reason,o.stage],['not-sent','invalid-resource','before-platform']);assert.equal(outside.requests.length,0,'nothing read or uploaded');
});

// ── Iteration 06 HITL Bridge on the real SDK message code (synthetic HTTP client, no network) ──
// QQBot is never constructed: its own send/sendMarkdown/acknowledgeInteraction
// method bodies run on a real MessageApi behind the reviewed Gateway sender,
// adapter registration, openQQHITL and interaction handler.
const {createHITLHost}=await import('../../plugin-sources/dsh-agent-io/hitl.mjs');
const {dispatchEvent}=await import(pathToFileURL(path.join(sdk,'protocol/gateway/event-dispatcher.js')));
const botSource=fs.readFileSync(path.join(sdk,'QQBot.js'),'utf8').replaceAll('\r\n','\n');
const method=(head,end)=>{const a=botSource.indexOf(head),b=botSource.indexOf(end,a);assert(a>=0&&b>a,head);return botSource.slice(a,b).trimEnd();};
const botMethods=vm.runInNewContext('({'+[method('    async send(opts) {','\n    /**'),method('    async sendMarkdown(target, content, opts) {','\n    /**'),method('    async acknowledgeInteraction(interactionId, code = 0, data) {','\n    // ====')].join(',\n')+'})',{MsgType:{MARKDOWN:2}});
const qqDist=file=>fs.readFileSync(path.join(qq,file),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export (?=function)/gm,'');
const openQQHITL=vm.runInNewContext(qqDist('features/approval-renderer.js')+'\n'+qqDist('features/question-renderer.js')+'\n'+slice('export function openQQHITL','/**').replace('export function','function')+';openQQHITL');
const interactionHandler=slice("    bot.on('interaction', async (_iCtx, event) => {","    bot.on('error'");
const {hitlResponse}=await import(new URL('../qqbot-src/dist/transport/qq-text-adapter.js',import.meta.url));
function hitlFixture(t,{fail}={}){
 const requests=[],creds={appId:'fixture',clientSecret:'dummy'},listeners=new Map();
 const client={async request(_token,method,route,body){requests.push({method,route,body:structuredClone(body)});const f=fail?.(route,body);if(f)throw f;return {id:'synthetic-'+requests.length};}};
 const bot=Object.assign(Object.create(botMethods),{creds,messageApi:new MessageApi(client,{getAccessToken:async()=>'synthetic-token'},{markdownSupport:true})});
 const {sender}=makeSender(bot,undefined);
 const sessions=new Map(),record=(scope,peer,senderId)=>{const r={scope,peerId:peer,senderId,sessionId:'s-'+scope+peer,agent:{id:'s-'+scope+peer,session:{seq:0,eventAt(){}}},replyTarget:{scope,targetId:peer,msgId:'in-'+peer}};sessions.set(scope+':'+peer,r);return r;};
 const manager={getOrCreate:async()=>{throw Error('unused');},getSessionRecord:(s,p)=>sessions.get(s+':'+p),isCurrentSession:r=>sessions.get(r.scope+':'+r.peerId)===r,findBySessionId:id=>[...sessions.values()].find(r=>r.sessionId===id)};
 const ctx={on(name,fn){listeners.set(name,fn);return ()=>listeners.delete(name);}};
 const io=createAgentIO(),config={appId:'fixture',textChunkLimit:4500,askTimeoutMs:60_000,requireMention:true};
 const conversation=createConversations(io,{createInput:m=>m,interactionPolicy:()=>undefined,hitl:createHITLHost(ctx)})({platform:'qq-official',adapter:'qq-official-gateway',accountId:'fixture',manager,scopes:{direct:'c2c',group:'group'},admits:()=>true});
 t.after(()=>conversation.close());
 conversation.openInbound(()=>({status:'accepted'}));
 registerAdapter(conversation,config,text=>[text],sender,undefined,{delivery:()=>undefined},{effect(){}});
 manager.hitl=openQQHITL(conversation,config,{warn(){},info(){}});
 const handlers={};vm.runInNewContext(interactionHandler,{bot:{on:(n,fn)=>{handlers[n]=fn;},acknowledgeInteraction:(id,code)=>bot.acknowledgeInteraction(id,code)},replyIds:createReplyIdCache(),hitlResponse,manager});
 // A raw INTERACTION_CREATE payload through the SDK dispatcher to the Gateway handler.
 const press=async raw=>{const routed=dispatchEvent('INTERACTION_CREATE',raw,'fixture');assert.equal(routed.action,'interaction');await handlers.interaction({},routed.event);return requests.at(-1);};
 const approve=r=>listeners.get('approval/request')({agent:r.agent,toolName:'bash'},()=>Promise.resolve('native'));
 const ask=(r,questions)=>listeners.get('user-questions/request')({agent:r.agent,questions},()=>Promise.reject(Error('native')));
 return {requests,record,press,approve,ask,manager};
}
const buttonData=body=>body.keyboard.content.rows.flatMap(r=>r.buttons).map(b=>b.action.data);
const click=(id,fields,data)=>({id,version:1,type:11,...fields,data:{type:11,resolved:{button_data:data}}});
test('Q22 an approval is one markdown message with a two-button keyboard replying to the input; the click is acknowledged once',async t=>{
 const f=hitlFixture(t),owner=f.record('c2c','fixture-owner','fixture-owner');
 const outcome=f.approve(owner);for(let i=0;i<10;i++)await micro();
 const [prompt]=f.requests;
 assert.equal(prompt.route,'/v2/users/fixture-owner/messages');assert.equal(prompt.body.msg_type,2);assert.equal(prompt.body.msg_id,'in-fixture-owner');
 assert.match(prompt.body.markdown.content,/执行审批[\s\S]*bash/);
 const [allow]=buttonData(prompt.body);
 const ack=await f.press(click('evt-1',{scene:'c2c',user_openid:'fixture-owner'},allow));
 assert.deepEqual([ack.method,ack.route,ack.body],['PUT','/interactions/evt-1',{code:0}]);
 assert.equal(await outcome,'allowed-once');
 const replay=await f.press(click('evt-2',{scene:'c2c',user_openid:'fixture-owner'},allow));
 assert.deepEqual(replay.body,{code:3},'a repeated click is acknowledged as not handled and changes nothing');
 assert.equal(f.requests.filter(r=>r.route.endsWith('/messages')).length,1);
});
test('Q23 a group approval counts only the expected member; an unknown prompt is not resent; refused buttons are never an approval',async t=>{
 const g=hitlFixture(t),room=g.record('group','fixture-group','member-a');
 const outcome=g.approve(room);for(let i=0;i<10;i++)await micro();
 const [allow]=buttonData(g.requests[0].body);
 assert.equal(g.requests[0].route,'/v2/groups/fixture-group/messages');
 assert.deepEqual((await g.press(click('g1',{scene:'group',group_openid:'fixture-group',group_member_openid:'member-b'},allow))).body,{code:3});
 assert.deepEqual((await g.press(click('g2',{scene:'group',group_openid:'fixture-group',group_member_openid:'member-a'},allow))).body,{code:0});
 assert.equal(await outcome,'allowed-once');
 const lost=hitlFixture(t,{fail:route=>route.endsWith('/messages')?new ApiError('timeout',0,route):undefined}),owner=lost.record('c2c','fixture-owner','fixture-owner');
 const pending=lost.approve(owner);for(let i=0;i<20;i++)await micro();
 assert.equal(lost.requests.length,1,'the keyboard message is never repeated after an unknown outcome');assert.equal(lost.manager.hitl.waiting(owner),true);
 lost.manager.hitl.cancel(owner);assert.equal(await pending,'cancelled');
 const refused=hitlFixture(t,{fail:(route,body)=>route.endsWith('/messages')&&body.keyboard?new ApiError('API Error 400 keyboard not allowed',400,route):undefined}),r=refused.record('c2c','fixture-owner','fixture-owner');
 assert.equal(await refused.approve(r),'unavailable','a refused approval prompt is never an approval');
 const answers=refused.ask(r,[{id:'q',question:'选哪个',options:[{label:'甲'},{label:'乙'}]}]);for(let i=0;i<20;i++)await micro();
 assert.deepEqual(refused.requests.slice(1).map(x=>!!x.body.keyboard),[true,false],'refused question buttons fall back to text once');
 assert.equal(refused.manager.hitl.answer({conversation:{type:'direct',id:'fixture-owner'},sender:{id:'fixture-owner'},message:{id:'in-answer',text:'2'}}).status,'answered');
 assert.deepEqual((await answers).answers,[{id:'q',selected:['乙']}]);
});

// ── Iteration 07 Notification on the real SDK message code (synthetic HTTP client, no network) ──
test('Q24 a notification is one markdown message to the stable target: proactive without an input, cached passive id within quota; real errors are classified',async t=>{
 const run=async({fail,cached}={})=>{
  const requests=[],creds={appId:'fixture',clientSecret:'dummy'};
  const client={async request(_token,method,route,body){requests.push({method,route,body:structuredClone(body)});const f=fail?.(route);if(f)throw f;return {id:'synthetic-'+requests.length};}};
  const bot=Object.assign(Object.create(botMethods),{creds,messageApi:new MessageApi(client,{getAccessToken:async()=>'synthetic-token'},{markdownSupport:true})});
  const {sender,replyIds}=makeSender(bot,undefined);
  const manager={getOrCreate:async()=>{throw Error('unused');},getSessionRecord:()=>undefined,isCurrentSession:()=>false};
  const io=createAgentIO(),config={appId:'fixture',textChunkLimit:4500};
  const conversation=createConversations(io,{createInput:m=>m,interactionPolicy:()=>undefined})({platform:'qq-official',adapter:'qq-official-gateway',accountId:'fixture',manager,scopes:{direct:'c2c',group:'group'},admits:(s,p)=>s==='c2c'&&p==='fixture-owner'});
  t.after(()=>conversation.close());
  registerAdapter(conversation,config,text=>[text],sender,undefined,{delivery:()=>undefined},{effect(){}});
  if(cached)replyIds.cacheMsgId('c2c','fixture-owner',cached);
  const notifier=conversation.openNotifications();
  const result=await notifier.send({id:'notify:fixture',conversation:{type:'direct',id:'fixture-owner'},text:'[提醒到期]\n喝水',authorize:()=>true});
  return {result,requests};
 };
 const proactive=await run();
 assert.equal(proactive.result.status,'sent');assert.equal(proactive.requests.length,1,'one message, no Session required');
 assert.equal(proactive.requests[0].route,'/v2/users/fixture-owner/messages');assert.equal(proactive.requests[0].body.msg_type,2);
 assert.equal(proactive.requests[0].body.markdown.content,'[提醒到期]\n喝水');assert.equal(proactive.requests[0].body.msg_id,undefined,'no input: a proactive push');
 const passive=await run({cached:'cached-input-id'});
 assert.equal(passive.requests[0].body.msg_id,'cached-input-id','a recent input id is reused within the passive quota, as the former direct notification send did');
 const timeout=await run({fail:route=>new ApiError('timeout',0,route)});
 assert.deepEqual([timeout.result.status,timeout.requests.length],['unknown',1],'a timed-out notification is unknown and the request is not repeated');
 const server=await run({fail:route=>new ApiError('API Error 502',502,route)});assert.equal(server.result.status,'unknown');
 const refused=await run({fail:route=>new ApiError('API Error 403',403,route)});
 assert.deepEqual([refused.result.status,refused.result.stage],['not-sent','platform']);
});

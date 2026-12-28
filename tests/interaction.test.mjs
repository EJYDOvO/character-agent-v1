import test from 'node:test';
import assert from 'node:assert/strict';
import {HOST_CONTEXT_SOURCES,hostContext,Interaction,boundary,options,replyPolicy,semanticParts} from '../packages/interaction-policy/policy.mjs';
import {apply,liveStyle} from '../packages/interaction-policy/index.mjs';
import {mkdtempSync,readFileSync,rmSync,utimesSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
// The transport receives complete bubbles only (no stream, no edit): outcome(text, meta)
// may hold a send or fail it with a delivery state, as the platform bridge reports it.
function fixture(config={}){
 let time=0,id=0;const timers=new Map(),sent=[],actions=[];
 const clock={now:()=>time,set(fn,ms){timers.set(++id,{fn,at:time+ms});return id;},clear:id=>timers.delete(id)};
 const agent={status:'running',cancel:(...a)=>actions.push(['cancel',...a]),followup:m=>actions.push(['followup',m]),steer:m=>actions.push(['steer',m])};
 const p=new Interaction(agent,{hangOnMs:30,throttleMs:10,...config},clock);
 const transport={key:agent,async sendText(text,meta){sent.push(['text',text,meta]);if(transport.outcome)await transport.outcome(text,meta);}};
 const bubbles=()=>sent.filter(s=>s[2]?.kind==='assistant').map(s=>s[1]);
 p.bind(transport);
 const event=(type,data={})=>p.event({type,data});
 let rev=0,attempt=0;const start=()=>{event('turn/start');p.frame({type:'start',attemptId:++attempt,revision:++rev});};
 const chunk=text=>p.frame({type:'chunk',attemptId:attempt,revision:++rev,chunk:{type:'text-delta',text}});
 const message=text=>{event('assistant/message',{message:{content:[{type:'text',text}]}});p.frame({type:'end',attemptId:attempt,revision:++rev,outcome:{eventType:'assistant/message'}});};
 const advance=async ms=>{time+=ms;for(const [key,t]of [...timers])if(t.at<=time){timers.delete(key);t.fn();}await p.idle();};
 return {p,agent,transport,event,start,chunk,message,advance,sent,actions,bubbles,timers};
}
test('short natural chat is one complete bubble, nothing shown before it is final, no duplicate settlement',async()=>{
 const f=fixture();f.start();f.chunk('嗯，今天还不错。');await f.advance(11);assert.deepEqual(f.sent,[],'no preview or partial bubble');
 f.chunk('咖啡机终于修好了。');f.message('嗯，今天还不错。咖啡机终于修好了。');f.event('turn/end',{reason:{kind:'completed'}});await f.p.idle();
 assert.deepEqual(f.bubbles(),['嗯，今天还不错。咖啡机终于修好了。']);assert.equal(f.sent.length,1);
 // What the platform bridge needs for a stable logical id and cancellation.
 const meta=f.sent[0][2];assert.equal(meta.kind,'assistant');assert(Number.isInteger(meta.reply)&&Number.isInteger(meta.bubble));assert(meta.signal instanceof AbortSignal);assert.equal(meta.signal.aborted,false);assert.equal(meta.cancelled(),false);
});
test('a chat reply splits only at a paragraph break between substantial parts',()=>{
 const config=options({});
 for(const text of ['嗯，明白。有什么正事，快说。','嗯。\n\n这件事我明天再看看吧。','嗯，你好。今天的档案整理得差不多了。咖啡机又坏了。'])assert.deepEqual(semanticParts(text,config,3),[text]);
 const two='嗯，先去吃饭，回来再说这件事。\n\n然后再处理剩下的几个问题。';assert.deepEqual(semanticParts(two,config,3),['嗯，先去吃饭，回来再说这件事。\n\n','然后再处理剩下的几个问题。']);
});
test('all chunk partitionings preserve short Chinese text and closed quote boundary',async()=>{
 const text='嗯，我记得这件事。「明天再说！」现在先喝咖啡。';
 for(let size=1;size<text.length;size++){
  const f=fixture();f.start();for(let i=0;i<text.length;i+=size){f.chunk(text.slice(i,i+size));await f.advance(10);}f.message(text);await f.p.idle();assert.equal(f.bubbles().join(''),text);assert(f.bubbles().length<=3);await f.p.dispose();
 }
});
test('a bubble settled before a tool goes out while the tool runs; the structured result after it keeps its formatting',async()=>{
 const f=fixture();f.start();f.chunk('嗯，我先检查一下。');f.message('嗯，我先检查一下。');f.event('tool/call',{callId:'one'});await f.p.idle();
 assert.deepEqual(f.bubbles(),['嗯，我先检查一下。'],'committed before the tool result, not at turn end');
 f.event('tool/result',{message:{source:{callId:'one'}}});
 const text='检查结果如下。\n```js\nconsole.log("完整代码。不要拆开。")\n```\n- 第一项\n- 第二项';
 f.p.text(text);await f.advance(11);assert.equal(f.bubbles().length,1,'the open result is not shown before it settles');
 f.p.finish(text);await f.p.idle();assert.deepEqual(f.bubbles(),['嗯，我先检查一下。',text]);
});
test('hang-on uses actual running state and elapsed clock, once per turn, transient only',async()=>{
 const f=fixture();f.start();await f.advance(29);assert.equal(f.sent.length,0);f.event('tool/call',{callId:'one'});await f.advance(1);await f.advance(500);f.p.hangOn();await f.p.idle();
 assert.equal(f.sent.length,1);assert.equal(f.sent[0][2].transient,true);assert.equal(f.sent[0][2].state,'tool');f.event('turn/end',{reason:{kind:'completed'}});await f.p.dispose();
});
test('a delivered bubble, idle and closed turns suppress redundant hang-on; uncommitted text does not',async()=>{
 for(const mode of ['natural','idle','ended']){const f=fixture();f.start();if(mode==='natural'){f.chunk('嗯，');f.message('嗯，好。');await f.p.idle();}if(mode==='idle')f.agent.status='idle';if(mode==='ended')f.event('turn/end',{reason:{kind:'completed'}});await f.advance(40);assert(!f.sent.some(s=>s[2]?.kind==='status'));await f.p.dispose();}
 const f=fixture();f.start();f.chunk('我正在检查。');await f.advance(11);f.p.hangOn();await f.p.idle();assert.equal(f.sent.filter(s=>s[2]?.kind==='status').length,1,'nothing visible yet: the user gets the hang-on');await f.p.dispose();
});
test('explicit revision cancels text only, preserves inbox and queues native followup',async()=>{
 const f=fixture();f.start();f.chunk('旧回复未发送');assert.equal(f.p.revise({native:true}),'restarted');await f.p.idle();assert.equal(f.sent.length,0);assert.deepEqual(f.actions,[['cancel',{kind:'user'},{keepInbox:true}],['followup',{native:true}]]);await f.p.dispose();
});
test('tool call fragments, active tools and unknown phase use steer, never cancel',async()=>{
 for(const mode of ['fragment','running','unknown']){const f=fixture();f.start();if(mode==='fragment')f.p.toolSeen=true;else if(mode==='unknown')f.p.active=false;else{f.event('tool/call',{callId:'x'});if(mode==='completed')f.event('tool/result',{message:{source:{callId:'x'}}});}assert.equal(f.p.revise({native:true}),'steered');assert.equal(f.actions[0][0],'steer');assert.equal(f.actions.length,1);await f.p.dispose();}
});
test('cancel drops unsent output, keeps committed bubbles and ignores stale frames',async()=>{
 const head='第一段已经完整的内容。'.repeat(24)+'\n\n',line='第二段的第一行已经完整。'.repeat(12)+'\n';
 const f=fixture();f.start();f.chunk(head+line+'未完的尾巴');await f.advance(11);assert.deepEqual(f.bubbles(),[head],'a complete long bubble is committed during generation');
 f.chunk('还在生成');f.event('turn/end',{reason:{kind:'aborted'}});await f.advance(100);assert(f.sent[0][2].signal.aborted,'the platform sees the cancellation');
 f.chunk('迟到片段');f.message(head+line+'未完的尾巴还在生成迟到片段');await f.p.idle();assert.deepEqual(f.bubbles(),[head]);await f.p.dispose();
});
test('duplicate/reordered revisions cannot repeat text; consecutive turns preserve final queue',async()=>{
 const f=fixture();f.start();const frame={type:'chunk',attemptId:1,revision:10,chunk:{type:'text-delta',text:'第一轮。'}};f.p.frame(frame);f.p.frame(frame);f.p.frame({...frame,revision:9});f.message('第一轮。');f.event('turn/end',{reason:{kind:'completed'}});f.event('turn/start');f.p.text('第二轮。');f.p.finish('第二轮。');await f.p.idle();assert.deepEqual(f.bubbles(),['第一轮。','第二轮。']);await f.p.dispose();
});
test('an unconfirmed bubble is never resent and the rest of its reply is withheld; the next reply is unaffected',async()=>{
 const text='嗯，先去吃饭，回来再说这件事。\n\n然后再处理剩下的几个问题。';
 for(const delivery of ['unknown','partial','not-sent']){
  const f=fixture({hangOnMs:8000});let calls=0;f.transport.outcome=()=>{if(++calls===1)throw Object.assign(Error('platform result'),{delivery});};
  f.start();f.chunk(text);f.message(text);await f.p.idle();
  assert.deepEqual(f.bubbles(),['嗯，先去吃饭，回来再说这件事。\n\n'],'one attempt, no retry, no gap after it');
  assert(f.p.errors.includes(delivery==='unknown'?'bubble-delivery-unknown':'bubble-delivery-failed'));
  // Possibly visible output counts as the natural reply; a refused one does not.
  assert.equal(f.p.delivered,delivery!=='not-sent');
  f.event('turn/end',{reason:{kind:'completed'}});f.start();f.message('新一轮的回复。');await f.p.idle();assert.equal(f.bubbles().at(-1),'新一轮的回复。');await f.p.dispose();
 }
});
test('Markdown boundaries conservative; validation and disabled mode',async()=>{
 for(const t of ['```js\n内容。还有。\n```','[链接](https://example.com)。后文','- 列表。下一项','| 表格。内容 |'])assert.equal(boundary(t),0);
 assert.throws(()=>options({maxBubbles:50}));assert(replyPolicy.includes('完整 Assistant'));for(const t of ['简短问候','不据此推断','可以调侃','不要向用户复述内部工具名'])assert(replyPolicy.includes(t),t);
 const f=fixture({enabled:false});assert.equal(f.p.bind(f.transport),false);f.start();f.chunk('禁止发送');await f.advance(500);assert.equal(f.sent.length,0);await f.p.dispose();
});
test('static transport segments naturally, no additional model or storage needed',async()=>{
 const f=fixture();f.start();f.chunk('嗯，先去吃饭。然后再处理。');f.message('嗯，先去吃饭。然后再处理。');await f.p.idle();assert.deepEqual(f.sent.map(s=>s[1]),['嗯，先去吃饭。然后再处理。']);await f.p.dispose();
 const g=fixture();g.start();const text='嗯，先去吃饭，回来再说这件事。\n\n然后再处理剩下的几个问题。';g.chunk(text);g.message(text);await g.p.idle();assert.equal(g.sent.length,2);assert.equal(g.sent.map(s=>s[1]).join(''),text);await g.p.dispose();
});
test('pending approval/question suppresses hang-on and explicit stop suppresses tool-drain status',async()=>{
 const f=fixture();f.transport.waitingForUser=()=>true;f.start();await f.advance(100);assert.equal(f.sent.length,0);f.transport.waitingForUser=()=>false;f.p.stopOutput();await f.advance(100);assert.equal(f.sent.length,0);await f.p.dispose();
});
test('slow sender cannot reorder bubbles; cancel discards queued bubbles and signals the one in flight',async()=>{
 const f=fixture();let unblock;const wait=new Promise(r=>unblock=r);f.transport.outcome=()=>wait;
 const text='第一段完整内容，写得足够长。\n\n第二段完整内容，同样足够长。';
 f.start();f.chunk(text);f.message(text);await Promise.resolve();assert.equal(f.sent.length,1);
 f.p.stopOutput();assert.equal(f.sent[0][2].signal.aborted,true);assert.equal(f.sent[0][2].cancelled(),true);
 unblock();await f.p.idle();assert.deepEqual(f.bubbles(),['第一段完整内容，写得足够长。\n\n']);await f.p.dispose();
});
test('canonical final supplies a missing stream suffix and output target remains bound to its message',async()=>{
 const f=fixture();f.start();f.chunk('已有前缀');const other=[];f.p.bind({key:f.agent,sendText:async t=>other.push(t)});f.message('已有前缀，还有尾巴');await f.p.idle();assert.deepEqual(f.bubbles(),['已有前缀，还有尾巴']);assert.equal(other.length,0);await f.p.dispose();
});
test('plugin lifecycle does not consume serial Agent creation and revokes disposed handles',async()=>{
 const listeners=new Map(),clean=[],agent={session:{header:{id:'fake'}},status:'idle'};let service;
 apply({provide:(_n,v)=>service=v,systemPrompt:{context(){}},on:(n,f)=>listeners.set(n,f),effect:f=>clean.push(f())});
 assert.equal(listeners.get('agent/created')({agent}),undefined);assert(service.get(agent));assert.throws(()=>service.get({session:agent.session}));
 await listeners.get('agent/disposed')({agent});assert.throws(()=>service.get(agent));for(const fn of clean)await fn();
});

for(const requireIngress of [false,true])test(`native Host context preserves the current input and its reply (requireIngress=${requireIngress})`,async()=>{
 const f=fixture();f.transport.requireIngress=requireIngress;f.p.bind(f.transport);
 try{
  f.event('turn/start',{turn:1});const input={id:'qq-input',source:{kind:'user'}};
  if(requireIngress)f.p.admitInput(input);f.event('user/message',input);
  for(const kind of HOST_CONTEXT_SOURCES){
   f.event('user/message',{message:{id:kind,source:{kind}}});assert.equal(f.p.background,false);
  }
  f.p.text('生成中的前缀');await f.advance(11);
  f.event('tool/call',{callId:'search'});
  f.event('user/message',{id:'refreshed-time',source:{kind:'time-context'}});
  f.event('tool/result',{message:{source:{callId:'search'}}});
  f.message('生成中的前缀，还有完整结果');f.event('turn/end',{reason:{kind:'completed'}});await f.p.idle();
  assert.deepEqual(f.bubbles(),['生成中的前缀，还有完整结果']);assert.equal(f.sent[0][2].input,'qq-input','the bubble names the input it answers');
 }finally{await f.p.dispose();}
});

test('Host context cannot admit background/Web input or revive canceled output',async()=>{
 for(const origin of ['none','web','schedule','user','unknown','cancel']){
  const f=fixture();f.transport.requireIngress=true;f.p.bind(f.transport);
  try{
   f.event('turn/start');
   if(origin==='cancel'){const input={id:'admitted',source:{kind:'user'}};f.p.admitInput(input);f.event('user/message',input);f.p.stopOutput();}
   else if(origin!=='none')f.event('user/message',{id:'not-admitted',source:{kind:origin}});
   for(const kind of HOST_CONTEXT_SOURCES)f.event('user/message',{source:{kind}});
   f.chunk('不应发送');f.message('不应发送');await f.advance(100);assert.deepEqual(f.sent,[],origin);
  }finally{await f.p.dispose();}
 }
});

test('eight seconds without a transport receipt triggers once even after model text exists',async()=>{
 const f=fixture({hangOnMs:8000});f.start();f.chunk('模型已经生成但尚未成为完整气泡的内容。');
 await f.advance(7999);assert.equal(f.sent.filter(x=>x[2]?.kind==='status').length,0);
 await f.advance(1);assert.equal(f.sent.filter(x=>x[2]?.kind==='status').length,1);
 await f.advance(20000);assert.equal(f.sent.filter(x=>x[2]?.kind==='status').length,1);await f.p.dispose();
});

test('a slow bubble send cannot be overtaken by a status queued at the deadline; an old receipt cannot suppress a new turn',async()=>{
 const f=fixture({hangOnMs:8000});let release;f.transport.outcome=(_t,meta)=>meta.kind==='assistant'&&!release?new Promise(r=>release=r):undefined;
 f.start();f.message('慢网络内容');await Promise.resolve();await Promise.resolve();
 f.p.hangOn();release();await f.p.idle();assert(!f.sent.some(x=>x[2]?.kind==='status'),'the confirmed bubble suppresses the queued hang-on');
 const receipt=f.sent[0][2].onDelivered;f.p.stopOutput();f.start();receipt();await f.advance(8000);assert.equal(f.sent.filter(x=>x[2]?.kind==='status').length,1);await f.p.dispose();
});

test('tool results over 240 characters split at useful boundaries without losing or repeating text',async()=>{
 const text=Array.from({length:12},(_,i)=>`第${i}项结果：`+'这是有依据的完整说明'.repeat(4)+'。').join('\n\n');
 const partitions=[];
 for(const size of [1,7,80,text.length]){
  const f=fixture();f.start();f.event('tool/call',{callId:'read'});f.event('tool/result',{message:{source:{callId:'read'}}});
  for(let i=0;i<text.length;i+=size){f.chunk(text.slice(i,i+size));await f.advance(10);}
  // Long replies commit complete bubbles while generating; committed text is always a final prefix.
  const early=f.bubbles();assert(early.length>=1&&early.length<=2,'committed before settlement, the tail kept open');assert(text.startsWith(early.join('')));
  f.message(text);await f.p.idle();const result=f.bubbles();assert(result.length>1&&result.length<=3);assert.equal(result.join(''),text);assert.deepEqual(result.slice(0,early.length),early,'nothing resent');
  assert.equal(new Set(f.sent.map(s=>s[2].bubble)).size,f.sent.length,'each bubble has its own number');partitions.push(result);await f.p.dispose();
 }
 for(const parts of partitions)assert.deepEqual(parts,partitions[0]);
});

test('long Markdown blocks, inline links, quotes, tables and lists are atomic',()=>{
 const before='前面的完整说明。'.repeat(22)+'\n\n',after='后面的补充说明。'.repeat(22);
 for(const block of ['```js\n'+ 'console.log("不要拆开。代码！");\n'.repeat(18)+'```', '- 列表第一项。\n  续行说明。\n- 列表第二项。', '| 名称 | 说明 |\n|---|---|\n| 内容 | 不能拆开。 |', '[链接说明。](https://example.invalid/path?q=1)', '「这是引用。里面不能断开！」']){
  const text=before+block+'\n\n'+after,parts=semanticParts(text,options(),3);
  assert.equal(parts.join(''),text);assert(parts.some(p=>p.includes(block)),block);
 }
});

test('hang-on stays outside the content bubble budget; final remainder is never truncated',async()=>{
 const f=fixture();f.start();f.p.hangOn();await f.p.idle();assert.equal(f.p.bubbles,0);f.message('先检查一下。');
 const text='第一份完整结果。'.repeat(40)+'\n\n'+'第二份完整结果。'.repeat(40);f.message(text);await f.p.idle();
 const content=f.sent.filter(s=>s[2]?.kind!=='status');assert.equal(f.sent.length-content.length,1);assert.equal(content.length,3);
 assert.equal(content.map(s=>s[1]).join(''),'先检查一下。'+text);await f.p.dispose();
});

// Live style: the reminder and wait text come from compiled.json at use time.
const NEUTRAL_STYLE={styleReminder:'',hangOnText:'还在处理中，稍等一下。'};
function styleFile(content){
 const dir=mkdtempSync(join(tmpdir(),'interaction-style-')),file=join(dir,'compiled.json');
 const write=(value,seconds=0)=>{writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));const at=new Date(Date.now()+seconds*1000);utimesSync(file,at,at);};
 if(content!==undefined)write(content);
 return {dir,file,write};
}
test('compiledFile and styleReminder are exclusive',()=>{
 assert.throws(()=>options({compiledFile:'C:/data/compiled.json',styleReminder:'R'}),/Invalid interaction option: compiledFile/);
 assert.throws(()=>options({compiledFile:'relative/compiled.json'}),/Invalid interaction option: compiledFile/);
 assert.throws(()=>options({compiledFile:7}),/Invalid interaction option: compiledFile/);
 assert.equal(options({compiledFile:'C:/data/compiled.json'}).compiledFile,'C:/data/compiled.json');
 assert.equal('compiledFile' in options({}),false);
});
test('liveStyle follows the file',()=>{
 const f=styleFile({reminder:'A',hangOnText:'等等'});
 try{
  assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),{styleReminder:'A',hangOnText:'等等'});
  f.write({reminder:'B',hangOnText:'稍候'},1);
  assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),{styleReminder:'B',hangOnText:'稍候'});
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('liveStyle reads the file only when it changed',()=>{
 const f=styleFile({reminder:'A',hangOnText:'等等'});let reads=0;
 const read=(...a)=>{reads++;return readFileSync(...a);};
 try{
  liveStyle(f.file,'x',read);liveStyle(f.file,'x',read);assert.equal(reads,1);
  f.write({reminder:'B',hangOnText:'等等'},1);liveStyle(f.file,'x',read);assert.equal(reads,2);
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('liveStyle retries a read that failed',()=>{
 const f=styleFile({reminder:'A',hangOnText:'等等'});let fail=true;
 const read=(...a)=>{if(fail){fail=false;throw Object.assign(Error('locked'),{code:'EPERM'});}return readFileSync(...a);};
 try{
  assert.deepEqual(liveStyle(f.file,'x',read),{styleReminder:'',hangOnText:'x'},'the failed read gives the neutral style');
  assert.deepEqual(liveStyle(f.file,'x',read),{styleReminder:'A',hangOnText:'等等'},'the unchanged file is read again');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('liveStyle falls back to neutral defaults',()=>{
 const f=styleFile();
 try{
  assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'missing file');
  f.write('{broken');assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'broken JSON');
  f.write({reminder:'A',hangOnText:'字'.repeat(201)},1);assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'long hang-on text');
  f.write({reminder:'A',hangOnText:'  '},2);assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'blank hang-on text');
  f.write({reminder:'字'.repeat(4001),hangOnText:'等等'},3);assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'long reminder');
  f.write({reminder:7,hangOnText:'等等'},4);assert.deepEqual(liveStyle(f.file,NEUTRAL_STYLE.hangOnText),NEUTRAL_STYLE,'non-text reminder');
  f.write({reminder:'字'.repeat(4000),hangOnText:'字'.repeat(200)},5);assert.equal(liveStyle(f.file,NEUTRAL_STYLE.hangOnText).styleReminder.length,4000,'limits are inclusive');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});
test('the hang-on draft uses the live reminder and wait text',async()=>{
 const f=styleFile({reminder:'用「嗯，」开头',hangOnText:'稍等哦。'});
 try{
  const listeners=new Map(),streams=[];let service;
  const sections=new Map([
   ['deployment:persona-prefix',[{definition:{text:'过期角色。'}},{definition:{text:'你是小A。'}}]],
   ['deployment:persona-suffix',[{definition:{text:({agent})=>agent.fixturePersonaSuffix}}]],
   ['memory:context',[{definition:{text(){throw Error('must not access memory for a wait bubble');}}}]],
  ]);
  const ctx={provide:(_n,v)=>service=v,on:(n,fn)=>listeners.set(n,fn),effect(){},logger:{warn(){}},get:()=>undefined,
   systemPrompt:{context(){},layers:{merge:(_agent,select)=>new Map(select({sections}))}},
   llm:{stream(o){streams.push(o);return (async function*(){yield {type:'text-delta',index:0,text:'嗯，稍等我一下。'};yield {type:'finish',reason:{kind:'stop'}};})();}}};
  apply(ctx,{compiledFile:f.file});
  const agent={session:{requestHeader:()=>({config:{provider:'main',model:'m'}})},status:'running',fixturePersonaSuffix:'称呼保持一致。'};
  listeners.get('agent/created')({agent});
  const policy=service.get(agent),draft=()=>policy.drafter({agent,state:'agent',signal:new AbortController().signal});
  assert.equal(policy.config.hangOnText,'稍等哦。');
  await draft();assert(streams[0].system.includes('你是小A。\n\n称呼保持一致。\n\n用「嗯，」开头\n\n【等待提示】'),streams[0].system);
  f.write({reminder:'用「唔，」开头',hangOnText:'马上哦。'},1);
  await draft();assert(streams[1].system.includes('用「唔，」开头'));assert(!streams[1].system.includes('用「嗯，」开头'));
  assert.equal(policy.config.hangOnText,'马上哦。');
 }finally{rmSync(f.dir,{recursive:true,force:true});}
});

test('a reminder of the Host within a turn does not silence the answer, and opens nothing itself',async()=>{
 for(const [source,sent] of [[{kind:'repeat-tool-reminder',form:'notice',summary:'write_report × 3'},true],[{kind:'tool-jobs',form:'notice',summary:'done'},true],[{kind:'later-plugin',form:'snapshot',sections:[]},true],
  [{kind:'schedule'},false],[{kind:'im',form:'relay'},false],[{kind:'webhook',form:'notice',summary:'x'},false],[{kind:'subagent-settled',form:'notice',summary:'x',senderSessionId:'stranger'},false],[{kind:'later-plugin'},false]]){
  assert.equal(hostContext(source),sent,JSON.stringify(source));
  const f=fixture();f.transport.requireIngress=true;f.p.bind(f.transport);
  try{
   f.event('turn/start',{turn:1});const input={id:'qq',source:{kind:'user'}};f.p.admitInput(input);f.event('user/message',input);
   f.event('user/message',{id:'n',source});f.message('报告发给你啦。');f.event('turn/end',{turn:1,reason:{kind:'completed'}});await f.p.idle();
   assert.deepEqual(f.bubbles(),sent?['报告发给你啦。']:[],source.kind);const before=f.sent.length;
   f.event('turn/start',{turn:2});f.event('user/message',{id:'m',source});f.message('没人问的话');f.event('turn/end',{turn:2,reason:{kind:'completed'}});await f.p.idle();assert.equal(f.sent.length,before,'its own turn stays silent: '+source.kind);
  }finally{await f.p.dispose();}
 }
});

test('the RC.4 projections stay context: ptc-mode, todo-reminder, latest-reminder and plugin-reference',()=>{
 for(const kind of ['ptc-mode','todo-reminder','latest-reminder','plugin-reference'])assert(HOST_CONTEXT_SOURCES.includes(kind),kind);
 for(const kind of ['user','schedule','session-auto-resume','agent-message','im','user-question-reply'])assert(!HOST_CONTEXT_SOURCES.includes(kind),kind+' is input, not context');
});

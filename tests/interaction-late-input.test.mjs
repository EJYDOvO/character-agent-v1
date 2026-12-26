import test from 'node:test';
import assert from 'node:assert/strict';
import {Interaction,options} from '../packages/interaction-policy/policy.mjs';

// An Owner message that waits behind a long tool call keeps its trusted
// registration until DSH appends it, so neither reply disappears from QQ.
const MINUTE=60_000,NOTICE=/等得太久/;
function fixture({config={},decision}={}){
 let time=0,id=0;const timers=new Map(),sent=[],actions=[];
 const clock={now:()=>time,set(fn,ms){timers.set(++id,{fn,at:time+ms});return id;},clear:i=>timers.delete(i)};
 const agent={status:'running',cancel(){actions.push('cancel');},followup(){actions.push('followup');},steer(){actions.push('steer');}};
 const p=new Interaction(agent,{throttleMs:10,...config},clock,undefined,decision&&(async()=>decision));
 p.bind({key:agent,requireIngress:true,async sendText(text,meta){sent.push([text,meta]);}});
 let revision=0,attempt=0,turn=0;
 const event=(type,data={})=>p.event({type,data:{turn,...data}});
 const message=(mid,kind='user')=>({id:mid,source:{kind},content:[{type:'text',text:mid}]});
 const flush=async()=>{for(let i=0;i<10;i++)await Promise.resolve();await p.idle();};
 const advance=async ms=>{await flush();time+=ms;for(const [k,t]of [...timers])if(t.at<=time){timers.delete(k);t.fn();}await flush();};
 const append=m=>event('user/message',{message:m});
 const begin=m=>{turn++;event('turn/start');append(m);};
 const tool=()=>event('tool/call',{callId:'t'+turn}),toolDone=()=>event('tool/result',{message:{source:{callId:'t'+turn}}});
 const reply=async text=>{p.frame({type:'start',turn,attemptId:++attempt,revision:++revision});event('assistant/message',{message:{content:[{type:'text',text}]}});p.frame({type:'end',turn,attemptId:attempt,revision:++revision,outcome:{eventType:'assistant/message'}});await flush();};
 const end=async()=>{event('turn/end',{reason:{kind:'completed'}});await flush();};
 const replies=()=>sent.filter(([,m])=>m.kind==='assistant').map(([t,m])=>[t,m.input]);
 const notices=()=>sent.filter(([t])=>NOTICE.test(t));
 return {p,agent,actions,message,advance,append,begin,tool,toolDone,reply,end,sent,replies,notices};
}

for(const minutes of [4,6,59])for(const decision of ['supplement','priority','revise']){
 test(`a ${decision} steered into a ${minutes}-minute tool call still gets the result delivered`,async()=>{
  const f=fixture({decision}),first=f.message('q1'),second=f.message('q2');
  f.p.admitInput(first);f.begin(first);f.tool();
  f.p.admitInput(second);f.p.intervene(second);await f.advance(minutes*MINUTE);assert.deepEqual(f.actions,['steer']);
  f.toolDone();f.append(second);await f.reply('任务结果。');await f.end();
  assert.deepEqual(f.replies(),[['任务结果。','q2']]);assert.equal(f.notices().length,0);
 });
}
test('an independent request queued behind a 6-minute tool call gets its own reply after the result',async()=>{
 const f=fixture({decision:'append'}),first=f.message('q1'),second=f.message('q2');
 f.p.admitInput(first);f.begin(first);f.tool();
 f.p.admitInput(second);f.p.intervene(second);await f.advance(6*MINUTE);assert.deepEqual(f.actions,['followup']);
 f.toolDone();await f.reply('任务结果。');await f.end();
 f.begin(second);await f.reply('第二个回答。');await f.end();
 assert.deepEqual(f.replies(),[['任务结果。','q1'],['第二个回答。','q2']]);
});
test('several supplements during one long tool call do not evict each other',async()=>{
 const f=fixture({decision:'supplement'}),first=f.message('q1'),late=['q2','q3','q4'].map(q=>f.message(q));
 f.p.admitInput(first);f.begin(first);f.tool();
 for(const m of late){f.p.admitInput(m);f.p.intervene(m);await f.advance(6*MINUTE);}
 f.toolDone();for(const m of late)f.append(m);await f.reply('任务结果。');await f.end();
 assert.deepEqual(f.replies(),[['任务结果。','q4']]);assert.equal(f.notices().length,0);
});
test('an input past the window is answered with one notice instead of silence',async()=>{
 const f=fixture({decision:'supplement'}),first=f.message('q1'),late=[f.message('q2'),f.message('q3')];
 f.p.admitInput(first);f.begin(first);f.tool();
 for(const m of late){f.p.admitInput(m);f.p.intervene(m);}
 await f.advance(61*MINUTE);f.toolDone();for(const m of late)f.append(m);await f.reply('过期结果。');await f.end();
 assert.deepEqual(f.replies(),[]);assert.equal(f.notices().length,1);
 const [,meta]=f.notices()[0];assert.equal(meta.kind,'status');assert.equal(meta.transient,true);assert.equal(meta.input,'q2');
 const next=f.message('q5');f.p.admitInput(next);f.begin(next);await f.reply('新回答。');await f.end();
 assert.deepEqual(f.replies(),[['新回答。','q5']],'a later input is unaffected');
});
test('Schedule, Web and unregistered input stay suppressed, without a notice',async()=>{
 const f=fixture(),known=f.message('q1');f.p.admitInput(known);f.begin(known);await f.reply('好。');await f.end();
 const before=f.sent.length;
 for(const m of [f.message('s','schedule'),f.message('w','web'),f.message('unregistered'),f.message('q1')]){f.begin(m);await f.reply('不应发送。');await f.end();assert.equal(f.p.background,true);}
 assert.equal(f.sent.length,before);
});
test('expired registrations are reclaimed only when the bounded table is full',()=>{
 let time=0;const p=new Interaction({status:'running'},{},{now:()=>time,set(){},clear(){}});
 for(let i=0;i<100;i++)p.admitInput({id:'m'+i});
 assert.throws(()=>p.admitInput({id:'over'}),/Too many pending/);
 time=61*MINUTE;p.admitInput({id:'after'});assert.deepEqual([...p.inputs.keys()],['after']);
});
test('inputTtlMs defaults to the QQ passive-reply hour and is validated',()=>{
 assert.equal(options().inputTtlMs,3_600_000);assert.equal(options({inputTtlMs:300_000}).inputTtlMs,300_000);
 for(const inputTtlMs of [0,999,3_600_001,1.5,'60000'])assert.throws(()=>options({inputTtlMs}),/inputTtlMs/);
});

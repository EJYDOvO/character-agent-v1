// Character's Interaction policy on the real QQTK gateway bridge, Agent I/O and QQ SDK
// code: synthetic transport, no QQBot, no network. Run by scripts/test-joint.cjs.
import test from 'node:test';import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';import {createRequire} from 'node:module';import path from 'node:path';
import {Interaction} from '../../packages/interaction-policy/policy.mjs';
const qqtk=createRequire(import.meta.url)('../../scripts/toolkit-path.cjs')();
const {ApiError,micro,gatewayFixture}=await import(pathToFileURL(path.join(qqtk,'maintenance/audit/gateway-source.mjs')));
const fixture=gatewayFixture(Interaction);
test('only a confirmed QQ send confirms a bubble; diagnostics connect settlement and requests, never text',async t=>{
 const traces=[],diagnostics={hash:()=> 'a'.repeat(24),trace:(event,fields)=>traces.push({event,...fields})};
 let release;const f=fixture(t,{diagnostics,onRequest:()=>new Promise(r=>release=r)});
 f.policy.text('QQ接口尚未确认');f.policy.update(f.policy.message);await micro();assert.deepEqual(f.payloads,[],'nothing before the bubble is complete');
 f.final('QQ接口尚未确认');await micro();await micro();assert.equal(f.policy.delivered,false);assert(traces.some(x=>x.event==='static-request'&&x.kind==='assistant'&&x.bubble===1));
 release();await f.policy.idle();assert.equal(f.policy.delivered,true);
 assert(traces.some(x=>x.event==='assistant-settlement'));assert(traces.some(x=>x.event==='static-receipt'&&x.receipt));
 assert(!JSON.stringify(traces).includes('QQ接口'));
});
for(const length of [4501,5001,10001])test(`Q01 ${length} chars respect configured 4500 limit and retain the entire message`,async t=>{
 const f=fixture(t,{rejectOver:5000}),text='长'.repeat(length);f.final(text);await f.policy.idle();
 assert(f.payloads.every(b=>b.markdown.content.length<=4500),'adapter emitted an oversized payload');
 assert.equal(f.texts().join(''),text);assert(f.payloads.every(b=>b.input_state===undefined),'no SDK stream frame');
});
test('Q02 Interaction bubbles share the same four-reply passive budget as plain replies',async t=>{
 const f=fixture(t);for(let i=0;i<6;i++){f.final('第'+i+'个工具步骤的完整回应');await f.policy.idle();}
 assert.equal(f.payloads.length,6);assert(f.payloads.filter(b=>b.msg_id).length<=4,'six passive replies bypassed ReplyLimiter');
 assert(f.replyLimiter.checkLimit('fixture-message').remaining===0);
});
test('Q05 generated text that is not a complete bubble stays unsent when output is canceled',async t=>{
 const f=fixture(t);f.policy.text('已经生成的前缀');f.policy.update(f.policy.message);await f.policy.idle();
 f.policy.text('取消前仍未完成的尾巴');f.policy.update(f.policy.message);await f.policy.idle();
 f.policy.stopOutput();f.final('已经生成的前缀取消前仍未完成的尾巴');await f.policy.idle();assert.deepEqual(f.payloads,[]);
});
test('Q06 a rate-limit rejection is reported and never retried, also after stop',async t=>{
 let calls=0;const f=fixture(t,{onRequest:()=>{calls++;throw new ApiError('请求过于频繁',429,'/fixture',50002);}});
 f.final('被限流的气泡');await f.policy.idle();assert.equal(calls,1);assert(f.policy.errors.includes('bubble-delivery-failed'));
 f.policy.stopOutput();await f.policy.idle();assert.equal(calls,1,'retried after stop');
});
test('Q07 a refused bubble withholds the rest of its reply instead of leaving a gap; the next reply is delivered',async t=>{
 let calls=0;const f=fixture(t,{onRequest:()=>{if(++calls===1)throw new ApiError('rejected',400,'/fixture',0);}});
 f.final('第一段完整文本，写得足够长。\n\n第二段完整文本，同样足够长。');await f.policy.idle();
 assert.deepEqual(f.texts(),['第一段完整文本，写得足够长。\n\n']);assert(f.policy.errors.includes('bubble-delivery-failed'));
 f.event('turn/end',{turn:1,reason:{kind:'completed'}});f.event('turn/start',{turn:2});const next={id:'next-input',source:{kind:'user'}};f.manager.registerInteractionInput(f.record,next);f.event('user/message',{turn:2,message:next});
 f.event('assistant/message',{turn:2,message:{content:[{type:'text',text:'下一次回复。'}]}});await f.policy.idle();assert.equal(f.texts().at(-1),'下一次回复。');
});
test('Q08 a 4500-character result is one bubble and one payload',async t=>{
 const f=fixture(t),text='长'.repeat(4500);f.final(text);await f.policy.idle();assert.deepEqual(f.texts(),[text]);
});
test('Q09 Web input on a QQ-bound Session must not send response or hang-on to QQ',async t=>{
 const f=fixture(t);f.event('user/message',{source:{kind:'web'},content:[{type:'text',text:'Web-only'}]});f.policy.hangOn();f.final('Web-only结果');await f.policy.idle();assert.deepEqual(f.payloads,[]);
});

test('Q15 native Web user source cannot impersonate a registered QQ input',async t=>{
 const f=fixture(t);f.event('turn/end',{turn:1,reason:{kind:'completed'}});f.event('turn/start',{turn:2});
 f.event('user/message',{id:'unregistered-web',source:{kind:'user'},content:[{type:'text',text:'Web'}]});
 f.policy.hangOn();f.event('assistant/message',{turn:2,message:{content:[{type:'text',text:'Web result'}]}});await f.policy.idle();assert.deepEqual(f.payloads,[]);
 const message={id:'next-qq',source:{kind:'user'}};f.manager.registerInteractionInput(f.record,message);f.event('user/message',message);
 f.event('user/message',{id:'host-context',source:{kind:'runtime-context'}});
 f.event('assistant/message',{turn:2,message:{content:[{type:'text',text:'QQ result'}]}});await f.policy.idle();assert.equal(f.payloads.at(-1).markdown.content,'QQ result');
});

test('native Host context retains admitted QQ output through the Unified I/O; the bubble before a tool goes out while it runs',async t=>{
 const f=fixture(t);
 for(const kind of ['agent-instructions','runtime-context','skill-catalog','time-context','ptc-mode','todo-reminder','latest-reminder','plugin-reference'])f.event('user/message',{message:{id:kind,source:{kind}}});
 f.final('我先查一下。');f.event('tool/call',{callId:'search'});await f.policy.idle();assert.deepEqual(f.texts(),['我先查一下。'],'sent while the tool runs');
 f.event('user/message',{id:'new-time',source:{kind:'time-context'}});
 f.event('tool/result',{message:{source:{callId:'search'}}});f.final('完整结果。');
 f.event('turn/end',{turn:1,reason:{kind:'completed'}});await f.policy.idle();
 assert.deepEqual(f.texts(),['我先查一下。','完整结果。']);assert.equal(f.record.interactionSuppressed,false);
});

for(const kind of ['web','schedule','unknown','user'])test(`native context cannot reactivate unadmitted ${kind} output`,async t=>{
 const f=fixture(t);f.event('user/message',{id:'not-admitted',source:{kind}});
 for(const context of ['agent-instructions','runtime-context','skill-catalog','time-context','ptc-mode','todo-reminder','latest-reminder','plugin-reference'])f.event('user/message',{source:{kind:context}});
 f.policy.hangOn();f.final('非QQ结果');await f.policy.idle();assert.deepEqual(f.payloads,[]);
});

test('Q16 cancellation during a settled long send suppresses the remaining protocol parts',async t=>{
 let release;const gate=new Promise(r=>release=r);const f=fixture(t,{onRequest:()=>gate});
 f.final('字'.repeat(10001));await micro();await micro();assert.equal(f.payloads.length,1);f.policy.stopOutput();release();await f.policy.idle();assert.equal(f.payloads.length,1);
});

test('Q17 a long reply commits complete bubbles while generating, in order, without duplicates',async t=>{
 const f=fixture(t),section=n=>`第${n}部分的完整说明。`.repeat(28);const text=[1,2,3,4].map(section).join('\n\n');
 for(let i=0;i<text.length;i+=40){f.policy.text(text.slice(i,i+40));f.policy.update(f.policy.message);await f.policy.idle();}
 const early=f.texts();assert(early.length>=1&&early.length<=2,'committed before settlement');assert(text.startsWith(early.join('')));
 f.final(text);await f.policy.idle();assert.equal(f.texts().join(''),text);assert.deepEqual(f.texts().slice(0,early.length),early);assert(f.texts().length<=3);
});

test('Q18 a long uncommitted reply never sends a partial bubble, also after stop',async t=>{
 const f=fixture(t);f.policy.text('草'.repeat(10001));f.policy.update(f.policy.message);await f.policy.idle();
 assert.deepEqual(f.payloads,[]);f.policy.stopOutput();await f.policy.idle();assert.deepEqual(f.payloads,[]);
});
test('Q19 Session rotation and revoked access stop queued bubbles before QQ',async t=>{
 let release;const gate=new Promise(r=>release=r);const f=fixture(t,{onRequest:()=>gate});
 f.final('第一段完整文本，写得足够长。\n\n第二段完整文本，同样足够长。');await micro();await micro();assert.equal(f.payloads.length,1);
 f.manager.isCurrentSession=()=>false;release();await f.policy.idle();assert.equal(f.payloads.length,1,'the second bubble is refused as stale');
});

import test from 'node:test';import assert from 'node:assert/strict';import {activate} from '../packages/character-qq-adapter/lifecycle.mjs';
function fixture(){const releases=[],identity={validateGateway(){},attach(){return()=>releases.push(1);}},services={characterIdentity:identity,agentPresets:{resolve:async()=>({id:'qq-character'})}},cleanup=[];const c={get:n=>services[n],provide:(n,v)=>services[n]=v,effect:f=>cleanup.push(f())};return{c,services,cleanup,releases};}
const runtime=()=>({platform:'qq-official',adapter:'qq-official-gateway',accountId:'app',config:{access:{c2cAllow:['owner']}},manager:{composePreset:async()=>({})}});
test('gateway lease serializes concurrent activation without Remote Ops and is released after dispose',async()=>{const f=fixture();let release;const pending=new Promise(r=>release=r);const start=activate(f.c,{appId:'app',preset:'qq-character'},async()=>pending);await assert.rejects(()=>activate(f.c,{},async()=>{}),/Duplicate/);release();await start;f.cleanup[0]();await activate(f.c,{preset:'qq-character'},async()=>{});f.cleanup[1]();assert.equal(f.services.qqRemoteOps,undefined);});
test('upstream failure revokes old hook and releases lease',async()=>{const f=fixture();let old;await assert.rejects(()=>activate(f.c,{},async(_ctx,_config,options)=>{old=options.qqGatewayLifecycle;throw Error('startup failed');}),/startup failed/);assert.throws(()=>old.attach(runtime()),/disposed/);await activate(f.c,{},async()=>{});f.cleanup.at(-1)();});
test('preset fallback is prohibited, foreign accounts reject and detach is exactly once',async()=>{const f=fixture();let attached;await activate(f.c,{appId:'app'},async(_ctx,_config,options)=>{const hook=options.qqGatewayLifecycle;assert.throws(()=>hook.attach({...runtime(),accountId:'other'}),/scope mismatch/);const rt=runtime();attached=hook.attach(rt);await assert.rejects(()=>rt.manager.composePreset('qq-character'),/fallback/);await assert.rejects(()=>rt.manager.composePreset('cordis'),/Only/);});attached.close();f.cleanup[0]();f.cleanup[0]();assert.equal(f.releases.length,1);assert.throws(()=>attached.notifyEvent({}),/detached/);});

test('native preset registration may finish after Gateway initialization begins',async()=>{const f=fixture();let exists=false,started=0;f.services.agentPresets.resolve=async()=>{if(!exists)throw Object.assign(Error('not registered'),{code:'agent-preset/not-found'});return {id:'qq-character'};};const task=activate(f.c,{},async()=>{started++});assert.equal(started,0);exists=true;await task;assert.equal(started,1);f.cleanup[0]();});
test('disposal cancels pending preset registration and never starts upstream',async()=>{const f=fixture();let started=0;f.services.agentPresets.resolve=async()=>{throw Object.assign(Error('not registered'),{code:'agent-preset/not-found'});};const task=activate(f.c,{},async()=>{started++});f.cleanup[0]();await assert.rejects(task);assert.equal(started,0);});
test('broken presets do not retry or fall back',async()=>{const f=fixture();f.services.agentPresets.resolve=async()=>({id:'qq-character',broken:true});let started=0;await assert.rejects(()=>activate(f.c,{},async()=>{started++}),/preset unavailable/);assert.equal(started,0);});
test('unknown preset registration has a bounded deadline',async t=>{let now=0;t.mock.method(Date,'now',()=>now+=500);const f=fixture();f.services.agentPresets.resolve=async()=>{throw Object.assign(Error('still absent'),{code:'agent-preset/not-found'});};let started=0;await assert.rejects(()=>activate(f.c,{},async()=>{started++}),/still absent/);assert.equal(started,0);});

test('disposal during resolve cannot start an upstream Gateway afterwards',async()=>{const f=fixture();let release,started=0;f.services.agentPresets.resolve=()=>new Promise(r=>release=r);const task=activate(f.c,{},async()=>{started++});f.cleanup[0]();release({id:'qq-character'});await assert.rejects(task,/disposed/);assert.equal(started,0);});

test('the managed Host only reports QQ readiness for the attached Gateway',async t=>{
 const {EventEmitter}=await import('node:events');
 const f=fixture(),bot=new EventEmitter(),signals=[],record=value=>signals.push(value);
 process.on('qqtk:gateway-ready',record);
 t.after(()=>process.off('qqtk:gateway-ready',record));
 await activate(f.c,{appId:'app'},async(_ctx,_config,{qqGatewayLifecycle})=>{
  qqGatewayLifecycle.attach({...runtime(),bot});
 });
 assert.deepEqual(signals,[]);
 bot.emit('ready');bot.emit('disconnected');bot.emit('ready');
 f.cleanup[0]();bot.emit('ready');
 assert.deepEqual(signals,[true,false,true,false]);
 assert.equal(bot.listenerCount('ready'),0);
 assert.equal(bot.listenerCount('disconnected'),0);
});

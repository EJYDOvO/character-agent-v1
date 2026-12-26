import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {hostIdle} from './macos-host-health.mjs';
import {managerConfig, processSwitch} from './macos-supervisor.mjs';
import versions from '../versions.json' with {type: 'json'};
const {acquireHomeLock}=createRequire(import.meta.url)('./macos-lock.cjs');

test('a kernel Home lock excludes another manager and releases on close', {skip:process.platform!=='darwin'}, t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-macos-lock-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const fd=acquireHomeLock(home);
  try{assert.throws(()=>acquireHomeLock(home),/already managed/);}finally{fs.closeSync(fd);}
  fs.closeSync(acquireHomeLock(home));
});

test('an inherited lock keeps the Home fenced until the managed process exits', {skip:process.platform!=='darwin'}, async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-macos-lock-child-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const fd=acquireHomeLock(home);
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','ignore','ignore',fd]});
  const exited=once(child,'exit');
  fs.closeSync(fd);
  try { assert.throws(()=>acquireHomeLock(home),/already managed/); }
  finally { child.kill('SIGTERM');await exited; }
  fs.closeSync(acquireHomeLock(home));
});

test('recovery can wait for an exiting lock holder instead of repointing early', {skip:process.platform!=='darwin'}, async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-macos-recovery-lock-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const fd=acquireHomeLock(home);
  const child=spawn(process.execPath,['-e','setTimeout(()=>{},250)'],{stdio:['ignore','ignore','ignore',fd]});
  const exited=once(child,'exit');
  fs.closeSync(fd);
  try{
    const next=acquireHomeLock(home,2);
    fs.closeSync(next);
  }finally{await exited;}
});

test('only known idle Agents with empty inboxes may stop for a role switch',()=>{
  assert(hostIdle([]));
  assert(hostIdle([{status:'idle',inbox:{nextTurn:[],nextStep:[]}}]));
  assert.equal(hostIdle([{status:'idle',inbox:{nextTurn:[{}],nextStep:[]}}]),false);
  assert.equal(hostIdle([{status:'running',inbox:{nextTurn:[],nextStep:[]}}]),false);
  assert.equal(hostIdle([{status:'idle'}]),false);
});

function scenario({interrupted=false,failTarget=false,busy=false,stopFails=false}={}){
  const switches=[];
  const request={target:'b',previous:'a',nonce:'fixture'};
  return {
    switches,
    call(name,...args){
      switches.push([name,...args]);
      if(name==='recover')return interrupted?{code:0,out:{link:'target'}}:{code:3};
      if(name==='pending')return {code:0,out:request};
      return {code:0};
    },
    host:{
      async stopWhenIdle(){switches.push(['stopWhenIdle']);return !busy;},
      async stop(){switches.push(['stop']);if(stopFails)throw Error('still running');},
      async start(role){switches.push(['start',role]);if(failTarget&&role==='target')throw Error('not ready');},
      verifies(){return true;},
    },
  };
}

test('switch stops the idle Host before repointing and verifies the replacement',async()=>{
  const {call,host,switches}=scenario();
  await processSwitch(call,host);
  assert.deepEqual(switches.map(x=>x[0]),['recover','pending','check','stopWhenIdle','apply','start','finish']);
  assert.deepEqual(switches.at(-2),['start','target']);
  assert.deepEqual(switches.at(-1),['finish','ok']);
});

test('a busy Host keeps its link, and a failed startup rolls back after shutdown',async()=>{
  const busy=scenario({busy:true});
  await processSwitch(busy.call,busy.host);
  assert.equal(busy.switches.some(([name])=>name==='apply'),false);
  assert.equal(busy.switches.at(-1)[1],'fail');
  const failed=scenario({failTarget:true});
  await processSwitch(failed.call,failed.host);
  assert.deepEqual(failed.switches.slice(-4).map(x=>x[0]),['stop','revert','start','finish']);
  assert.deepEqual(failed.switches.at(-2),['start','previous']);
  assert.equal(failed.switches.at(-1).at(-1),'true');
});

test('interruption recovers the previous character, and cannot repoint a live target',async()=>{
  const recovered=scenario({interrupted:true});
  await processSwitch(recovered.call,recovered.host);
  assert.deepEqual(recovered.switches.map(x=>x[0]),['recover','stop','revert','start','finish']);
  assert.deepEqual(recovered.switches.at(-1),['finish','fail','interrupted','true']);
  const blocked=scenario({interrupted:true,stopFails:true});
  await assert.rejects(processSwitch(blocked.call,blocked.host),/still running/);
  assert.equal(blocked.switches.some(([name])=>name==='revert'),false);
  assert.equal(blocked.switches.at(-1)[1],'retry');
});

test('a failed success-result write does not roll back a verified target',async()=>{
  const {call,host,switches}=scenario();
  await assert.rejects(processSwitch((name,...args)=>{
    const result=call(name,...args);
    return name==='finish'?{code:1}:result;
  },host),/finish failed/);
  assert.deepEqual(switches.map(x=>x[0]),['recover','pending','check','stopWhenIdle','apply','start','finish']);
});

test('a managed profile uses the existing Desktop runtime and never accepts another data root', t=>{
  const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'managed-')));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.mkdirSync(path.join(home,'data','maintenance'),{recursive:true});
  const profile={kind:'character',characterManager:true,profileName:'portable',dataDirectory:'data',
    qqEnabled:true,versions:{dsh:versions.dsh},runtime:{exe:path.join(home,'Host'),resources:home}};
  const config=managerConfig(home,profile);
  assert.equal(config.exe,profile.runtime.exe);
  assert.equal(config.qqEnabled,true);
  assert.equal(config.state,path.join(home,'data','maintenance'));
  for(const change of [{dataDirectory:'../data'},{qqEnabled:null},{versions:{}},{profileName:'../evil'}]){
    assert.throws(()=>managerConfig(home,{...profile,...change}),/Invalid managed/);
  }
});

test('publishing a saved outcome on restart does not consume the next request',async()=>{
  const c=scenario();
  c.host.alive=()=>false;
  await processSwitch(c.call,c.host);
  assert.deepEqual(c.switches,[['recover']]);
});

test('portable install, restore, backup and manual starts respect the supervisor lease', {skip:process.platform!=='darwin'}, async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-macos-operations-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  fs.writeFileSync(path.join(home,'portable-profile.json'),'{}');
  const portable=createRequire(import.meta.url)('../scripts/portable.cjs');
  const fd=acquireHomeLock(home);
  try {
    assert.throws(()=>portable.install(home),/already managed/);
    assert.throws(()=>portable.restore(home,'missing'),/already managed/);
    assert.throws(()=>portable.backup(home,'unused'),/already managed/);
    await assert.rejects(portable.start(home),/already managed/);
    assert(!fs.existsSync(path.join(home,'portable-operation.lock')));
  }finally{fs.closeSync(fd);}
});

// Run separately from run-native-gates.cjs (shared stage pointers).
// A real signed Desktop Host, isolated synthetic QQ/model, no launchd registration.
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as sleep} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const project=path.dirname(import.meta.dirname);
const qq=process.env.DSH_QQTK_PROJECT=require('./toolkit-path.cjs')();
const root=process.env.DSH_CHARACTER_HOST_ROOT;
const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
assert.equal(process.platform,'darwin');
assert(path.isAbsolute(qq)&&path.isAbsolute(root));
const script=process.argv[1];
if(process.argv[2]==='child'){
 const home=process.argv[3];
 assert(require('./test-home.cjs').isTestHome(home));
 const {supervise}=await import(pathToFileURL(qq+'/maintenance/macos-supervisor.mjs'));
 const profile={kind:'character',dataDirectory:'data',characterManager:true,profileName:'inspector',qqEnabled:false,
  runtime:require('./host-runtime.cjs').hostLayout(root),versions:require(qq+'/versions.json')};
 await supervise(home,profile,()=>{
  assert.equal(fs.readFileSync(home+'/.dsh-character-test-home','utf8').trim(),'inspector');
 },{imports:[new URL('../tests/lifecycle-sdk-resolver.mjs',import.meta.url).href]});
}else{
 const verified=require('./verify-host.cjs').verifyHost(root);
 assert(verified.ok,verified.reason);
 execFileSync(process.execPath,[project+'/scripts/stage-character-manager.cjs'],{stdio:'inherit'});
 const {home,result,runId}=read(project+'/test-data/character-manager-run.json');
 assert(require('./test-home.cjs').isTestHome(home));
 // Only check before first startup. The Host creates private authentication
 // state in the isolated Home and must be allowed to reuse it after a crash.
 assert(!fs.existsSync(home+'/.env')&&!fs.existsSync(home+'/.credentials.yaml'));
 const data=home+'/data',state=data+'/maintenance',link=data+'/character-current';
 const patch=home+'/profiles/inspector/cordis.patch.yml';
 const yaml=require('./deployment-plan.cjs').entryYaml(require('js-yaml'));
 const rows=yaml.load(fs.readFileSync(patch,'utf8'));
 rows.find(r=>r.insert).insert.find(r=>r.id==='inspector-probe').name=new URL('../tests/macos-switch-probe.mjs',import.meta.url).href;
 fs.writeFileSync(patch,yaml.dump(rows,{noRefs:true}));
 fs.mkdirSync(state,{recursive:true});
 fs.writeFileSync(state+'/features.json',JSON.stringify({watchdog:{enabled:true}}));
 const phase=n=>fs.writeFileSync(home+'/switch-phase',String(n));
 // Its own temporary folder, like the other gates: the native sandbox lets every Session write the system one.
 const TMPDIR=home+'/tmp';fs.mkdirSync(TMPDIR,{recursive:true});
 const launch=()=>spawn(process.execPath,[script,'child',home],{cwd:home,stdio:'inherit',env:{...process.env,TMPDIR}});
 let child;
 const watch=()=>read(state+'/watchdog-state.json');
 async function until(test,ms=35000){
  const end=Date.now()+ms;
  while(Date.now()<end){
   if(child.exitCode!==null||child.signalCode)throw Error('Supervisor exited early');
   try{const value=test();if(value)return value;}catch(e){if(e.code!=='ENOENT')throw e;}
   await sleep(25);
  }
  throw Error('Timed out: '+test+' '+JSON.stringify(watch()));
 }
 async function report(n){
  // There, but still empty: the Host is just writing it.
  const r=await until(()=>fs.statSync(result+'.'+n).size&&read(result+'.'+n),120000);
  assert.equal(r.runId,runId);assert.equal(r.phase,n);assert(r.ok,JSON.stringify(r));
  console.log('phase',n,r.checks);
 }
 async function request(n,id){
  await until(()=>watch().host?.idle);
  const entry=new URL(fs.readFileSync(state+'/macos-login-url','utf8').trim());
  assert.equal(entry.hostname,'127.0.0.1');
  const auth=await fetch(entry,{redirect:'manual'});
  assert.equal(auth.status,303);
  phase(n);
  const call=async body=>{
   const response=await fetch(entry.origin+'/character-manager/api',{method:'POST',headers:{origin:entry.origin,
    cookie:auth.headers.get('set-cookie').split(';')[0],'content-type':'application/json'},body:JSON.stringify(body)});
   const reply=await response.json();assert.equal(response.status,200,JSON.stringify(reply));return reply;
  };
  const seen=await call({operation:'switchPreflight'});assert.deepEqual(seen.tasks,[]);
  return (await call({operation:'switch',id,revision:seen.revision})).nonce;
 }
 const outcome=nonce=>until(()=>{const r=read(state+'/character-switch-result.json');return r.nonce===nonce&&r;});
 try{
  phase(1);child=launch();await report(1);
  const {acquireHomeLock}=require(qq+'/maintenance/macos-lock.cjs');
  assert.throws(()=>acquireHomeLock(home),/already managed/);
  for(const [n,id] of [[2,'b'],[3,'a']]){
   const done=await outcome(await request(n,id));
   assert.equal(done.ok,true,JSON.stringify(done));await report(n);
  }
  const nonce=await request(4,'b');
  await until(()=>read(link+'/binding.json').characterId==='b');
  const exited=once(child,'exit');child.kill('SIGKILL');await exited;
  assert(fs.existsSync(state+'/character-switch.inprogress.json'));
  child=launch();
  const recovered=await outcome(nonce);
  assert.equal(recovered.reason,'interrupted');assert.equal(recovered.restored,true);
  assert.equal(read(link+'/binding.json').characterId,'a');
  assert(!fs.existsSync(state+'/character-switch.inprogress.json'));
  await until(()=>watch().host?.ready);
  console.log('SIGKILL recovery restored A, journal cleared');
 }finally{
  if(child&&child.exitCode===null&&!child.signalCode){const exited=once(child,'exit');child.kill('SIGTERM');await exited;}
 }
 assert.equal(watch().status,'stopped');
 assert(!fs.existsSync(state+'/macos-login-url'));
 console.log(JSON.stringify({ok:true,host:verified.pin,qqNetwork:false,realModel:false}));
}

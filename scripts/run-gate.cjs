// Cross-platform runner for the isolated native Host gates (Node port of the
// scripts/run-*.ps1 launchers; same staging, phases, timeouts and assertions).
//   node scripts/run-gate.cjs <gate> [gate args...]
// Gates: lifecycle, inspector, roles, schedule-restart, character-manager,
//        communication, interaction, semantic, schedule-migration,
//        web-console (needs Chrome, or DSH_TEST_BROWSER).
// Each Host is started in Node mode (ELECTRON_RUN_AS_NODE=1) on an isolated
// Home; only the Host's own process tree is stopped. Exit 0 only after every
// phase reported ok. Synthetic model/QQ transport; never production data.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{pathToFileURL}=require('node:url'),{randomUUID}=require('node:crypto');
const {hostLayout,resourcesConflict}=require('./host-runtime.cjs');
const project=path.resolve(__dirname,'..'),scripts=__dirname;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const print=value=>console.log(JSON.stringify(value,null,2));
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));

function requireInstall(){
 if(!process.env.DSH_INSTALL_ROOT)throw Error('Set DSH_INSTALL_ROOT explicitly');
 process.env.DSH_CHARACTER_HOST_ROOT||=process.env.DSH_INSTALL_ROOT;
 const conflict=resourcesConflict(process.env.DSH_CHARACTER_HOST_ROOT);if(conflict)throw Error(conflict);
 // Staging and the SDK resolvers read QQTK; default to the copy in this repository.
 process.env.DSH_QQTK_PROJECT=require('./toolkit-path.cjs')();
}
// Staging runs with the caller's environment, before any Host variable is set.
function stage(script,args=[]){
 const r=cp.spawnSync(process.execPath,[path.join(scripts,script),...args],{stdio:'inherit',windowsHide:true});
 if(r.status!==0)throw Error(script+' failed (exit '+r.status+')');
}
const runFile=name=>readJson(path.join(project,'test-data',name+'-run.json'));

// Hosts still running; an interrupted runner stops them before exiting.
const active=new Set();
// Stop the Host and every process it started.
function killTree(child){
 if(child.exitCode!==null||child.signalCode!==null)return;
 if(process.platform==='win32')cp.spawnSync('taskkill.exe',['/T','/F','/PID',String(child.pid)],{stdio:'ignore',windowsHide:true});
 else{try{process.kill(-child.pid,'SIGKILL');}catch{try{child.kill('SIGKILL');}catch{}}}
}
async function stopHost(child,{strict=true}={}){
 if(!child)return;killTree(child);active.delete(child);
 const deadline=Date.now()+5000;
 while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline)await sleep(50);
 if(strict&&child.exitCode===null&&child.signalCode===null)throw Error('Isolated Host did not stop');
}

/**
 * Start one Host on `home` and wait until `result` exists, the Host exits or
 * the timeout passes. Returns the child (still running) and whether the result appeared.
 */
async function runHost({home,profile,resolver,result,timeoutSeconds,log,runtime,watchStderr,env:extra={}}){
 const layout=hostLayout(runtime??process.env.DSH_CHARACTER_HOST_ROOT);
 const tmp=path.join(home,'tmp');fs.mkdirSync(tmp,{recursive:true});
 const env={...process.env,DSH_HOME:home,ELECTRON_RUN_AS_NODE:'1',TEMP:tmp,TMP:tmp,DSH_RESOURCES_DIR:layout.resources,...extra};
 if(process.platform!=='win32')env.TMPDIR=tmp;
 const argv=['--expose-internals',...(resolver?['--import',pathToFileURL(path.join(project,'tests',resolver)).href]:[]),layout.cli,'--profile',profile,'--no-open','--port','0'];
 const stdout=path.join(home,log+'.stdout.log'),stderr=path.join(home,log+'.stderr.log');
 const out=fs.openSync(stdout,'w'),err=fs.openSync(stderr,'w');
 // A detached child leads its own process group on POSIX, so killTree reaches its descendants.
 const child=cp.spawn(layout.exe,argv,{cwd:home,env,stdio:['ignore',out,err],detached:process.platform!=='win32',windowsHide:true});
 fs.closeSync(out);fs.closeSync(err);
 child.on('error',()=>{});active.add(child);
 const deadline=Date.now()+timeoutSeconds*1000;
 try{
  while(!fs.existsSync(result)&&Date.now()<deadline&&child.exitCode===null&&child.signalCode===null){
   await sleep(250);
   if(watchStderr){const text=fs.existsSync(stderr)?fs.readFileSync(stderr,'utf8'):'';if(watchStderr.pattern.test(text))throw Error(watchStderr.message);}
  }
 }catch(error){await stopHost(child,{strict:false});throw error;}
 return {child,reported:fs.existsSync(result),stderr};
}

const GATES={
 // Two Host processes on one Home: cold recovery, Long Tasks, Schedule deadlines.
 async lifecycle(args){
  stage('stage-lifecycle.cjs',args);const run=runFile('lifecycle');
  for(let phase=0;phase<2;phase++){
   if(phase===1)await sleep(13000);// one-shot task deadlines expire while the Host is stopped
   if(fs.existsSync(run.result))fs.renameSync(run.result,path.join(run.home,'phase0.json'));
   const {child,reported}=await runHost({home:run.home,profile:'lifecycle',resolver:'lifecycle-sdk-resolver.mjs',result:run.result,timeoutSeconds:180,log:'phase-'+phase,
    watchStderr:{pattern:/dsh: warning: \d+ entr/,message:'Isolated Host contains inactive entries; inspect private logs'}});
   try{
    if(!reported)throw Error('Lifecycle Host failed to report; inspect isolated logs');
    const r=readJson(run.result);print(r);
    if(!r.ok||r.runId!==run.runId||r.restart!==!!phase)throw Error('Lifecycle assertions failed or stale result');
   }finally{await stopHost(child,{strict:false});}
  }
 },
 // Inspector probe; --workers runs a second phase after a Host restart.
 async inspector(args){
  stage('stage-inspector.cjs',args);const run=runFile('inspector');
  const phases=args.includes('--workers')?2:1,timeout=args.includes('--real-model-ab')?360:55;
  for(let phase=0;phase<phases;phase++){
   if(phase>0)fs.renameSync(run.result,path.join(run.home,'phase0.json'));
   const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'inspector-sdk-resolver.mjs',result:run.result,timeoutSeconds:timeout,log:'phase-'+phase});
   try{
    if(!reported)throw Error('Isolated probe timed out or failed to load; inspect private stderr log');
    const r=readJson(run.result);if(r.runId!==run.runId)throw Error('Stale probe result');
    print(r);if(!r.ok)throw Error('Isolated Inspector/Worker assertions failed');
    if(phases>1&&r.restart!==!!phase)throw Error('Worker restart phase mismatch');
    if(args.includes('--preview')){const done=path.join(run.home,'preview.done'),until=Date.now()+600000;
     while(!fs.existsSync(done)&&Date.now()<until&&child.exitCode===null)await sleep(250);}
   }finally{await stopHost(child);}
  }
 },
 // Identity roles across a Host restart.
 async roles(args){
  stage('stage-roles.cjs',args);const run=runFile('roles'),reports=[];
  for(const phase of [1,2]){
   if(phase===2){stage('stage-roles.cjs',['--phase2',run.home]);fs.rmSync(run.result);}
   const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'lifecycle-sdk-resolver.mjs',result:run.result,timeoutSeconds:240,log:'phase-'+phase});
   let r;
   try{
    if(!reported)throw Error(`Isolated probe phase ${phase} timed out or failed to load; inspect private stderr log`);
    r=readJson(run.result);if(r.runId!==run.runId)throw Error('Stale probe result');reports.push(r);
   }finally{await stopHost(child);}
   if(!r.ok){print(reports);throw Error('Isolated role assertions failed in phase '+phase);}
  }
  print(reports);
 },
 // Schedule restart and tool guard, on the Inspector fixture.
 async 'schedule-restart'(){
  stage('stage-inspector.cjs');const run=runFile('inspector');
  const patch=path.join(run.home,'profiles/inspector/cordis.patch.yml');
  fs.writeFileSync(patch,fs.readFileSync(patch,'utf8').replace('/tests/inspector-host.mjs','/tests/schedule-restart-host.mjs'));
  for(let phase=0;phase<2;phase++){
   if(fs.existsSync(run.result))fs.renameSync(run.result,path.join(run.home,'phase1.json'));
   const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'inspector-sdk-resolver.mjs',result:run.result,timeoutSeconds:40,log:'phase-'+phase});
   try{
    if(!reported)throw Error('Native restart probe failed to report');
    const r=readJson(run.result);print(r);
    if(!r.ok||r.runId!==run.runId||r.restart!==!!phase)throw Error('Restart gate failed or stale result');
   }finally{await stopHost(child);}
  }
 },
 // Character switch A -> B -> A on one Home, one Host process per phase.
 async 'character-manager'(args){
  stage('stage-character-manager.cjs',args);const run=runFile('character-manager'),reports=[];
  for(const phase of [1,2,3]){
   if(phase>1){stage('stage-character-manager.cjs',['--phase'+phase,run.home]);fs.rmSync(run.result);}
   // Phase 2 waits for A's reminder to fall due (60 s after phase 1 set it).
   const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'lifecycle-sdk-resolver.mjs',result:run.result,timeoutSeconds:300,log:'phase-'+phase});
   let r;
   try{
    if(!reported)throw Error(`Isolated probe phase ${phase} timed out or failed to load; inspect private stderr log`);
    r=readJson(run.result);if(r.runId!==run.runId||r.phase!==phase)throw Error('Stale probe result');reports.push(r);
   }finally{await stopHost(child);}
   if(!r.ok){print(reports);throw Error('Isolated character manager assertions failed in phase '+phase);}
  }
  print(reports);
 },
 async communication(args){
  stage('stage-communication.cjs',args);const run=runFile('communication');
  const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'lifecycle-sdk-resolver.mjs',result:run.result,timeoutSeconds:60,log:'host'});
  try{
   if(!reported)throw Error('Isolated probe timed out or failed to load; inspect private stderr log');
   const r=readJson(run.result);if(r.runId!==run.runId)throw Error('Stale probe result');
   print(r);if(!r.ok)throw Error('Isolated Interaction assertions failed');
  }finally{await stopHost(child);}
 },
 // The Owner page in a headless browser; screenshots stay in the isolated Home.
 async 'web-console'(){
  stage('stage-web-console.cjs');const run=runFile('web-console');
  const {child,reported}=await runHost({home:run.home,profile:'inspector',resolver:'lifecycle-sdk-resolver.mjs',result:run.result,timeoutSeconds:120,log:'host'});
  try{
   if(!reported)throw Error('Isolated probe timed out or failed to load; inspect private stderr log');
   const r=readJson(run.result);if(r.runId!==run.runId)throw Error('Stale probe result');
   print(r);if(!r.ok)throw Error('Isolated Owner page assertions failed');
  }finally{await stopHost(child);}
 },
 async interaction(){
  stage('stage-interaction.cjs');const run=runFile('interaction');
  const {child,reported}=await runHost({home:run.home,profile:'interaction',result:run.result,timeoutSeconds:60,log:'host'});
  try{
   if(!reported)throw Error('Isolated probe timed out or failed to load; inspect private stderr log');
   const r=readJson(run.result);if(r.runId!==run.runId)throw Error('Stale probe result');
   print(r);if(!r.ok)throw Error('Isolated Interaction assertions failed');
  }finally{await stopHost(child);}
 },
 // Semantic recall (D1); needs DSH_SEMANTIC_RUNTIME_DIR and DSH_SEMANTIC_MODEL_DIR.
 async semantic(args){
  stage('stage-semantic.cjs',args);const run=runFile('semantic'),reports=[];
  for(const phase of run.phases){
   fs.copyFileSync(path.join(run.dir,`cordis.patch.${phase}.yml`),path.join(run.dir,'cordis.patch.yml'));
   if(phase==='shadow'){
    // A damaged sidecar: SQLite header, garbage pages. It must be rebuilt, never fail the Host.
    for(const suffix of ['-wal','-shm'])fs.rmSync(run.indexFile+suffix,{force:true});
    const damaged=Buffer.alloc(16384,0x5a);Buffer.from('SQLite format 3\0','ascii').copy(damaged,0);fs.writeFileSync(run.indexFile,damaged);
   }
   const result=path.join(run.home,`result-${phase}.json`);
   const {child,reported}=await runHost({home:run.home,profile:'semantic',resolver:'inspector-sdk-resolver.mjs',result,timeoutSeconds:420,log:'phase-'+phase,
    watchStderr:{pattern:/dsh: warning: \d+ entr/,message:`Phase ${phase} has inactive Profile entries; inspect the isolated stderr log`}});
   let r;
   try{
    if(!reported)throw Error(`Semantic probe phase ${phase} timed out or failed to load; inspect the isolated stderr log`);
    r=readJson(result);if(r.runId!==run.runId||r.phase!==phase)throw Error('Stale result for phase '+phase);
    print(r);reports.push(r);
   }finally{await stopHost(child,{strict:false});}
   if(!r.ok)throw Error('Semantic recall Host assertions failed in phase '+phase);
  }
  console.log('SEMANTIC GATE PASSED: '+reports.map(r=>r.phase).join(', '));
 },
 // Schedule v1 -> v2 drill: previous Host, target Host twice, previous Host again.
 async 'schedule-migration'(){
  const from=process.env.DSH_MIGRATION_FROM_ROOT,target=process.env.DSH_CHARACTER_HOST_ROOT;
  if(!from||!target)throw Error('Set DSH_MIGRATION_FROM_ROOT and DSH_CHARACTER_HOST_ROOT explicitly');
  const runId=randomUUID(),home=require('./test-home.cjs').newHome('migration'),dir=path.join(home,'profiles/migration');
  fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(path.join(home,'tmp'),{recursive:true});
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'schedule-migration',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}},null,2));
  const probe=pathToFileURL(path.join(project,'tests/schedule-migration-host.mjs')).href,result=path.join(home,'result.json');
  const gate=path.join(scripts,'rollback-gate.mjs'),manifest=path.join(home,'rollback-manifest.json');
  const rollback=(...a)=>{const r=cp.spawnSync(process.execPath,[gate,...a],{encoding:'utf8',windowsHide:true});return {code:r.status,out:(r.stdout||'')+(r.stderr||'')};};
  for(const [phase,runtime] of [[0,from],[1,target],[2,target],[3,from]]){
   fs.rmSync(result,{force:true});
   const patch=[{id:'session-title-llm',disabled:true},{id:'llm-pi-ai',disabled:true},{insert:[{id:'migration-probe',name:probe,config:{home,runId,phase,result}}]}];
   fs.writeFileSync(path.join(dir,'cordis.patch.yml'),JSON.stringify(patch,null,2));
   const {child,reported}=await runHost({home,profile:'migration',resolver:'inspector-sdk-resolver.mjs',result,timeoutSeconds:75,log:'phase-'+phase,runtime,
    env:{DSH_AGENTS_HOME:path.join(home,'agents'),DSH_CHARACTER_HOST_ROOT:runtime}});
   const exited=child.exitCode!==null||child.signalCode!==null;
   await stopHost(child);
   const r=reported?readJson(result):{phase,ok:false,runId,error:'No report (Host exited or timed out)',exited};print(r);
   if(phase<3&&(!r.ok||r.runId!==runId||r.phase!==phase))throw Error('Migration drill failed in phase '+phase);
   // Rollback gate on the stopped Host: snapshot after the previous Host, then judge each later state.
   if(phase===0){
    if(rollback('record','--home',home,'--out',manifest).code!==0)throw Error('Rollback gate record failed');
    const c=rollback('check','--home',home,'--manifest',manifest);console.log(`ROLLBACK_GATE phase=0 exit=${c.code}`);console.log(c.out);
    if(c.code!==0)throw Error('Unchanged snapshot must allow Host rollback');
   }else if(phase<=2){
    const c=rollback('check','--home',home,'--manifest',manifest);console.log(`ROLLBACK_GATE phase=${phase} exit=${c.code}`);console.log(c.out);
    if(c.code!==3||!/schedule version 1 -> 2/.test(c.out))throw Error('Rollback gate must refuse Host rollback after the v2 write');
   }
  }
  console.log('MIGRATION_HOME='+home);
 }
};
// Ids used by scripts/native-gates.cjs: "workers" is the Inspector gate with --workers.
const ALIASES={workers:['inspector','--workers']};
module.exports={GATES,runHost,stopHost,hostLayout};

if(require.main===module){
 let [name,...args]=process.argv.slice(2);
 if(ALIASES[name]){const [real,...pre]=ALIASES[name];name=real;args=[...pre,...args];}
 const gate=GATES[name];
 if(!gate){console.error('usage: node scripts/run-gate.cjs <'+Object.keys(GATES).join('|')+'> [args]');process.exit(2);}
 // Ctrl-C or the gate runner's stop reaches the Host's process group through the finally blocks above.
 for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{for(const child of active)killTree(child);process.exit(130);});
 (name==='schedule-migration'?Promise.resolve():Promise.resolve().then(requireInstall))
  .then(()=>gate(args)).then(()=>process.exit(0),error=>{console.error(error?.stack||String(error));process.exit(1);});
}

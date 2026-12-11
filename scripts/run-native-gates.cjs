// Cross-platform runner for every required native Host gate (Node port of
// run-native-gates.ps1). Verifies the pinned Host for this platform first, runs
// each gate of native-gates.cjs through run-gate.cjs with its output in a file
// and a timeout, then lets native-gates.cjs decide. Exit 0 only on "passed".
//   node scripts/run-native-gates.cjs [--summary <file>] [--gate-timeout <seconds>]
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const project=path.resolve(__dirname,'..'),{GATES}=require('./native-gates.cjs'),{verifyHost}=require('./verify-host.cjs');
const arg=(name,fallback)=>{const i=process.argv.indexOf(name);return i>=0?process.argv[i+1]:fallback;};
const summary=path.resolve(arg('--summary',path.join(project,'test-data/native-gates-summary.json'))),gateTimeout=Number(arg('--gate-timeout',1200));
fs.mkdirSync(path.dirname(summary),{recursive:true});
if(!process.env.DSH_INSTALL_ROOT&&process.env.DSH_CHARACTER_HOST_ROOT)process.env.DSH_INSTALL_ROOT=process.env.DSH_CHARACTER_HOST_ROOT;
const raw={host:null,platform:process.platform,results:[]};
try{raw.host=verifyHost(process.env.DSH_CHARACTER_HOST_ROOT||process.env.DSH_INSTALL_ROOT);}
catch(error){raw.host={ok:false,reason:'Host verification produced no result: '+error.message};}
function runGate(gate){
 const log=path.join(path.dirname(summary),`native-gate-${gate.id}.log`),fd=fs.openSync(log,'w'),started=Date.now();
 // The gate's own process only: a descendant that outlives it cannot hold this runner.
 const r=cp.spawnSync(process.execPath,[path.join(__dirname,'run-gate.cjs'),gate.id,...gate.args.filter(a=>a!=='--workers'||gate.id!=='workers')],
  {cwd:project,stdio:['ignore',fd,fd],timeout:gateTimeout*1000,killSignal:'SIGTERM',windowsHide:true});
 fs.closeSync(fd);
 let code=r.status??99;
 if(r.error?.code==='ETIMEDOUT'||r.signal){code=124;fs.appendFileSync(log,`\nGate timed out after ${gateTimeout} s\n`);}
 const out=fs.readFileSync(log,'utf8');
 return {id:gate.id,exitCode:code,reported:code===0&&/"ok":\s*true/.test(out),seconds:Math.round((Date.now()-started)/1000)};
}
if(raw.host.ok)for(const gate of GATES){const r=runGate(gate);raw.results.push(r);console.log(`${r.id}: exit ${r.exitCode} (${r.seconds} s)`);}
else console.error('Host not verified: '+raw.host.reason);
const rawFile=summary+'.raw.json';fs.writeFileSync(rawFile,JSON.stringify(raw,null,2));
const s=cp.spawnSync(process.execPath,[path.join(__dirname,'native-gates.cjs'),'summarize',rawFile],{encoding:'utf8'});
fs.writeFileSync(summary,s.stdout);process.stdout.write(s.stdout);process.exit(s.status??1);

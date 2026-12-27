// Gives a test run a temporary directory of its own and removes it afterwards,
// so what the tests leave behind does not pile up in the system's.
//   node scripts/test-tmp.cjs tests/a.test.mjs
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
/** @param {(env: object, dir: string) => T} work @returns {T} @template T */
function withTemp(work){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'character-tests-')),stay=()=>{};
 // Ctrl+C reaches the tests as well; this process stays to clean up after them.
 process.on('SIGINT',stay);
 try{return work({...process.env,TMPDIR:dir,TEMP:dir,TMP:dir},dir);}
 finally{
  process.off('SIGINT',stay);
  // On Windows a process that has just ended may still hold a file. That says nothing about the tests.
  try{fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch(error){console.error('Could not remove '+dir+': '+error.message);}
 }
}
const run=(args,options={})=>withTemp(env=>cp.spawnSync(process.execPath,['--test',...args],{cwd:root,env,stdio:'inherit',windowsHide:true,...options}));
module.exports={withTemp,run};
if(require.main===module)process.exitCode=run(process.argv.slice(2)).status??1;

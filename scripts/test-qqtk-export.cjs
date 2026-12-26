// QQTK must install and test alone: export the committed qqtk/ outside this
// checkout and run its whole suite with no path to Character or a Host.
//   node scripts/test-qqtk-export.cjs [commit]
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'qqtk-export-'))),out=path.join(dir,'qqtk');
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(DSH|QQTK|QQBOT)_/i.test(k)));
function run(command,args,cwd=out,shell=false){
 console.log('> '+[command,...args].join(' '));
 const r=cp.spawnSync(command,args,{cwd,env,stdio:'inherit',windowsHide:true,shell});if(r.status!==0)throw Error(command+' '+args.join(' ')+' failed in the exported QQTK');
}
const npm=(...args)=>run('npm',args,out,process.platform==='win32');
try{
 fs.mkdirSync(out);
 // Repository bytes, whatever line endings this checkout uses.
 run('git',['-c','core.autocrlf=false','archive','--format=tar','-o',path.join(dir,'qqtk.tar'),(process.argv[2]||'HEAD')+':qqtk'],root);
 run('tar',['-xf','../qqtk.tar']);
 npm('ci');npm('test');npm('run','test:audit');npm('run','test:patch');
 // The export check reads the file list from git.
 run('git',['init','-q']);run('git',['-c','core.autocrlf=false','add','-A']);run(process.execPath,['scripts/check-export.cjs']);
 console.log('QQTK EXPORT PASSED');
}catch(error){console.error(error.message);process.exitCode=1;}
finally{fs.rmSync(dir,{recursive:true,force:true});}

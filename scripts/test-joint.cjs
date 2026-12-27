// Joint audit of Character and QQTK on a fresh code-only QQ/SDK fixture.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{withTemp}=require('./test-tmp.cjs');
const root=path.resolve(__dirname,'..'),qqtk=require('./toolkit-path.cjs')();
withTemp((temp,dir)=>{
 const env={...temp,DSH_QQTK_PROJECT:qqtk,...require(path.join(qqtk,'scripts/portable.cjs')).fixture(path.join(dir,'fixture'))};
 const names=fs.readdirSync(path.join(root,'tests/joint')).filter(f=>f.endsWith('.test.mjs')).map(f=>'tests/joint/'+f);
 process.exitCode=cp.spawnSync(process.execPath,['--test',...names],{cwd:root,env,stdio:'inherit',windowsHide:true}).status??1;
});

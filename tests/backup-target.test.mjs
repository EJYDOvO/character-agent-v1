import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The backup command as an operator runs it, with synthetic data. An external
// QQTK clone knows only its own source, so Character must check both roots.
const root=fs.realpathSync.native(path.dirname(import.meta.dirname)),cli=path.join(root,'scripts/portable.cjs');
const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'character-backup-')));
test.after(()=>fs.rmSync(base,{recursive:true,force:true}));
const external=path.join(base,'external-qqtk'),home=path.join(base,'home'),name='never-created-backup';
fs.mkdirSync(external);
for(const entry of ['scripts','maintenance','package.json','versions.json'])fs.cpSync(path.join(root,'qqtk',entry),path.join(external,entry),{recursive:true});
fs.mkdirSync(path.join(home,'sessions'),{recursive:true});fs.writeFileSync(path.join(home,'sessions/s.jsonl'),'{}\n');
fs.writeFileSync(path.join(home,'portable-profile.json'),JSON.stringify({schemaVersion:1,kind:'character',profileName:'portable',dataDirectory:'character',qqBinding:{appId:'a',ownerId:'o'}}));
const link=(file,target)=>{fs.symlinkSync(target,file,'junction');return file;};
const characterLink=link(path.join(base,'character-link'),root),externalLink=link(path.join(base,'external-link'),external);
const upper=dir=>path.join(path.dirname(dir),path.basename(dir).toUpperCase()),ignoresCase=fs.existsSync(upper(external));

const entries={
 default:{args:[],env:{}},
 '--qqtk':{args:['--qqtk',external],env:{}},
 DSH_QQTK_PROJECT:{args:[],env:{DSH_QQTK_PROJECT:external}},
};
function backup(entry,out){
 const {DSH_QQTK_PROJECT:_ignored,...env}=process.env;
 return cp.spawnSync(process.execPath,[cli,'backup','--home',home,'--out',out,...entry.args],{encoding:'utf8',env:{...env,...entry.env},windowsHide:true});
}
function refused(entry,out,reason){
 const top=out.slice(0,out.indexOf(name)+name.length),before=fs.existsSync(top);
 try{
  const run=backup(entry,out);
  assert.equal(before,false,'the test needs an unused target: '+top);
  assert.notEqual(run.status,0,'accepted '+out);assert.match(run.stderr,reason);assert.equal(fs.existsSync(top),false,'left '+top);
 }finally{if(!before)fs.rmSync(top,{recursive:true,force:true});}
}
const SOURCE=/outside the source repository/;

for(const [label,entry]of Object.entries(entries)){
 test(`backup through ${label} never writes into Character source`,()=>{
  for(const dir of [root,path.join(root,'qqtk'),characterLink,path.join(characterLink,'qqtk'),...(ignoresCase?[upper(root)]:[])]){
   refused(entry,path.join(dir,name),SOURCE);refused(entry,path.join(dir,name,'a/b'),SOURCE);
  }
 });
 test(`backup through ${label} keeps its other rules and still accepts a private directory`,()=>{
  refused(entry,path.join(home,name),/inside the running data home/);
  const out=path.join(base,'backup-'+label.replace(/\W/g,''),'new/parents'),run=backup(entry,out);
  assert.equal(run.status,0,run.stderr);assert.equal(fs.readFileSync(path.join(out,'sessions/s.jsonl'),'utf8'),'{}\n');
 });
}
for(const label of ['--qqtk','DSH_QQTK_PROJECT'])test(`backup through ${label} never writes into the selected QQTK source`,()=>{
 for(const dir of [external,externalLink,...(ignoresCase?[upper(external)]:[])])refused(entries[label],path.join(dir,name),SOURCE);
});
test('an older external QQTK without its own source check is covered by Character',()=>{
 const file=path.join(external,'scripts/portable.cjs'),original=fs.readFileSync(file,'utf8');
 const old=original.replace("assert(!isInside(out,sourceRoot()),'Backup holds private data and must be outside the source repository');",'');
 assert.notEqual(old,original,'fixture no longer matches the QQTK check');
 try{fs.writeFileSync(file,old);refused(entries['--qqtk'],path.join(external,name),SOURCE);}finally{fs.writeFileSync(file,original);}
});

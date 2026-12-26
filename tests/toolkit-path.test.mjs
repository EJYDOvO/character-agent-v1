import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),root=path.dirname(import.meta.dirname);
const toolkitPath=require('../scripts/toolkit-path.cjs');
function withEnv(value,fn){const old=process.env.DSH_QQTK_PROJECT;if(value===undefined)delete process.env.DSH_QQTK_PROJECT;else process.env.DSH_QQTK_PROJECT=value;try{fn();}finally{if(old===undefined)delete process.env.DSH_QQTK_PROJECT;else process.env.DSH_QQTK_PROJECT=old;}}

test('QQTK defaults to this repository; an explicit path or the environment overrides it',()=>{
 const env=path.resolve(root,'../env-clone'),flag=path.resolve(root,'../flag-clone');
 withEnv(undefined,()=>{assert.equal(toolkitPath(),path.join(root,'qqtk'));assert.equal(toolkitPath(flag),flag);});
 withEnv(env,()=>{assert.equal(toolkitPath(),env);assert.equal(toolkitPath(flag),flag);});
});
test('Character and the bundled QQTK target the same Host',()=>{
 const read=file=>JSON.parse(fs.readFileSync(path.join(root,file),'utf8'));
 assert.equal(read('qqtk/versions.json').dsh,read('docs/evidence/native-host-pin.json').version);
});
test('neither portable entry prepares a private Home inside the repository',()=>{
 const {freshHome}=require('../qqtk/scripts/portable.cjs');
 for(const home of [root,path.join(root,'never-created-home'),path.join(root,'qqtk/never-created-home')]){
  assert.throws(()=>freshHome(home),/outside the source repository/);
 }
 assert(!fs.existsSync(path.join(root,'never-created-home')));
});
test('a link or another letter case of the repository does not hide it from either entry',t=>{
 const {freshHome}=require('../qqtk/scripts/portable.cjs'),{prepare}=require('../scripts/portable.cjs');
 const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'character-path-')));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const link=path.join(base,'link');fs.symlinkSync(root,link,'junction');
 const homes=[path.join(link,'never-created-home'),path.join(link,'qqtk/a/never-created-home')],upper=path.join(path.dirname(root),path.basename(root).toUpperCase());
 if(fs.existsSync(upper))homes.push(path.join(upper,'never-created-home'));
 const host=path.join(base,'host');fs.mkdirSync(path.join(host,'resources'),{recursive:true});fs.writeFileSync(path.join(host,'resources/app.asar'),'');fs.writeFileSync(path.join(host,'host.exe'),'');
 const config=path.join(base,'config.json');fs.writeFileSync(config,JSON.stringify({runtimeRoot:host,runtimeExecutable:path.join(host,'host.exe'),resourcesDirectory:path.join(host,'resources'),
  qq:{appId:'app',ownerId:'owner',appSecretEnv:'APP_SECRET'},model:{provider:'fixture',id:'m',baseURL:'https://example.invalid',apiKeyEnv:'MODEL_KEY'}}));
 for(const home of homes){
  assert.throws(()=>freshHome(home),/outside the source repository/,home);
  assert.throws(()=>prepare(config,home,path.join(root,'qqtk')),/outside Character source/,home);
  assert(!fs.existsSync(home));
 }
});

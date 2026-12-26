import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const {buildStepReport} = require('../scripts/portable.cjs');

test('a failed build step reports its error instead of hiding it', () => {
  const stderr = '角色卡警告：已忽略 system_prompt：「x」\nCardError: 角色卡缺少 name：C:\cards\a.json\n    at normalizeCard (file:///x.mjs:1:1)\n';
  const report = buildStepReport('build', {status: 1, stderr});
  assert.equal(report.failure, 'Private Character build failed; no running Profile was modified: 角色卡缺少 name：C:\cards\a.json');
  assert.deepEqual(report.warnings, ['角色卡警告：已忽略 system_prompt：「x」']);
});

test('a successful build step passes its card warnings on', () => {
  const report = buildStepReport('build', {status: 0, stderr: Buffer.from('角色卡警告：人设约 3200 token\r\n')});
  assert.equal(report.failure, null);
  assert.deepEqual(report.warnings, ['角色卡警告：人设约 3200 token']);
});

test('a failure with no output still names the step and exit status', () => {
  assert.equal(buildStepReport('pack', {status: 3, stderr: ''}).failure,
    'Private Character pack failed; no running Profile was modified (exit 3)');
  assert.equal(buildStepReport('pack', {status: null, stderr: null, error: Error('spawn ENOENT')}).failure,
    'Private Character pack failed; no running Profile was modified: spawn ENOENT');
});

test('the Office skill uses the Python that comes with DSH, when this Host has one',()=>{
 const {officeRows}=require('../scripts/portable.cjs'),resources=fs.mkdtempSync(path.join(os.tmpdir(),'resources-')),runtime=path.join(resources,'runtime/primary-runtime');
 assert.deepEqual(officeRows(resources,'/home'),[]);fs.mkdirSync(runtime,{recursive:true});fs.writeFileSync(path.join(runtime,'runtime.json'),'{}');
 assert.deepEqual(officeRows(resources,'/home'),[{id:'workspace-dependencies',disabled:false,config:{source:runtime,root:path.join('/home','dsh-runtimes','dsh-primary-runtime')}},{id:'skill-office',config:{pythonEnvironment:'workspace-dependencies'}}]);
});
test('computer use is off unless the config turns it on',()=>{
 const {computerUseRows}=require('../scripts/portable.cjs');
 for(const c of [{},{computerUse:{enabled:false}}])assert.deepEqual(computerUseRows(c),[{id:'ui-cua',config:{enabled:false}}]);
 assert.deepEqual(computerUseRows({computerUse:{enabled:true}}),[],'DSH keeps its own default');
 for(const computerUse of [true,{enabled:'yes'},{}])assert.throws(()=>computerUseRows({computerUse}),/computerUse/);
});

test('the skills folder is found beside the config and must exist',()=>{
 const {skillsFolder}=require('../scripts/portable.cjs'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'skills-'));
 try{
  assert.deepEqual(skillsFolder({},dir),{});
  assert.throws(()=>skillsFolder({skillsDirectory:'skills'},dir),/skillsDirectory/);
  fs.mkdirSync(path.join(dir,'skills'));
  assert.deepEqual(skillsFolder({skillsDirectory:'skills'},dir),{skillsDirectory:path.join(dir,'skills')});
  fs.writeFileSync(path.join(dir,'file'),'x');
  for(const skillsDirectory of ['file','',7])assert.throws(()=>skillsFolder({skillsDirectory},dir),/skillsDirectory/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('only explicitly managed profiles opt into role switching',()=>{
 const {managerLayout}=require('../scripts/portable.cjs');
 assert.equal(managerLayout({},'/tmp/home'),null);
 assert.equal(managerLayout({characterManager:{enabled:false}},'/tmp/home'),null);
 assert.throws(()=>managerLayout({characterManager:true},'/tmp/home'),/boolean/);
 const c={characterManager:{enabled:true},characterId:'a',userName:'test',rules:{system:'system',reminder:'reminder'}};
 if(process.platform!=='darwin')return assert.throws(()=>managerLayout(c,'home'),/macOS/);
 const layout=managerLayout(c,'/tmp/home');
 assert.equal(layout.initial,'/tmp/home/data/character-a');
 assert.equal(layout.current,'/tmp/home/data/character-current');
 assert.equal(layout.account,'/tmp/home/data/account');
 for(const change of [{characterId:'current'},{characterId:'../outside'},{dataDirectory:'../other'},{rules:{}}]){
  assert.throws(()=>managerLayout({...c,...change},'/tmp/home'));
 }
});

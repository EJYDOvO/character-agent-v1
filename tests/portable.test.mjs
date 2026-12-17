import test from 'node:test';
import assert from 'node:assert/strict';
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

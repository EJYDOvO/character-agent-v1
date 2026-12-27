import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import yaml from 'js-yaml';
import {appendUpload, archiveCharacter, beginUpload, characterDir, importCharacter} from '../packages/character-manager/registry.mjs';
import {REQUEST_FILE, RESULT_FILE} from '../packages/character-manager/switch.mjs';
import {DELIVERY_MS, HOLD_MS, Switcher, WAIT_FILE, WAIT_MS} from '../packages/character-manager/switcher.mjs';
import {switchCommand} from '../packages/character-manager/command.mjs';

const START = Date.parse('2026-12-27T10:00:00Z');
const CARD = {spec: 'chara_card_v3', spec_version: '3.0', data: {name: '小夜', description: '一个人。', personality: '', scenario: '', mes_example: ''}};
const task = (id, kind = 'background') => ({kind, id, title: '任务' + id, startedAt: null});

function world(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'switcher-')); t.after(() => fs.rmSync(base, {recursive: true, force: true}));
  const root = path.join(base, 'data'), maintenanceDirectory = path.join(root, 'maintenance'), featuresFile = path.join(base, 'features.json'); fs.mkdirSync(maintenanceDirectory, {recursive: true});
  const add = id => { const uploadId = beginUpload(root); appendUpload(root, uploadId, 0, Buffer.from(JSON.stringify(CARD)).toString('base64')); importCharacter(root, {uploadId, id, parseYaml: text => yaml.load(text)}); };
  const point = id => { const link = path.join(root, 'character-current'); fs.rmSync(link, {force: true}); fs.symlinkSync(characterDir(root, id), link, 'junction'); };
  add('a'); fs.writeFileSync(path.join(characterDir(root, 'a'), 'binding.json'), JSON.stringify({appId: 'app', ownerId: 'owner', projectId: 'p', characterId: 'a'})); point('a'); add('b');
  const w = {root, now: START, tasks: [], reminders: [], pending: 0, stops: 0, held: () => false, onStop: () => { w.tasks = []; }, point,
    file: name => path.join(maintenanceDirectory, name), has: name => fs.existsSync(path.join(maintenanceDirectory, name)), read: name => JSON.parse(fs.readFileSync(path.join(maintenanceDirectory, name), 'utf8')),
    watchdog(on = true) { fs.writeFileSync(featuresFile, JSON.stringify({watchdog: {enabled: on}})); fs.writeFileSync(w.file('watchdog-state.json'), JSON.stringify({checkedAt: new Date(w.now).toISOString()})); },
    start: () => new Switcher({root, maintenanceDirectory, featuresFile, now: () => w.now, work: {hold: held => { w.held = held; }, tasks: async () => w.tasks, stop: async () => { w.stops++; await w.onStop(); }, reminders: async () => w.reminders, pendingOutbox: () => w.pending}}),
    // Time passes and the watchdog has checked in again.
    async later(switcher, ms) { w.now += ms; w.watchdog(); await switcher.tick(); }};
  w.watchdog(); return w;
}

test('nothing running: the switch is requested at once, with the revision that was shown', async t => {
  const w = world(t), s = w.start(); w.reminders = [{id: 'r', title: null, nextAt: 'x'}]; w.pending = 1;
  const seen = await s.preflight(); assert.deepEqual({...seen, revision: ''}, {tasks: [], reminders: w.reminders, pendingOutbox: 1, revision: '', waiting: null}); assert(!w.has(REQUEST_FILE), 'looking changes nothing');
  const done = await s.switch({id: 'b', revision: seen.revision}); assert.equal(done.status, 'requested'); assert.deepEqual([w.read(REQUEST_FILE).target, w.read(REQUEST_FILE).previous], ['b', 'a']); assert.equal(w.stops, 0); assert(w.held(), 'no new work until the Host stops'); w.now += HOLD_MS; assert(!w.held(), 'a request nobody takes blocks no longer'); w.now -= HOLD_MS; fs.rmSync(w.file(REQUEST_FILE)); assert(!w.held(), 'refused: free again');
});

test('work that started or ended after the Owner looked asks again; running work needs a choice', async t => {
  const w = world(t), s = w.start(), idle = (await s.preflight()).revision; w.tasks = [task('1')];
  for (const policy of [undefined, 'wait', 'cancel']) await assert.rejects(s.switch({id: 'b', revision: idle, policy}), /Revision conflict/);
  const {revision} = await s.preflight(); await assert.rejects(s.switch({id: 'b', revision}), /请选择/); await assert.rejects(s.switch({id: 'b', revision, policy: 'force'}), /切换方式/); await assert.rejects(s.switch({id: 'b', policy: 'cancel'}), /Revision conflict/);
  w.tasks = [task('1'), task('2', 'executor')]; await assert.rejects(s.switch({id: 'b', revision, policy: 'cancel'}), /Revision conflict/); assert.deepEqual([w.stops, w.has(REQUEST_FILE), w.has(WAIT_FILE)], [0, false, false]);
  const both = (await s.preflight()).revision; w.tasks.reverse(); assert.equal((await s.preflight()).revision, both, 'the order does not matter'); w.tasks = [task('1', 'executor'), task('2')]; assert.notEqual((await s.preflight()).revision, both);
});

test('stopping: the request is written only after everything stopped, and nothing is stopped for a switch that cannot happen', async t => {
  const w = world(t), s = w.start(); w.tasks = [task('1')]; const {revision} = await s.preflight(), stop = () => s.switch({id: 'b', revision, policy: 'cancel'});
  w.onStop = () => { throw Error('A background task has not stopped yet'); }; await assert.rejects(stop(), /not stopped yet/); assert(!w.has(REQUEST_FILE)); assert(!w.held(), 'free again when it fails');
  w.onStop = () => { w.tasks = [task('new')]; }; await assert.rejects(stop(), /没有停下来/); assert(!w.has(REQUEST_FILE)); assert.equal(w.stops, 2);
  w.tasks = [task('1')]; w.watchdog(false); await assert.rejects(stop(), /watchdog/); w.watchdog(); await assert.rejects(s.switch({id: 'absent', revision, policy: 'cancel'}), /未注册/); await assert.rejects(s.switch({id: 'a', revision, policy: 'cancel'}), /当前角色/); assert.equal(w.stops, 2);
  w.onStop = () => { assert(w.held(), 'held before anything is stopped'); assert(!w.has(REQUEST_FILE), 'not before the end'); w.tasks = []; }; assert.equal((await stop()).status, 'requested'); assert.equal(w.stops, 3);
});

test('waiting: goes on after a Host restart, gives the last results time to be sent, then asks once', async t => {
  const w = world(t); let s = w.start(); w.tasks = [task('1')]; const {revision} = await s.preflight();
  const wait = await s.switch({id: 'b', revision, policy: 'wait'}); assert.deepEqual(wait, {status: 'waiting', target: 'b', expiresAt: START + WAIT_MS}); assert.deepEqual([w.has(REQUEST_FILE), w.stops], [false, 0]);
  await w.later(s, 5000); assert(!w.has(REQUEST_FILE)); s = w.start(); assert.equal(s.waiting().target, 'b'); assert.equal((await s.preflight()).waiting.target, 'b');
  w.tasks = []; w.pending = 1; await w.later(s, 5000); assert(!w.has(REQUEST_FILE), 'the result is still on its way'); w.tasks = [task('2')]; await w.later(s, DELIVERY_MS); w.tasks = []; await w.later(s, 5000); assert(!w.has(REQUEST_FILE), 'the time starts again after new work');
  w.pending = 0; await w.later(s, 5000); assert.equal(w.read(REQUEST_FILE).target, 'b'); assert.equal(s.waiting(), null); fs.rmSync(w.file(REQUEST_FILE)); await w.later(s, 5000); assert(!w.has(REQUEST_FILE), 'only once');
  w.tasks = [task('3')]; await s.switch({id: 'b', revision: (await s.preflight()).revision, policy: 'wait'}); w.tasks = []; w.pending = 1; await w.later(s, 0); assert(!w.has(REQUEST_FILE)); await w.later(s, DELIVERY_MS); assert(w.has(REQUEST_FILE), 'messages that cannot be sent do not block for ever');
});

test('waiting ends after a day, when the Owner gives up, when the character changed, or when the Owner stops the work', async t => {
  const w = world(t), s = w.start(); w.tasks = [task('1')]; const {revision} = await s.preflight(), wait = () => s.switch({id: 'b', revision, policy: 'wait'});
  await wait(); await w.later(s, WAIT_MS - 1); assert(s.waiting()); await w.later(s, 1); assert.equal(s.waiting(), null); const result = w.read(RESULT_FILE); assert.deepEqual([result.ok, result.target], [false, 'b']); assert.match(result.reason, /24 小时/); assert(!w.has(REQUEST_FILE));
  await wait(); assert.deepEqual(await s.cancelWait(), {ok: true}); assert.deepEqual(await s.cancelWait(), {ok: false}); w.tasks = []; await w.later(s, 5000); assert(!w.has(REQUEST_FILE));
  w.tasks = [task('1')]; await wait(); w.point('b'); w.tasks = []; await w.later(s, 5000); assert.equal(s.waiting(), null); assert(!w.has(REQUEST_FILE), 'no second switch'); w.point('a');
  w.tasks = [task('1')]; await wait(); assert.equal((await s.switch({id: 'b', revision, policy: 'cancel'})).status, 'requested'); assert(!w.has(WAIT_FILE), 'the wait is replaced');
});

test('a waiting switch the watchdog or the target refuses says why and tries again; an unusable record switches nobody', async t => {
  const w = world(t), s = w.start(); w.tasks = [task('1')]; const {revision} = await s.preflight(); await s.switch({id: 'b', revision, policy: 'wait'}); w.tasks = [];
  w.watchdog(false); await s.tick(); assert.match(s.waiting().problem, /watchdog/); assert(!w.has(REQUEST_FILE)); assert(!w.held()); await w.later(s, 5000); assert(w.has(REQUEST_FILE)); fs.rmSync(w.file(REQUEST_FILE));
  for (const text of ['{broken', 'null', '{}', JSON.stringify({target: 'b', previous: 'a'})]) { fs.writeFileSync(w.file(WAIT_FILE), text); assert.equal(s.waiting(), null, text); await w.later(s, 5000); assert(!w.has(REQUEST_FILE), text); }
});

test('/switch in QQ: lists, switches, shows running work first and never stops work that was not shown', async t => {
  const w = world(t), s = w.start(), characters = () => [{id: 'a', name: '小夜', current: true}, {id: 'b', name: 'Bryn'}, {id: 'bad', name: 'bad', error: 'x'}, {id: 'old', name: 'old', archived: true}];
  const command = switchCommand({characters, switcher: s}), say = (...args) => command({args});
  assert.match(await say(), /当前角色：小夜[\s\S]*b（Bryn）/); assert(!/old|bad/.test(await say())); for (const args of [['b', 'now'], ['b', 'constructor'], ['b', 'wait', 'x']]) assert.match(await say(...args), /^用法/); assert.match(await say('old'), /没有这个角色/); assert.match(await say('off'), /没有等待/);
  w.tasks = [task('1'), task('2', 'executor')]; const list = await say('b'); assert.match(list, /2 项任务[\s\S]*任务1（后台任务）[\s\S]*任务2（执行者）[\s\S]*\/switch b wait[\s\S]*\/switch b cancel/); assert(!w.has(REQUEST_FILE));
  w.tasks = [...w.tasks, task('3')]; const changed = await say('b', 'cancel'); assert.match(changed, /有变化[\s\S]*任务3/); assert.equal(w.stops, 0);
  assert.match(await say('b', 'wait'), /完成后切换到 Bryn/); assert.match(await say(), /等任务完成后会切换到 Bryn/); assert.match(await say('off'), /不切换了/); assert.equal(s.waiting(), null);
  assert.match(await say('b', 'cancel'), /3 项任务/, 'the list is shown again after a choice was used'); assert.equal(w.stops, 0); w.reminders = [{id: 'r', nextAt: 'x'}]; assert.match(await say('b', 'cancel'), /正在切换到 Bryn[\s\S]*1 条提醒/); assert.equal(w.stops, 1); assert(w.has(REQUEST_FILE));
  assert.match(await say('b'), /没有切换：已有一个切换请求/);
  const fresh = switchCommand({characters, switcher: s}); w.tasks = [task('9')]; assert.match(await fresh({args: ['b', 'cancel']}), /1 项任务/, 'a choice without the list shows the list'); assert.equal(w.stops, 1);
});

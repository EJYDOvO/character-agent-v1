import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {statusReader} from '../packages/character-console/status.mjs';
import {sessionOwners} from '../packages/character-console/owners.mjs';

const NOW = Date.UTC(2026, 11, 26, 4);
const temp = t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-console-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
};
const task = {id: 'task-1', title: '日报', prompt: 'PROMPT_SECRET', revision: 3, state: 'active', executionState: 'running', scope: {characterId: 'ayla'},
  schedule: {status: 'active', scheduledAt: '2026-12-27T00:00:00Z', prompt: 'PROMPT_SECRET'}, deliveryAttention: [{runId: 'r0', attention: 'unknown'}],
  runs: [{id: 'r0', status: 'completed', occurrenceAt: 'x0'}, {id: 'r1', status: 'running', occurrenceAt: 'x1', startedAt: 's1', result: 'RESULT_SECRET'}]};
function sources(over = {}) {
  return {
    now: () => NOW, startedAt: NOW - 5000, timeZone: 'UTC',
    identity: () => ({conversationScope: () => ({characterId: 'ayla'}), gateway: () => ({attached: true, connection: 'ready', changedAt: 'c'}),
      deliveryAttention: () => [{id: 'long-task:r0', kind: 'task_completed', status: 'unknown', at: 'a', attention: 'unknown'}], missedReminders: () => [{id: 'schedule:1', status: 'sent', at: 'b', dueAt: 'a'}]}),
    longTasks: () => ({overview: async () => [task]}),
    usage: async () => ({rows: [{hour: NOW / 3600000, provider: 'p', model: 'm', calls: 1, unreported: 0, input: 7, output: 1, cacheRead: 0, cacheWrite: 0, sessionId: 's', characterId: 'ayla', taskId: null, kind: 'chat', background: false, delegated: false},
      {hour: NOW / 3600000 - 48, provider: 'p', model: 'm', calls: 1, unreported: 0, input: 100, output: 1, cacheRead: 0, cacheWrite: 0, sessionId: 's', characterId: 'ayla', taskId: null, kind: 'chat', background: false, delegated: false}],
    sessions: 1, pending: 0, unreadable: 0}),
    ...over,
  };
}

test('one call reports Host, QQ, character, tasks, abnormal deliveries and usage', async () => {
  const s = await statusReader(sources())();
  assert.equal(s.observedAt, new Date(NOW).toISOString());
  assert.deepEqual(s.host, {state: 'ok', pid: process.pid, startedAt: new Date(NOW - 5000).toISOString()});
  assert.deepEqual(s.qq, {state: 'ok', attached: true, connection: 'ready', changedAt: 'c'});
  assert.deepEqual(s.character, {state: 'ok', id: 'ayla'});
  assert.deepEqual(s.tasks, {state: 'ok', total: 1, running: 1, items: [{id: 'task-1', title: '日报', revision: 3, state: 'running', schedule: 'active', nextAt: '2026-12-27T00:00:00Z', lastRun: {id: 'r1', status: 'running', occurrenceAt: 'x1', startedAt: 's1', endedAt: null}, attention: 1}]});
  const checked = {...task, runs: [{id: 'r2', status: 'completed', occurrenceAt: 'x2', verification: {outcome: 'passed', evidence: 'RESULT_SECRET'}}]}, c = await statusReader(sources({longTasks: () => ({overview: async () => [checked]})}))();
  assert.equal(c.tasks.items[0].lastRun.verification, 'passed'); assert(!JSON.stringify(c).includes('RESULT_SECRET'), 'the verdict without its evidence');
  assert.deepEqual(s.deliveries, {state: 'ok', items: [{id: 'long-task:r0', kind: 'task_completed', status: 'unknown', at: 'a', attention: 'unknown'}], missed: [{id: 'schedule:1', status: 'sent', at: 'b', dueAt: 'a'}]});
  assert.equal(s.usage.today.input, 7);
  assert.deepEqual([s.usage.date, s.usage.sessions, s.usage.pending], ['2026-12-26', 1, 0]);
  assert(!/SECRET/.test(JSON.stringify(s)), 'no instruction, result or message text');
});

test('a missing or failing service marks only its own part unavailable', async () => {
  const missing = await statusReader(sources({longTasks: () => undefined, identity: () => undefined}))();
  assert.deepEqual([missing.host.state, missing.usage.state], ['ok', 'ok']);
  for (const part of ['qq', 'character', 'deliveries', 'tasks']) assert.deepEqual(missing[part], {state: 'unavailable', reason: 'not_loaded'}, part);
  const failing = await statusReader(sources({usage: async () => { throw Error('/Users/x/secret'); }, longTasks: () => ({overview: async () => { throw Error('Long tasks disabled'); }})}))();
  assert.deepEqual(failing.usage, {state: 'unavailable', reason: 'failed'});
  assert.deepEqual(failing.tasks, {state: 'unavailable', reason: 'failed'});
  assert.equal(failing.qq.state, 'ok');
  assert(!JSON.stringify(failing).includes('/Users/x'));
});

test('a part that never answers does not hold the others back', async () => {
  const s = await statusReader(sources({longTasks: () => ({overview: () => new Promise(() => {})}), waitMs: 20}))();
  assert.deepEqual(s.tasks, {state: 'unavailable', reason: 'timeout'});
  assert.equal(s.deliveries.state, 'ok');
});

function characterData(dir, characterId, sessions) {
  fs.mkdirSync(dir, {recursive: true});
  fs.writeFileSync(path.join(dir, 'binding.json'), JSON.stringify({characterId, appId: 'APP', ownerId: 'OWNER'}));
  const db = new DatabaseSync(path.join(dir, 'coordination.sqlite'));
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE qq_bindings(session TEXT PRIMARY KEY,conversation TEXT NOT NULL,preset TEXT NOT NULL)');
  for (const id of sessions) db.prepare('INSERT INTO qq_bindings VALUES(?,?,?)').run(id, 'c', 'character');
  return db;
}

test('Sessions of every character are recognised from its own binding records, read only', t => {
  const root = temp(t), live = characterData(path.join(root, 'character-ayla'), 'ayla', ['a1', 'a2']);
  characterData(path.join(root, 'character-bryn'), 'bryn', ['b1']).close();
  fs.symlinkSync(path.join(root, 'character-ayla'), path.join(root, 'character-current'), 'junction');
  fs.mkdirSync(path.join(root, 'character-new')); fs.mkdirSync(path.join(root, 'account'));
  fs.mkdirSync(path.join(root, 'character-bad')); fs.writeFileSync(path.join(root, 'character-bad/binding.json'), '{'); fs.writeFileSync(path.join(root, 'character-bad/coordination.sqlite'), 'x');
  const before = fs.readdirSync(path.join(root, 'character-bryn')).sort();
  assert.deepEqual([...sessionOwners({directory: path.join(root, 'character-current'), root})].sort(), [['a1', 'ayla'], ['a2', 'ayla'], ['b1', 'bryn']]);
  assert.deepEqual(fs.readdirSync(path.join(root, 'character-bryn')).sort(), before);
  live.prepare('INSERT INTO qq_bindings VALUES(?,?,?)').run('a3', 'c', 'character');
  const seen = sessionOwners({directory: path.join(root, 'character-ayla')}).get('a3');
  live.close(); // before the directory is removed: Windows refuses to delete an open file
  assert.equal(seen, 'ayla', 'the running character is read while its database is open');
});

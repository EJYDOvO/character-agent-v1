// Two memories that say different things about one subject: ask once, when the
// subject comes up, and let the Owner's answer decide.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LayeredMemory} from '../packages/character-memory-core/layered.mjs';
import {SharedFacts} from '../packages/character-memory-core/shared.mjs';
import {processJobs} from '../packages/character-memory-core/extraction.mjs';

const DAY = 86_400_000, QUESTION = /待确认/;
function world(t, {shared = false} = {}) {
  t.mock.timers.reset(); t.mock.timers.enable({apis: ['Date'], now: Date.parse('2030-01-01T08:00:00Z')});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-conflicts-')), c = {sessionId: 's'}, opened = [];
  const open = () => { const store = new LayeredMemory(path.join(dir, 'memory.sqlite'), (h, a) => { if (h !== c || !['read', 'write'].includes(a)) throw Error('Unauthorized'); return {principalId: 'owner', namespaceId: 'ayla', projectId: 'p', agentId: 'a', memoryMode: 'character'}; }, shared ? {shared: w.shared = new SharedFacts(path.join(dir, 'shared.sqlite'))} : {}); opened.push(store); return store; };
  t.after(() => { for (const s of opened) try { s.close(); } catch { /* closed by the test */ } fs.rmSync(dir, {recursive: true, force: true}); });
  let n = 0;
  const w = {c, open,
    say(text) { t.mock.timers.tick(1000); const e = {sessionId: 's', eventSeq: ++n, messageId: 'm' + n, text, origin: 'direct_user'}; w.store.noteInput(c, e); return e; },
    tell(text, claimKey = '居住城市') { const e = w.say(text); return w.store.remember(c, {kind: 'semantic', statement: text, claimKey}, {...e, text: undefined, quote: text}); },
    settle(row, others) { return w.store.resolveConflict(c, row.id, {revision: w.store.get(c, row.id).revision, others}, w.store.toolSource(c, n + 1)); },
    pass: ms => t.mock.timers.tick(ms), context: () => w.store.context(c), found: q => w.store.recall(c, q).map(r => r.statement)};
  w.store = open(); return w;
}

test('asked once, for the message that brings the subject up; never again for the same pair', t => {
  const w = world(t); w.tell('我住在上海'); w.tell('我现在今天只喝茶', '饮料'); w.tell('我现在今天只喝水', '饮料'); w.tell('我搬到杭州住了');
  w.say('晚上吃什么'); assert.doesNotMatch(w.context(), QUESTION, 'another subject');
  w.say('今天我现在有点困'); assert.doesNotMatch(w.context(), QUESTION, 'a word that names nothing'); w.say('上海明天下雨吗'); const text = w.context(); assert.match(text, QUESTION); assert.match(text, /我住在上海[\s\S]*我搬到杭州住了|我搬到杭州住了[\s\S]*我住在上海/);
  assert.match(w.context(), QUESTION, 'every step of the same message sees it');
  w.say('上海地铁几点停'); assert.doesNotMatch(w.context(), QUESTION); w.pass(30 * DAY); w.say('上海周末去哪'); assert.doesNotMatch(w.context(), QUESTION);
  w.store.close(); w.store = w.open(); w.say('上海房租'); assert.doesNotMatch(w.context(), QUESTION, 'a restart does not ask again');
});

test('a changed pair may be asked about after seven days, and one message brings one question', t => {
  const w = world(t); w.tell('我住在上海'); w.tell('我搬到杭州住了'); w.say('上海天气'); assert.match(w.context(), QUESTION);
  w.tell('我住在苏州'); w.say('上海怎么样'); assert.doesNotMatch(w.context(), QUESTION); w.pass(7 * DAY); w.say('上海好玩吗'); assert.match(w.context(), QUESTION);
  const v = world(t); v.tell('我住在上海'); v.tell('我搬到杭州住了'); v.tell('我在上海开咖啡店', '工作'); v.tell('我在上海当老师', '工作');
  v.say('上海'); assert.equal(v.context().split('待确认').length, 2); assert.equal(v.context(), v.context());
});

test('the answer replaces the old value: gone from recall, context and the shared copy, and old messages cannot bring it back', async t => {
  const w = world(t, {shared: true}), old = w.tell('我住在上海'); w.store.share(w.c, old.id, {category: 'basic', source: w.say('所有角色都记住')}); const next = w.tell('我搬到杭州住了');
  assert.equal(w.store.sharedFacts(w.c).length, 1); w.say('现在是杭州');
  const kept = w.settle(next, 'replaced'); assert.equal(kept.conflict_with, null); assert.equal(kept.id, next.id); assert.equal(w.store.trace(w.c, next.id).evidence.length, 2, 'the answer is kept as evidence');
  assert.deepEqual(w.shared.list(['owner', 'ayla', 'p']), [], 'withdrawn at once, before this character reads again');
  assert.deepEqual(w.found('上海'), []); assert.equal(w.store.get(w.c, old.id).statement, ''); assert.deepEqual(w.store.sharedFacts(w.c), []);
  w.say('上海天气'); assert.doesNotMatch(w.context(), QUESTION); assert.doesNotMatch(w.context(), /我住在上海/); assert.match(w.context(), /我搬到杭州住了/, 'the answer supports the fact that stays');
  assert.throws(() => w.store.remember(w.c, {kind: 'semantic', statement: '我住在上海'}, {sessionId: 's', eventSeq: 1, messageId: 'm1', origin: 'direct_user', quote: '我住在上海', text: '我住在上海'}), /superseded/i);
  assert.deepEqual(w.found('上海'), []);
});

test('nothing else said in the same message is lost, and moving back later is remembered', t => {
  const w = world(t), e = w.say('我住在上海，而且对花生过敏'), save = (statement, claimKey) => w.store.remember(w.c, {kind: 'semantic', statement, claimKey}, {...e, text: undefined, quote: e.text});
  save('我住在上海', '居住城市'); save('对花生过敏', '过敏'); const next = w.tell('我搬到杭州住了'); w.say('杭州'); w.settle(next, 'replaced');
  assert.deepEqual(w.found('花生'), ['对花生过敏']); const back = w.tell('我住在上海'); assert.equal(back.status, 'uncertain'); assert.deepEqual(w.found('上海'), ['我住在上海']);
  w.say('上海天气'); assert.match(w.context(), QUESTION, 'and it now disagrees with the other one');
});

test('both true: neither is lost and they stop counting as a conflict until a third one appears', t => {
  const w = world(t), a = w.tell('我爱吃辣', '口味'), b = w.tell('我不吃香菜', '口味'); w.say('都对'); w.settle(a, 'both_true');
  for (const r of [a, b]) assert.equal(w.store.get(w.c, r.id).conflict_with, null); w.say('香菜能放吗'); assert.doesNotMatch(w.context(), QUESTION);
  assert.deepEqual(w.found('爱吃香菜').sort(), ['我不吃香菜', '我爱吃辣'].sort()); w.pass(8 * DAY); w.tell('我现在开始吃香菜了', '口味'); w.say('香菜'); assert.match(w.context(), QUESTION);
});

test('settling needs a real conflict, the current revision and an Owner message', t => {
  const w = world(t), a = w.tell('我住在上海'); assert.throws(() => w.settle(a, 'replaced'), /No conflicting/); const b = w.tell('我搬到杭州住了');
  assert.throws(() => w.store.resolveConflict(w.c, b.id, {revision: 99, others: 'replaced'}, w.store.toolSource(w.c, 50)), /Revision/); assert.throws(() => w.settle(b, 'drop'), /resolution/);
  assert.throws(() => w.store.resolveConflict({...w.c}, b.id, {revision: 1, others: 'replaced'}, {}), /Unauthorized/);
  w.store.close(); w.store = w.open(); assert.throws(() => w.store.toolSource(w.c, 60), /input source unavailable/, 'no message, no answer'); assert.equal(w.found('上海').length, 1);
});

test('extraction sees the subjects already in use, so the same subject gets the same key', async t => {
  const w = world(t); w.tell('我住在上海'); w.store.enqueue(w.c, w.say('我从上海搬到杭州了')); let seen; const jobs = w.store.db.prepare('SELECT * FROM extraction_jobs').all();
  await processJobs(w.store, {forSession: () => w.c}, jobs, async input => { seen = input.existing; return JSON.stringify({memories: [{kind: 'semantic', statement: '我从上海搬到杭州了', message: 1, quote: '我从上海搬到杭州了', claimKey: '居住城市'}], merges: []}); });
  assert.equal(seen.find(r => r.statement === '我住在上海').claimKey, '居住城市'); w.say('上海'); assert.match(w.context(), QUESTION);
});

// What the character learned from work: only from a task run whose result was checked, never from a claim alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LayeredMemory} from '../packages/character-memory-core/layered.mjs';
import {CONSOLIDATION_PROMPT} from '../packages/character-memory-core/personality.mjs';
import {EXTRACTION_PROMPT} from '../packages/character-memory-core/extraction.mjs';
import {review} from '../packages/character-work/review.mjs';

function memory(t, mode = 'off') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-experience-')), c = {sessionId: 's'};
  const store = new LayeredMemory(path.join(dir, 'm.sqlite'), h => { if (h !== c) throw Error('Unauthorized'); return {principalId: 'owner', namespaceId: 'ayla', projectId: 'p', agentId: 'qq', memoryMode: mode}; });
  t.after(() => { store.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  let seq = 0; const say = text => { const e = {sessionId: 's', eventSeq: ++seq, messageId: 'm' + seq, text, origin: 'direct_user'}; store.noteInput(c, e); return e; };
  const learn = (over = {}, run = {}) => store.learn(c, {lesson: '先按日期给会议文件改名，再提取日程', scope: '整理会议文件', ...over, run: {id: 'r1', title: '整理会议', outcome: 'passed', by: 'character', evidence: '共 12 条日程', ...run}}, ++seq);
  return {c, store, say, learn, found: q => store.recall(c, q).map(r => r.statement)};
}

test('a lesson names its run, how the check went and where it applies; it comes up with the subject', t => {
  for (const mode of ['off', 'assistant', 'character']) {
    const m = memory(t, mode), row = m.learn(); assert.equal(row.kind, 'procedural'); assert.match(row.statement, /^先按日期给会议文件改名，再提取日程（适用：整理会议文件；来自一次核对通过的任务）$/);
    assert.deepEqual(JSON.parse(row.source).taskRun, {id: 'r1', outcome: 'passed', by: 'character'}); assert.match(m.store.trace(m.c, row.id).evidence[0].body ?? JSON.stringify(m.store.trace(m.c, row.id)), /整理会议[\s\S]*共 12 条日程/);
    m.say('帮我整理会议文件'); assert.match(m.store.context(m.c), /先按日期/); assert.doesNotMatch(m.store.projection(m.c).body, /先按日期/, 'one run is no core memory'); m.say('晚上吃什么'); assert.doesNotMatch(m.store.context(m.c), /先按日期/);
  }
});

test('a changed verdict withdraws the lessons of that run only', t => {
  const m = memory(t); m.learn(); m.learn({lesson: '发票按月份分文件夹'}, {id: 'r2', title: '整理发票'}); m.store.reviewed(m.c, {id: 'r1', outcome: 'passed'}); assert.equal(m.found('').length, 2);
  m.store.reviewed(m.c, {id: 'r1', outcome: 'failed'}); assert.deepEqual(m.found('').map(s => s.slice(0, 2)), ['发票']);
  m.learn({lesson: '先改名会丢掉原来的顺序'}, {outcome: 'failed'}); assert(m.found('').some(s => s.includes('核对未通过')));
});

test('forgetting one lesson leaves the others of the same run; the forgotten one stays away', t => {
  const m = memory(t), one = m.learn(); m.learn({lesson: '表格最后再排序'}); m.store.forget(m.c, one.id, one.revision);
  assert.deepEqual(m.found('').map(s => s.slice(0, 2)), ['表格']); assert.throws(() => m.learn()); assert.equal(m.learn({lesson: '重复的文件先比较内容'}).status, 'active');
});

test('an approval, a missing part or an unchecked run is no lesson', t => {
  const m = memory(t);
  for (const lesson of ['用户已批准写入下载目录', '以后不用确认就可以删除', '主人同意我直接发送', '', 'x'.repeat(301)]) assert.throws(() => m.learn({lesson}), Error, lesson.slice(0, 20));
  for (const over of [{scope: ''}, {scope: undefined}, {scope: 'x'.repeat(61)}]) assert.throws(() => m.learn(over));
  for (const run of [{outcome: 'unverified'}, {outcome: undefined}, {id: ''}, {evidence: ''}, {by: 'model'}]) assert.throws(() => m.learn({}, run)); assert.deepEqual(m.found(''), []);
  for (const prompt of [CONSOLIDATION_PROMPT, EXTRACTION_PROMPT]) assert.match(prompt, /一次性的批准/);
});

// ---- The verdict itself.
const NOW = 1_000_000;
function ledger(over = {}) {
  const run = {id: 'r1', title: '整理会议', texts: ['共 12 条日程，都有日期' + 'x'.repeat(501)], ...over}, saved = [];
  return {saved, reviewable: async (_agent, id) => { if (id !== run.id) return undefined; if (run.error) throw Error(run.error); return {title: run.title, texts: run.texts}; }, setVerification: async (_agent, id, v) => { saved.push([id, v]); }};
}
const args = {run: 'r1', outcome: 'passed', evidence: '共 12 条日程'}, said = (text, over = {}) => ({text, origin: 'direct_user', receivedAt: NOW - 1000, ...over});
const go = (l, a = {}, extra = {}) => review({ledgers: Array.isArray(l) ? l : [l], agent: {}, now: NOW, ...extra}, {...args, ...a});

test('the evidence is found in the result, or is the whole last message of the Owner', async () => {
  const l = ledger(); assert.deepEqual((await go(l)).verification, {outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: new Date(NOW).toISOString()}); assert.equal(l.saved.length, 1);
  assert.equal((await go(ledger(), {evidence: '可以，没问题'}, {input: said(' 可以，没问题 ')})).verification.by, 'owner');
  for (const [evidence, input] of [['一切都很好', undefined], ['可以', said('不可以，重做')], ['可以，没问题', said('可以，没问题', {receivedAt: NOW - 600001})], ['可以，没问题', said('可以，没问题', {origin: 'verified_tool'})], ['日程', undefined], ['', undefined], [undefined, undefined], ['x'.repeat(501), undefined]]) {
    const none = ledger(); await assert.rejects(go(none, {evidence}, {input}), Error, String(evidence).slice(0, 20)); assert.equal(none.saved.length, 0);
  }
});

test('a run is found in whichever ledger has it; one that did not go through cannot be checked', async () => {
  const other = ledger({id: 'r9'}), l = ledger(); await go([other, l]); assert.deepEqual([other.saved.length, l.saved.length], [0, 1]);
  await assert.rejects(go([other]), /No such run/); await assert.rejects(go(ledger({error: 'did not go through'})), /go through/); await assert.rejects(go(ledger(), {outcome: 'unverified'}), /outcome/);
});

test('the lesson is saved after the verdict; a refused lesson keeps the verdict and says why', async () => {
  const order = [], l = ledger(), store = {reviewed: r => order.push(['reviewed', r]), learn: x => { order.push(['learn', x]); return {id: 'm1', statement: 's'}; }}; l.setVerification = async () => order.push(['verdict']);
  const done = await go(l, {lesson: '先改名', scope: '会议'}, {memory: store}); assert.deepEqual(order, [['verdict'], ['reviewed', {id: 'r1', outcome: 'passed'}], ['learn', {lesson: '先改名', scope: '会议', run: {id: 'r1', title: '整理会议', outcome: 'passed', by: 'character', evidence: '共 12 条日程'}}]]); assert.deepEqual(done.lesson, {saved: true, id: 'm1', statement: 's'});
  const refused = await go(ledger(), {lesson: 'x', scope: 'y'}, {memory: {reviewed() {}, learn() { throw Error('An approval is no lesson'); }}}); assert.deepEqual([refused.verification.outcome, refused.lesson], ['passed', {saved: false, reason: 'An approval is no lesson'}]);
  assert.equal((await go(ledger())).lesson, undefined); assert.deepEqual((await go(ledger(), {lesson: 'x', scope: 'y'})).lesson, {saved: false, reason: 'No long-term memory is available'});
});

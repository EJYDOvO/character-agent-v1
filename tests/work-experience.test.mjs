// What the character learned from work: only from a task run whose result was checked, never from a claim alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LayeredMemory} from '../packages/character-memory-core/layered.mjs';
import {CONSOLIDATION_PROMPT} from '../packages/character-memory-core/personality.mjs';
import {EXTRACTION_PROMPT} from '../packages/character-memory-core/extraction.mjs';
import {review, verdictOf} from '../packages/character-work/review.mjs';

function memory(t, mode = 'off') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-experience-')), c = {sessionId: 's'};
  const store = new LayeredMemory(path.join(dir, 'm.sqlite'), h => { if (h !== c) throw Error('Unauthorized'); return {principalId: 'owner', namespaceId: 'ayla', projectId: 'p', agentId: 'qq', memoryMode: mode}; });
  t.after(() => { store.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  let seq = 0, at = 0; const say = text => { const e = {sessionId: 's', eventSeq: ++seq, messageId: 'm' + seq, text, origin: 'direct_user'}; store.noteInput(c, e); return e; };
  const learn = (over = {}, run = {}) => store.learn(c, {lesson: '先按日期给会议文件改名，再提取日程', scope: '整理会议文件', ...over, run: {id: 'r1', title: '整理会议', outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: new Date(++at).toISOString(), ...run}}, ++seq);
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
  m.learn({lesson: '先改名会丢掉原来的顺序'}, {outcome: 'failed', by: 'owner'}); assert(m.found('').some(s => s.includes('用户验收未通过')));
});

test('a withdrawn lesson leaves nothing behind: not its evidence, not what was concluded from it, not a merged copy; a later check may teach it again', async t => {
  const m = memory(t, 'assistant'), first = m.learn(); m.learn({lesson: '重命名后要核对附件数量'}, {id: 'r2', title: '整理附件'});
  const job = m.store.consolidationInput(m.c), quotes = job.events.map(e => ({id: e.id, quote: e.text.slice(0, 8)})), derived = '整理文件时先改名再核对数量';
  assert.equal(m.store.applyConsolidation(m.c, job, {memories: [{purpose: 'general', kind: 'procedural', statement: derived, claimKey: 'work.rename', evidence: quotes}]}).saved, 1); assert(m.found('').includes(derived));
  m.store.reviewed(m.c, {id: 'r1', outcome: 'failed'}); assert.deepEqual(m.found('').map(s => s.slice(0, 3)), ['重命名'], 'the conclusion rests on it'); assert.doesNotMatch(m.store.context(m.c), /先改名|先按日期/); assert(!m.store.consolidationInput(m.c).events.some(e => e.text.includes('整理会议')));
  m.store.reconcile(m.c, 'after'); assert(!m.store.db.prepare("SELECT evidence FROM extraction_jobs WHERE status!='cancelled'").all().some(j => j.evidence.includes('整理会议')), 'not extracted once more');
  await new Promise(r => setTimeout(r, 5)); assert.equal(m.learn().id, first.id); assert.equal(m.found('先按日期').length, 1, 'taught again by a new check');
  const two = memory(t), a = two.learn({}, {id: 'r3'}), b = two.learn({lesson: '先按日期给会议文件改名，再提取日程项'}); const revision = row => two.store.get(two.c, row.id).revision; two.store.merge(two.c, a.id, b.id, revision(a), revision(b)); two.store.reviewed(two.c, {id: 'r1', outcome: 'failed'}); assert.deepEqual(two.found(''), [], 'merged into another lesson');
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
const NOW = Date.parse('2030-01-01T10:00:00Z'), ENDED = new Date(NOW - 60000).toISOString();
function ledger(over = {}) {
  const run = {id: 'r1', title: '整理会议', endedAt: ENDED, report: '全部完成，日程都有日期', records: ['共 12 条日程' + 'x'.repeat(501)], others: [], ...over}, saved = [];
  return {saved, reviewable: async (_agent, id) => { if (id !== run.id) return undefined; if (run.error) throw Error(run.error); return run; }, finished: async () => [{id: run.id, title: run.title, endedAt: run.endedAt, verification: run.verification}, ...run.others], setVerification: async (_agent, id, v) => { saved.push([id, v]); }};
}
const args = {run: 'r1', outcome: 'passed', evidence: '共 12 条日程'}, said = (text, over = {}) => ({text, origin: 'direct_user', receivedAt: NOW - 1000, sessionId: 's', eventSeq: 7, messageId: 'm7', ...over});
const go = (l, a = {}, extra = {}) => review({ledgers: Array.isArray(l) ? l : [l], agent: {}, now: NOW, ...extra}, {...args, ...a});
const refuses = async (over, a, input, why = Error) => { const l = ledger(over); await assert.rejects(go(l, a, {input}), why, JSON.stringify([over, a, input])); assert.equal(l.saved.length, 0); };

test('the character passes a run only on what the Host recorded; the report of the run may only speak against it', async () => {
  const l = ledger(); assert.deepEqual((await go(l)).verification, {outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: new Date(NOW).toISOString()}); assert.equal(l.saved.length, 1);
  await refuses({}, {evidence: '全部完成，日程都有日期'}, undefined, /执行者自己的说法不能证明通过/); await refuses({records: []}, {}); assert.equal((await go(ledger({report: '有 3 个文件没有读到'}), {outcome: 'failed', evidence: '3 个文件没有读到'})).verification.outcome, 'failed');
  for (const evidence of ['一切都很好', '日程', '', undefined, 'x'.repeat(501)]) await refuses({}, {evidence});
});

test('the Owner\'s message is a verdict only when it is one, on this run', async () => {
  for (const text of [' 整理会议：通过 ', '验收通过', '通过了，谢谢', '整理会议没问题', '整理会议，可以，没问题', '任务没问题', '做得很好']) { const v = (await go(ledger(), {evidence: text}, {input: said(text)})).verification; assert.deepEqual([v.outcome, v.by], ['passed', 'owner'], text); }
  for (const text of ['整理会议：不通过', '没通过', '重做', '整理会议的结果不对，日期错了']) assert.equal((await go(ledger(), {outcome: 'failed', evidence: text}, {input: said(text)})).verification.by, 'owner', text);
  for (const text of ['不通过', '整理会议不可以，重做', '还没完成']) await refuses({}, {}, said(text), /相反/);
  for (const text of ['可以', '没问题', '好的', '我知道了', '通过了吗？', '整理会议通过了吧', '通过，但是日期不对', '如果通过就告诉我', '面试通过了', '任务已成功完成', '明天下午提醒我开会']) await refuses({}, {evidence: text}, said(text));
  for (const over of [{receivedAt: NOW - 600001}, {receivedAt: NOW - 61000}, {receivedAt: NOW + 1}, {origin: 'verified_tool'}]) await refuses({}, {evidence: '验收通过'}, said('验收通过', over));
  // The Host read the message itself; how the character repeats it changes neither the verdict nor what is kept as its evidence.
  for (const [outcome, text] of [['passed', '整理会议：通过'], ['failed', '整理会议：不通过']]) for (const evidence of [`用户回复“${text}”`, '共 12 条日程', '验收']) {
    const l = ledger(), v = (await go(l, {outcome, evidence}, {input: said(` ${text} `)})).verification; assert.deepEqual([v.outcome, v.by, v.evidence, l.saved.length], [outcome, 'owner', text, 1], evidence);
  }
  await refuses({}, {evidence: '用户回复“整理会议：通过”'}, said('我看到文件了')); await refuses({}, {evidence: '用户回复“整理会议：通过”'}, undefined);
  assert.equal(verdictOf('整理会议：通过', '整理'), undefined, 'a title that only begins the same');
});

test('with several runs waiting, the message has to name the one it means', async () => {
  const other = {id: 'r2', title: '整理发票', endedAt: ENDED}; await refuses({others: [other]}, {evidence: '验收通过'}, said('验收通过')); await refuses({others: [other]}, {evidence: '整理发票：通过'}, said('整理发票：通过'));
  assert.equal((await go(ledger({others: [other]}), {evidence: '整理会议：通过'}, {input: said('整理会议：通过')})).verification.by, 'owner');
  await refuses({others: [{id: 'r3', title: '整理会议', endedAt: new Date(NOW - 30000).toISOString()}]}, {evidence: '整理会议：通过'}, said('整理会议：通过'));
  await assert.rejects(go([ledger(), ledger({id: 'r9', title: '后台'})], {evidence: '验收通过'}, {input: said('验收通过')}), Error, 'the other ledger counts too');
});

test('only the Owner changes what the Owner decided', async () => {
  const decided = {verification: {outcome: 'failed', by: 'owner'}}; await refuses(decided, {}, undefined, /只有 Owner/);
  assert.equal((await go(ledger(decided), {evidence: '整理会议：通过'}, {input: said('整理会议：通过')})).verification.outcome, 'passed'); assert.equal((await go(ledger({verification: {outcome: 'failed', by: 'character'}}))).verification.outcome, 'passed');
});

test('one message of the Owner is a verdict on one run: kept with its source, never used for another, whatever order the runs come in', async () => {
  const text = '整理会议：通过', earlier = new Date(NOW - 3600000).toISOString(), message = {sessionId: 's', messageId: 'm7', eventSeq: 7, at: new Date(NOW - 1000).toISOString()}, input = said(text);
  const l = ledger(); assert.deepEqual((await go(l, {}, {input})).verification.message, message); assert.equal((await go(ledger())).verification.message, undefined, 'a check of the character has none');
  const judged = (id, by = message, over = {}) => ({id, title: '整理会议', endedAt: earlier, verification: {outcome: 'passed', by: 'owner', message: by}, ...over});
  // The newer run of that name took the message; the older one gets nothing from it, named or not.
  await refuses({endedAt: earlier, others: [judged('r2', message, {endedAt: ENDED})]}, {evidence: text}, input, /已经用于/);
  await refuses({others: [judged('r2', message, {title: '整理发票'})]}, {evidence: '验收通过'}, said('验收通过'), /已经用于/);
  await refuses({others: [judged('r2', {...message, eventSeq: 3, at: 'before'})]}, {evidence: text}, input, /已经用于/); // delivered twice
  // A later message with the same words means the latest run of that name again, never the one before it.
  await refuses({endedAt: earlier, others: [judged('r2', {...message, messageId: 'm5'}, {endedAt: ENDED})]}, {evidence: text}, input);
  // Said again about the same run, to add a lesson: the same verdict.
  assert.equal((await go(ledger({verification: {outcome: 'passed', by: 'owner', message}}), {}, {input})).verification.by, 'owner');
  const plain = said('验收通过'); assert.equal((await go(ledger({verification: {outcome: 'passed', by: 'owner', message}}), {}, {input: plain})).verification.by, 'owner', 'without a name too');
  // It is no hindrance to a check of the other run by what the Host recorded.
  assert.equal((await go(ledger({others: [judged('r2', message, {title: '整理发票'})]}), {}, {input: plain})).verification.by, 'character');
  // A run that ended after the message was sent cannot be the one it meant, and is no other candidate either.
  assert.equal((await go(ledger({others: [{id: 'r3', title: '整理会议', endedAt: new Date(NOW - 500).toISOString()}]}), {}, {input})).verification.by, 'owner');
  // A name that is part of a longer one.
  await refuses({others: [{id: 'r4', title: '整理会议 结果', endedAt: ENDED}]}, {evidence: '整理会议 结果：通过'}, said('整理会议 结果：通过'));
});

test('without a name the message counts only for the one recent run nobody has judged; what the Owner refused needs its name', async () => {
  const old = new Date(NOW - 3 * 86400000).toISOString(), refused = {outcome: 'failed', by: 'owner', at: old};
  await refuses({endedAt: old, verification: refused}, {evidence: '验收通过'}, said('验收通过'), /只有 Owner/); await refuses({verification: refused}, {evidence: '验收通过'}, said('验收通过'), /整理会议：通过/); await refuses({endedAt: old}, {evidence: '验收通过'}, said('验收通过'));
  await refuses({verification: {outcome: 'passed', by: 'character'}}, {outcome: 'failed', evidence: '不通过'}, said('不通过'), /整理会议：不通过/);
  const again = await go(ledger({endedAt: old, verification: refused}), {}, {input: said('整理会议：通过')}); assert.deepEqual([again.verification.outcome, again.verification.by], ['passed', 'owner'], 'named, however old');
  assert.equal((await go(ledger({others: [{id: 'r2', title: '整理发票', endedAt: ENDED, verification: {outcome: 'passed', by: 'character'}}]}), {}, {input: said('验收通过')})).verification.by, 'owner', 'judged ones do not wait for a verdict');
  assert.equal((await go(ledger({others: [{id: 'r2', title: '整理发票', endedAt: old}]}), {}, {input: said('验收通过')})).verification.by, 'owner', 'neither does one from days ago');
});

test('a run is found in whichever ledger has it; one that did not go through cannot be checked', async () => {
  const other = ledger({id: 'r9'}), l = ledger(); await go([other, l]); assert.deepEqual([other.saved.length, l.saved.length], [0, 1]);
  await assert.rejects(go([other]), /No such run/); await assert.rejects(go(ledger({error: 'did not go through'})), /go through/); await assert.rejects(go(ledger(), {outcome: 'unverified'}), /outcome/);
});

test('the lesson is saved after the verdict; a refused lesson keeps the verdict and says why', async () => {
  const order = [], l = ledger(), store = {reviewed: r => order.push(['reviewed', r]), learn: x => { order.push(['learn', x]); return {id: 'm1', statement: 's'}; }}; l.setVerification = async () => order.push(['verdict']);
  const done = await go(l, {lesson: '先改名', scope: '会议'}, {memory: store}); assert.deepEqual(order, [['reviewed', {id: 'r1', outcome: 'passed'}], ['verdict'], ['learn', {lesson: '先改名', scope: '会议', run: {id: 'r1', title: '整理会议', outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: new Date(NOW).toISOString()}}]]); assert.deepEqual(done.lesson, {saved: true, id: 'm1', statement: 's'});
  const refused = await go(ledger(), {lesson: 'x', scope: 'y'}, {memory: {reviewed() {}, learn() { throw Error('An approval is no lesson'); }}}); assert.deepEqual([refused.verification.outcome, refused.lesson], ['passed', {saved: false, reason: 'An approval is no lesson'}]);
  assert.equal((await go(ledger())).lesson, undefined); assert.deepEqual((await go(ledger(), {lesson: 'x', scope: 'y'})).lesson, {saved: false, reason: 'No long-term memory is available'});
});

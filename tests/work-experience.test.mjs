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
import {writtenAt} from '../packages/character-identity/confirmation.mjs';
import {WorkService} from '../packages/character-work/service.mjs';
import {WorkTasks} from '../packages/character-work/tasks.mjs';
import {LongTasks} from '../packages/long-tasks/service.mjs';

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
  // Known to the record of runs, not yet followed here: withheld with everything that rests on it, whatever is asked.
  m.store.projection(m.c); let pending = [{id: 'r1', outcome: 'failed'}]; m.store.followVerdicts(() => pending); assert.deepEqual(m.found('').map(s => s.slice(0, 3)), ['重命名']); assert.doesNotMatch(m.store.projection(m.c).body + m.store.context(m.c), /先改名|先按日期/); pending = []; assert.equal(m.found('').length, 3); m.store.followVerdicts(null);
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
  return {saved, reviewable: async (_agent, id) => { if (id !== run.id) return undefined; if (run.error) throw Error(run.error); return run; }, finished: async () => [{id: run.id, title: run.title, endedAt: run.endedAt, verification: run.verification}, ...run.others], setVerification: async (_agent, id, v, more) => { saved.push([id, v, more]); }};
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
  assert.equal(verdictOf('整理会议：通过', ['整理']).outcome, undefined, 'a title that only begins the same');
});

test('with several runs waiting, the message has to name the one it means', async () => {
  const other = {id: 'r2', title: '整理发票', endedAt: ENDED}; await refuses({others: [other]}, {evidence: '验收通过'}, said('验收通过')); await refuses({others: [other]}, {evidence: '整理发票：通过'}, said('整理发票：通过'));
  assert.equal((await go(ledger({others: [other]}), {evidence: '整理会议：通过'}, {input: said('整理会议：通过')})).verification.by, 'owner');
  await refuses({others: [{id: 'r3', title: '整理会议', endedAt: new Date(NOW - 30000).toISOString()}]}, {evidence: '整理会议：通过'}, said('整理会议：通过'));
  await assert.rejects(go([ledger(), ledger({id: 'r9', title: '后台'})], {evidence: '验收通过'}, {input: said('验收通过')}), Error, 'the other ledger counts too');
});

test('only the Owner changes what the Owner decided', async () => {
  const decided = {verification: {outcome: 'failed', by: 'owner', at: new Date(NOW - 30000).toISOString()}}; await refuses(decided, {}, undefined, /只有 Owner/);
  assert.equal((await go(ledger(decided), {evidence: '整理会议：通过'}, {input: said('整理会议：通过', {sentAt: NOW - 2000})})).verification.outcome, 'passed'); assert.equal((await go(ledger({verification: {outcome: 'failed', by: 'character'}}))).verification.outcome, 'passed');
  // A verdict of an older version tells nothing about the messages used for it: only a message provably written after it counts.
  const text = '整理会议：通过'; await refuses(decided, {}, said(text), /旧版本/); await refuses(decided, {}, said(text, {sentAt: NOW - 30001}), /旧版本/);
  const known = {verification: {...decided.verification, message: {sessionId: 's', messageId: 'm5', eventSeq: 5, at: new Date(NOW - 31000).toISOString()}}}; await refuses(known, {}, said(text), /旧版本/); await refuses(known, {}, said(text, {sentAt: NOW - 32000}), /旧版本/);
  const l = ledger(known); await go(l, {}, {input: said(text, {sentAt: NOW - 2000})}); assert.deepEqual([l.saved[0][2].judged[0], l.saved[0][2].judged.length], ['m5', 2], 'the one it was known by stays used');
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
  // Written before this run ended and delivered after it: it speaks of the earlier run of that name, whatever arrives when.
  const slow = said(text, {sentAt: Date.parse(ENDED) - 6000}); await assert.rejects(go(ledger({records: []}), {}, {input: slow}), /没有记录/); assert.equal((await go(ledger({endedAt: earlier, others: [{id: 'r2', title: '整理会议', endedAt: ENDED}]}), {}, {input: slow})).verification.by, 'owner');
  assert.equal((await go(ledger(), {}, {input: said(text, {sentAt: Date.parse(ENDED) - 4000})})).verification.by, 'owner', 'two clocks are never quite the same');
  // A name that is part of a longer one.
  await refuses({others: [{id: 'r4', title: '整理会议 结果', endedAt: ENDED}]}, {evidence: '整理会议 结果：通过'}, said('整理会议 结果：通过'));
});

test('without a name the message counts only for the one recent run nobody has judged; what the Owner refused needs its name', async () => {
  const old = new Date(NOW - 3 * 86400000).toISOString(), refused = {outcome: 'failed', by: 'owner', at: old};
  await refuses({endedAt: old, verification: refused}, {evidence: '验收通过'}, said('验收通过'), /只有 Owner/); await refuses({verification: refused}, {evidence: '验收通过'}, said('验收通过'), /整理会议：通过/); await refuses({endedAt: old}, {evidence: '验收通过'}, said('验收通过'));
  await refuses({verification: {outcome: 'passed', by: 'character'}}, {outcome: 'failed', evidence: '不通过'}, said('不通过'), /整理会议：不通过/);
  const again = await go(ledger({endedAt: old, verification: refused}), {}, {input: said('整理会议：通过', {sentAt: NOW - 2000})}); assert.deepEqual([again.verification.outcome, again.verification.by], ['passed', 'owner'], 'named, however old');
  assert.equal((await go(ledger({others: [{id: 'r2', title: '整理发票', endedAt: ENDED, verification: {outcome: 'passed', by: 'character'}}]}), {}, {input: said('验收通过')})).verification.by, 'owner', 'judged ones do not wait for a verdict');
  assert.equal((await go(ledger({others: [{id: 'r2', title: '整理发票', endedAt: old}]}), {}, {input: said('验收通过')})).verification.by, 'owner', 'neither does one from days ago');
});

test('a run is found in whichever ledger has it; one that did not go through cannot be checked', async () => {
  const other = ledger({id: 'r9'}), l = ledger(); await go([other, l]); assert.deepEqual([other.saved.length, l.saved.length], [0, 1]);
  await assert.rejects(go([other]), /No such run/); await assert.rejects(go(ledger({error: 'did not go through'})), /go through/); await assert.rejects(go(ledger(), {outcome: 'unverified'}), /outcome/);
});

test('the lesson is saved after the verdict; a refused lesson keeps the verdict and says why', async () => {
  const order = [], l = ledger(), store = {settle: (run, lessons) => { order.push(['memory', run, lessons]); return [{id: 'm1', statement: 's'}]; }}; l.setVerification = async (_a, _id, _v, {experience}) => order.push(['verdict', experience]); l.setExperience = async (_a, id, at, experience) => order.push(['done', id, at, experience]);
  const at = new Date(NOW).toISOString(), taught = {lesson: '先改名', scope: '会议', by: 'character', evidence: '共 12 条日程', at};
  const done = await go(l, {lesson: '先改名', scope: '会议'}, {memory: store}); assert.deepEqual(order, [['verdict', {pending: true, lessons: [taught], taught: true}], ['memory', {id: 'r1', title: '整理会议', outcome: 'passed', turned: false}, [taught]], ['done', 'r1', at, {taught: true}]]); assert.deepEqual(done.lesson, {saved: true, id: 'm1', statement: 's'});
  const refused = await go(ledger(), {lesson: 'x', scope: 'y'}, {memory: {settle: () => [{refused: 'An approval is no lesson'}]}}); assert.deepEqual([refused.verification.outcome, refused.lesson], ['passed', {saved: false, reason: 'An approval is no lesson'}]);
  assert.equal((await go(ledger())).lesson, undefined); assert.deepEqual((await go(ledger(), {lesson: 'x', scope: 'y'})).lesson, {saved: false, reason: 'No long-term memory is available'});
});

test('the time a message was written: the platform names it, never later than it arrived', () => {
  assert.deepEqual(['2030-01-01T10:00:00+08:00', NOW, NOW + 5000, new Date(NOW + 1).toISOString()].map(x => writtenAt(x, NOW)), [Date.parse('2030-01-01T02:00:00Z'), NOW, NOW, NOW]);
  for (const x of [undefined, null, '', 'yesterday', NaN, 0, -5, {}]) assert.equal(writtenAt(x, NOW), undefined, String(x));
});

// ---- Verdicts, used messages and lessons together, over real files, with either record of runs.
const SCOPE = {principalId: 'owner', characterId: 'ayla', projectId: 'p', conversationId: 'qq-c'}, HOUR = 3600000, ago = ms => new Date(Date.now() - ms).toISOString();
/** Runs r1 (整理会议, 3 h ago), r2 (整理会议, 2 h ago) and r3 (整理发票, 1 h ago), all finished. restart() is a new Host process; `disk` holds what it finds. */
function office(t, kind, extra = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'work-verdicts-')), file = path.join(dir, 'work-tasks.json'), runs = [['r1', '整理会议', 3], ['r2', '整理会议', 2], ['r3', '整理发票', 1], ...extra], inFile = id => kind === 'Executor' || (kind === 'both' && id !== 'r3'), WRONG = '有 3 个文件没有读到';
  const agent = {id: 'owner', session: {header: {id: 's'}, seq: 50}}, c = {...SCOPE, sessionId: 's'}, disk = {tasks: new Map(), runs: new Map()}; let n = 0;
  if (kind !== 'Long Tasks') fs.writeFileSync(file, JSON.stringify({version: 1, tasks: runs.filter(([id]) => inFile(id)).map(([id, title, h, status = 'finished']) => ({id, characterId: 'ayla', childSessionId: 'c' + id, title, output: dir, workspace: dir, status, startedAt: ago(h * HOUR), endedAt: ago(h * HOUR), expiresAt: ago(0), inputs: [], report: WRONG, files: []}))}));
  for (const [id, title, h, status = 'finished'] of runs.filter(([id]) => !inFile(id))) { disk.tasks.set('t' + title, {id: 't' + title, title, delivery: 'new', state: 'cancelled', scope: SCOPE}); disk.runs.set(id, {id, taskId: 't' + title, sessionId: 'x' + id, status: status === 'finished' ? 'completed' : status, endedAt: ago(h * HOUR), result: WRONG, notification: 'sent'}); }
  const table = map => ({get: id => structuredClone(map.get(id)), entries: () => structuredClone([...map]), put: async (id, value) => { if (w.full) throw Object.assign(Error('disk full'), {code: 'ENOSPC'}); map.set(id, structuredClone(value)); }});
  const w = {dir, file, agent, c, disk, full: false, warned: [],
    restart() {
      w.store?.close(); w.store = new LayeredMemory(path.join(dir, 'm.sqlite'), () => ({principalId: 'owner', namespaceId: 'ayla', projectId: 'p', agentId: 'qq', memoryMode: 'off'}));
      const identity = {forSession: () => c, isCurrentAgent: a => a === agent, latestInput: () => w.input, authorize: () => SCOPE, validateConversation: () => SCOPE, conversationScope: () => SCOPE};
      const none = {list: () => [], reviewable: () => undefined, finished: () => [], spent: () => [], recheck() {}};
      w.tasks = kind !== 'Long Tasks' ? new WorkTasks({file, characterId: 'ayla', home: dir, protect: [], writable: () => []}) : none;
      w.long = kind === 'Executor' ? undefined : new LongTasks({tasks: table(disk.tasks), runs: table(disk.runs), startedAt: 0, identity, agents: {get: id => (id === 'owner' ? agent : undefined)}, schedule: {catalog: async () => [], view: async () => ({}), history: async () => ({records: []})}, load: async () => ({events: []}), canCreateSessions: () => true, warn() {}}, {cwd: dir});
      w.work = new WorkService({tasks: w.tasks, identity, grants: {writable: () => []}, memory: () => w.store, background: () => w.long, warn: text => w.warned.push(text)}); w.store.followVerdicts(() => w.work.unsettled());
      return w.long?.recover();
    },
    /** A new message of the Owner; again(it): the platform delivers it once more, perhaps into another Session. */
    say(text, over = {}) { n++; return (w.input = {origin: 'direct_user', text, sessionId: 's', messageId: 'm' + n, eventSeq: n, receivedAt: Date.now(), sentAt: Date.now(), ...over}); },
    again(message, over = {}) { return (w.input = {...message, receivedAt: Date.now(), eventSeq: 100 + ++n, ...over}); },
    review: (run, outcome, lesson, evidence = 'x') => w.work.review(agent, {run, outcome, evidence, ...(lesson ? {lesson, scope: '整理文件'} : {})}),
    record: id => (inFile(id) ? JSON.parse(fs.readFileSync(file, 'utf8')).tasks.find(x => x.id === id) : disk.runs.get(id)),
    verdict: id => w.record(id).verification?.outcome, lessons: () => w.store.recall(c, '', 16000).map(r => r.statement.split('（')[0]).sort(),
    /** The disk of the ledger does not take anything. */
    breakLedger() { if (kind !== 'Executor') { w.full = true; return () => { w.full = false; }; } fs.mkdirSync(file + '.tmp'); return () => fs.rmdirSync(file + '.tmp'); },
    /** The database of memory does not take anything more. */
    breakMemory() { w.store.db.exec("CREATE TRIGGER broken BEFORE UPDATE ON memories BEGIN SELECT RAISE(ABORT,'disk'); END; CREATE TRIGGER broken2 BEFORE INSERT ON memories BEGIN SELECT RAISE(ABORT,'disk'); END"); return () => w.store.db.exec('DROP TRIGGER broken; DROP TRIGGER broken2'); }};
  t.after(() => { w.store.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  return w;
}

for (const kind of ['Executor', 'Long Tasks']) {
  test(`${kind}: a message is used once; delivered again it decides nothing, after a restart and in another Session as well`, async t => {
    const w = office(t, kind); await w.restart(); const PASS = '整理会议：通过', FAIL = '整理会议：不通过';
    const first = w.say(PASS); await w.review('r2', 'passed', '先按日期改名'); assert.deepEqual([w.verdict('r2'), w.lessons()], ['passed', ['先按日期改名']]); const at = w.record('r2').verification.at;
    // The same delivery, called twice and with more lessons: one verdict, one lesson.
    const twice = await w.review('r2', 'passed', '再说一条'); assert.equal(twice.repeated, true); assert.equal(twice.lesson.saved, false); assert.deepEqual([w.record('r2').verification.at, w.lessons()], [at, ['先按日期改名']]);
    const second = w.say(FAIL); await w.review('r2', 'failed', '改名会丢顺序'); assert.deepEqual(w.lessons(), ['改名会丢顺序']);
    for (const round of ['same process', 'restarted']) for (const over of [{}, {sessionId: 'rotated'}, {sentAt: undefined}]) {
      w.again(first, over); await assert.rejects(w.review('r2', 'passed', '先按日期改名'), /以前用过/, round); await assert.rejects(w.review('r2', 'failed'), /以前用过/); await assert.rejects(w.review('r1', 'passed'), /已经用于/, 'nor for the older run of that name');
      w.again(second, over); assert.equal((await w.review('r2', 'failed', '又一条')).repeated, true); await assert.rejects(w.review('r2', 'passed'), /相反/);
      assert.deepEqual([w.verdict('r2'), w.verdict('r1'), w.record('r2').judged.length, w.lessons()], ['failed', undefined, 2, ['改名会丢顺序']], round); if (round === 'same process') await w.restart();
    }
    // Written before the verdict in force and delivered for the first time after it.
    w.say(PASS, {sentAt: Date.parse(w.record('r2').verification.message.sentAt) - 1}); await assert.rejects(w.review('r2', 'passed'), /现在才送到/); assert.equal(w.verdict('r2'), 'failed');
    // The Owner really changes the verdict once more; the lesson of the first one may be learned again, from this check.
    w.say(PASS); await w.review('r2', 'passed', '先按日期改名'); assert.deepEqual([w.verdict('r2'), w.lessons()], ['passed', ['先按日期改名']]);
    // A verdict without a lesson: the same turn may still add one, a redelivery may not. A message without an id is known by its event.
    const plain = w.say(FAIL, {messageId: undefined}); await w.review('r2', 'failed'); w.again(plain, {receivedAt: plain.receivedAt}); await assert.rejects(w.review('r2', 'passed'), /相反|现在才/); w.input = plain; assert.equal((await w.review('r2', 'failed', '同一轮补上')).lesson.saved, true); w.say(PASS); await w.review('r2', 'passed');
    const bare = w.say(FAIL); await w.review('r2', 'failed'); w.again(bare); assert.equal((await w.review('r2', 'failed', '重投补上')).lesson.saved, false); assert.deepEqual(w.lessons(), []);
    const mark = w.record('r2').experience; await (w.long ? w.long.setExperience(w.agent, 'r2', 'another verdict', {pending: true}) : w.tasks.setExperience('r2', 'another verdict', {pending: true})); assert.deepEqual(w.record('r2').experience, mark, 'a mark belongs to its verdict');
    // Another task by name with a message of its own; at once and out of order each run gets what its message says.
    const [a, b] = [w.say('整理发票：不通过'), w.say('整理会议：不通过')]; w.input = b; const one = w.review('r2', 'failed'); w.input = a; const two = w.review('r3', 'failed'), three = w.review('r2', 'failed'); await one; await two; await assert.rejects(three, /Owner 已经/); assert.deepEqual([w.verdict('r1'), w.verdict('r2'), w.verdict('r3')], [undefined, 'failed', 'failed']);
    for (const run of await (w.long?.list(w.agent) ?? [])) for (const x of run.runs) assert(!('judged' in x) && !('experience' in x), 'not shown to the model');
  });

  test(`${kind}: a verdict that cannot be stored changes nothing; memory that cannot be written is brought up to date later`, async t => {
    const w = office(t, kind); await w.restart(); w.say('整理会议：通过'); await w.review('r2', 'passed', '先按日期改名'); const old = structuredClone(w.record('r2'));
    let repair = w.breakLedger(); w.say('整理会议：不通过'); await assert.rejects(w.review('r2', 'failed', '改名会丢顺序'), error => ['EISDIR', 'EPERM', 'EACCES', 'ENOSPC'].includes(error.code)); assert.deepEqual([w.record('r2'), w.lessons()], [old, ['先按日期改名']]);
    repair(); await w.restart(); assert.deepEqual([w.verdict('r2'), w.lessons()], ['passed', ['先按日期改名']]);
    // A new lesson that memory cannot take is no refused one: it is learned later.
    repair = w.breakMemory(); w.say('整理发票：通过'); assert.match((await w.review('r3', 'passed', '发票按月份放')).lesson.reason, /稍后自动补上/); repair(); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual(w.lessons(), ['先按日期改名', '发票按月份放'].sort()); w.store.forget(w.c, w.store.recall(w.c, '').find(r => r.statement.startsWith('发票')).id, 1); w.say('整理会议：不通过');
    // The ledger takes it, memory does not: the verdict counts, its opposite is not recalled from that moment on.
    repair = w.breakMemory(); const done = await w.review('r2', 'failed', '改名会丢顺序'); assert.equal(done.verification.outcome, 'failed'); assert.deepEqual([done.lesson.saved, /稍后自动补上/.test(done.lesson.reason)], [false, true]);
    const unseen = () => { assert.deepEqual(w.lessons(), []); w.store.noteInput(w.c, {sessionId: 's', eventSeq: 90, messageId: 'q', text: '整理文件时先按日期改名吗', origin: 'direct_user'}); assert.doesNotMatch(w.store.context(w.c), /先按日期改名（/); assert.equal(w.store.db.prepare("SELECT count(*) n FROM memories WHERE status='active'").get().n, 1, 'withheld, not gone'); };
    unseen(); w.work.sync(w.agent); await w.work.reviewing; assert.equal(w.warned.length, 1); w.work.sync(w.agent); await w.work.reviewing; assert.equal(w.warned.length, 1, 'not tried again at every step');
    await w.restart(); unseen(); repair = undefined; w.store.db.exec('DROP TRIGGER broken; DROP TRIGGER broken2');
    w.work.sync({session: {header: {id: 'other'}}}); assert(w.record('r2').experience.pending, 'only with the Owner\'s Session'); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual(w.lessons(), ['改名会丢顺序']); assert.deepEqual(w.record('r2').experience, {taught: true});
    assert.deepEqual(w.store.db.prepare("SELECT status,count(*) n FROM memories GROUP BY status ORDER BY status").all().map(r => [r.status, r.n]), [['active', 1], ['forgotten', 1], ['superseded', 1]]);
  });

  test(`${kind}: a Host that dies between verdict, memory and mark comes back to the same end`, async t => {
    for (const stage of ['before memory', 'after memory']) {
      const w = office(t, kind); await w.restart(); w.say('整理会议：通过'); await w.review('r2', 'passed', '先按日期改名'); w.say('整理会议：不通过');
      // The process is gone: from that point on nothing more is written.
      const ledger = kind === 'Executor' ? w.tasks : w.long; ledger.setExperience = async () => {}; if (stage === 'before memory') w.store.settleVerdict = () => { throw Error('gone'); };
      await w.review('r2', 'failed', '改名会丢顺序'); assert(w.record('r2').experience.pending, stage); assert.deepEqual(w.lessons(), stage === 'before memory' ? [] : ['改名会丢顺序'], stage);
      for (let i = 0; i < 2; i++) { await w.restart(); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual([w.verdict('r2'), w.lessons(), w.record('r2').experience], ['failed', ['改名会丢顺序'], {taught: true}], stage); }
      // Changed back while the last change still waits for memory: only the verdict in force teaches.
      w.store.settleVerdict = () => { throw Error('busy'); }; w.say('整理会议：通过'); await w.review('r2', 'passed', '第一次'); w.say('整理会议：不通过'); await w.review('r2', 'failed', '第二次'); assert.deepEqual(w.lessons(), [], 'turned twice: what the first of the two taught does not come back');
      await w.restart(); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual(w.lessons(), ['第二次'], stage);
    }
  });
}

// Any order of verdicts, redeliveries, late messages, broken disks and restarts, against a small model of what has to come out. A failure names its seed.
test('whatever is delivered, repeated, lost or restarted in whatever order: the last word of the Owner stands, and only its lessons are recalled', async t => {
  for (const kind of ['Executor', 'Long Tasks', 'both']) for (let seed = 1; seed <= 15; seed++) {
    let state = seed * 2654435761 >>> 0; const random = n => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
    const w = office(t, kind, MORE), told = [], trail = []; await w.restart(); let truth, broken, clock = Date.now() - 60000; // truth: the message in force
    for (let step = 0; step < 40; step++) {
      const act = ['new', 'new', 'again', 'again', 'late', 'mixed', 'ledger', 'memory', 'restart', 'sync'][random(10)], before = structuredClone(w.record('r3')); trail.push(act); const at = `${kind}, seed ${seed}: ${trail.join(' ')}`;
      if (act === 'new' || act === 'late') {
        const outcome = random(2) ? 'passed' : 'failed', sentAt = act === 'late' ? clock - 1 - random(500) : (clock += 1000), lesson = random(2) ? '经验' + step : undefined, message = {...w.say(`整理发票：${outcome === 'passed' ? '通过' : '不通过'}`, {sentAt}), outcome};
        const ok = await w.review('r3', outcome, lesson).then(r => r, () => null), taken = !!ok && !ok.repeated;
        assert.equal(taken, broken !== 'ledger' && (!truth || sentAt >= truth.sentAt), at); if (taken) { if (truth?.outcome !== outcome) told.forEach(m => { m.lesson = undefined; }); truth = message; told.push(Object.assign(message, {lesson})); } else assert.deepEqual(w.record('r3'), before, at);
      }
      if (act === 'mixed') { w.say(MIXED[random(MIXED.length)], {sentAt: clock += 1000}); await assert.rejects(w.review('r3', random(2) ? 'passed' : 'failed', '混合' + step), /一条一条/, at); assert.deepEqual(w.record('r3'), before, at); }
      if (act === 'again' && told.length) { const message = told[random(told.length)]; w.again(message, {sessionId: 's' + random(3)}); const ok = await w.review('r3', message.outcome, '重投' + step).then(() => true, () => false); assert.equal(ok, message === truth, at); assert.deepEqual([w.record('r3').verification, w.record('r3').judged], [before.verification, before.judged], at); }
      if (act === 'ledger' && !broken) { broken = 'ledger'; w.repair = w.breakLedger(); } else if (act === 'memory' && !broken) { broken = 'memory'; w.repair = w.breakMemory(); } else if (act === 'ledger' || act === 'memory') { w.repair(); broken = undefined; }
      if (act === 'restart') await w.restart(); if (act === 'sync') { w.work.sync(w.agent); await w.work.reviewing; }
      if (truth) assert.equal(w.verdict('r3'), truth.outcome, at); const allowed = new Set(told.map(m => m.lesson).filter(Boolean)); for (const lesson of w.lessons()) assert(allowed.has(lesson), `${lesson} is recalled, ${at}`);
    }
    if (broken) w.repair(); await w.restart(); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual(w.lessons(), told.map(m => m.lesson).filter(Boolean).sort(), `nothing is lost, ${kind}, seed ${seed}`); assert(!w.record('r3').experience?.pending);
  }
});

// One message, one task, one verdict. What says more is refused as a whole, whichever run it is asked about and whatever else could prove it.
const before = ms => new Date(NOW - ms).toISOString();
const MIXED = ['整理会议：通过，整理发票：不通过', '整理会议：不通过，整理发票：通过', '整理会议和整理发票都通过', '整理会议和整理发票都不通过', '整理会议、整理发票都没问题', '整理会议过了，整理发票没过', '整理会议跟整理发票都可以',
  '整理会议：通过，不对，还是不通过', '整理会议：通过，还是不通过', '整理会议：不通过。说错了，整理会议：通过', '整理会议：通过，但是日期不对', '整理会议：通过，整理发票还没检查', '整理会议通过，发票不通过', '整理会议：不通过，发票通过', '整理会议：通过。整理发票：不通过。这样可以吗？',
  '整理会议：不通过，整理附件通过', '整理：通过，整理会议：不通过', '整理会议和整理都通过', '整理和整理会议都不行', '整理会议不通过，整理也不通过'];
const MORE = [['r4', '整理附件', 0.5, 'cancelled'], ['r5', '整理', 0.4]];
for (const kind of ['Executor', 'Long Tasks', 'both']) test(`${kind}: a message on several tasks or with both verdicts decides nothing, is not used up and touches no lesson`, async t => {
  const w = office(t, kind, MORE); await w.restart();
  const all = () => ['r1', 'r2', 'r3', 'r5'].map(id => structuredClone(w.record(id))), rows = () => w.store.db.prepare('SELECT id,status,revision FROM memories ORDER BY id').all();
  for (const stage of ['nothing judged', 'judged']) {
    if (stage === 'judged') { w.say('整理会议：通过'); await w.review('r2', 'passed', '先按日期改名'); assert.deepEqual([w.verdict('r2'), w.lessons()], ['passed', ['先按日期改名']]); }
    const before = [all(), rows(), w.lessons()];
    for (const text of MIXED) {
      w.say(text); for (const run of ['r2', 'r3', 'r5', 'r1']) for (const outcome of ['passed', 'failed']) await assert.rejects(w.review(run, outcome, '不该学到', '有 3 个文件没有读到'), /一条一条/, `${text} ${run} ${outcome}`);
      assert.deepEqual([all(), rows(), w.lessons()], before, `${stage}: ${text}`);
    }
    // The last of them, delivered again after a restart, is no more than it was.
    const message = w.input; await w.restart(); w.again(message); await assert.rejects(w.review('r3', 'passed'), /一条一条/); assert.deepEqual([all(), rows(), w.lessons()], before);
  }
  // Said one by one, every task gets its own verdict; the refused messages are in nobody's way.
  w.say('整理发票：不通过'); await w.review('r3', 'failed', '发票缺金额'); w.say('整理：通过'); await w.review('r5', 'passed'); w.say('整理会议：不通过，需要重新整理'); await w.review('r2', 'failed', '改名会丢顺序');
  assert.deepEqual(['r1', 'r2', 'r3', 'r5'].map(w.verdict), [undefined, 'failed', 'failed', 'passed']); assert.deepEqual(['r2', 'r3', 'r5'].map(id => w.record(id).judged.length), [2, 1, 1]); assert.deepEqual(w.lessons(), ['发票缺金额', '改名会丢顺序'].sort());
});

test('plain words about one task still are its verdict; a longer name is not the shorter one', async () => {
  const others = [{id: 'r2', title: '整理发票', endedAt: ENDED}, {id: 'r3', title: '整理', endedAt: ENDED}];
  for (const [outcome, texts] of [['passed', ['整理会议：通过，谢谢', '整理会议：通过。', '这次整理会议的结果没问题，辛苦了', '整理会议验收通过', '整理会议通过了，整理会议做得很好']],
    ['failed', ['整理会议：不通过，需要重做', '整理会议：不通过，需要重新整理', '整理会议没通过，整理的顺序不对', '整理会议的结果不对，日期错了', '整理会议不通过，格式合格，日期错了', '我看了整理会议：不通过', '整理会议：不通过，格式没问题', '整理会议：不通过，没有通过日期检查', '我看了整理会议，不对', '整理会议不通过，如果改对日期就通过']]])
    for (const text of texts) { const v = (await go(ledger({others}), {outcome, evidence: text}, {input: said(text)})).verification; assert.deepEqual([v.outcome, v.by], [outcome, 'owner'], text); }
  // Not on several tasks, and no verdict either: what the Host recorded may still show it, by the character's own check.
  for (const text of ['整理会议和整理发票都通过了吗？', '检查整理会议和整理发票哪个有问题', '如果整理会议和整理发票都通过了，就告诉我', '把整理会议和整理发票的结果发给我', '整理发票：通过', '你先自己核对整理会议']) assert.equal((await go(ledger({others}), {}, {input: said(text)})).verification.by, 'character', text);
  // The words of a short title in an explanation do not name that task: this one waits alone, and gets it.
  assert.equal((await go(ledger({others: [{...others[1], verification: {outcome: 'passed', by: 'character'}}]}), {outcome: 'failed'}, {input: said('不通过，请重新整理')})).verification.by, 'owner');
  // A name that only begins the same, known or not, and a verdict that could be on either of two.
  for (const more of [[], [{id: 'r4', title: '整理会议', endedAt: ENDED}]]) await refuses({title: '整理', records: [], others: more}, {outcome: 'failed'}, said('整理会议：不通过'), /没有记录/);
  for (const text of ['验收通过', '两个都通过', '都不通过']) for (const outcome of ['passed', 'failed']) await refuses({others: others.slice(0, 1)}, {outcome}, said(text), /一条一条/);
  // It stays the Owner's last word until the next one, also when it is too old to be a verdict; a run that ended later is not concerned.
  await refuses({endedAt: before(900000), others: others.map(o => ({...o, endedAt: before(900000)}))}, {}, said(MIXED[0], {receivedAt: NOW - 700000}), /一条一条/); assert.equal((await go(ledger({endedAt: new Date(NOW - 500).toISOString(), others}), {}, {input: said(MIXED[0])})).verification.by, 'character');
});

test('messages of tasks that are no longer kept stay used, also those of an older version', async t => {
  const w = office(t, 'Executor'), saved = JSON.parse(fs.readFileSync(w.file, 'utf8')), more = (n, from) => Array.from({length: n}, (_, i) => ({...saved.tasks[0], id: 'x' + from + i, title: '别的' + i, verification: undefined}));
  Object.assign(saved.tasks[0], {verification: {outcome: 'passed', by: 'owner', at: ago(HOUR), message: {messageId: 'old', sessionId: 's', eventSeq: 1, at: ago(HOUR)}}}); saved.tasks.push(...more(48, 'a')); fs.writeFileSync(w.file, JSON.stringify(saved));
  await w.restart(); const used = w.say('整理会议：通过'); await w.review('r2', 'passed'); assert.equal(w.record('r1'), undefined, 'pruned with this write');
  w.tasks.records = [...w.tasks.records, {...saved.tasks[0], id: 'late', endedAt: ago(1000), startedAt: ago(1000), verification: undefined}]; w.say('整理发票：通过'); await w.review('r3', 'passed'); assert.equal(w.record('r2'), undefined);
  for (const message of [used, {...used, messageId: 'old'}]) { w.again(message); await assert.rejects(w.review('late', 'passed'), /已经用于/, message.messageId); await w.restart(); await assert.rejects(w.review('late', 'passed'), /已经用于/); }
  // What memory still has to do keeps its task.
  w.tasks.records = [{...saved.tasks[0], id: 'waiting', experience: {pending: true}}, ...w.tasks.records]; w.tasks.setExperience('waiting', saved.tasks[0].verification.at, {pending: true}); assert(w.record('waiting')); w.tasks.setExperience('waiting', saved.tasks[0].verification.at); w.tasks.setExperience('r3', w.record('r3').verification.at); assert.equal(w.record('waiting'), undefined);
  assert(JSON.parse(fs.readFileSync(w.file, 'utf8')).tasks.length <= 50); fs.writeFileSync(w.file, JSON.stringify({version: 1, tasks: [], spent: [5]})); await w.restart(); assert(w.tasks.broken);
});

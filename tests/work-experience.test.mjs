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
const NOW = Date.parse('2030-01-01T10:00:00Z'), before = ms => new Date(NOW - ms).toISOString(), ENDED = before(60000);
function ledger(over = {}) {
  const run = {id: 'r1', title: '整理会议', endedAt: ENDED, report: '全部完成，日程都有日期', records: ['共 12 条日程' + 'x'.repeat(501)], others: [], ...over}, saved = [];
  return {saved, reviewable: async (_agent, id) => { if (id !== run.id) return undefined; if (run.error) throw Error(run.error); return run; }, finished: async () => [{id: run.id, title: run.title, endedAt: run.endedAt, verification: run.verification}, ...run.others], setVerification: async (_agent, id, v, more) => { saved.push([id, v, more]); }};
}
const args = {run: 'r1', outcome: 'passed', by: 'character', evidence: '共 12 条日程'}, OWNER = {by: 'owner', evidence: '通过'}, said = (text, over = {}) => ({text, origin: 'direct_user', receivedAt: NOW - 1000, sessionId: 's', eventSeq: 7, messageId: 'm7', ...over});
const go = (l, a = {}, extra = {}) => review({ledgers: Array.isArray(l) ? l : [l], agent: {}, now: NOW, ...extra}, {...args, ...a});
const refuses = async (over, a, input, why = Error) => { const l = ledger(over); await assert.rejects(go(l, a, {input}), why, JSON.stringify([over, a, input])); assert.equal(l.saved.length, 0); };

test('the character passes a run only on what the Host recorded; the report of the run may only speak against it', async () => {
  const l = ledger(); assert.deepEqual((await go(l)).verification, {outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: new Date(NOW).toISOString()}); assert.equal(l.saved.length, 1);
  await refuses({}, {evidence: '全部完成，日程都有日期'}, undefined, /执行者自己的说法不能证明通过/); await refuses({records: []}, {}); assert.equal((await go(ledger({report: '有 3 个文件没有读到'}), {outcome: 'failed', evidence: '3 个文件没有读到'})).verification.outcome, 'failed');
  for (const evidence of ['一切都很好', '日程', '', undefined, 'x'.repeat(501)]) await refuses({}, {evidence});
});

test('what the Owner says in any words is a verdict as the character understood it, kept in the words the Host has; without such words there is none', async () => {
  // The Host reads no meaning: the character states it, tells the Owner what was recorded, and the Owner's next word changes it.
  for (const [outcome, text] of [['passed', '验收通过'], ['passed', '挺好的，就这样吧'], ['passed', '整理会议：不通过，哦看错了，改判为通过'], ['failed', '会议那个日期错了，重做'], ['failed', '都不通过']]) {
    const {verification: v, tell} = await go(ledger(), {by: 'owner', outcome, evidence: text.slice(-4)}, {input: said(` ${text} `)}); assert.deepEqual([v.outcome, v.by, v.evidence], [outcome, 'owner', text]); assert(tell.includes(`“整理会议”已记为${outcome === 'passed' ? '通过' : '不通过'}，依据是他说的“${text.slice(-4)}”；`), tell);
  }
  // The words on this very task are to be copied: whoever has to look for them reads them. Breaks and marks may differ, words may not.
  for (const evidence of [undefined, '', '……', '会议通过了', '用户说发票不行']) await refuses({}, {by: 'owner', evidence}, said('会议那个可以，发票那个不行'), /照抄/); assert.equal((await go(ledger(), {by: 'owner', evidence: '会议那个 可以。'}, {input: said('会议那个可以，发票那个不行')})).verification.by, 'owner');
  assert.match((await go(ledger({verification: {outcome: 'failed', by: 'character'}}), {by: 'owner', evidence: '可以'}, {input: said('其实可以')})).tell, /已记为通过，原来是不通过，依据/); assert.equal((await go(ledger())).tell, undefined, 'its own check is no word of the Owner');
  // No message, one of somebody else, from before the run ended, from the future, or too long ago to be this turn's.
  for (const input of [undefined, ...[{origin: 'verified_tool'}, {receivedAt: NOW - 61000}, {sentAt: Date.parse(ENDED) - 6000}, {receivedAt: NOW + 1}].map(over => said('通过了', over))]) await refuses({}, OWNER, input, /没有 Owner 在这次任务结束之后/);
  await refuses({endedAt: before(900000)}, OWNER, said('通过了', {receivedAt: NOW - 600001}), /十分钟之内/); assert.equal((await go(ledger(), OWNER, {input: said('通过了', {sentAt: Date.parse(ENDED) - 4000})})).verification.by, 'owner', 'two clocks are never quite the same');
  // Whose verdict it is has to be said; the character's own never becomes the Owner's, whatever the Owner has just said.
  await refuses({}, {by: undefined}, said('两个都通过'), /by 要写清/); await refuses({}, {by: 'model'}, said('通过了'), /by must be/); await refuses({}, {evidence: '通过了'}, said('通过了'), /by 填 owner/); assert.equal((await go(ledger(), {}, {input: said('你先自己核对')})).verification.by, 'character');
});

test('the plain form “name: verdict” is compared, not understood: nothing the character states can turn it', async () => {
  const other = {id: 'r2', title: '整理发票', endedAt: ENDED};
  for (const [outcome, wrong, text] of [['passed', 'failed', '整理会议：通过'], ['failed', 'passed', ' 整理会议: 不通过。']]) for (const by of ['owner', 'character', undefined]) {
    assert.deepEqual((({outcome, by}) => [outcome, by])((await go(ledger(), {outcome, by}, {input: said(text)})).verification), [outcome, 'owner']); await refuses({}, {outcome: wrong, by}, said(text), /相反/);
  }
  await refuses({others: [other]}, OWNER, said('整理发票：通过'), /指的不是这一次/); await refuses({title: '整理', others: [{...other, title: '整理会议'}]}, OWNER, said('整理会议：通过'), /指的不是这一次/);
  // With several runs of that name it means the latest that had ended when it was written.
  const again = endedAt => ({others: [{id: 'r3', title: '整理会议', endedAt}]}); await refuses(again(before(30000)), OWNER, said('整理会议：通过'), /指的不是这一次/); assert.equal((await go(ledger(again(before(500))), {}, {input: said('整理会议：通过')})).verification.by, 'owner');
});

test('only the Owner changes what the Owner decided', async () => {
  const decided = {verification: {outcome: 'failed', by: 'owner', at: new Date(NOW - 30000).toISOString()}}; await refuses(decided, {}, undefined, /只有 Owner/);
  assert.equal((await go(ledger(decided), {evidence: '整理会议：通过'}, {input: said('整理会议：通过', {sentAt: NOW - 2000})})).verification.outcome, 'passed'); assert.equal((await go(ledger({verification: {outcome: 'failed', by: 'character'}}))).verification.outcome, 'passed');
  // Taking back is the Owner's as well, and the character's own check has no part in the message the Owner's verdict came with.
  await refuses({verification: {outcome: 'failed', by: 'character'}}, {outcome: 'unverified'}, undefined, /只有 Owner/); await refuses({verification: {outcome: 'passed', by: 'owner', message: {messageId: 'm7'}}}, {}, said('可以了'), /只有 Owner/);
  // A verdict of an older version tells nothing about the messages used for it: only a message provably written after it counts.
  const text = '整理会议：通过'; await refuses(decided, {}, said(text), /旧版本/); await refuses(decided, {}, said(text, {sentAt: NOW - 30001}), /旧版本/);
  const known = {verification: {...decided.verification, message: {sessionId: 's', messageId: 'm5', eventSeq: 5, at: new Date(NOW - 31000).toISOString()}}}; await refuses(known, {}, said(text), /旧版本/); await refuses(known, {}, said(text, {sentAt: NOW - 32000}), /旧版本/);
  const l = ledger(known); await go(l, {}, {input: said(text, {sentAt: NOW - 2000})}); assert.deepEqual([l.saved[0][2].judged[0], l.saved[0][2].judged.length], ['m5', 2], 'the one it was known by stays used');
});

test('one message may speak of several tasks, but of one run of each name', async () => {
  const text = '两个都通过', earlier = before(3600000), message = {sessionId: 's', messageId: 'm7', eventSeq: 7, at: before(1000)}, input = said(text), judged = (over = {}, by = message) => ({id: 'r2', title: '整理会议', endedAt: earlier, verification: {outcome: 'passed', by: 'owner', message: by}, ...over});
  assert.deepEqual((await go(ledger(), OWNER, {input})).verification.message, message); assert.equal((await go(ledger())).verification.message, undefined, 'a check of the character has none');
  assert.equal((await go(ledger({others: [judged({title: '整理发票'})]}), OWNER, {input})).verification.by, 'owner', 'it spoke of the other task as well');
  await refuses({others: [judged()]}, OWNER, input, /已经用于/); await refuses({endedAt: earlier, others: [judged({endedAt: ENDED})]}, OWNER, input, /已经用于/); await refuses({others: [judged({}, {...message, eventSeq: 3, at: 'before'})]}, OWNER, input, /已经用于/); // delivered twice
  assert.equal((await go(ledger({verification: judged().verification}), OWNER, {input})).repeated, true); await refuses({verification: judged().verification}, {...OWNER, outcome: 'failed'}, input, /再说一句/);
});

test('a run is found in whichever ledger has it; one that did not go through cannot be checked', async () => {
  const other = ledger({id: 'r9'}), l = ledger(); await go([other, l]); assert.deepEqual([other.saved.length, l.saved.length], [0, 1]);
  await assert.rejects(go([other]), /No such run/); await assert.rejects(go(ledger({error: 'did not go through'})), /go through/); await assert.rejects(go(ledger(), {outcome: 'done'}), /outcome/);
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
    review: (run, outcome, lesson, evidence = w.input?.text, by = 'owner') => w.work.review(agent, {run, outcome, by, evidence, ...(lesson ? {lesson, scope: '整理文件'} : {})}),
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
      w.again(second, over); assert.equal((await w.review('r2', 'failed', '又一条')).repeated, true); await assert.rejects(w.review('r2', 'passed'), /再说一句/);
      assert.deepEqual([w.verdict('r2'), w.verdict('r1'), w.record('r2').judged.length, w.lessons()], ['failed', undefined, 2, ['改名会丢顺序']], round); if (round === 'same process') await w.restart();
    }
    // Written before the verdict in force and delivered for the first time after it.
    w.say(PASS, {sentAt: Date.parse(w.record('r2').verification.message.sentAt) - 1}); await assert.rejects(w.review('r2', 'passed'), /现在才送到/); assert.equal(w.verdict('r2'), 'failed');
    // The Owner really changes the verdict once more; the lesson of the first one may be learned again, from this check.
    w.say(PASS); await w.review('r2', 'passed', '先按日期改名'); assert.deepEqual([w.verdict('r2'), w.lessons()], ['passed', ['先按日期改名']]);
    // A verdict without a lesson: the same turn may still add one, a redelivery may not. A message without an id is known by its event.
    const plain = w.say(FAIL, {messageId: undefined}); await w.review('r2', 'failed'); w.again(plain, {receivedAt: plain.receivedAt}); await assert.rejects(w.review('r2', 'passed'), /相反|再说一句|现在才/); w.input = plain; assert.equal((await w.review('r2', 'failed', '同一轮补上')).lesson.saved, true); w.say(PASS); await w.review('r2', 'passed');
    const bare = w.say(FAIL); await w.review('r2', 'failed'); w.again(bare); assert.equal((await w.review('r2', 'failed', '重投补上')).lesson.saved, false); assert.deepEqual(w.lessons(), []);
    const mark = w.record('r2').experience; await (w.long ? w.long.setExperience(w.agent, 'r2', 'another verdict', {pending: true}) : w.tasks.setExperience('r2', 'another verdict', {pending: true})); assert.deepEqual(w.record('r2').experience, mark, 'a mark belongs to its verdict');
    // Another task by name with a message of its own; at once and out of order each run gets what its message says.
    const [a, b] = [w.say('整理发票：不通过'), w.say('整理会议：不通过')]; w.input = b; const one = w.review('r2', 'failed'); w.input = a; const two = w.review('r3', 'failed'), three = w.review('r2', 'failed'); await one; await two; await assert.rejects(three, /指的不是这一次/); assert.deepEqual([w.verdict('r1'), w.verdict('r2'), w.verdict('r3')], [undefined, 'failed', 'failed']);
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
    const w = office(t, kind), told = [], trail = []; await w.restart(); let truth, broken, clock = Date.now() - 60000; // truth: the message in force
    for (let step = 0; step < 40; step++) {
      const act = ['new', 'new', 'again', 'again', 'late', 'own', 'ledger', 'memory', 'restart', 'sync'][random(10)], before = structuredClone(w.record('r3')); trail.push(act); const at = `${kind}, seed ${seed}: ${trail.join(' ')}`;
      if (act === 'new' || act === 'late') {
        const outcome = ['passed', 'failed', 'passed', 'failed', 'unverified'][random(5)], sentAt = act === 'late' ? clock - 1 - random(500) : (clock += 1000), lesson = outcome !== 'unverified' && random(2) ? '经验' + step : undefined, plain = outcome !== 'unverified' && random(2), message = {...w.say(plain ? `整理发票：${outcome === 'passed' ? '通过' : '不通过'}` : '发票那个，我再想了想', {sentAt}), outcome};
        const ok = await w.review('r3', outcome, lesson).then(r => r, () => null), taken = !!ok && !ok.repeated;
        assert.equal(taken, broken !== 'ledger' && (!truth || sentAt >= truth.sentAt) && (outcome !== 'unverified' || ['passed', 'failed'].includes(before.verification?.outcome)), at); if (taken) { if (before.verification?.outcome !== outcome) told.forEach(m => { m.lesson = undefined; }); truth = message; told.push(Object.assign(message, {lesson})); } else assert.deepEqual(w.record('r3'), before, at);
      }
      // The character's own check counts until the Owner has spoken for the first time.
      if (act === 'own') { w.say('你自己核对一下'); const lesson = '核对' + step, ok = await w.review('r3', 'failed', lesson, '有 3 个文件没有读到', 'character').then(r => !r.repeated, () => false); assert.equal(ok, !truth && broken !== 'ledger', at); if (ok) told.push({own: true, lesson}); else assert.deepEqual([w.record('r3').verification, w.record('r3').judged], [before.verification, before.judged], at); }
      const spoken = told.filter(m => !m.own); if (act === 'again' && spoken.length) { const message = spoken[random(spoken.length)]; w.again(message, {sessionId: 's' + random(3)}); const ok = await w.review('r3', message.outcome, message.outcome === 'unverified' ? undefined : '重投' + step).then(() => true, () => false); assert.equal(ok, message === truth, at); assert.deepEqual([w.record('r3').verification, w.record('r3').judged], [before.verification, before.judged], at); }
      if (act === 'ledger' && !broken) { broken = 'ledger'; w.repair = w.breakLedger(); } else if (act === 'memory' && !broken) { broken = 'memory'; w.repair = w.breakMemory(); } else if (act === 'ledger' || act === 'memory') { w.repair(); broken = undefined; }
      if (act === 'restart') await w.restart(); if (act === 'sync') { w.work.sync(w.agent); await w.work.reviewing; }
      if (truth) assert.equal(w.verdict('r3'), truth.outcome, at); const allowed = new Set(told.map(m => m.lesson).filter(Boolean)); for (const lesson of w.lessons()) assert(allowed.has(lesson), `${lesson} is recalled, ${at}`);
    }
    if (broken) w.repair(); await w.restart(); w.work.sync(w.agent); await w.work.reviewing; assert.deepEqual(w.lessons(), told.map(m => m.lesson).filter(Boolean).sort(), `nothing is lost, ${kind}, seed ${seed}`); assert(!w.record('r3').experience?.pending);
  }
});

for (const kind of ['Executor', 'Long Tasks', 'both']) test(`${kind}: one sentence on two tasks judges both; a wrong record is changed or taken back with its lessons`, async t => {
  const w = office(t, kind); await w.restart(); const state = () => ['r1', 'r2', 'r3'].map(w.verdict), first = w.say('会议那个还行，发票的不对，重做吧');
  await w.review('r2', 'passed', '先按日期改名'); await w.review('r3', 'failed', '发票缺金额'); assert.deepEqual([state(), w.lessons()], [[undefined, 'passed', 'failed'], ['先按日期改名', '发票缺金额'].sort()]); await assert.rejects(w.review('r1', 'passed'), /已经用于/, 'the older run of that name');
  w.say('记错了，会议也不行'); await w.review('r2', 'failed'); assert.deepEqual([state(), w.lessons()], [[undefined, 'failed', 'failed'], ['发票缺金额']]);
  // Taken back: no verdict, no lesson, and still the Owner's to decide.
  const back = w.say('发票我还没看呢，先别记'); await assert.rejects(w.review('r3', 'unverified', '不该学到'), /without a lesson/); await assert.rejects(w.review('r3', 'unverified', undefined, 'x', 'character'), /只有 Owner/); assert.match((await w.review('r3', 'unverified')).tell, /结论已撤回，原来是不通过，依据/); assert.deepEqual([state(), w.lessons()], [[undefined, 'failed', 'unverified'], []]);
  await assert.rejects(w.review('r1', 'unverified'), /还没有结论/); await w.restart(); w.say('你自己看看'); await assert.rejects(w.review('r3', 'failed', undefined, '有 3 个文件没有读到', 'character'), /只有 Owner/); await assert.rejects(w.review('r3', 'unverified'), /还没有结论/);
  for (const message of [first, back]) { w.again(message); await assert.rejects(w.review('r3', 'failed', '发票缺金额')); } assert.deepEqual([state(), w.lessons()], [[undefined, 'failed', 'unverified'], []]);
  w.say('看完了，发票可以'); await w.review('r3', 'passed', '发票按月份放'); assert.deepEqual([state(), w.lessons()], [[undefined, 'failed', 'passed'], ['发票按月份放']]);
});

test('the character is shown what has just ended and what was decided on it, by time alone, in the Owner\'s Session only', async t => {
  const w = office(t, 'both', [['r4', '整理照片', 25], ['r5', '整理附件', 0.5, 'cancelled']]); await w.restart(); w.say('晚上吃什么');
  const seen = () => w.work.context(w.agent), line = name => seen().split('\n').find(l => l.includes(`「${name}」`));
  assert.match(seen(), /先用 work_review/); assert.match(line('整理会议'), /run r2 .*还没有结论/); assert.match(line('整理发票'), /run r3 .*还没有结论/, 'a background task too'); assert.doesNotMatch(seen(), /r1|整理照片|整理附件/, 'the latest of a name, of the last day, that went through');
  w.say('发票不对'); await w.review('r3', 'failed'); await w.review('r2', 'failed', undefined, '有 3 个文件没有读到', 'character'); assert.match(line('整理发票'), /用户说不通过/); assert.match(line('整理会议'), /你核对为不通过/); w.say('发票先撤了'); await w.review('r3', 'unverified'); assert.match(line('整理发票'), /用户撤回了结论/);
  const quiet = office(t, 'Executor'); await quiet.restart(); for (const agent of [{session: {header: {id: 'other'}}}, undefined]) assert.equal(quiet.work.context(agent), ''); assert.notEqual(quiet.work.context(quiet.agent), ''); quiet.tasks.records = []; assert.equal(quiet.work.context(quiet.agent), '', 'nothing to say, nothing said');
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

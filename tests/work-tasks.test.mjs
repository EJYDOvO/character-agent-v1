// Tasks handed to the Executor: what it may touch, for how long, and what the Host itself records about the result.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {within} from '../packages/character-work/paths.mjs';
import {WorkService} from '../packages/character-work/service.mjs';
import {WorkTasks} from '../packages/character-work/tasks.mjs';

const link = (target, at) => fs.symlinkSync(target, at, 'junction');
function world(t, {characterId = 'a'} = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'work-tasks-'))); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const make = (...parts) => { const p = path.join(dir, ...parts); fs.mkdirSync(p, {recursive: true}); return p; };
  const put = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, text); return file; };
  // As installed: the workspace lies inside the protected Home, next to the character's data.
  const home = make('user'), dsh = make('user', 'dsh'), workspace = make('user', 'dsh', 'workspace'), data = make('user', 'dsh', 'data'), docs = make('user', 'Documents');
  const w = {dir, home, workspace, data, docs, make, put, runs: [], ledgers: [], granted: [], clock: {now: Date.parse('2030-01-01T00:00:00Z')}};
  w.start = (id = characterId) => { const ledger = new WorkTasks({file: path.join(data, 'work-tasks.json'), characterId: id, home, protect: [dsh, data], now: () => w.clock.now, retryMs: 10, writable: () => w.granted,
    start: async spec => { w.starting = spec; await w.slow; if (w.refuse) throw Error('no provider'); const run = {...spec, ...Promise.withResolvers(), disposed: 0}; w.runs.push(run); if (w.dies) run.reject(Error('late failure')); return {result: run.promise, dispose: async () => { run.disposed++; if (w.deaf) return new Promise(() => {}); run.resolve({stopReason: 'aborted', output: []}); }}; }}); w.ledgers.push(ledger); return ledger; };
  // Until the task is recorded and its folder free, however busy the computer is; some ends are never recorded.
  w.end = async (run, stopReason = 'completed', text = '{"worker":"worker-executor"}') => {
    run.resolve({stopReason, output: [{type: 'text', text}]});
    // Access ends before the asynchronous output scan. Wait for the actual settlement.
    for (const ledger of w.ledgers) {
      const task = ledger.list().find(t => t.childSessionId === run.childId);
      if (task) await ledger.result(task.id);
    }
  };
  w.give = (tasks, over = {}) => tasks.delegate({id: 'owner-session'}, {title: '整理会议', goal: '列出日程', acceptance: '每条有日期', ...over}, {workspace: w.workspace, signal: AbortSignal.timeout(1000)});
  return w;
}

test('a path is judged by where it really leads, whether or not it exists yet', t => {
  const w = world(t), own = w.make('own'), secret = w.make('secret'), file = w.put(path.join(own, 'a.txt')); w.put(path.join(secret, 'key.txt'));
  assert(within(file, [own])); assert(within(path.join(own, 'new', 'deep', 'b.txt'), [own])); assert(within(file, [file]), 'a single file'); assert(!within(path.join(own, 'b.txt'), [file]));
  assert(!within(path.join(secret, 'key.txt'), [own])); assert(!within(path.join(own, '..', 'secret', 'key.txt'), [own])); assert(!within(path.join(secret, 'absent'), [own])); assert(!within(own + '-2', [own])); assert(!within(own, []));
  link(secret, path.join(own, 'out')); assert(!within(path.join(own, 'out', 'key.txt'), [own])); assert(!within(path.join(own, 'out', 'absent'), [own]));
  link(path.join(w.dir, 'gone'), path.join(own, 'dangling')); assert(!within(path.join(own, 'dangling'), [own]), 'a link to nowhere could lead out'); assert(!within(path.join(own, 'dangling', 'x'), [own]));
  assert(!within('package.json', [fs.realpathSync.native(process.cwd())]), 'a relative path has no meaning here');
});

test('without an output folder the task gets a new one in the workspace, bound before the Executor starts', async t => {
  const w = world(t), tasks = w.start(), input = w.put(path.join(w.docs, '会议.md')); let bound;
  const original = tasks.start; tasks.start = spec => { bound = JSON.parse(fs.readFileSync(tasks.file, 'utf8')).tasks[0]; return original(spec); };
  const given = await w.give(tasks, {title: '整理/会议: 十月', inputs: [input]}), run = w.runs[0];
  assert.equal(path.dirname(given.output), w.workspace); assert.match(path.basename(given.output), /^整理-会议- 十月-[0-9a-f]{4}$/); assert(fs.statSync(given.output).isDirectory());
  assert.deepEqual([bound.childSessionId, bound.output, bound.status], [run.childId, given.output, 'running'], 'stored before the start'); assert.equal(run.cwd, given.output);
  for (const text of ['列出日程', '每条有日期', input, given.output]) assert(run.prompt.includes(text), text);
  assert.deepEqual(tasks.roots(run.childId), {read: [input, given.output], write: [given.output]}); assert.equal(tasks.roots('another-session'), undefined);
});

test('an output folder must be writable for the character itself', async t => {
  const w = world(t), tasks = w.start(), sibling = w.make('user', 'Documents', 'other');
  await assert.rejects(() => w.give(tasks, {output: w.docs}), /work_grant/); await assert.rejects(() => w.give(tasks, {output: path.join(w.workspace, '..', 'data')}), /work_grant/); await assert.rejects(() => w.give(tasks, {output: path.join(w.docs, 'new')}), /work_grant/);
  assert(!fs.existsSync(path.join(w.docs, 'new'))); link(w.docs, path.join(w.workspace, 'way-out')); await assert.rejects(() => w.give(tasks, {output: 'way-out'}), /work_grant/); await assert.rejects(() => w.give(tasks, {output: w.put(path.join(w.workspace, 'file'))}), /folder/);
  assert.equal(w.runs.length, 0); w.granted = [w.docs]; const {output} = await w.give(tasks, {output: w.docs}), [run] = w.runs; assert.equal(output, w.docs);
  assert(tasks.roots(run.childId)); w.granted = [sibling]; assert.equal(tasks.roots(run.childId), undefined, 'withdrawn from the character, withdrawn from the task');
  assert.equal((await w.give(tasks, {output: 'reports/october'})).output, path.join(w.workspace, 'reports', 'october'));
});

test('a workspace that holds a protected folder can still take a new folder beside it', async t => {
  const w = world(t), tasks = w.start(), wide = path.dirname(w.data); w.workspace = wide; // the data directory lies in the workspace
  assert.equal(path.dirname((await w.give(tasks)).output), wide);
  for (const output of ['data', path.join('data', 'new'), '.']) await assert.rejects(() => w.give(tasks, {output}), /work_grant/, output); assert(!fs.existsSync(path.join(w.data, 'new')));
});

test('inputs from protected places are refused', async t => {
  const w = world(t), tasks = w.start(), key = w.put(path.join(w.home, '.ssh', 'id')), memory = w.put(path.join(w.data, 'memory.sqlite'));
  for (const input of [key, memory, w.data, w.home, path.join(w.docs, 'absent'), 'relative.md', '~/x']) await assert.rejects(() => w.give(tasks, {inputs: [input]}), Error, input);
  link(path.dirname(key), path.join(w.workspace, 'keys')); await assert.rejects(() => w.give(tasks, {inputs: [path.join(w.workspace, 'keys', 'id')]}), /cannot be handed over/);
  assert.equal(w.runs.length, 0); assert.deepEqual(fs.readdirSync(w.workspace), ['keys'], 'a refused request leaves no folder behind');
  await w.give(tasks, {inputs: [w.put(path.join(w.workspace, 'inbox', 'a.txt')), w.docs]}); assert.equal(w.runs.length, 1, 'the workspace itself is no protected place');
});

test('access ends with the task, after a day, and when a folder is exchanged', async t => {
  const w = world(t), tasks = w.start(), folder = w.make('user', 'Documents', 'in'); await w.give(tasks, {inputs: [folder]}); const [run] = w.runs, out = run.cwd;
  fs.renameSync(folder, folder + '-old'); link(w.data, folder); assert.deepEqual(tasks.roots(run.childId), {read: [out], write: [out]}, 'the exchanged input is gone');
  fs.renameSync(out, out + '-old'); for (const other of [w.docs, w.make('user', 'dsh', 'workspace', 'other')]) { link(other, out); assert.equal(tasks.roots(run.childId), undefined, other); fs.unlinkSync(out); } fs.renameSync(out + '-old', out);
  const start = w.clock.now; w.clock.now += 24 * 3600000; assert.equal(tasks.roots(run.childId), undefined, 'after a day'); w.clock.now = start; assert(tasks.roots(run.childId));
  await w.end(run); assert.equal(tasks.roots(run.childId), undefined, 'finished'); assert.deepEqual(w.start('b').list(), [], 'another character sees none of it');
});

test('the Host lists what changed in the output folder, whatever the Executor says', async t => {
  const w = world(t), tasks = w.start(), out = path.join(w.workspace, 'out'); for (const f of ['same', 'edited', 'removed']) w.put(path.join(out, f + '.txt'), f);
  const {id} = await w.give(tasks, {output: out}), [run] = w.runs; w.put(path.join(out, 'sub', '新.md'), '内容'); w.put(path.join(out, 'edited.txt'), 'EDITED'); fs.unlinkSync(path.join(out, 'removed.txt')); link(w.docs, path.join(out, 'link'));
  assert.equal((await tasks.result(id, 10)).status, 'running'); await w.end(run, 'completed', '我还写了 secret.txt');
  const done = await tasks.result(id), sha = text => createHash('sha256').update(text).digest('hex');
  assert.deepEqual([done.status, done.report], ['finished', '我还写了 secret.txt']);
  assert.deepEqual(done.files, [{path: 'edited.txt', change: 'changed', size: 6, sha256: sha('EDITED')}, {path: 'removed.txt', change: 'removed'}, {path: 'sub/新.md', change: 'added', size: 6, sha256: sha('内容')}]);
  assert.deepEqual(w.start().list()[0].files, done.files, 'kept over a restart');
});

test('ways a task ends', async t => {
  const w = world(t), tasks = w.start(), status = id => tasks.get(id).status;
  const one = await w.give(tasks), two = await w.give(tasks); await w.end(w.runs[0], 'error'); assert.equal(status(one.id), 'failed');
  w.put(path.join(two.output, 'part.txt')); const stopped = await tasks.cancel(two.id); assert.deepEqual([w.runs[1].disposed, stopped.status, stopped.files.map(f => f.path)], [1, 'cancelled', ['part.txt']]); await assert.rejects(() => tasks.cancel(two.id), /not running/);
  w.refuse = true; await assert.rejects(() => w.give(tasks), /no provider/); assert.equal(tasks.list().at(-1).status, 'failed'); assert(!fs.existsSync(tasks.list().at(-1).output), 'the unused folder is taken away'); w.refuse = false;
  const four = await w.give(tasks); tasks.close(); await w.end(w.runs[2], 'aborted'); assert.equal(status(four.id), 'running', 'a Host that is stopping records no end');
  const again = w.start(); assert.equal(again.get(four.id).status, 'interrupted'); assert.equal(again.roots(w.runs[2].childId), undefined);
});

test('a task being stopped loses its files at once, even when its model does not react', async t => {
  const w = world(t), tasks = w.start(), {id} = await w.give(tasks), [run] = w.runs; w.deaf = true; assert(tasks.roots(run.childId));
  const stopping = tasks.cancel(id, 20); assert.equal(tasks.roots(run.childId), undefined); await assert.rejects(stopping, /not stopped yet/); assert.equal(tasks.roots(run.childId), undefined); assert.equal(tasks.get(id).status, 'running');
  await w.end(run, 'aborted'); assert.equal(tasks.get(id).status, 'cancelled');
});

test('three at a time, never two in one folder', async t => {
  const w = world(t), tasks = w.start(), out = path.join(w.workspace, 'out'); await w.give(tasks, {output: out});
  for (const output of [out, path.join(out, 'sub'), w.workspace]) await assert.rejects(() => w.give(tasks, {output}), /another task/); assert(!fs.existsSync(path.join(out, 'sub')));
  await w.give(tasks); await w.give(tasks); await assert.rejects(() => w.give(tasks), /3/); await w.end(w.runs[0]); await w.give(tasks, {output: out});
});

// The Host needs a moment to start an Executor; until then its slot and its folder must already be taken.
const slowly = w => { const gate = Promise.withResolvers(); w.slow = gate.promise; return () => { w.slow = undefined; gate.resolve(); }; };
const outcomes = async list => (await Promise.allSettled(list)).map(r => r.status === 'fulfilled' ? 'ok' : r.reason.message);

test('started at the same moment: still three at a time and one to a folder, by whatever path', async t => {
  const w = world(t), tasks = w.start(), go = slowly(w), four = [1, 2, 3, 4].map(() => w.give(tasks)); go(); const seen = await outcomes(four); assert.deepEqual([seen.filter(x => x === 'ok').length, w.runs.length], [3, 3]); assert.match(seen[3], /At most 3/);
  const out = path.join(w.workspace, 'out', 'a'), alias = path.join(w.workspace, 'alias');
  for (const other of [out, path.join(out, 'sub'), path.dirname(out), path.join(out, '..', 'a'), path.join(alias, 'a')]) {
    const v = world(t), moved = p => p.replace(w.workspace, v.workspace), both = v.start(), free = slowly(v); v.make('user', 'dsh', 'workspace', 'out'); link(path.join(v.workspace, 'out'), moved(alias));
    const pair = [v.give(both, {output: moved(out)}), v.give(both, {output: moved(other)})]; free(); const result = await outcomes(pair); assert.equal(result[0], 'ok'); assert.match(result[1], /another task/, other); assert.equal(v.runs.length, 1);
  }
});

test('a start that fails gives slot and folder back at once', async t => {
  const w = world(t), tasks = w.start(), out = path.join(w.workspace, 'out'); w.refuse = true; const free = slowly(w), three = [out, 'b', 'c'].map(output => w.give(tasks, {output})); free(); assert.deepEqual(await outcomes(three), Array(3).fill('no provider')); w.refuse = false;
  assert.deepEqual(tasks.list().map(x => x.status), Array(3).fill('failed')); assert.equal(tasks.runs.size, 0); for (const output of [out, 'b', 'c']) await w.give(tasks, {output}); assert.equal(w.runs.length, 3);
  // The place of one that ends goes to exactly one of two that ask at that moment.
  const next = slowly(w); await w.end(w.runs[0]); const two = [w.give(tasks, {output: out}), w.give(tasks, {output: out})]; next(); assert.equal((await outcomes(two)).filter(x => x === 'ok').length, 1);
});

test('cancelled, withdrawn, switched or closed while it starts: it does not go on', async t => {
  const during = async (t, act, {output} = {}) => { const w = world(t), tasks = w.start(); w.granted = [w.docs]; const free = slowly(w), given = w.give(tasks, output ? {output: w.docs} : {}); given.catch(() => {}); await new Promise(r => setImmediate(r)); const [task] = tasks.list(), acted = act(w, tasks, task); acted?.catch?.(() => {}); free(); await assert.rejects(given, /启动时被停止/); await acted; await new Promise(r => setTimeout(r, 20)); return {w, tasks, task: tasks.get(task.id)}; };
  const one = await during(t, (w, tasks, task) => { const stopped = tasks.cancel(task.id); assert(w.starting.signal.aborted, 'the start itself is told'); return stopped; }); assert.deepEqual([one.task.status, one.w.runs[0].disposed, one.tasks.runs.size], ['cancelled', 1, 0]); assert.equal(one.tasks.roots(one.task.childSessionId), undefined);
  const two = await during(t, w => { w.granted = []; }, {output: true}); assert.deepEqual([two.task.status, two.w.runs[0].disposed, two.tasks.runs.size], ['cancelled', 1, 0]);
  const three = await during(t, (w, tasks) => { tasks.close(); assert(w.starting.signal.aborted, 'the start itself is told'); }); assert.deepEqual([three.task.status, three.w.runs[0].disposed], ['running', 1]); await assert.rejects(three.w.give(three.tasks), /切换角色/); assert.equal(three.w.start().get(three.task.id).status, 'interrupted');
});

test('while a switch is under way nothing starts; a switch that does not happen leaves no block; what ends after a stop is not finished', async t => {
  const w = world(t), tasks = w.start(); let switching = true; tasks.held = () => switching; await assert.rejects(w.give(tasks), /切换角色/); assert.equal(tasks.list().length, 0); switching = false; const {id} = await w.give(tasks);
  w.deaf = true; const stopping = tasks.cancel(id, 5); await assert.rejects(stopping, /not stopped yet/); await w.end(w.runs[0], 'completed'); assert.equal(tasks.get(id).status, 'cancelled'); assert.throws(() => tasks.reviewable(id), /went through/);
});

test('incomplete requests and an unreadable record start nothing', async t => {
  const w = world(t), tasks = w.start();
  for (const over of [{title: ''}, {goal: ' '}, {acceptance: undefined}, {goal: 'x'.repeat(8001)}, {inputs: 'a'}, {inputs: Array(21).fill(w.docs)}, {output: 5}]) await assert.rejects(() => w.give(tasks, over), Error, JSON.stringify(over).slice(0, 60));
  assert.deepEqual([w.runs.length, tasks.list().length], [0, 0]); fs.writeFileSync(tasks.file, '{broken'); const broken = w.start();
  await assert.rejects(() => w.give(broken), /unreadable/); assert.equal(fs.readFileSync(tasks.file, 'utf8'), '{broken');
});

test('a finished task is checked against its report and the files the Host listed', async t => {
  const w = world(t), tasks = w.start(), {id, output} = await w.give(tasks), [run] = w.runs; assert.throws(() => tasks.reviewable(id), /went through/); assert.equal(tasks.reviewable('absent'), undefined);
  w.put(path.join(output, 'list.md'), '共 12 条日程'); w.put(path.join(output, 'big.bin'), 'x'.repeat(1_100_000)); w.put(path.join(output, 'later.md'), 'first'); await w.end(run, 'completed', '做完了');
  w.put(path.join(output, 'later.md'), 'changed since'); assert.deepEqual(tasks.reviewable(id), {title: '整理会议', endedAt: tasks.get(id).endedAt, report: '做完了', records: ['共 12 条日程'], verification: undefined, judged: undefined, experience: undefined}, 'a file changed later is no result of this task'); assert.deepEqual(tasks.finished(), [{id, title: '整理会议', endedAt: tasks.get(id).endedAt, verification: undefined, judged: undefined}]);
  const v = {outcome: 'passed', by: 'character', evidence: '共 12 条日程', at: 'x'}; tasks.setVerification(id, v); assert.deepEqual(tasks.finished().map(r => r.verification), [v]); assert.deepEqual(w.start().get(id).verification, v); assert.throws(() => tasks.setVerification('absent', v), /No such task/);
  const two = await w.give(tasks); await w.end(w.runs[1], 'error'); assert.throws(() => tasks.reviewable(two.id), /went through/); assert.deepEqual(tasks.finished().map(r => r.id), [id]);
});

test('two runs of one name and one "passed" of the Owner: one verdict, whatever is called at once, repeated, not stored or restarted', async t => {
  const w = world(t), agent = {session: {header: {id: 's'}, seq: 1}}, text = '整理会议：通过', lessons = [], input = {origin: 'direct_user', sessionId: 's', eventSeq: 1, messageId: 'm1', text, receivedAt: Date.now()};
  w.clock.now = Date.now() - 7200000; const tasks = w.start(), ids = [];
  for (let i = 0; i < 2; i++) { ids.push((await w.give(tasks)).id); await w.end(w.runs[i]); w.clock.now += 60000; }
  const service = of => new WorkService({tasks: of, identity: {forSession: () => ({}), latestInput: () => ({...input})},
    // A second ledger that answers slowly: calls made at once meet while they wait for it.
    background: () => ({reviewable: async () => undefined, finished: () => new Promise(r => setTimeout(r, 5, []))}), memory: () => ({settleVerdict: (_owner, run, taught) => { lessons.push(run.id); return taught.map(() => ({id: 'l'})); }})});
  const say = (of, id, outcome = 'passed') => of.review(agent, {run: id, outcome, by: 'owner', evidence: input.text, lesson: '先看日期', scope: '会议'}), verdicts = of => ids.map(id => of.get(id).verification?.by), one = service(tasks);
  // Not stored: nothing is used up, and the same words count once the disk is back.
  const away = w.data + '-away'; fs.renameSync(w.data, away); await assert.rejects(say(one, ids[1]), /ENOENT/); fs.renameSync(away, w.data); assert.deepEqual(verdicts(tasks), [undefined, undefined]); lessons.length = 0;
  const seen = await Promise.allSettled([say(one, ids[0]), say(one, ids[1]), say(one, ids[0]), say(one, ids[1])]); assert.deepEqual(seen.map(r => r.status), ['rejected', 'fulfilled', 'rejected', 'fulfilled']);
  assert.deepEqual(verdicts(tasks), [undefined, 'owner']); assert.deepEqual([...new Set(lessons)], [ids[1]], 'a refused verdict reaches no memory');
  const later = w.start(), again = service(later); await assert.rejects(say(again, ids[0]), /已经用于/); assert.deepEqual(verdicts(later), [undefined, 'owner'], 'after a restart');
  // Another Session, another message without a name: the first run is the only one that waits.
  Object.assign(input, {sessionId: 's2', messageId: 'm2', text: '验收没通过'}); assert.equal((await say(again, ids[0], 'failed')).verification.message.sessionId, 's2'); assert.deepEqual(verdicts(later), ['owner', 'owner']);
  // The character's own check, asked for while the Owner's word is still being stored, does not replace it.
  const third = await w.give(later); w.put(path.join(third.output, 'list.md'), '共 12 条日程'); await w.end(w.runs[2]); w.clock.now += 1000; Object.assign(input, {messageId: 'm3', text: '整理会议：不通过', receivedAt: Date.now()});
  const word = again.review(agent, {run: third.id, outcome: 'failed', evidence: 'x'}); Object.assign(input, {messageId: 'm4', text: '先这样'}); await assert.rejects(again.review(agent, {run: third.id, outcome: 'passed', by: 'character', evidence: '共 12 条日程'}), /只有 Owner/); await word; assert.deepEqual([later.get(third.id).verification.outcome, later.get(third.id).verification.by], ['failed', 'owner']);
});

// ---- When the record of tasks cannot be written.
/** Waits for something the Host does by itself, however slow the machine is. */
const until = async (done, what) => { for (const end = Date.now() + 5000; !done(); await new Promise(r => setTimeout(r, 5))) assert(Date.now() < end, 'waited in vain: ' + what); };
/** Breaks the record in one of the ways a disk does; returns what repairs it. */
const FAULTS = {
  'folder gone': w => { const away = w.data + '-away'; fs.renameSync(w.data, away); return () => fs.renameSync(away, w.data); },
  'cannot write': w => { const file = path.join(w.data, 'work-tasks.json.tmp'); fs.mkdirSync(file); return () => fs.rmdirSync(file); },
  'cannot replace': w => { const file = path.join(w.data, 'work-tasks.json'), kept = file + '.kept'; if (fs.existsSync(file)) fs.renameSync(file, kept); fs.mkdirSync(path.join(file, 'x'), {recursive: true}); return () => { fs.rmSync(file, {recursive: true}); if (fs.existsSync(kept)) fs.renameSync(kept, file); }; },
};
const stored = tasks => JSON.parse(fs.readFileSync(tasks.file, 'utf8')).tasks;

for (const [name, fault] of Object.entries(FAULTS)) {
  test(`${name}: a task that cannot be recorded does not start, and gives slot, folder and new folders back`, async t => {
    const w = world(t), tasks = w.start(), output = path.join('reports', 'october'), repair = fault(w);
    for (let i = 0; i < 4; i++) await assert.rejects(w.give(tasks, {output}), Error); assert.deepEqual([w.runs.length, tasks.runs.size, tasks.list().length], [0, 0, 0]); if (name === 'cannot replace') assert(!fs.existsSync(tasks.file + '.tmp')); assert.deepEqual(fs.readdirSync(w.workspace), [], 'the folders made for it are gone too');
    repair(); assert.equal((await w.give(tasks, {output})).status, 'running'); assert.equal(stored(tasks).length, 1); assert(!fs.existsSync(tasks.file + '.tmp'));
  });

  test(`${name}: a task that ended keeps its real result, frees everything and is stored later`, async t => {
    const w = world(t), tasks = w.start(), {id, output} = await w.give(tasks), [run] = w.runs; w.put(path.join(output, 'list.md'), 'done'); const repair = fault(w); await w.end(run, 'completed', '做完了');
    const seen = await tasks.result(id); assert.deepEqual([seen.status, seen.report, seen.files.map(f => f.path)], ['finished', '做完了', ['list.md']]); assert.deepEqual([tasks.unsaved, tasks.runs.size, tasks.roots(run.childId)], [true, 0, undefined]);
    // A verdict is not taken while it could be lost; the next task waits for the record as well.
    assert.throws(() => tasks.setVerification(id, {outcome: 'passed'})); assert.equal(tasks.get(id).verification, undefined); await assert.rejects(w.give(tasks, {output})); assert.equal(tasks.runs.size, 0); await assert.rejects(tasks.cancel(id), /not running/);
    repair(); await until(() => !tasks.unsaved, 'stored by itself'); assert.deepEqual([stored(tasks)[0].status, stored(tasks)[0].report], ['finished', '做完了']);
    assert.equal(w.start().get(id).status, 'finished'); assert.equal((await w.give(tasks, {output})).output, output); assert.equal(w.runs.length, 2, 'the ended one did not run again');
  });
}

test('a start that fails while the record cannot be written ends as failed, not as running', async t => {
  const w = world(t), tasks = w.start(), free = slowly(w), given = w.give(tasks, {output: 'out'}); given.catch(() => {}); await new Promise(r => setImmediate(r)); assert.equal(tasks.phase(tasks.list()[0].id), 'starting');
  const repair = FAULTS['folder gone'](w); w.refuse = true; free(); await assert.rejects(given, /no provider/, 'the real reason'); assert.deepEqual([tasks.list()[0].status, tasks.runs.size, tasks.unsaved], ['failed', 0, true]);
  repair(); w.refuse = false; await w.give(tasks, {output: 'out'}); assert.deepEqual(stored(tasks).map(x => x.status), ['failed', 'running']);
});

test('the character and the page are told what a run does and that a result is not on disk yet', async t => {
  const w = world(t), tasks = w.start(), agent = {session: {header: {id: 's'}}}, service = new WorkService({tasks, identity: {forSession: () => ({})}, grants: {active: () => [], broken: false}}); tasks.retryMs = 60000;
  const {id} = await w.give(tasks), seen = async () => { const [list, one, page] = [await service.task(agent, {action: 'list'}), await service.task(agent, {action: 'result', id}), await service.dispatch({operation: 'list'})]; return [list.tasks[0].phase, one.phase, page.tasks[0].phase, one.status, !!list.note, page.unsaved]; };
  tasks.result = async x => tasks.get(x); assert.deepEqual(await seen(), ['running', 'running', 'running', 'running', false, false]); delete tasks.result;
  FAULTS['cannot write'](w); await w.end(w.runs[0]); assert.deepEqual(await seen(), [undefined, undefined, undefined, 'finished', true, true]); assert.deepEqual(service.running(), [], 'a switch waits for nothing');
});

test('closing stores what could not be stored; a Host that is gone before finds the task interrupted and starts nothing', async t => {
  const w = world(t), tasks = w.start(), {id} = await w.give(tasks), file = tasks.file, repair = FAULTS['cannot write'](w); tasks.retryMs = 60000; await w.end(w.runs[0]); assert.equal(stored(tasks)[0].status, 'running');
  const lost = w.start(); assert.equal(lost.get(id).status, 'interrupted', 'an unwritable record does not keep the character from starting'); assert.equal(lost.roots(w.runs[0].childId), undefined); assert.equal(w.runs.length, 1); lost.records = []; lost.unsaved = false; lost.close();
  repair(); tasks.close(); assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0].status, 'finished');
});

test('starting, running and settling are told apart; what came in before a stop is a result', async t => {
  const w = world(t), tasks = w.start(), {id, output} = await w.give(tasks), [run] = w.runs; assert.equal(tasks.phase(id), 'running'); for (let i = 0; i < 30; i++) w.put(path.join(output, i + '.txt'), 'x'.repeat(100000));
  run.resolve({stopReason: 'completed', output: []}); while (tasks.phase(id) === 'running') await new Promise(r => setImmediate(r)); assert.equal(tasks.phase(id), 'settling'); assert.equal(tasks.roots(run.childId), undefined, 'no file access while its files are listed');
  assert.equal((await tasks.cancel(id)).status, 'finished', 'too late to stop it'); assert.equal(run.disposed, 0); assert.equal(tasks.phase(id), undefined);
});

test('an Executor that never reacts to a stop blocks nothing for long', async t => {
  const w = world(t), tasks = w.start(); tasks.graceMs = 40; w.deaf = true; const {id, output} = await w.give(tasks, {output: 'out'}), [run] = w.runs;
  await assert.rejects(tasks.cancel(id, 5), /not stopped yet/); await assert.rejects(w.give(tasks, {output}), /another task/); assert.equal((await tasks.result(id, 1000)).status, 'cancelled'); assert.equal(tasks.runs.size, 0); await w.give(tasks, {output});
  const {endedAt} = tasks.get(id); w.clock.now += 5000; await w.end(run, 'completed', 'too late'); assert.deepEqual([tasks.get(id).status, tasks.get(id).endedAt, tasks.get(id).report], ['cancelled', endedAt, ''], 'what comes in later changes nothing'); assert.equal(tasks.runs.size, 1, 'and frees no other task');
  // The same while it is still being started.
  const v = world(t), late = v.start(); late.graceMs = 40; const free = slowly(v), given = v.give(late, {output: 'out'}); given.catch(() => {}); await new Promise(r => setImmediate(r)); assert.equal((await late.cancel(late.list()[0].id, 5)).status, 'cancelled', 'nothing runs yet, so nothing is waited for'); await assert.rejects(given, /启动时被停止/); assert.equal(late.runs.size, 0); assert.deepEqual(fs.readdirSync(v.workspace), []);
  free(); await until(() => v.runs[0]?.disposed === 1, 'what starts after all is ended'); assert.equal(late.list()[0].status, 'cancelled');
  // It fails to start after it was given up: the folder may already belong to another task.
  const y = world(t), again = y.start(); again.graceMs = 20; const go = slowly(y), first = y.give(again, {output: 'out'}); first.catch(() => {}); await new Promise(r => setImmediate(r)); const [{id: lost}] = again.list(); await again.cancel(lost, 5); await assert.rejects(first, /启动时被停止/);
  y.slow = undefined; const second = await y.give(again, {output: 'out'}); y.refuse = true; go(); await new Promise(r => setTimeout(r, 5)); assert(fs.existsSync(second.output)); assert.deepEqual(again.list().map(x => x.status), ['cancelled', 'running']);
  // A task whose time is over is stopped by the Host, not only cut off from its files.
  const x = world(t), limited = x.start(); limited.maxRunMs = 30; const long = await x.give(limited); await until(() => limited.get(long.id).status === 'cancelled', 'stopped at its end'); assert.equal(x.runs[0].disposed, 1);
});

test('a start that never answers: whoever waits for it gets an answer, whatever ends it, and what appears later has no power', async t => {
  const soon = p => Promise.race([p.then(v => ({v}), error => ({error})), new Promise(r => setTimeout(r, 1000, 'still waiting'))]), tick = () => new Promise(r => setImmediate(r));
  const ENDINGS = {
    cancelled: [(_w, tasks, id) => tasks.cancel(id, 50), 'cancelled', /启动时被停止/],
    'the character\'s turn ended': [w => w.turn.abort(), 'cancelled', /启动时被停止/],
    'time is over': [(_w, tasks) => { assert.equal(tasks.startMs, 30); }, 'failed', /没有启动/],
    'folder taken back': [(w, tasks) => { tasks.recheck(); assert.deepEqual([...tasks.runs.values()].map(r => r.phase), ['starting'], 'one that may still write goes on'); w.granted = []; tasks.recheck(); }, 'cancelled', /授权已经收回/],
    'character switch': [(w, tasks) => new WorkService({tasks, identity: {}}).stopAll(), 'cancelled', /启动时被停止/],
    'Host closing': [(_w, tasks) => tasks.close(), 'running', /启动时被停止/], // the next Host says interrupted
  };
  for (const [name, [act, status, why]] of Object.entries(ENDINGS)) {
    const w = world(t), tasks = w.start(), free = slowly(w), timers = []; w.turn = new AbortController(); w.granted = [w.docs]; tasks.graceMs = 60000; if (name === 'time is over') tasks.startMs = 30;
    const given = tasks.delegate({id: 'p'}, {title: '整理', goal: 'g', acceptance: 'a', output: path.join(w.docs, 'new')}, {workspace: w.workspace, signal: w.turn.signal}); given.catch(() => {}); await tick();
    const [{id, childSessionId}] = tasks.list(); assert.equal(tasks.phase(id), 'starting', name); timers.push(...tasks.runs.get(id).timers); await act(w, tasks, id);
    const end = await soon(given); assert.match(String(end.error), why, name); assert.deepEqual([tasks.get(id).status, tasks.runs.size, tasks.roots(childSessionId), w.starting.signal.aborted], [status, 0, undefined, true], name);
    assert(timers.length && timers.every(x => x._destroyed), 'no timer is left, ' + name); assert(!fs.existsSync(path.join(w.docs, 'new')), 'its empty folder is gone, ' + name); if (name === 'Host closing') { assert.equal(w.start().get(id).status, 'interrupted'); continue; }
    // The folder is taken by the next task before the lost Executor appears, writes and says "completed".
    w.granted = [w.docs]; w.slow = undefined; const next = await tasks.delegate({id: 'p'}, {title: '整理', goal: 'g', acceptance: 'a', output: path.join(w.docs, 'new')}, {workspace: w.workspace, signal: AbortSignal.timeout(1000)}), before = structuredClone(tasks.list());
    w.put(path.join(next.output, 'a.md')); w.dies = true; free(); await until(() => w.runs.length === 2, name); const lost = w.runs.find(run => run.childId === childSessionId); await until(() => lost.disposed === 1, 'ended, ' + name); await tick();
    assert.deepEqual(tasks.list(), before, name); assert.equal(tasks.roots(childSessionId), undefined); assert(fs.existsSync(path.join(next.output, 'a.md'))); assert.deepEqual(tasks.roots(w.runs.find(run => run !== lost).childId).write, [next.output]);
  }
  // A signal that was over before, and one after the start: that turn may end, the task goes on.
  const w = world(t), tasks = w.start(), dead = AbortSignal.abort(); await assert.rejects(tasks.delegate({id: 'p'}, {title: 'a', goal: 'g', acceptance: 'a'}, {workspace: w.workspace, signal: dead}), /启动时被停止/); assert.deepEqual([tasks.runs.size, w.runs.length], [0, 0], 'not even started');
  const turn = new AbortController(), {id} = await tasks.delegate({id: 'p'}, {title: 'b', goal: 'g', acceptance: 'a'}, {workspace: w.workspace, signal: turn.signal}); turn.abort(); await tick(); assert(tasks.phase(id) === 'running' && tasks.roots(w.runs[0].childId)); await w.end(w.runs[0]); assert(fs.existsSync(tasks.get(id).output), 'a run that ended without a file keeps its folder');
});

// Any order of starts, ends, stops, broken disks and restarts. A failure names its seed: the run can be repeated with it.
test('whatever happens in whatever order: slots, folders and access follow the runs, an end stays what it was, the disk catches up', async t => {
  for (let seed = 1; seed <= 12; seed++) {
    let state = seed * 2654435761 >>> 0; const random = n => { state ^= state << 13; state >>>= 0; state ^= state >>> 17; state ^= state << 5; state >>>= 0; return state % n; };
    const w = world(t), tick = () => new Promise(r => setImmediate(r)), ended = new Map(), trail = []; let tasks = w.start(), repair, accepted = 0; tasks.graceMs = 15;
    const check = why => {
      const active = [...tasks.runs.values()].map(run => run.output), at = `seed ${seed}: ${trail.join(' ')} ${why}`; assert(active.length <= 3, at); assert.equal(new Set(active).size, active.length, at);
      for (const task of tasks.list()) {
        if (task.status === 'running') { assert(tasks.runs.has(task.id), 'running without a run, ' + at); continue; }
        assert.equal(tasks.roots(task.childSessionId), undefined, at); assert(!tasks.runs.has(task.id), at);
        // Known only if it got to the disk before a restart: then the next Host says interrupted, and that stays.
        if (ended.has(task.id)) assert.equal(task.status, ended.get(task.id), at); ended.set(task.id, task.status);
      }
      assert(w.runs.length <= accepted, 'started again, ' + at);
    };
    const live = () => w.runs.filter(run => tasks.list().some(x => x.childSessionId === run.childId && x.status === 'running'));
    for (let step = 0; step < 30; step++) {
      const act = ['give', 'give', 'end', 'end', 'cancel', 'break', 'repair', 'refuse', 'deaf', 'restart'][random(10)]; trail.push(act);
      if (act === 'give') { const before = w.runs.length; await w.give(tasks, {output: 'out' + random(4)}).catch(() => {}); accepted += w.runs.length - before > 0 ? 1 : 0; }
      if (act === 'end' && live().length) { live()[random(live().length)].resolve({stopReason: ['completed', 'error', 'aborted'][random(3)], output: []}); await new Promise(r => setTimeout(r, 3)); }
      if (act === 'cancel' && tasks.runs.size) await tasks.cancel([...tasks.runs.keys()][random(tasks.runs.size)], 1).catch(() => {});
      if (act === 'break' && !repair) repair = Object.values(FAULTS)[random(2)](w); if (act === 'repair' && repair) { repair(); repair = undefined; }
      if (act === 'refuse') w.refuse = !w.refuse; if (act === 'deaf') w.deaf = !w.deaf;
      if (act === 'restart' && !repair) { tasks.close(); for (const run of live()) run.resolve({stopReason: 'aborted', output: []}); await tick(); tasks = w.start(); tasks.graceMs = 15; assert.equal(tasks.runs.size, 0); }
      await tick(); check('');
    }
    repair?.(); w.deaf = false; w.refuse = false; for (const run of live()) run.resolve({stopReason: 'completed', output: []}); await until(() => !tasks.runs.size && !tasks.unsaved, `everything settled, seed ${seed}`); check('settled');
    assert.deepEqual([tasks.runs.size, tasks.unsaved, tasks.list().some(x => x.status === 'running')], [0, false, false], `seed ${seed}`); if (tasks.list().length) assert.deepEqual(stored(tasks).map(x => [x.id, x.status]), tasks.list().map(x => [x.id, x.status]), `seed ${seed}`);
    for (let i = 0; i < 3; i++) await w.give(tasks, {output: 'out' + i}); tasks.close();
  }
});

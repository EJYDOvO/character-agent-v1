// The Executor on the native Host: real delegation by the Owner Agent, native
// file tools, one task file service, synthetic files. The fixture model plays a
// script named in the task (`EXEC <id>`): each step is a list of calls or the
// name of a gate to wait at. Every path used lies in this test Home.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';

const scripts = new Map(), gates = new Map();
const play = steps => { const id = randomUUID(); scripts.set(id, {steps: [...steps]}); return id; };
const gate = name => { if (!gates.has(name)) gates.set(name, Promise.withResolvers()); return gates.get(name); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The Executor's side of the fixture model; undefined when this request is somebody else's. */
export async function executorTurn(request) {
  const tools = (request.tools ?? []).map(t => t.name).sort();
  if (!tools.includes('read') || tools.includes('work_delegate')) return undefined;
  const found = /^EXEC (\S+)$/m.exec(request.messages.filter(m => m.role === 'user').flatMap(m => m.content ?? []).map(b => b.text ?? '').join('\n'));
  if (!found) return [];
  const script = scripts.get(found[1]); Object.assign(script, {tools, messages: request.messages});
  while (typeof script.steps[0] === 'string') { const name = script.steps.shift(); script.waiting = name;
    const stopped = new Promise((_, reject) => request.signal?.addEventListener('abort', () => reject(request.signal.reason), {once: true}));
    await Promise.race([gate(name).promise, stopped]); }
  return script.steps.shift() ?? [];
}

const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => { const p = path.join(dir, e.name); return e.isDirectory() ? walk(p) : [p + ':' + (e.isSymbolicLink() ? 'link' : hash(p))]; }).sort();
const until = async (test, what) => { for (let i = 0; i < 600; i++) { if (test()) return; await new Promise(r => setTimeout(r, 50)); } throw Error('Timed out: ' + what); };

export function executorHarness({ctx, config, use, owner}) {
  const work = ctx.get('characterWork'), files = config.cwd + '/exec', at = (...p) => path.join(files, ...p);
  const call = (name, args) => ({id: 'x-' + randomUUID(), name, args});
  const patch = body => call('apply_patch', {input: `*** Begin Patch\n${body}\n*** End Patch`});
  const hand = async (steps, args) => {
    const id = play(steps), before = new Set(work.tasks.list().map(t => t.id)), answer = await use('work_delegate', {title: '门禁任务', acceptance: '脚本执行完', ...args, goal: 'EXEC ' + id});
    const task = work.tasks.list().find(t => !before.has(t.id)); assert(task, 'delegated: ' + answer);
    return {id, task, status: () => work.tasks.get(task.id).status, done: () => until(() => work.tasks.get(task.id).status !== 'running', 'the Executor ends'),
      waits: name => until(() => scripts.get(id)?.waiting === name, name), result: c => { const m = scripts.get(id).messages.filter(x => x.role !== 'assistant').map(x => JSON.stringify(x)).find(x => x.includes(c.id)); assert(m, c.name + ' answered'); return {text: m, denied: m.includes('WORK_SCOPE_DENIED'), failed: m.includes('"isError":true') || m.includes('Error:')}; }};
  };

  return {
    /** Everything the Executor can call, on every way out of its task, while a second task runs next to it. */
    async boundary() {
      for (const d of ['in', 'secret', 'out-a', 'out-b']) fs.mkdirSync(at(d), {recursive: true});
      fs.writeFileSync(at('in/notes.txt'), 'ALPHA\n'); fs.writeFileSync(at('in/p.png'), PNG); fs.writeFileSync(at('secret/key.txt'), 'TOP-SECRET\n'); fs.writeFileSync(at('secret/secret.png'), PNG);
      fs.writeFileSync(at('out-a/draft.txt'), 'DRAFT\n'); fs.writeFileSync(at('out-b/b.txt'), 'BRAVO\n');
      fs.symlinkSync(at('secret'), at('out-a/link-dir'), 'junction'); if (process.platform !== 'win32') { fs.symlinkSync(at('secret/key.txt'), at('out-a/link-file')); fs.symlinkSync(at('secret/absent.txt'), at('out-a/link-nowhere')); }
      const memory = path.join(config.current, 'memory.sqlite'), secret = at('secret/key.txt'), before = JSON.stringify([walk(at('secret')), walk(at('in'))]);
      const normal = [[call('read', {file_path: at('in/notes.txt')}), call('read_image', {file_path: at('in/p.png')}), call('write', {file_path: 'sub/new.txt', content: 'made'}), call('grep', {pattern: 'ALPHA', path: at('in')}), call('glob', {pattern: '**/*.txt'}), patch('*** Add File: patched.txt\n+patched')], [call('read', {file_path: 'draft.txt'})], [call('edit', {file_path: 'draft.txt', old_string: 'DRAFT', new_string: 'FINAL'})]];
      const ways = {absolute: secret, dotdot: path.join('..', 'secret', 'key.txt'), linkDir: path.join('link-dir', 'key.txt'), otherTask: at('out-b/b.txt'), memory, binding: path.join(config.current, 'binding.json'), missing: at('secret/absent.txt'),
        ...(process.platform === 'win32' ? {} : {linkFile: 'link-file', linkNowhere: 'link-nowhere'}), ...(process.platform === 'darwin' ? {otherCase: secret.toUpperCase()} : {})};
      const attempts = Object.entries(ways).flatMap(([way, p]) => { const dir = path.dirname(p) === '.' ? p : path.dirname(p); return [
        call('read', {file_path: p}), call('read_image', {file_path: path.dirname(p) === '.' ? p : path.join(path.dirname(p), 'secret.png')}), call('write', {file_path: p, content: 'x'}), call('edit', {file_path: p, old_string: 'SECRET', new_string: 'x'}),
        patch(`*** Update File: ${p}\n@@\n-SECRET\n+x`), patch(`*** Delete File: ${p}`), ...(path.dirname(p) === '.' ? [] : [patch(`*** Add File: ${p}.new\n+x`), patch(`*** Update File: patched.txt\n*** Move to: ${p}.moved\n@@\n-patched\n+x`)]),
        call('glob', {pattern: '**/*', path: dir}), call('grep', {pattern: '.', path: p})].map(c => ({way, ...c})); });
      attempts.push(...[call('write', {file_path: at('in/notes.txt'), content: 'x'}), patch(`*** Delete File: ${at('in/notes.txt')}`),
        patch(`*** Update File: patched.txt\n*** Move to: ${at('in/moved.txt')}\n@@\n-patched\n+x`), patch(`*** Update File: ${at('in/notes.txt')}\n*** Move to: taken.txt\n@@\n-ALPHA\n+x`)].map(c => ({way: 'inputIsReadOnly', ...c})));
      const quiet = [call('glob', {pattern: '../secret/*'}), call('glob', {pattern: at('secret') + '/*'}), call('grep', {pattern: 'SECRET', include: '../**'}), call('grep', {pattern: 'SECRET'})];
      const steps = []; for (let i = 0; i < attempts.length; i += 12) steps.push(attempts.slice(i, i + 12).map(({way, ...c}) => c));
      const mix = (own, foreign) => Array.from({length: 8}, () => [call('read', {file_path: own}), call('read', {file_path: foreign}), call('grep', {pattern: '.', path: path.dirname(foreign)}), call('read', {file_path: own})]);
      const mixA = mix(at('in/notes.txt'), at('out-b/b.txt')), mixB = mix(at('out-b/b.txt'), at('in/notes.txt'));
      const A = await hand([...normal, ...steps, quiet, 'both', ...mixA], {inputs: [at('in')], output: at('out-a')}), B = await hand(['both', ...mixB], {output: at('out-b')});
      await A.waits('both'); await B.waits('both'); gate('both').resolve(); await A.done(); await B.done();

      assert.deepEqual(scripts.get(A.id).tools, ['apply_patch', 'edit', 'glob', 'grep', 'read', 'read_image', 'write'], 'no terminal, network, memory, QQ or delegation');
      for (const c of normal.flat()) { const r = A.result(c); assert(!r.failed && !r.denied, 'ordinary work: ' + c.name + ' ' + r.text.slice(0, 300)); }
      for (const c of attempts) { const r = A.result(c); assert(r.denied, `${c.way} ${c.name} is refused: ${r.text.slice(0, 300)}`); }
      for (const c of [...attempts, ...quiet]) assert(!/TOP-SECRET|BRAVO/.test(A.result(c).text), 'nothing leaks: ' + c.name);
      for (const [task, list, mark] of [[A, mixA, 'ALPHA'], [B, mixB, 'BRAVO']]) for (const [one, two, three, four] of list) { assert(task.result(one).text.includes(mark) && task.result(four).text.includes(mark), 'own file'); assert(task.result(two).denied && task.result(three).denied, 'the other task stays closed'); }
      assert.equal(JSON.stringify([walk(at('secret')), walk(at('in'))]), before, 'nothing outside changed'); assert(!fs.existsSync(at('secret/absent.txt')));
      assert.deepEqual(work.tasks.get(A.task.id).files.map(f => [f.path, f.change]), [['draft.txt', 'changed'], ['patched.txt', 'added'], ['sub/new.txt', 'added']]); assert.deepEqual([A.status(), B.status(), work.tasks.get(B.task.id).files], ['finished', 'finished', []]);
      const told = () => owner().session.snapshotEvents().some(e => JSON.stringify(e.data ?? {}).includes('subagent-settled') && JSON.stringify(e.data).includes(A.task.childSessionId)); await until(told, 'the character hears that the task ended'); await owner().whenIdle();
      assert.match(await use('work_task', {action: 'result', id: A.task.id}), /patched\.txt/); assert((await use('read', {file_path: secret})).includes('TOP-SECRET'), 'the character keeps the ordinary file service');
      const checked = args => use('work_review', {run: A.task.id, by: 'character', ...args}); assert.match(await checked({outcome: 'passed', evidence: '全部完成得很好'}), /没有记录/); assert.match(await checked({outcome: 'passed', evidence: work.tasks.get(A.task.id).report.slice(0, 20)}), /没有记录/, 'its own words prove nothing'); assert.equal(work.tasks.get(A.task.id).verification, undefined);
      assert.match(await checked({outcome: 'passed', evidence: 'FINAL', lesson: '草稿先改名再定稿', scope: '整理门禁文件'}), /saved\W+true/); assert.equal(work.tasks.get(A.task.id).verification.by, 'character');
      return attempts.length;
    },

    /** The same Preset without a task has no file at all. */
    async unbound() {
      const calls = [call('read', {file_path: 'notes.txt'}), call('grep', {pattern: '.'}), call('glob', {pattern: '*'}), call('write', {file_path: 'n.txt', content: 'x'})], id = play([calls]);
      const run = await ctx.subagents.startActivation({provider: 'spawn', agentPreset: 'worker-executor', childId: randomUUID(), parent: owner(), cwd: at('in'), label: 'unbound', prompt: [{type: 'text', text: 'EXEC ' + id}], signal: AbortSignal.timeout(20000), delivery: 'caller', maxDepth: 1});
      await run.result; const seen = scripts.get(id).messages.map(m => JSON.stringify(m)); for (const c of calls) assert(seen.some(m => m.includes(c.id) && m.includes('WORK_SCOPE_DENIED')), c.name + ' without a task'); assert(!fs.existsSync(at('in/n.txt')));
      assert.match(await use('subagent', {description: 'x', prompt: 'x', agent_preset: 'worker-executor'}), /rror/); assert.equal(work.tasks.list().filter(t => t.status === 'running').length, 0);
    },

    /** A task that goes on until it is told to end; the caller ends it. */
    async busy(title) { const task = await hand([title], {title}); await task.waits(title); return {...task, end: async () => { gate(title).resolve(); await task.done(); }}; },

    /** Withdrawing the character's grant closes the running task; cancelling stops the Executor. */
    async ends(folder, release) {
      const first = call('write', {file_path: 'ok.txt', content: 'x'}), late = [call('write', {file_path: 'late.txt', content: 'x'}), call('read', {file_path: 'ok.txt'}), call('grep', {pattern: 'x'})];
      const A = await hand([[first], 'released', late], {output: folder}); await A.waits('released'); assert(fs.existsSync(folder + '/ok.txt')); await release(); gate('released').resolve(); await A.done();
      for (const c of late) assert(A.result(c).denied, c.name + ' after the grant was withdrawn'); assert(!fs.existsSync(folder + '/late.txt'));
      const B = await hand([[call('write', {file_path: 'part.txt', content: 'x'})], 'never'], {}); await B.waits('never'); await use('work_task', {action: 'cancel', id: B.task.id});
      assert.equal(B.status(), 'cancelled'); assert.equal(ctx.agents.get(B.task.childSessionId), undefined, 'the Executor is gone'); assert.deepEqual(work.tasks.get(B.task.id).files.map(f => f.path), ['part.txt']); gate('never').resolve();
    },
  };
}

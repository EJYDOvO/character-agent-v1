// Folder grants: what may be granted, how long it holds, and which Session gets it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Grants} from '../packages/character-work/grants.mjs';
import {WorkService} from '../packages/character-work/service.mjs';

const HOUR = 3600000;
function world(t) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'work-grants-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const make = (...names) => { const p = path.join(dir, ...names); fs.mkdirSync(p, {recursive: true}); return p; };
  const home = make('user'), instance = make('user', 'Bot', 'home'), source = make('user', 'code', 'app'), data = make('user', 'Bot', 'home', 'data');
  const docs = make('user', 'Documents', '会议'), other = make('user', 'Desktop', 'out');
  fs.writeFileSync(path.join(make('user', 'cards'), 'card.yaml'), 'x');
  const clock = {now: Date.parse('2030-01-01T08:00:00Z')};
  const open = (characterId = 'a') => new Grants({file: path.join(data, 'work-grants.json'), characterId, home, protect: [instance, source, path.join(home, 'cards', 'card.yaml')], now: () => clock.now});
  const w = {dir, home, instance, source, data, docs, other, clock, make, open, asked: [], answer: 'allowed-once', current: new Set(), roots: new Map(), registered: 0};
  const agents = new Map();
  w.agent = id => { if (!agents.has(id)) agents.set(id, {id, session: {header: {id}}}); return agents.get(id); };
  w.start = characterId => {
    w.grants = open(characterId);
    return new WorkService({tasks: {list: () => [], recheck: () => { w.rechecked = (w.rechecked ?? 0) + 1; }},
      grants: w.grants,
      identity: {
        forSession(id) { if (!w.current.has(id)) throw Error('Unauthorized Session'); return {}; },
        isCurrentAgent: agent => w.current.has(agent.id),
      },
      approval: {async request(req) { w.asked.push(req); await w.meanwhile?.(); return w.answer; }},
      register(session, folder) {
        const list = w.roots.get(session.header.id) ?? []; w.roots.set(session.header.id, list); list.push(folder); w.registered++;
        return () => list.splice(list.indexOf(folder), 1);
      },
    });
  };
  return w;
}
const writable = (w, id = 's1') => w.roots.get(id) ?? [];
const link = (target, file) => fs.symlinkSync(target, file, 'junction');

test('approved once, the folder is writable until the grant ends', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  const result = await work.request(agent, {purpose: '整理会议记录', folders: [w.docs], hours: 2}, {callId: 'c1'});
  assert.equal(result.status, 'granted'); assert.deepEqual(writable(w), [w.docs]);
  assert.equal(w.asked.length, 1); assert.equal(w.asked[0].callId, 'c1'); assert.equal(w.asked[0].toolName, 'work_grant');
  assert(w.asked[0].reason.includes(w.docs) && w.asked[0].reason.includes('整理会议记录'));
  assert.equal((await work.request(agent, {purpose: '再来', folders: [path.join(w.docs, '.')]}, {})).status, 'already_granted'); assert.equal(w.asked.length, 1);
  w.clock.now += 2 * HOUR - 1; work.sync(agent); assert.deepEqual(writable(w), [w.docs]); assert.equal(w.registered, 1, 'not registered twice');
  w.clock.now += 1; work.sync(agent); assert.deepEqual(writable(w), []);
});

const shownEnd = w => { const [, y, m, d, h, min, sec] = /到 (\d+)年(\d+)月(\d+)日星期. (\d+):(\d+):(\d+) 为止/.exec(w.asked.at(-1).reason).map(Number); return new Date(y, m - 1, d, h, min, sec).toISOString(); };

test('a grant ends at the moment the Owner was shown, however long the answer took', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'), start = w.clock.now += 345; w.current.add('s1');
  w.meanwhile = () => { w.clock.now += 50 * 60000; };
  const result = await work.request(agent, {purpose: 'x', folders: [w.docs], hours: 1}, {});
  assert.equal(result.expiresAt, shownEnd(w)); assert.equal(result.expiresAt, w.open().active()[0].expiresAt); assert(Date.parse(result.expiresAt) <= start + HOUR && Date.parse(result.expiresAt) > start + HOUR - 1000);
  w.start(); w.clock.now = Date.parse(result.expiresAt) - 1; assert.equal(w.grants.active().length, 1, 'the same after a restart'); w.clock.now++; assert.deepEqual(w.grants.active(), []);
  work.sync(agent); w.meanwhile = () => { w.clock.now += HOUR; }; const late = w.start();
  await assert.rejects(late.request(agent, {purpose: 'x', folders: [w.docs], hours: 1}, {}), /already over/); assert.deepEqual(w.open().active(), []); assert.deepEqual(writable(w), []);
});

test('asked again: told the real end, asked only for more time, and one question at a time for a folder', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'), ask = (hours, folders = [w.docs]) => work.request(agent, {purpose: 'x', folders, ...(hours ? {hours} : {})}, {}); w.current.add('s1');
  const first = await ask(2); w.clock.now += HOUR; const again = await ask(); assert.deepEqual([again.status, again.expiresAt], ['already_granted', first.expiresAt], 'not a new day'); assert.equal((await ask(1)).status, 'already_granted'); assert.equal(w.asked.length, 1);
  const longer = await ask(5); assert.deepEqual([longer.status, w.asked.length, longer.expiresAt], ['granted', 2, shownEnd(w)]); assert.deepEqual(writable(w), [w.docs]);
  const [only, ...more] = (await work.dispatch({operation: 'list'})).grants; assert.deepEqual([only.expiresAt, more], [longer.expiresAt, []], 'the longer one takes the place of the shorter one');
  await work.dispatch({operation: 'revoke', id: only.id, revision: only.revision}); assert.deepEqual(writable(w), [], 'so taking it back closes the folder');
  let answer; w.meanwhile = () => new Promise(resolve => { answer = resolve; }); const waiting = ask(1), second = await ask(3, [w.other, w.docs]); assert.equal(second.status, 'already_asked'); assert.equal(w.asked.length, 3);
  answer(); assert.equal((await waiting).status, 'granted'); w.meanwhile = undefined; assert.equal((await ask(3, [w.other, w.docs])).status, 'granted', 'free again after the answer');
});

test('several folders: one that is not granted is asked for, the earliest end is told, and a longer grant is not cut short', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'), ask = (folders, hours) => work.request(agent, {purpose: 'x', folders, ...(hours ? {hours} : {})}, {}); w.current.add('s1');
  const long = await ask([w.docs], 10); assert.equal((await ask([w.docs, w.other], 1)).status, 'granted', 'asked, although one of them is open'); assert.equal(w.asked.length, 2);
  const both = await ask([w.docs, w.other]); assert.deepEqual([both.status, both.expiresAt], ['already_granted', shownEnd(w)]); w.clock.now += HOUR; work.sync(agent); assert.deepEqual(writable(w), [w.docs], 'the longer one goes on'); assert.equal((await ask([w.docs])).expiresAt, long.expiresAt);
  assert.equal((await ask([w.docs, w.other])).status, 'granted'); assert.equal(w.asked.length, 3, 'open for one of two is not open for both');
});

test('a grant given back while a new question is open stays given back unless the new one is approved', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1'); await work.request(agent, {purpose: 'x', folders: [w.docs], hours: 1}, {});
  w.meanwhile = () => work.release(agent, {}); w.answer = 'rejected'; const no = await work.request(agent, {purpose: 'x', folders: [w.docs], hours: 9}, {}); assert.equal(no.status, 'rejected'); assert.match(no.note, /^Owner 拒绝了，所以没有授权/); assert.deepEqual([writable(w), w.open().active()], [[], []]);
});

test('any other answer grants and stores nothing', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  for (const answer of ['rejected', 'cancelled', 'unavailable']) {
    w.answer = answer;
    assert.equal((await work.request(agent, {purpose: 'x', folders: [w.docs]}, {})).status, answer);
    assert.deepEqual(writable(w), []); assert.deepEqual(w.open().active(), []);
  }
});

test('protected folders, their parents and links to them are refused before anyone is asked', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  const hidden = w.make('user', '.ssh'), library = w.make('user', 'Library', 'LaunchAgents'), inner = w.make('user', 'Bot', 'home', 'data', 'character-b');
  const alias = path.join(w.home, 'Documents', 'alias'); link(w.instance, alias);
  const file = path.join(w.docs, 'a.txt'); fs.writeFileSync(file, 'x');
  const refused = [w.home, w.dir, path.parse(w.dir).root, w.instance, inner, path.join(w.home, 'Bot'), w.source, path.join(w.home, 'code'), path.join(w.home, 'cards'), hidden, library, alias, path.join(alias, 'data'),
    path.join(w.docs, '..', '..', 'Bot'), file, path.join(w.docs, 'missing'), 'relative', '', 7];
  for (const folder of refused) await assert.rejects(work.request(agent, {purpose: 'x', folders: [folder]}, {}), Error, String(folder));
  for (const args of [{folders: []}, {folders: [w.docs, w.other, w.docs + '/.', w.home, w.home, w.home]}, {folders: [w.docs], hours: 0}, {folders: [w.docs], hours: 721}, {folders: [w.docs], hours: 1.5}, {folders: [w.docs], purpose: ' '}])
    await assert.rejects(work.request(agent, {purpose: 'x', ...args}, {}), Error, JSON.stringify(args));
  assert.equal(w.asked.length, 0);
  const plain = new Grants({file: path.join(w.data, 'x.json'), characterId: 'a', home: w.home, protect: []});
  for (const folder of [w.home, w.dir]) assert.throws(() => plain.plan({purpose: 'x', folders: [folder]}), /home folder or above/);
});

test('the Owner is shown the real folder behind a link, and that is what is granted', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  const alias = path.join(w.home, 'Documents', 'alias'); link(w.other, alias);
  await work.request(agent, {purpose: 'x', folders: [alias]}, {});
  assert(w.asked[0].reason.includes(w.other)); assert.deepEqual(writable(w), [w.other]);
});

test('a folder exchanged while the Owner decides is not granted', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  w.meanwhile = () => { fs.renameSync(w.docs, w.docs + '-old'); link(w.other, w.docs); };
  await assert.rejects(work.request(agent, {purpose: 'x', folders: [w.docs]}, {}), /changed/);
  assert.deepEqual(writable(w), []); assert.deepEqual(w.open().active(), []);
});

test('a Session replaced while the Owner decides gets nothing', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  w.meanwhile = () => { w.current.clear(); w.current.add('s2'); };
  await assert.rejects(work.request(agent, {purpose: 'x', folders: [w.docs]}, {}), /Unauthorized/);
  assert.deepEqual(w.open().active(), []);
});

test('a granted folder that later becomes a link, or disappears, is dropped without breaking other work', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  await work.request(agent, {purpose: 'x', folders: [w.docs, w.other]}, {}); assert.deepEqual(writable(w), [w.docs, w.other]);
  fs.renameSync(w.docs, w.docs + '-old'); work.sync(agent); assert.deepEqual(writable(w), [w.other]);
  for (const target of [w.instance, w.make('user', 'Music')]) { link(target, w.docs); work.sync(agent); assert.deepEqual(writable(w), [w.other], target); fs.unlinkSync(w.docs); }
  fs.renameSync(w.docs + '-old', w.docs); work.sync(agent); assert.deepEqual(writable(w), [w.other, w.docs], 'an unplugged drive may come back');
});

test('after a restart the current Session has the grant again; no other Session and no other character does', async t => {
  const w = world(t); w.current.add('s1');
  await w.start().request(w.agent('s1'), {purpose: 'x', folders: [w.docs]}, {}); w.roots.clear();
  const again = w.start(); w.current.clear(); w.current.add('s2');
  again.sync(w.agent('s1')); assert.deepEqual(writable(w, 's1'), []);
  again.sync(w.agent('s2')); assert.deepEqual(writable(w, 's2'), [w.docs]);
  w.current.clear(); again.sync(w.agent('s2')); assert.deepEqual(writable(w, 's2'), [], 'a replaced Session loses it');
  w.roots.clear(); w.current.add('s3'); const foreign = w.start('b'); foreign.sync(w.agent('s3')); assert.deepEqual(writable(w, 's3'), []);
});

test('releasing takes effect at once, for one folder or for all', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  await work.request(agent, {purpose: 'x', folders: [w.docs, w.other]}, {});
  assert.deepEqual(work.release(agent, {folder: w.docs}).released, [w.docs]); assert.equal(w.rechecked, 1, 'also for a task that is just starting'); assert.deepEqual(writable(w), [w.other]);
  assert.deepEqual(w.open().active().flatMap(g => g.roots.map(r => r.path)), [w.other], 'stored');
  assert.throws(() => work.release(agent, {folder: w.docs}), /not granted/);
  assert.throws(() => work.release(w.agent('stranger'), {}), /Unauthorized/);
  assert.deepEqual(work.release(agent, {}).released, [w.other]); assert.deepEqual(writable(w), []); assert.deepEqual(w.open().active(), []);
});

test('the Owner page lists grants in force and withdraws the one it showed', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1');
  await work.request(agent, {purpose: '整理', folders: [w.docs]}, {}); await work.request(agent, {purpose: '导出', folders: [w.other]}, {});
  const [first, second] = (await work.dispatch({operation: 'list'})).grants;
  assert.deepEqual([first.purpose, first.folders, second.purpose], ['整理', [w.docs], '导出']);
  await assert.rejects(work.dispatch({operation: 'revoke', id: first.id, revision: first.revision + 1}), /Revision conflict/);
  for (const bad of [null, {operation: 'grant'}, {operation: 'list', x: 1}, {operation: 'revoke', id: 1, revision: 1}]) await assert.rejects(work.dispatch(bad), /Invalid request/);
  assert.deepEqual((await work.dispatch({operation: 'revoke', id: first.id, revision: first.revision})).grants.map(g => g.purpose), ['导出']);
  assert.deepEqual(writable(w), [w.other]);
});

test('an unreadable record grants nothing and is left as it is', async t => {
  const w = world(t); w.current.add('s1'); const file = path.join(w.data, 'work-grants.json');
  fs.writeFileSync(file, '{broken'); const work = w.start(), agent = w.agent('s1');
  work.sync(agent); assert.deepEqual(writable(w), []);
  await assert.rejects(work.request(agent, {purpose: 'x', folders: [w.docs]}, {}), /unreadable/); assert.equal(w.asked.length, 0);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
});

test('a hand-edited record cannot open a protected folder', t => {
  const w = world(t); w.current.add('s1'); const work0 = w.start(), agent = w.agent('s1');
  w.grants.add({purpose: 'x', folders: [w.docs], hours: 24});
  const file = path.join(w.data, 'work-grants.json'), record = JSON.parse(fs.readFileSync(file, 'utf8'));
  record.grants[0].roots.push({path: w.instance, access: 'write'}); fs.writeFileSync(file, JSON.stringify(record));
  w.start().sync(agent); assert.deepEqual(writable(w), [w.docs]); assert(work0);
});

test('only the Owner Session hands over tasks and reads their results; a Session that is no task has no files', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'), task = {id: 't', title: '整理', status: 'finished', output: w.docs, startedAt: 'x', endedAt: 'y', goal: 'g', acceptance: 'a', inputs: [], files: [], unlisted: 0, report: 'r'}, seen = []; w.current.add('s1');
  work.workspaceOf = () => w.docs; work.tasks = {list: () => [task], phase: () => undefined, delegate: async (...args) => { seen.push(args); return {id: 't'}; }, result: async () => task, cancel: async () => task, roots: id => (id === 'child' ? {read: [], write: []} : undefined)};
  const signal = AbortSignal.timeout(1000); await work.delegate(agent, {title: 'x'}, {signal}); assert.deepEqual(seen, [[agent, {title: 'x'}, {workspace: w.docs, signal}]]);
  assert.deepEqual((await work.task(agent, {action: 'list'})).tasks.map(x => Object.keys(x).join()), ['id,title,status,goalVerification,output,startedAt,endedAt']); const seenResult = await work.task(agent, {action: 'result', id: 't'}); assert.deepEqual([seenResult.report, seenResult.status, seenResult.goalVerification], ['r', 'finished', 'unverified'], 'ended is not achieved');
  for (const args of [{action: 'result'}, {action: 'start', id: 't'}]) await assert.rejects(work.task(agent, args));
  await assert.rejects(async () => work.delegate(w.agent('stranger'), {}, {signal}), /Unauthorized/); await assert.rejects(work.task(w.agent('stranger'), {action: 'list'}), /Unauthorized/); assert.equal(seen.length, 1);
  await assert.rejects(async () => work.review(w.agent('stranger'), {run: 't', outcome: 'passed', evidence: 'text'}), /Unauthorized/);
  assert(work.rootsOf('child')); assert.equal(work.rootsOf('s1'), undefined); assert.equal(work.rootsOf(undefined), undefined);
});

test('a character switch sees and stops every running Executor task, and only those', async t => {
  const w = world(t), work = w.start(), stopped = [], task = (id, status) => ({id, title: id, status, startedAt: 'x', goal: 'g'});
  work.tasks = {list: () => [task('a', 'running'), task('b', 'finished'), task('c', 'running')], cancel: async id => { stopped.push(id); if (id === 'c') throw Error('has not stopped yet'); }};
  assert.deepEqual(work.running(), [{id: 'a', title: 'a', startedAt: 'x'}, {id: 'c', title: 'c', startedAt: 'x'}]); await assert.rejects(work.stopAll(), /not stopped yet/); assert.deepEqual(stopped, ['a', 'c']);
});

test('a file tool may not ask for full access where a folder grant would do', async t => {
  const w = world(t), work = w.start(), agent = w.agent('s1'); w.current.add('s1'); work.workspaceOf = () => w.other;
  const ask = (file_path, more = {}) => work.escalationDenied(agent, {name: 'write', arguments: {file_path, sandbox_permissions: 'danger-full-access', ...more}});
  for (const file of ['todo.md', 'new/deeper/todo.md']) { const text = ask(path.join(w.docs, file)); assert.match(text, /work_grant/); assert(text.includes(w.docs + '。'), 'names the nearest folder that exists'); }
  assert.match(ask('todo.md'), /Desktop/); assert.match(work.escalationDenied(agent, {name: 'edit', arguments: {file_path: path.join(w.docs, 'a'), sandbox_permissions: 'danger-full-access'}}), /work_grant/);
  for (const place of [w.instance, w.source, w.home]) assert.equal(ask(path.join(place, 'x')), undefined, 'not grantable: the native approval decides');
  assert.equal(ask(path.join(w.docs, 'a'), {sandbox_permissions: undefined}), undefined); assert.equal(ask(undefined), undefined);
  assert.equal(work.escalationDenied(agent, {name: 'bash', arguments: {command: 'x', sandbox_permissions: 'danger-full-access'}}), undefined);
  assert.equal(work.escalationDenied(agent, {name: 'read', arguments: {file_path: path.join(w.docs, 'a'), sandbox_permissions: 'danger-full-access'}}), undefined, 'a grant is for writing');
  assert.equal(work.escalationDenied(w.agent('stranger'), {name: 'write', arguments: {file_path: path.join(w.docs, 'a'), sandbox_permissions: 'danger-full-access'}}), undefined);
  w.answer = 'cancelled'; assert.match((await work.request(agent, {purpose: 'x', folders: [w.docs]}, {})).note, /^没有得到 Owner 的回答，所以没有授权.*不要改用其他办法/);
});

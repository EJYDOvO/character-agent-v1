import test from 'node:test';
import assert from 'node:assert/strict';
import {USAGE_KEY, usageProjection, attribute, usageRows, summarize, usageReader} from '../packages/character-console/usage.mjs';

const T0 = Date.UTC(2026, 11, 26, 15, 30), HOUR = 3600000;
const usage = (inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens) => ({inputTokens, outputTokens, ...(cacheReadTokens === undefined ? {} : {cacheReadTokens}), ...(cacheWriteTokens === undefined ? {} : {cacheWriteTokens})});
// A log as DSH stores it: {seq, time, type, data}.
const log = (...events) => events.map(([type, data, time = T0], seq) => ({seq, time, type, data}));
const context = (model, provider = 'p') => ['request/context', {provider, model}];
const message = (turn, step, u, time) => ['assistant/message', {turn, step, stream: [], ...(u ? {usage: u} : {})}, time];
const attempt = (turn, step, u) => ['assistant/attempt', {turn, step, stream: u ? [{type: 'chunk', chunk: {type: 'usage', usage: u}}] : []}];
const retry = (turn, step) => ['llm/retry-started', {turn, step}];
const fold = (events, inherited = 0) => events.reduce((state, event) => usageProjection.apply(state, event), usageProjection.init({}, inherited));
const totals = state => summarize(usageRows([{state, where: {}}])).totals;

test('usage is the sum of what the provider reported, per hour and model', () => {
  const state = fold(log(context('a'), message(1, 1, usage(10, 2, 30, 4)), message(1, 2, usage(1, 1), T0 + HOUR), context('b'), message(2, 1, usage(5, 5))));
  assert.deepEqual(totals(state), {calls: 3, unreported: 0, input: 16, output: 8, cacheRead: 30, cacheWrite: 4});
  assert.deepEqual(usageRows([{state, where: {}}]).map(r => [r.hour, r.model, r.input]), [[Math.floor(T0 / HOUR), 'a', 10], [Math.floor(T0 / HOUR) + 1, 'a', 1], [Math.floor(T0 / HOUR), 'b', 5]]);
});

test('a retried attempt adds to the total; a second settlement of the same request replaces the first', () => {
  assert.equal(totals(fold(log(context('a'), attempt(1, 1, usage(10, 1)), retry(1, 1), message(1, 1, usage(10, 3))))).input, 20);
  const replaced = totals(fold(log(context('a'), attempt(1, 1, usage(10, 1)), message(1, 1, usage(12, 3), T0 + HOUR))));
  assert.deepEqual([replaced.calls, replaced.input, replaced.output], [1, 12, 3]);
});

test('a call without reported usage is counted as unreported, never as zero cost', () => {
  assert.deepEqual(totals(fold(log(context('a'), message(1, 1), attempt(1, 2)))), {calls: 2, unreported: 2, input: 0, output: 0, cacheRead: 0, cacheWrite: 0});
});

test('history inherited by a fork is not counted a second time, but its model still applies', () => {
  const events = log(context('a'), message(1, 1, usage(10, 1)), ['session/end-seed', {inherited: true}], message(2, 1, usage(7, 1)));
  const [row, ...rest] = usageRows([{state: fold(events, 2), where: {}}]);
  assert.deepEqual([row.model, row.input, rest.length], ['a', 7, 0]);
});

test('unrelated events keep the same state object, and a stored state is checked before use', () => {
  const state = fold(log(context('a'), message(1, 1, usage(1, 1))));
  assert.equal(usageProjection.apply(state, {seq: 9, time: T0, type: 'user/message', data: {}}), state);
  assert.equal(usageProjection.apply(state, {seq: 9, time: T0, type: 'request/context', data: {provider: 'p', model: 'a'}}), state);
  assert.deepEqual(usageProjection.stateSchema.parse(JSON.parse(JSON.stringify(state))), state);
  for (const bad of [null, {}, {...state, rows: {x: [1]}}, {...state, rows: {'[1,"p","a"]': [1, 0, -5, 0, 0, 0]}}, {...state, skip: 'x'}]) assert.throws(() => usageProjection.stateSchema.parse(bad));
});

test('a Session belongs to the task or character it descends from; anything unproven stays unassigned', () => {
  const headers = new Map(Object.entries({
    chat: {id: 'chat', agentPreset: 'character'},
    worker: {id: 'worker', parentSession: 'chat', origin: 'subagent', delegationDepth: 1},
    nested: {id: 'nested', parentSession: 'worker', origin: 'subagent', delegationDepth: 2},
    run: {id: 'run', agentPreset: 'long-task'}, runWorker: {id: 'runWorker', parentSession: 'run', origin: 'subagent', delegationDepth: 1},
    rewound: {id: 'rewound', parentSession: 'chat', origin: 'rewind'},
    guest: {id: 'guest', agentPreset: 'character-guest'}, lost: {id: 'lost', parentSession: 'gone', origin: 'subagent', delegationDepth: 1},
    loop: {id: 'loop', parentSession: 'loop', origin: 'subagent', delegationDepth: 1},
  }));
  const owners = new Map([['chat', 'ayla']]), tasks = new Map([['run', {taskId: 'task-1', characterId: 'bryn'}]]);
  const at = id => attribute(headers.get(id), {headers, owners, tasks, rolePresets: new Set(['character-guest'])});
  assert.deepEqual(at('chat'), {sessionId: 'chat', characterId: 'ayla', taskId: null, kind: 'chat', background: false, delegated: false, worker: null});
  assert.deepEqual(at('nested'), {sessionId: 'chat', characterId: 'ayla', taskId: null, kind: 'chat', background: false, delegated: true, worker: 'unknown'});
  assert.deepEqual(at('runWorker'), {sessionId: 'run', characterId: 'bryn', taskId: 'task-1', kind: 'task', background: true, delegated: true, worker: 'unknown'});
  assert.deepEqual(at('rewound'), {sessionId: 'rewound', characterId: 'ayla', taskId: null, kind: 'chat', background: false, delegated: false, worker: null});
  const works = new Map([['worker', {taskId: 'work-1', characterId: 'ayla'}]]), known = {headers, owners, tasks, works, rolePresets: new Set()};
  assert.deepEqual(attribute(headers.get('worker'), known), {sessionId: 'worker', characterId: 'ayla', taskId: 'work-1', kind: 'executor', background: true, delegated: true, worker: 'worker-executor'});
  assert.equal(attribute({...headers.get('worker'), agentPreset: 'worker-review'}, {...known, works: new Map()}).worker, 'worker-review');
  assert.equal(at('guest').kind, 'visitor');
  assert.deepEqual([at('lost').kind, at('lost').characterId, at('loop').kind], ['other', null, 'other']);
});

test('the summary groups by local day and keeps every key of the usage record', () => {
  const state = fold(log(context('a'), message(1, 1, usage(1, 0)), message(1, 2, usage(2, 0), T0 + HOUR)));
  const where = {sessionId: 's', characterId: 'c', taskId: null, kind: 'chat', background: false, delegated: false};
  const shanghai = summarize(usageRows([{state, where}]), {timeZone: 'Asia/Shanghai'});
  assert.deepEqual(shanghai.rows.map(r => [r.date, r.input]), [['2026-12-26', 1], ['2026-12-27', 2]], '15:30 and 16:30 UTC are two days there');
  assert.deepEqual(Object.keys(shanghai.rows[0]), ['date', 'characterId', 'sessionId', 'taskId', 'kind', 'background', 'delegated', 'worker', 'purpose', 'provider', 'model', 'calls', 'unreported', 'input', 'output', 'cacheRead', 'cacheWrite']);
  assert.equal(summarize(usageRows([{state, where}]), {timeZone: 'UTC'}).rows.length, 1);
  const late = summarize(usageRows([{state, where}]), {timeZone: 'Asia/Shanghai', from: '2026-12-27', to: '2026-12-27'});
  assert.deepEqual([late.rows.length, late.totals.input], [1, 2]);
});

// Live Sessions, stored ones with and without a checkpoint, and unreadable logs.
function store() {
  const one = n => fold(log(context('a'), message(1, 1, usage(n, 0))));
  const opened = [], closed = [], revisions = new Map();
  const cached = {cold: one(20)}, logs = {old: one(300), old2: one(4000)};
  const ids = ['live', 'cold', 'old', 'old2', 'broken'];
  const reader = usageReader({
    stateOf: session => { assert.equal(session.header.id, 'live'); return one(1); },
    sessions: {list: () => [{header: {id: 'live'}}]},
    persistence: {list: async () => ids.map(id => ({header: {id}, revision: revisions.get(id) ?? 'r1'}))},
    sessionData: {
      getStatesFromCache: (header, keys) => { assert.deepEqual(keys, [USAGE_KEY]); return cached[header.id] && {states: {[USAGE_KEY]: cached[header.id]}}; },
      open: async (id, options) => {
        opened.push(id); assert.deepEqual(options, {mode: 'read'});
        if (!logs[id]) throw Error('/private/path is corrupt');
        return {getStates: () => ({states: {[USAGE_KEY]: logs[id]}}), close: async () => { closed.push(id); }};
      },
    },
    attribution: () => ({owners: new Map(), tasks: new Map(), rolePresets: new Set()}),
    coldReads: 2,
  });
  return {reader, opened, closed, revisions, ids};
}

test('stored Sessions without a checkpoint are read a few at a time, once, and reported until then', async () => {
  const {reader, opened, closed, revisions} = store();
  const first = await reader.read();
  assert.deepEqual([summarize(first.rows).totals.input, first.sessions, first.pending, first.unreadable], [4321, 5, 1, 0]);
  const second = await reader.read();
  assert.deepEqual([summarize(second.rows).totals.input, second.pending, second.unreadable], [4321, 0, 1]);
  assert(!JSON.stringify(second).includes('/private/path'));
  await reader.read();
  assert.deepEqual(opened, ['old', 'old2', 'broken']); assert.deepEqual(closed, ['old', 'old2']);
  revisions.set('old', 'r2'); await reader.read();
  assert.deepEqual(opened.slice(3), ['old'], 'a changed log is read again');
});

test('concurrent reads share one pass, and a deleted Session no longer counts', async () => {
  const {reader, opened, ids} = store();
  const [a, b] = await Promise.all([reader.read(), reader.read()]);
  assert.equal(a, b); assert.equal(opened.length, 2);
  ids.splice(ids.indexOf('old2'), 1);
  assert.equal(summarize((await reader.read()).rows).totals.input, 321);
});

test('a live Session whose state cannot be read is reported, and the others still count', async () => {
  const good = fold(log(context('a'), message(1, 1, usage(5, 0))));
  const reader = usageReader({
    stateOf: session => { if (session.header.id === 'bad') throw Error('stopped'); return good; },
    sessions: {list: () => [{header: {id: 'bad'}}, {header: {id: 'good'}}]}, persistence: {list: async () => [{header: {id: 'bad'}, revision: 'r'}]},
    sessionData: {getStatesFromCache: () => assert.fail('a live Session is not read from storage')},
    attribution: () => ({owners: new Map(), tasks: new Map(), rolePresets: new Set()}),
  });
  const seen = await reader.read();
  assert.deepEqual([summarize(seen.rows).totals.input, seen.sessions, seen.unreadable], [5, 2, 1]);
});

test('settling an unreported attempt replaces it; reasoning remains inside output', () => {
  const state = fold(log(context('a'), attempt(1, 1), message(1, 1, {...usage(10, 5), reasoningTokens: 4}), message(2, 1, {})));
  assert.deepEqual(totals(state), {calls: 2, unreported: 1, input: 10, output: 5, cacheRead: 0, cacheWrite: 0, reasoning: 4, reasoningCalls: 1});
});

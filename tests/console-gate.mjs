// Native check of the character console: its usage must equal a plain walk over
// every stored event, and its status must name what this Host really runs.
import assert from 'node:assert/strict';
import {USAGE_KEY, summarize, usageProjection, usageReader} from '../packages/character-console/usage.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// The fixture model never retries and settles each request once, so adding up is enough.
async function byHand(ctx) {
  const total = {calls: 0, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0}, persistence = ctx.get('sessionPersistence');
  let sessions = 0;
  for (const {header} of await persistence.list()) {
    const handle = await persistence.open(header.id, 'read');
    try {
      const {events} = await handle.read(); sessions++;
      assert(!events.some(e => e.type === 'llm/retry-started'));
      for (const e of events.slice(handle.inheritedEventCount)) {
        if (e.type !== 'assistant/message' && e.type !== 'assistant/attempt') continue;
        const usage = e.data.usage ?? e.data.stream.filter(r => r.type === 'chunk' && r.chunk.type === 'usage').at(-1)?.chunk.usage;
        total.calls++;
        if (!usage) { total.unreported++; continue; }
        total.input += usage.inputTokens; total.output += usage.outputTokens; total.cacheRead += usage.cacheReadTokens ?? 0; total.cacheWrite += usage.cacheWriteTokens ?? 0;
      }
    } finally { await handle.close(); }
  }
  return {total, sessions};
}

/** Returns the lines for the gate report. */
export async function verifyConsole(ctx, {ownerSessions = [], taskSessions = [], unproven = [], earlier}) {
  const service = ctx.get('characterConsole'); assert(service, 'character console is loaded');
  let expected, usage;
  for (let i = 0; i < 5; i++) { // other fixture Sessions may still be settling
    expected = await byHand(ctx); usage = await service.usage();
    if (JSON.stringify(usage.totals) === JSON.stringify(expected.total)) break;
    await sleep(500);
  }
  assert.deepEqual(usage.totals, expected.total, 'usage equals the sum over every stored event');
  assert.deepEqual([usage.sessions, usage.pending, usage.unreadable], [expected.sessions, 0, 0]);
  assert(usage.totals.input > 0);
  assert(usage.totals.unreported > 0 && usage.totals.calls > usage.totals.unreported, 'every second fixture call reports no usage');
  const of = id => usage.rows.filter(row => row.sessionId === id);
  for (const id of ownerSessions) { const rows = of(id); assert(rows.length && rows.every(r => r.characterId === 'fixture-character' && r.kind === 'chat' && !r.background && r.model === 'fixture'), 'Owner Session ' + id); }
  for (const [id, taskId] of taskSessions) { const rows = of(id); assert(rows.length && rows.every(r => r.taskId === taskId && r.kind === 'task' && r.background), 'task Session ' + id); }

  for (const id of unproven) { const rows = of(id); assert(rows.length && rows.every(r => r.characterId === null && r.kind === 'other'), 'unproven Session ' + id); }

  const status = await service.status();
  for (const part of ['host', 'qq', 'character', 'tasks', 'deliveries', 'usage']) assert.equal(status[part].state, 'ok', part);
  assert.equal(status.character.id, 'fixture-character'); assert.equal(status.qq.attached, true); assert.equal(status.host.pid, process.pid);
  const known = new Set(status.tasks.items.map(t => t.id)); for (const [, taskId] of taskSessions) assert(known.has(taskId));
  assert(!/Synthetic/.test(JSON.stringify(status)), 'no instruction or result text');
  const lines = [`Console status and usage: ${usage.totals.calls} model calls in ${usage.sessions} Sessions equal a plain sum over the stored events`];

  if (earlier) {
    // Sessions of the previous Host process that nothing touched since keep their numbers.
    const live = new Set(ctx.sessions.list().map(s => s.header.id)), cold = earlier.filter(row => !live.has(row.sessionId) && !row.delegated);
    assert(cold.length, 'some Sessions of the earlier process are not live');
    for (const row of cold) assert.deepEqual(of(row.sessionId).find(r => r.date === row.date && r.model === row.model), row);
    // Without DSH's checkpoints (an installation older than this plugin) the logs give the same totals.
    const projection = await ctx.sessionProjections.register(usageProjection), sessionData = ctx.get('sessionData');
    let opened = 0;
    const reader = usageReader({stateOf: s => projection.stateOf(s), sessions: ctx.sessions, persistence: ctx.get('sessionPersistence'), coldReads: 3,
      sessionData: {getStatesFromCache: () => undefined, open: (id, options) => { opened++; return sessionData.open(id, options); }},
      attribution: () => ({owners: new Map(), tasks: new Map(), rolePresets: new Set()})});
    let read; do { read = await reader.read(); } while (read.pending);
    await projection.dispose();
    assert.deepEqual([summarize(read.rows).totals, read.unreadable], [(await service.usage()).totals, 0]); assert(opened > 0, USAGE_KEY + ' was folded from stored logs');
    lines.push(`Console usage after a Host restart: ${cold.length} rows of untouched Sessions unchanged; ${opened} logs read without a checkpoint give the same totals`);
  }
  return {lines, rows: usage.rows};
}

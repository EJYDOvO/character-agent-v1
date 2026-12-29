// Model calls outside every Session: memory work, waiting hints, interruption judgement.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {backgroundUsage} from '../packages/character-console/background.mjs';
import {summarize} from '../packages/character-console/usage.mjs';

const HOUR = 3600000, DAY = 24 * HOUR, usage = (inputTokens, outputTokens, cacheReadTokens) => ({type: 'usage', usage: {inputTokens, outputTokens, cacheReadTokens}});
function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'background-')), file = path.join(dir, 'background-usage.sqlite'), clock = {now: Date.UTC(2026, 11, 27, 9)}, warnings = [];
  const open = (extra = {}) => backgroundUsage({file, character: () => 'ayla', now: () => clock.now, warn: text => warnings.push(text), ...options, ...extra});
  const f = {dir, file, clock, warnings, open, log: open()};
  t.after(() => { f.log.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  return f;
}
const memory = {provider: 'p', model: 'm', sessionId: 's', purpose: 'memory-extraction', messages: [{role: 'user', source: {kind: 'memory-extraction'}, content: []}]};
const hint = {provider: 'p', model: 'm', messages: [{role: 'user', source: {kind: 'interaction-hang-on'}, content: [{type: 'text', text: 'PRIVATE TEXT'}]}]};
async function call(log, options, chunks) {
  const seen = [];
  for await (const chunk of log.watch(options, async function* () { yield* chunks; })) seen.push(chunk);
  return seen;
}

test('calls outside a Session are added up per hour, purpose and model; Session calls are left alone', async t => {
  const {log, file} = fixture(t), chunks = [{type: 'text-delta', text: 'x'}, usage(5, 1), usage(100, 9, 4), {type: 'finish'}];
  assert.deepEqual(await call(log, memory, chunks), chunks, 'the caller receives the same stream');
  await call(log, memory, chunks); await call(log, hint, [usage(30, 5)]);
  const main = {provider: 'p', model: 'm', sessionId: 's', messages: []}, next = () => 'the untouched stream';
  assert.equal(log.watch(main, next), 'the untouched stream');
  const rows = log.rows().sort((a, b) => b.calls - a.calls);
  assert.deepEqual(rows.map(r => [r.purpose, r.calls, r.input, r.output, r.cacheRead, r.characterId, r.kind, r.background, r.sessionId]),
    [['memory-extraction', 2, 200, 18, 8, 'ayla', 'background', true, null], ['interaction-hang-on', 1, 30, 5, 0, 'ayla', 'background', true, null]]);
  assert.equal(summarize(rows, {timeZone: 'UTC'}).totals.input, 230);
  assert(!fs.readFileSync(file).includes('PRIVATE TEXT'), 'no content is stored');
});

test('a failed, cancelled or silent call counts as unreported', async t => {
  const {log} = fixture(t);
  await call(log, memory, [{type: 'finish'}]);
  for await (const _ of log.watch(memory, async function* () { yield 1; yield 2; })) break;
  await assert.rejects(async () => { for await (const _ of log.watch(memory, async function* () { throw Error('provider'); })); }, /provider/);
  assert.deepEqual(log.rows().map(r => [r.calls, r.unreported, r.input]), [[3, 3, 0]]);
});

test('numbers survive a restart and are deleted after a year', async t => {
  const f = fixture(t);
  await call(f.log, memory, [usage(1, 1)]); f.log.close();
  f.clock.now += 364 * DAY; f.log = f.open(); assert.equal(f.log.rows().length, 1);
  f.clock.now += 2 * DAY; await call(f.log, memory, [usage(2, 2)]);
  assert.deepEqual(f.log.rows().map(r => r.input), [2]);
});

test('a broken usage file never stops a model call', async t => {
  const f = fixture(t); f.log.close(); fs.writeFileSync(f.file, 'not a database '.repeat(400));
  const log = f.open(); assert.equal(log.rows(), null);
  assert.deepEqual(await call(log, memory, [usage(1, 1)]), [usage(1, 1)]);
  assert.equal(f.warnings.length, 1, 'said once'); log.close();
});

test('a usage sample without its amounts is unreported, not free', async t => {
  const {log} = fixture(t); await call(log, memory, [{type: 'usage', usage: {}}]); await call(log, memory, [usage(0, 0)]);
  assert.deepEqual(log.rows().map(r => [r.calls, r.unreported]), [[2, 1]]);
});

test('reasoning survives restart with a coverage count and is never billed twice', async t => {
  const f = fixture(t);
  await call(f.log, memory, [{type: 'usage', usage: {inputTokens: 50, outputTokens: 20, reasoningTokens: 12, cacheReadTokens: 10, cacheWriteTokens: 1}}]);
  await call(f.log, memory, [usage(10, 2)]);
  f.log.close();
  f.log = f.open();
  const {estimate} = await import('../packages/character-console/cost.mjs');
  const daily = summarize(f.log.rows(), {timeZone: 'UTC'});
  const report = estimate(daily, {currency: 'test', per: 1, prices: [{provider: 'p', model: 'm', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 3}]});
  assert.deepEqual([report.totals.cost, report.totals.reasoning, report.totals.reasoningCalls, report.totals.calls], [108, 12, 1, 2]);
});

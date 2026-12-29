import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {categoryOf, estimate, readPrices} from '../packages/character-console/cost.mjs';

const row = (over = {}) => ({date: '2030-01-01', characterId: 'ayla', sessionId: 's', taskId: null, kind: 'chat', background: false, delegated: false, worker: null, purpose: null, provider: 'p', model: 'm', calls: 1, unreported: 0, input: 100, output: 10, cacheRead: 0, cacheWrite: 0, ...over});
const COUNTERS = ['calls', 'unreported', 'input', 'output', 'cacheRead', 'cacheWrite'];
const usage = (...rows) => ({timeZone: 'UTC', pending: 0, unreadable: 0, backgroundMissing: false, totals: Object.fromEntries(COUNTERS.map(name => [name, rows.reduce((n, r) => n + r[name], 0)])), rows});
const background = (purpose, over = {}) => row({kind: 'background', background: true, sessionId: null, purpose, ...over});
const PRICES = {currency: 'CNY', per: 1000, prices: [{provider: 'p', model: 'm', input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.5}]};

test('every row has one category, from ledgers and purposes only', () => {
  const cases = [
    [row(), 'main'], [row({kind: 'task'}), 'task'], [row({kind: 'visitor'}), 'visitor'], [row({kind: 'other'}), 'unattributed'],
    [row({delegated: true, worker: 'worker-review'}), 'worker'], [row({delegated: true, worker: 'worker-executor'}), 'executor'],
    [background('memory-extraction'), 'memory'], [background('memory-consolidation'), 'memory'], [background('attention-contact'), 'proactive'], [background('attention-topic'), 'proactive'],
    [background('voice-preference'), 'voice_preference'], [background('interaction-judge'), 'interaction'], [background('constructor'), 'background_other'],
  ];
  for (const [value, expected] of cases) assert.equal(categoryOf(value), expected);
});

test('days, categories and tasks each add up to the total, with cache priced once', () => {
  const report = estimate(usage(row({cacheRead: 1000}), row({date: '2030-01-02', kind: 'task', taskId: 't1'}), row({date: '2030-01-02', kind: 'task', taskId: 't1', delegated: true, worker: 'worker-review'}),
    row({delegated: true, worker: 'worker-executor', taskId: 'e1'}), row({delegated: true, worker: 'worker-executor'}), background('voice-preference')), PRICES);
  assert.equal(report.totals.cost, 0.82); assert.equal(report.complete, true); assert.equal(report.currency, 'CNY');
  const total = groups => Number(groups.reduce((n, g) => n + g.cost, 0).toFixed(10));
  for (const groups of [report.byDay, report.byCategory, report.byDayCategory, report.lines, [...report.byTask, report.taskUnknown, report.outsideTasks]]) assert.equal(total(groups), 0.82);
  assert.deepEqual(report.byTask.map(t => [t.taskId, t.calls, t.cost]), [['t1', 2, 0.24], ['e1', 1, 0.12]]);
  assert.deepEqual(report.byDayTask.map(t => [t.date, t.taskId]), [['2030-01-02', 't1'], ['2030-01-01', 'e1']]);
  assert.equal(report.taskUnknown.calls, 1, 'an Executor call whose record is gone');
});

test('a missing price, a missing report and missing coverage are shown, never free', () => {
  const none = estimate(usage(row())); assert.deepEqual([none.totals.cost, none.totals.unpricedTokens, none.complete], [null, 110, false]); assert.deepEqual(none.unpricedModels, [{provider: 'p', model: 'm', unpricedTokens: 110}]);
  const partly = estimate(usage(row({cacheRead: 50})), {...PRICES, prices: [{provider: 'p', model: 'm', input: 1, output: 2}]}); assert.deepEqual([partly.totals.cost, partly.totals.unpricedTokens, partly.totals.complete], [0.12, 50, false]);
  const silent = estimate(usage(row({unreported: 1, input: 0, output: 0})), PRICES); assert.deepEqual([silent.totals.cost, silent.totals.complete], [null, false]);
  for (const gap of [{pending: 2}, {unreadable: 1}, {backgroundMissing: true}, {backgroundMissing: undefined}]) assert.equal(estimate({...usage(row()), ...gap}, PRICES).complete, false);
  assert.equal(estimate(usage(row({characterId: null, kind: 'other'})), PRICES).withoutCharacter.calls, 1);
});

test('the price of the day applies', () => {
  const prices = {...PRICES, prices: [{provider: 'p', model: 'm', from: '2030-01-01', input: 1, output: 0}, {provider: 'p', model: 'm', from: '2030-01-02', input: 2, output: 0}]};
  const report = estimate(usage(row({date: '2029-12-31'}), row(), row({date: '2030-01-03'})), prices);
  assert.deepEqual(report.byDay.map(d => d.cost), [null, 0.1, 0.2]);
});

test('double rows, altered exports and unusable prices are refused', () => {
  assert.throws(() => estimate(usage(row(), row())), /twice/);
  assert.throws(() => estimate({...usage(row()), rows: []}), /add up/);
  assert.throws(() => estimate(usage(row({input: -1}))), /Invalid amounts/);
  assert.throws(() => estimate({rows: []}), /totals/);
  for (const price of [{input: -1}, {input: '1'}, {reasoning: 1}, {from: 'today'}, {model: ''}]) assert.throws(() => readPrices({...PRICES, prices: [{...PRICES.prices[0], ...price}]}));
  assert.throws(() => readPrices({...PRICES, prices: [PRICES.prices[0], PRICES.prices[0]]}), /Two prices/);
});

test('only known fields leave the file, and old rows are marked as mixed', () => {
  const {worker, ...old} = row({delegated: true, text: 'PRIVATE TEXT'});
  const report = estimate(usage(old, background('interaction-judge')), PRICES);
  assert(!JSON.stringify(report).includes('PRIVATE TEXT')); assert.equal(report.notes.length, 2);
});

test('the command line reads two files and fails with a message', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-cost-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const put = (name, value) => { const file = path.join(dir, name); fs.writeFileSync(file, JSON.stringify(value)); return file; };
  const run = (...args) => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../packages/character-console/cost.mjs'), ...args], {encoding: 'utf8'});
  const good = run(put('usage.json', usage(row())), put('prices.json', PRICES)); assert.equal(good.status, 0, good.stderr); assert.equal(JSON.parse(good.stdout).totals.cost, 0.12);
  const bad = run(put('double.json', usage(row(), row()))); assert.equal(bad.status, 1); assert.match(bad.stderr, /twice/); assert.equal(run().status, 1);
});

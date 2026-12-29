// Cost of model calls, estimated offline from what `characterConsole.usage()`
// returns and a price list the Owner writes. No price is built in: an amount
// without a price is reported as such and never counted as free.
//   node packages/character-console/cost.mjs usage.json [prices.json]
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {COUNTERS, EXECUTOR, KEYS} from './usage.mjs';

const AMOUNTS = ['input', 'output', 'cacheRead', 'cacheWrite'], DAY = /^\d{4}-\d{2}-\d{2}$/;
const PURPOSES = {
  'memory-extraction': 'memory', 'memory-consolidation': 'memory', 'attention-contact': 'proactive', 'attention-topic': 'proactive',
  'voice-preference': 'voice_preference', 'interaction-judge': 'interaction', 'interaction-hang-on': 'interaction',
};
const KINDS = {chat: 'main', task: 'task', visitor: 'visitor'};
const must = (ok, message) => { if (!ok) throw Error(message); };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const round = value => Number(value.toFixed(10));

/** Every row has exactly one category, so categories add up to the total. */
export function categoryOf(row) {
  if (row.kind === 'background') return Object.hasOwn(PURPOSES, row.purpose ?? '') ? PURPOSES[row.purpose] : 'background_other';
  if (row.worker === EXECUTOR) return 'executor';
  if (row.delegated) return 'worker';
  return Object.hasOwn(KINDS, row.kind) ? KINDS[row.kind] : 'unattributed';
}

/** `{currency, per, prices: [{provider, model, from?, input?, output?, cacheRead?, cacheWrite?}]}`; `from`: first day of that price. */
export function readPrices(config) {
  if (config === undefined) return {currency: null, per: 1, find: () => undefined};
  must(plain(config) && typeof config.currency === 'string' && config.currency && Number.isFinite(config.per) && config.per > 0 && Array.isArray(config.prices), 'Prices need currency, per and prices');
  const seen = new Set();
  for (const price of config.prices) {
    must(plain(price) && [price.provider, price.model].every(name => typeof name === 'string' && name), 'A price needs provider and model');
    must(price.from === undefined || DAY.test(price.from), 'Invalid first day of a price');
    must(Object.keys(price).every(key => ['provider', 'model', 'from', ...AMOUNTS].includes(key)), 'Unknown field in a price');
    must(AMOUNTS.every(name => price[name] === undefined || (Number.isFinite(price[name]) && price[name] >= 0)), 'A price must be a number, 0 or more');
    const id = JSON.stringify([price.provider, price.model, price.from ?? '']);
    must(!seen.has(id), 'Two prices for one model and day'); seen.add(id);
  }
  const newest = [...config.prices].sort((a, b) => ((a.from ?? '') < (b.from ?? '') ? 1 : -1));
  return {currency: config.currency, per: config.per, find: ({provider, model, date}) => newest.find(p => p.provider === provider && p.model === model && (p.from ?? '') <= date)};
}

const empty = () => ({...Object.fromEntries(COUNTERS.map(name => [name, 0])), unpricedTokens: 0, priced: 0, sum: 0});
function add(total, row, price) {
  if (row.reasoningCalls) {
    total.reasoning = (total.reasoning ?? 0) + row.reasoning;
    total.reasoningCalls = (total.reasoningCalls ?? 0) + row.reasoningCalls;
  }
  for (const name of COUNTERS) total[name] += row[name];
  for (const name of AMOUNTS) {
    if (!row[name]) continue;
    if (price?.[name] === undefined) total.unpricedTokens += row[name];
    else { total.priced += row[name]; total.sum += row[name] * price[name]; }
  }
}
// cost: the known part, null when nothing is known; complete: nothing is missing from it.
function close({priced, sum, ...rest}, per) {
  const complete = rest.unpricedTokens === 0 && rest.unreported === 0;
  return {...rest, cost: priced || complete ? round(sum / per) : null, complete};
}

/** One call with reported usage. `prices` comes from readPrices. */
export function priceTokens(prices, where, tokens) {
  const total = empty();
  add(total, {calls: 1, unreported: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...tokens}, prices.find(where));
  return close(total, prices.per);
}

function checkUsage(usage) {
  must(plain(usage) && Array.isArray(usage.rows) && plain(usage.totals), 'Not a usage export: rows and totals are required');
  const seen = new Set(), sum = Object.fromEntries(COUNTERS.map(name => [name, 0]));
  for (const row of usage.rows) {
    must(plain(row) && DAY.test(row.date ?? '') && typeof row.kind === 'string' && typeof row.provider === 'string' && typeof row.model === 'string', 'Invalid usage row');
    must(COUNTERS.every(name => Number.isSafeInteger(row[name]) && row[name] >= 0) && row.unreported <= row.calls, 'Invalid amounts in a usage row');
    if (row.reasoningCalls != null || row.reasoning != null) {
      must(Number.isSafeInteger(row.reasoningCalls) && row.reasoningCalls > 0 && row.reasoningCalls <= row.calls - row.unreported &&
        Number.isSafeInteger(row.reasoning) && row.reasoning >= 0 && row.reasoning <= row.output, 'Invalid reasoning breakdown');
    }
    const id = JSON.stringify(KEYS.map(name => row[name] ?? null));
    must(!seen.has(id), 'The same usage row twice: overlapping exports would be counted double'); seen.add(id);
    for (const name of COUNTERS) sum[name] += row[name];
  }
  must(COUNTERS.every(name => usage.totals[name] === sum[name]), 'The rows do not add up to the totals of the export');
}

/** @param {object} usage what `characterConsole.usage()` returned @param {object} [config] price list, see readPrices */
export function estimate(usage, config) {
  checkUsage(usage);
  const prices = readPrices(config);
  // Known fields only: whatever else a file holds is not passed on.
  const rows = usage.rows.map(row => ({...(row.reasoningCalls ? {reasoning: row.reasoning, reasoningCalls: row.reasoningCalls} : {}), ...Object.fromEntries([...KEYS, ...COUNTERS].map(name => [name, row[name] ?? null])), category: categoryOf(row)}));
  const one = list => { const total = empty(); for (const row of list) add(total, row, prices.find(row)); return close(total, prices.per); };
  const by = (list, ...names) => {
    const groups = new Map();
    for (const row of list) { const id = JSON.stringify(names.map(name => row[name])); if (!groups.has(id)) groups.set(id, []); groups.get(id).push(row); }
    return [...groups.values()].map(group => ({...Object.fromEntries(names.map(name => [name, group[0][name]])), ...one(group)}));
  };
  const inTask = rows.filter(row => row.taskId !== null), lost = row => row.taskId === null && ['task', 'executor'].includes(row.category);
  const totals = one(rows), coverage = Object.fromEntries(['pending', 'unreadable', 'backgroundMissing'].map(name => [name, usage[name] ?? null]));
  const notes = [];
  if (rows.some(row => row.purpose === 'interaction-judge')) notes.push('interaction-judge also holds voice preference calls recorded before voice-preference existed');
  if (rows.some(row => row.delegated && row.worker === null)) notes.push('worker may include the Executor: these rows do not name the subagent');
  return {
    currency: prices.currency, timeZone: usage.timeZone ?? null, coverage, notes,
    complete: totals.complete && coverage.pending === 0 && coverage.unreadable === 0 && coverage.backgroundMissing === false,
    totals, byDay: by(rows, 'date'), byCategory: by(rows, 'category'), byDayCategory: by(rows, 'date', 'category'),
    // byTask + taskUnknown + outsideTasks = totals
    byTask: by(inTask, 'taskId', 'characterId'), byDayTask: by(inTask, 'date', 'taskId', 'characterId'),
    taskUnknown: one(rows.filter(lost)), outsideTasks: one(rows.filter(row => row.taskId === null && !lost(row))),
    withoutCharacter: one(rows.filter(row => row.characterId === null)),
    unpricedModels: by(rows, 'provider', 'model').filter(group => group.unpricedTokens > 0).map(({provider, model, unpricedTokens}) => ({provider, model, unpricedTokens})),
    lines: rows.map(row => ({...row, ...one([row])})),
  };
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [usage, prices, ...rest] = process.argv.slice(2);
  try {
    must(usage && !rest.length, 'usage: node packages/character-console/cost.mjs usage.json [prices.json]');
    console.log(JSON.stringify(estimate(readJson(usage), prices && readJson(prices)), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

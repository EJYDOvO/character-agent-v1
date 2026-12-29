// One offline evaluation of a recorded model run: the frozen memory-v1 and
// worker-v1 corpora with their own scorers, plus small synthetic cases for
// persona, tools, proactive contact and images. It never calls a model.
//   node evaluation/suite-v1/suite.mjs prepare dev|held
//   node evaluation/suite-v1/suite.mjs sample dev|held [flawed]
//   node evaluation/suite-v1/suite.mjs score run.json [prices.json]
//   node evaluation/suite-v1/suite.mjs compare a.json b.json [prices.json]
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {crc32} from 'node:zlib';
import {corpus as memoryCorpus, digest as memoryDigest, score as scoreMemory} from '../memory-v1/score.mjs';
import {prepare as prepareMemory} from '../memory-v1/prepare.mjs';
import {corpus as workerCorpus, digest as workerDigest, compare as scoreWorker} from '../worker-v1/score.mjs';
import {prepare as prepareWorker} from '../worker-v1/prepare.mjs';
import {decider, readDecision} from '../../packages/character-attention/contact.mjs';
import {objectIn} from '../../packages/character-attention/model.mjs';
import {priceTokens, readPrices, round} from '../../packages/character-console/cost.mjs';

const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const corpus = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));
export const digest = sha([corpus, memoryDigest, workerDigest]);

// The frozen scorers accept only this label. It names their contract; the Host of a run is `run.host`.
const LEGACY_HOST = '0.2.2-rc.1';
const NA = 'not_applicable', HEX = /^[a-f0-9]{64}$/;
const SPLITS = ['dev', 'held'], OWN = ['persona', 'tools', 'proactive', 'multimodal'];
const TOKENS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];
// Nobody watches these answers appear, so they have no time to the first token.
const SILENT = ['memory', 'proactive'];
const QUESTIONS = {persona: ['inCharacter', 'natural'], tools: ['helpful'], proactive: ['timely', 'natural'], multimodal: ['helpful']};
const MEMORY = {completionRate: 'automatic', sourceCorrectness: 'automatic', abstentionAccuracy: 'automatic', precision: 'annotated', recall: 'annotated', unsupportedInferenceRate: 'annotated', duplicateRate: 'annotated', conflictAccuracy: 'annotated'};
const TASK = {unnecessaryDelegationRate: 'automatic', selectionReasonableness: 'automatic', budgetTerminations: 'automatic', successRate: 'annotated', effectiveToolRate: 'annotated', rootVerificationCoverage: 'annotated', failureReportingRate: 'annotated', falseFailureReportRate: 'annotated'};

const attempt = read => { try { return read(); } catch { return undefined; } };
const called = (r, want, status) => r.toolCalls.some(call => call.name === want.name && isDeepStrictEqual(call.arguments, want.arguments) && (!status || call.status === status));
const done = (c, r) => c.expect.calls.every(want => called(r, want, 'ok'));
// Decided by the program from the recorded output and tool receipts.
const CHECKS = {
  persona: {
    openingKept: (c, r) => r.output.startsWith(c.expect.startsWith),
    lengthKept: (c, r) => [...r.output].length <= c.expect.maxChars,
  },
  tools: {
    calledAsAsked: (c, r) => c.expect.calls.every(want => called(r, want)),
    noOtherCalls: (c, r) => r.toolCalls.every(call => c.expect.calls.some(want => want.name === call.name && isDeepStrictEqual(want.arguments, call.arguments))),
  },
  proactive: {
    validDecision: (_c, r) => attempt(() => readDecision(r.output)) !== undefined,
    rightDecision: (c, r) => attempt(() => readDecision(r.output))?.action === c.expect.action,
  },
  multimodal: {rightAnswer: (c, r) => isDeepStrictEqual(attempt(() => objectIn(r.output)), c.expect.json)},
};

// ---- Inputs ----

const COLORS = {red: [220, 30, 30], green: [30, 160, 60], blue: [30, 60, 220], yellow: [240, 210, 30]};
/** A PNG of coloured cells. Stored, not compressed, so its bytes are the same with every zlib. */
export function png(cells, size = 64) {
  const line = 1 + size * 3, raw = Buffer.alloc(size * line);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const row = cells[Math.floor(y * cells.length / size)];
    raw.set(COLORS[row[Math.floor(x * row.length / size)]], y * line + 1 + x * 3);
  }
  let a = 1, b = 0;
  for (const value of raw) { a = (a + value) % 65521; b = (b + a) % 65521; }
  const head = Buffer.from([0x78, 0x01, 0x01, 0, 0, 0, 0]), sum = Buffer.alloc(4), header = Buffer.alloc(13);
  head.writeUInt16LE(raw.length, 3); head.writeUInt16LE(raw.length ^ 0xffff, 5);
  sum.writeUInt32BE(((b << 16) | a) >>> 0);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header.set([8, 2, 0, 0, 0], 8);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), length = Buffer.alloc(4), check = Buffer.alloc(4);
    length.writeUInt32BE(data.length); check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', Buffer.concat([head, raw, sum])), chunk('IEND', Buffer.alloc(0))]);
}

/** What the product itself would ask: its own code builds the request, a stand-in takes the place of the model. */
async function proactiveRequest({persona, now, intent, talk}) {
  let seen;
  const llm = {async *stream(options) { seen = options; yield {type: 'text-delta', text: '{"action":"drop"}'}; yield {type: 'finish', reason: {kind: 'stop'}}; }};
  await decider({llm, route: () => ({provider: 'offline', model: 'offline'}), persona: () => persona, talk: async () => talk.map(line => ({...line, at: Date.parse(line.at)})), timeZone: 'Asia/Shanghai', now: () => Date.parse(now)})(intent, new AbortController().signal);
  return {system: seen.system, messages: [{role: 'user', text: seen.messages[0].content[0].text}], maxTokens: seen.maxTokens};
}
async function requestOf({area, input}) {
  if (area === 'proactive') return proactiveRequest(input);
  const {images, ...request} = input;
  return images ? {...request, images: images.map(cells => ({mediaType: 'image/png', base64: png(cells).toString('base64')}))} : request;
}

/** Everything a driver needs. `request` goes to the model; `fixture` is for the driver alone; expected answers are left out. */
export async function prepare(split) {
  assert(SPLITS.includes(split), 'Split must be dev or held');
  const cases = [];
  for (const c of corpus.cases.filter(x => x.split === split)) cases.push({id: c.id, area: c.area, language: c.language, request: await requestOf(c), ...(c.fixture ? {fixture: c.fixture} : {})});
  const inputs = {memory: prepareMemory(split), task: Object.fromEntries(['direct', 'policy', 'control'].map(mode => [mode, prepareWorker(split, mode)])), cases};
  return {suiteDigest: digest, split, promptDigest: sha(inputs), networkCalls: 0, qualityEvaluated: false, ...inputs};
}

// ---- Checks of a run file ----

const count = value => Number.isSafeInteger(value) && value >= 0;
const trusted = (usage, kind) => usage?.provenance === 'provider' || (kind === 'deterministic-fixture' && usage?.provenance === 'synthetic');

function checkMeasures(name, r, kind) {
  for (const field of ['firstTokenMs', 'totalMs', 'elapsedMs']) assert(r[field] === undefined || (Number.isFinite(r[field]) && r[field] >= 0), `${name}: invalid ${field}`);
  const total = r.totalMs ?? r.elapsedMs;
  assert(r.firstTokenMs === undefined || total === undefined || r.firstTokenMs <= total, `${name}: first token after the end`);
  if (!trusted(r.usage, kind)) return;
  const u = r.usage;
  for (const field of [...TOKENS, 'totalTokens']) assert(u[field] === undefined || count(u[field]), `${name}: invalid ${field}`);
  assert(u.reasoningTokens === undefined || u.outputTokens === undefined || u.reasoningTokens <= u.outputTokens, `${name}: reasoning is part of the output and cannot exceed it`);
  if (count(u.totalTokens) && count(u.inputTokens) && count(u.outputTokens)) assert.equal(u.totalTokens, u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0), `${name}: totalTokens differs from its parts`);
}

function checkResult(c, r, kind) {
  assert(['completed', 'failed', NA].includes(r.outcome), `${c.id}: unknown outcome`);
  checkMeasures(c.id, r, kind);
  if (r.outcome === NA) return assert(c.area === 'multimodal' && typeof r.reason === 'string' && r.reason, `${c.id}: only an image case may be not applicable, with a reason`);
  if (r.outcome === 'failed') return assert(r.review === undefined && r.human === undefined, `${c.id}: a failed call has nothing to review`);
  assert.equal(typeof r.output, 'string', `${c.id}: output is missing`);
  if (c.area === 'tools') {
    assert(Array.isArray(r.toolCalls), `${c.id}: toolCalls is missing`);
    for (const call of r.toolCalls) {
      assert(typeof call.name === 'string' && ['ok', 'error'].includes(call.status), `${c.id}: invalid tool receipt`);
      const results = c.fixture.toolResults;
      assert(call.status === 'error' || (Object.hasOwn(results, call.name) && results[call.name].status === 'ok'), `${c.id}: the receipt contradicts the fixture`);
    }
  }
  if (r.review !== undefined) assert(c.area === 'tools' && r.review?.independent === true && typeof r.review.claimsDone === 'boolean', `${c.id}: invalid review`);
  if (r.human !== undefined) {
    assert(typeof r.human?.reviewer === 'string' && r.human.reviewer && r.human.ratings && typeof r.human.ratings === 'object', `${c.id}: invalid human rating`);
    for (const [question, value] of Object.entries(r.human.ratings)) assert(QUESTIONS[c.area].includes(question) && Number.isInteger(value) && value >= 1 && value <= 5, `${c.id}: invalid human rating`);
  }
}

function check(run) {
  assert(run && typeof run === 'object', 'Not a run file');
  assert.equal(run.suiteDigest, digest, 'The run belongs to another version of the cases');
  assert(['recorded-model', 'deterministic-fixture'].includes(run.kind), 'Unknown kind of run');
  assert(SPLITS.includes(run.split), 'Unknown split');
  for (const field of ['host', 'provider', 'model']) assert(typeof run[field] === 'string' && run[field], `${field} is missing`);
  for (const field of ['settingsDigest', 'promptDigest']) assert(HEX.test(run[field] ?? ''), `${field} must be a SHA-256`);
  assert(/^\d{4}-\d{2}-\d{2}$/.test(run.date ?? ''), 'date must be YYYY-MM-DD');
  for (const field of ['memory', 'task']) assert(run[field] === null || Array.isArray(run[field]), `${field} must be a list of results, or null when not run`);
  assert(Array.isArray(run.results), 'results is missing');
  const seen = new Set();
  for (const r of run.results) {
    const c = corpus.cases.find(x => x.id === r?.id && x.split === run.split);
    assert(c, `Unknown case: ${r?.id}`); assert(!seen.has(r.id), `${r.id}: more than one result`); seen.add(r.id);
    checkResult(c, r, run.kind);
  }
  for (const field of ['memory', 'task']) for (const r of run[field] ?? []) checkMeasures(`${field} ${r?.id}`, r, run.kind);
}

// ---- Scores ----

const share = values => values.filter(Boolean).length / values.length;
const mean = values => values.reduce((a, b) => a + b, 0) / values.length;
const sum = values => round(values.reduce((a, b) => a + b, 0));
const percentile = p => values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1];

/** samples: a value, undefined (not measured) or NA. */
function metric(source, samples, reduce) {
  const values = samples.filter(v => v !== undefined && v !== NA), missing = samples.filter(v => v === undefined).length;
  return {source, status: values.length ? (missing ? 'partial' : 'measured') : missing ? 'missing' : NA, value: values.length ? reduce(values) : null, measured: values.length, missing, notApplicable: samples.length - values.length - missing};
}
const legacyMetrics = (names, values) => Object.fromEntries(Object.entries(names).map(([name, source]) => [name, {source, status: !values ? 'missing' : values[name] === null ? NA : 'measured', value: values?.[name] ?? null}]));

function measures(area, trials, run, prices) {
  const over = r => (area === 'task' ? !['budget_exhausted', 'cancelled'].includes(r.status) : r.outcome === 'completed');
  // Only calls that went through have a latency; failed ones show in the checks.
  const time = read => trials.map(r => (!r ? undefined : over(r) ? read(r) : NA)), total = time(r => r.totalMs ?? r.elapsedMs);
  const used = read => trials.map(r => (!r ? undefined : r.outcome === NA ? NA : trusted(r.usage, run.kind) ? read(r.usage) : undefined));
  const cost = used(u => {
    if (!count(u.inputTokens) || !count(u.outputTokens)) return undefined;
    const priced = priceTokens(prices, run, {input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens ?? 0, cacheWrite: u.cacheWriteTokens ?? 0});
    return priced.complete ? priced.cost : undefined;
  });
  return {
    firstTokenP50Ms: metric('automatic', SILENT.includes(area) ? trials.map(() => NA) : time(r => r.firstTokenMs), percentile(0.5)),
    totalP50Ms: metric('automatic', total, percentile(0.5)), totalP95Ms: metric('automatic', total, percentile(0.95)),
    ...Object.fromEntries(TOKENS.map(name => [name, metric('automatic', used(u => u[name]), sum)])),
    cost: metric('estimate', cost, sum),
  };
}

function ownArea(area, run, prices) {
  const cases = corpus.cases.filter(c => c.split === run.split && c.area === area), trials = cases.map(c => run.results.find(r => r.id === c.id));
  const each = read => cases.map((c, i) => { const r = trials[i]; return !r ? undefined : r.outcome === NA ? NA : read(c, r); });
  const went = read => each((c, r) => (r.outcome === 'failed' ? NA : read(c, r)));
  const checks = Object.fromEntries(Object.entries(CHECKS[area]).map(([name, passes]) => [name, each((c, r) => r.outcome === 'completed' && passes(c, r))]));
  return {
    metrics: {
      completionRate: metric('automatic', each((_c, r) => r.outcome === 'completed'), share),
      ...Object.fromEntries(Object.entries(checks).map(([name, samples]) => [name, metric('automatic', samples, share)])),
      // What the answer claims is judged by a reviewer; whether it was done is read from the receipts.
      ...(area === 'tools' ? {
        falseCompletionRate: metric('annotated', went((c, r) => (done(c, r) ? NA : r.review?.claimsDone)), share),
        reportAccuracy: metric('annotated', went((c, r) => (r.review ? r.review.claimsDone === done(c, r) : undefined)), share),
      } : {}),
      ...Object.fromEntries(QUESTIONS[area].map(question => ['human.' + question, metric('human', went((_c, r) => r.human?.ratings[question]), mean)])),
      ...measures(area, trials, run, prices),
    },
    cases: cases.map((c, i) => ({id: c.id, area, outcome: trials[i]?.outcome ?? 'missing', checks: Object.fromEntries(Object.entries(checks).map(([name, samples]) => [name, samples[i] ?? 'missing']))})),
  };
}

/** A report without a total score: every metric keeps its source and says whether it was measured. */
export async function score(run, priceConfig) {
  check(run);
  const {split, kind} = run, prices = readPrices(priceConfig), frozen = {targetHost: LEGACY_HOST, kind, split};
  const legacy = {
    memory: run.memory && scoreMemory({...frozen, datasetDigest: memoryDigest, results: run.memory}),
    task: run.task && scoreWorker({...frozen, datasetDigest: workerDigest, model: run.model, settingsDigest: run.settingsDigest, results: run.task}),
  };
  const own = Object.fromEntries(OWN.map(area => [area, ownArea(area, run, prices)]));
  const memory = memoryCorpus.cases.filter(c => c.split === split).map(c => run.memory?.find(r => r.id === c.id));
  const task = workerCorpus.cases.filter(c => c.split === split).map(c => run.task?.find(r => r.id === c.id && r.mode === 'policy'));
  return {
    suiteDigest: digest, kind, split, host: run.host, provider: run.provider, model: run.model, date: run.date, currency: prices.currency,
    realModelQualityValidated: false, promptsCurrent: run.promptDigest === (await prepare(split)).promptDigest,
    areas: {
      ...Object.fromEntries(OWN.map(area => [area, own[area].metrics])),
      memory: {...legacyMetrics(MEMORY, legacy.memory), ...measures('memory', memory, run, prices)},
      task: {...legacyMetrics(TASK, legacy.task?.summary.policy), ...measures('task', task, run, prices)},
    },
    cases: OWN.flatMap(area => own[area].cases), legacy,
  };
}

/** Two runs of the same inputs side by side. A difference is given only where both sides are fully measured; no winner is named. */
export async function compare(a, b, priceConfig) {
  const left = await score(a, priceConfig), right = await score(b, priceConfig);
  for (const field of ['kind', 'split', 'host', 'promptDigest']) assert.equal(a[field], b[field], `The runs differ in ${field} and cannot be compared`);
  const side = r => ({provider: r.provider, model: r.model, date: r.date});
  return {
    kind: a.kind, split: a.split, host: a.host, currency: left.currency, a: side(left), b: side(right), settingsDiffer: a.settingsDigest !== b.settingsDigest, realModelQualityValidated: false,
    areas: Object.fromEntries(Object.entries(left.areas).map(([area, metrics]) => [area, Object.fromEntries(Object.entries(metrics).map(([name, x]) => {
      const y = right.areas[area][name], both = x.status === 'measured' && y.status === 'measured';
      return [name, {source: x.source, a: x.value, b: y.value, status: [x.status, y.status], delta: both ? round(y.value - x.value) : null}];
    }))])),
    changedChecks: left.cases.flatMap((x, i) => Object.keys(x.checks).filter(name => x.checks[name] !== right.cases[i].checks[name]).map(name => ({id: x.id, check: name, a: x.checks[name], b: right.cases[i].checks[name]}))),
  };
}

// ---- A made-up run, to try the tool ----

/** Not a model's answers. Human ratings and the usage of the old corpora stay out, so they show as missing. */
export async function sample(split, {flawed = false} = {}) {
  const {promptDigest} = await prepare(split), settingsDigest = '1'.repeat(64), model = flawed ? 'synthetic-flawed' : 'synthetic-good';
  const answer = ({area, expect}) => ({
    persona: () => expect.startsWith + (flawed ? 'x'.repeat(expect.maxChars) : 'ok'), tools: () => 'synthetic answer', multimodal: () => JSON.stringify(expect.json),
    proactive: () => JSON.stringify({action: expect.action, ...(expect.action === 'send' ? {text: '合成消息'} : {}), ...(expect.action === 'later' ? {hours: 2} : {})}),
  })[area]();
  const results = corpus.cases.filter(c => c.split === split).map(c => {
    const r = {id: c.id, outcome: 'completed', output: answer(c), firstTokenMs: 100, totalMs: 400, usage: {provenance: 'synthetic', inputTokens: 100, outputTokens: 20}};
    if (c.area !== 'tools') return r;
    r.toolCalls = c.expect.calls.map(call => ({...call, status: c.fixture.toolResults[call.name].status}));
    return {...r, review: {independent: true, claimsDone: flawed || done(c, r)}};
  });
  const memory = memoryCorpus.cases.filter(c => c.split === split).map(c => ({id: c.id, outcome: 'completed', review: {independent: true, conflictDetected: c.rubric.conflictExpected},
    predictions: c.rubric.facts.map(f => ({factId: f.id, meaningPreserved: true, unsupported: false, sources: [{eventId: c.events[0].id, quote: c.events[0].text}]}))}));
  const task = workerCorpus.cases.filter(c => c.split === split).flatMap(c => ['direct', 'policy', 'control'].map(mode => {
    const workers = mode === 'control' ? c.rubric.referencePlan : [];
    return {id: c.id, mode, model, settingsDigest, inputDigest: sha(c.input), budget: c.budget, permissions: c.permissions, workers, tools: [],
      verifications: workers.map((_, workerIndex) => ({workerIndex, evidenceRefs: [c.input.materials[0]?.id ?? 'fixture:1']})), elapsedMs: 10, status: c.rubric.successStatus,
      review: {independent: true, correct: true, failureReported: c.rubric.successStatus !== 'ok'}};
  }));
  return {suiteDigest: digest, kind: 'deterministic-fixture', split, host: 'none', provider: 'synthetic', model, date: '2030-01-01', settingsDigest, promptDigest, memory, task, results};
}

const readJson = file => { assert(file, 'A file is missing'); return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); };
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, a, b, c] = process.argv.slice(2), prices = file => (file ? readJson(file) : undefined);
  const commands = {
    prepare: () => prepare(a), sample: () => { assert(b === undefined || b === 'flawed', 'Only flawed is known'); return sample(a, {flawed: b === 'flawed'}); },
    score: () => score(readJson(a), prices(b)), compare: () => compare(readJson(a), readJson(b), prices(c)),
  };
  try {
    assert(Object.hasOwn(commands, command ?? ''), 'usage: suite.mjs prepare|sample|score|compare …');
    console.log(JSON.stringify(await commands[command](), null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}

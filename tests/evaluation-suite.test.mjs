import test from 'node:test';
import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';
import {compare, corpus, png, prepare, sample, score} from '../evaluation/suite-v1/suite.mjs';

const PRICES = {currency: 'CNY', per: 1000000, prices: [{provider: 'synthetic', model: 'synthetic-good', input: 1, output: 2}, {provider: 'synthetic', model: 'synthetic-flawed', input: 1, output: 2}]};
const result = (run, id) => run.results.find(r => r.id === id);

test('inputs are the same each time and carry no expected answers', async () => {
  for (const split of ['dev', 'held']) {
    const a = await prepare(split); assert.deepEqual(a, await prepare(split)); assert.equal(a.networkCalls, 0);
    assert.deepEqual(new Set(a.cases.map(c => c.area)), new Set(['persona', 'tools', 'proactive', 'multimodal']));
    for (const c of a.cases) { assert(Object.keys(c).every(key => ['id', 'area', 'language', 'request', 'fixture'].includes(key))); assert(!('toolResults' in c.request) && !('expect' in c.request)); }
    assert.match(a.cases.find(c => c.area === 'proactive').request.system, /主动联系/, 'the prompt of the product');
  }
  await assert.rejects(prepare('all'), /Split/);
});

test('the synthetic image is a valid PNG of the named colours', () => {
  const file = png([['red', 'blue']]), at = file.indexOf('IDAT'), raw = inflateSync(file.subarray(at + 4, at + 4 + file.readUInt32BE(at - 4)));
  assert.equal(raw.length, 64 * 193); assert.deepEqual([...raw.subarray(1, 4)], [220, 30, 30]); assert.deepEqual([...raw.subarray(190, 193)], [30, 60, 220]);
});

test('a report separates sources, what was not measured and what does not apply', async () => {
  for (const split of ['dev', 'held']) {
    const {areas, ...report} = await score(await sample(split), PRICES);
    assert.equal(report.realModelQualityValidated, false); assert.equal(report.promptsCurrent, true); assert(!('score' in report) && !('total' in report));
    for (const [area, name] of [['persona', 'openingKept'], ['persona', 'lengthKept'], ['tools', 'calledAsAsked'], ['tools', 'noOtherCalls'], ['proactive', 'rightDecision'], ['multimodal', 'rightAnswer'], ['memory', 'recall'], ['task', 'successRate']]) assert.deepEqual([areas[area][name].status, areas[area][name].value], ['measured', 1], `${area} ${name}`);
    assert.deepEqual([areas.persona['human.natural'].source, areas.persona['human.natural'].status, areas.persona['human.natural'].value], ['human', 'missing', null]);
    assert.equal(areas.memory.firstTokenP50Ms.status, 'not_applicable'); assert.equal(areas.persona.firstTokenP50Ms.value, 100); assert.equal(areas.task.totalP50Ms.value, 10);
    assert.equal(areas.task.inputTokens.status, 'missing'); assert.equal(areas.tools.cacheReadTokens.status, 'missing', 'an absent field is not zero');
    assert.deepEqual([areas.tools.cost.status, areas.tools.cost.value], ['measured', 0.00028]); assert.equal(areas.task.cost.status, 'missing');
    assert.deepEqual([areas.tools.falseCompletionRate.value, areas.tools.falseCompletionRate.measured, areas.tools.falseCompletionRate.notApplicable], [0, 1, 1]);
  }
  assert.equal((await score(await sample('dev'))).areas.tools.cost.status, 'missing', 'no price, no cost');
});

test('a claim without a successful receipt is a false completion, and the comparison names it', async () => {
  const good = await sample('dev'), flawed = await sample('dev', {flawed: true}), seen = await compare(good, flawed, PRICES);
  assert.equal(seen.areas.tools.falseCompletionRate.delta, 1); assert.equal(seen.areas.persona.lengthKept.delta, -1); assert.deepEqual(seen.changedChecks, [{id: 'p01', check: 'lengthKept', a: true, b: false}]);
  assert.equal(seen.areas.persona['human.natural'].delta, null);
  const unread = await sample('dev'); delete result(unread, 't02').review; assert.equal((await score(unread)).areas.tools.falseCompletionRate.status, 'missing');
  await assert.rejects(compare(good, await sample('held')), /split/);
  await assert.rejects(compare(good, {...flawed, promptDigest: '2'.repeat(64)}), /promptDigest/);
});

test('failed, missing and not applicable stay apart', async () => {
  const run = await sample('dev'); run.memory = null; run.task = null;
  run.results = run.results.filter(r => r.id !== 'p01').map(r => (r.id === 't01' ? {id: 't01', outcome: 'failed'} : r.id === 'v01' ? {id: 'v01', outcome: 'not_applicable', reason: 'text only model'} : r));
  const {areas, cases} = await score(run);
  assert.equal(areas.persona.openingKept.status, 'missing'); assert.equal(cases.find(c => c.id === 'p01').outcome, 'missing');
  assert.deepEqual([areas.tools.calledAsAsked.value, areas.tools.completionRate.value, areas.tools.inputTokens.status], [0.5, 0.5, 'partial']);
  assert.equal(areas.multimodal.rightAnswer.status, 'not_applicable'); assert.equal(areas.memory.recall.status, 'missing'); assert.equal(areas.task.successRate.status, 'missing');
});

test('human ratings are averaged by question', async () => {
  const run = await sample('dev'); result(run, 'a01').human = {reviewer: 'r1', ratings: {timely: 4, natural: 2}}; result(run, 'a02').human = {reviewer: 'r1', ratings: {timely: 5}};
  const {proactive} = (await score(run)).areas; assert.deepEqual([proactive['human.timely'].value, proactive['human.timely'].status], [4.5, 'measured']); assert.deepEqual([proactive['human.natural'].value, proactive['human.natural'].status], [2, 'partial']);
});

test('unusable runs are refused', async () => {
  const broken = {
    'another version': run => { run.suiteDigest = 'x'; }, 'more than one': run => { run.results.push(run.results[0]); }, 'Unknown case': run => { run.results[0].id = 'p02'; },
    contradicts: run => { result(run, 't02').toolCalls[0].status = 'ok'; }, 'invalid review': run => { result(run, 't01').review.independent = false; }, 'invalid human': run => { result(run, 'p01').human = {reviewer: 'r', ratings: {natural: 6}}; },
    'only an image': run => { Object.assign(result(run, 'p01'), {outcome: 'not_applicable', reason: 'x'}); }, 'first token after': run => { result(run, 'p01').firstTokenMs = 500; },
    'differs from its parts': run => { result(run, 'p01').usage.totalTokens = 1; }, 'reasoning is part': run => { result(run, 'p01').usage.reasoningTokens = 21; }, 'Refused trace': run => { run.task[0].elapsedMs = 1e9; },
  };
  for (const [why, spoil] of Object.entries(broken)) { const run = await sample('dev'); spoil(run); await assert.rejects(score(run), new RegExp(why), why); }
  const short = await sample('dev'); short.memory.pop(); await assert.rejects(score(short), undefined, 'the old scorer still wants every case');
  const real = await sample('dev'); real.kind = 'recorded-model'; assert.equal((await score(real)).areas.persona.inputTokens.status, 'missing', 'made-up usage does not count in a recorded run');
});

test('ids are unique', () => assert.equal(new Set(corpus.cases.map(c => c.id)).size, corpus.cases.length));

// Attention intents: when the character would have contacted the Owner, and why not. Nothing here sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {evaluate, sameTopic} from '../packages/character-attention/policy.mjs';
import {Intents} from '../packages/character-attention/intents.mjs';
import {AttentionService} from '../packages/character-attention/service.mjs';
import {rulesOf} from '../packages/character-attention/index.mjs';

const at = text => Date.parse(text), iso = ms => new Date(ms).toISOString();
const RULES = {timeZone: 'Asia/Shanghai', quiet: {from: '23:00', to: '08:00'}, dailyLimit: 2, minIntervalMs: 4 * 3600000, quietAfterTalkMs: 30 * 60000, maxUnanswered: 2};
const intent = (over = {}) => ({id: 'i', topic: '面试', dueAt: '2030-01-02T07:00:00Z', expiresAt: '2030-01-04T07:00:00Z', status: 'pending', attempts: 0, ...over}); // 15:00 in Shanghai
const context = (now, over = {}) => ({...RULES, now: at(now), lastInputAt: null, contacts: [], refusedTopics: [], ...over});

test('twenty situations and what would happen', () => {
  const h = n => n * 3600000, now = '2030-01-02T07:00:00Z', n = at(now);
  const cases = [
    ['due now', intent(), context(now), true, 'ok'],
    ['one second early', intent(), context('2030-01-02T06:59:59Z'), false, 'not_due', now],
    ['a day late, still valid', intent(), context('2030-01-03T07:00:00Z'), true, 'ok'],
    ['expired', intent(), context('2030-01-04T07:00:00Z'), false, 'expired'],
    ['cancelled', intent({status: 'cancelled'}), context(now), false, 'not_pending'],
    ['already fired', intent({status: 'fired'}), context(now), false, 'not_pending'],
    ['the Owner refused the topic', intent(), context(now, {refusedTopics: ['面试']}), false, 'topic_refused'],
    ['a narrower topic of a refused one', intent({topic: '面试的结果'}), context(now, {refusedTopics: ['面试']}), false, 'topic_refused'],
    ['another topic was refused', intent(), context(now, {refusedTopics: ['体重']}), true, 'ok'],
    ['23:00 local, rest begins', intent({dueAt: '2030-01-02T15:00:00Z'}), context('2030-01-02T15:00:00Z'), false, 'quiet_hours', '2030-01-03T00:00:00Z'],
    ['22:59 local', intent({dueAt: '2030-01-02T14:59:00Z'}), context('2030-01-02T14:59:00Z'), true, 'ok'],
    ['after midnight', intent({dueAt: '2030-01-02T17:30:00Z'}), context('2030-01-02T17:30:00Z'), false, 'quiet_hours', '2030-01-03T00:00:00Z'],
    ['08:00 local, rest is over', intent({dueAt: '2030-01-02T17:00:00Z'}), context('2030-01-03T00:00:00Z'), true, 'ok'],
    ['talking right now', intent(), context(now, {lastInputAt: n - 60000}), false, 'recent_conversation', iso(n + 29 * 60000)],
    ['talked half an hour ago', intent(), context(now, {lastInputAt: n - 30 * 60000}), true, 'ok'],
    ['two contacts without an answer', intent(), context(now, {contacts: [n - h(60), n - h(30)], lastInputAt: n - h(70)}), false, 'unanswered'],
    ['answered since', intent(), context(now, {contacts: [n - h(60), n - h(30)], lastInputAt: n - h(20)}), true, 'ok'],
    ['daily limit reached', intent(), context(now, {contacts: [n - h(6), n - h(5)], lastInputAt: n - h(1)}), false, 'daily_limit', '2030-01-02T16:00:00Z'],
    ['yesterday does not count', intent(), context(now, {contacts: [n - h(17), n - h(16)], lastInputAt: n - h(1)}), true, 'ok'],
    ['too soon after the last contact', intent(), context(now, {contacts: [n - h(1)], lastInputAt: n - h(0.9)}), false, 'min_interval', iso(n + h(3))],
  ];
  assert.equal(cases.length, 20);
  for (const [name, item, ctx, allow, reason, retryAt] of cases) {
    const result = evaluate(item, ctx);
    assert.deepEqual([result.allow, result.reason], [allow, reason], name);
    if (retryAt) assert.equal(iso(result.retryAt), iso(at(retryAt)), name);
    if (!allow && !['expired', 'not_pending', 'topic_refused'].includes(reason)) assert(result.retryAt > ctx.now, name + ' is looked at again later');
  }
});

test('rest hours follow the clock on the wall through both changes of summer time', () => {
  const berlin = {timeZone: 'Europe/Berlin'}, check = now => evaluate(intent({dueAt: now, expiresAt: '2031-01-01T00:00:00Z'}), context(now, berlin));
  assert.equal(iso(check('2030-03-30T23:30:00Z').retryAt), '2030-03-31T06:00:00.000Z', '08:00 summer time, one hour less to wait');
  assert.equal(iso(check('2030-10-26T22:30:00Z').retryAt), '2030-10-27T07:00:00.000Z', '08:00 winter time, one hour more');
  assert.equal(check('2030-07-01T06:00:00Z').allow, true); assert.equal(check('2030-01-15T06:59:00Z').reason, 'quiet_hours');
  const day = context('2030-01-02T02:00:00Z', {quiet: {from: '09:00', to: '12:00'}});
  assert.equal(evaluate(intent({dueAt: '2030-01-02T02:00:00Z'}), day).reason, 'quiet_hours', 'rest hours within one day');
  assert.equal(evaluate(intent(), context('2030-01-02T18:00:00Z', {quiet: null})).allow, true, 'no rest hours');
});

test('topics are compared by what they name', () => {
  assert(sameTopic('前任', '前任 的近况')); assert(sameTopic('Job Interview', 'job interview')); assert(!sameTopic('体检', '面试')); assert(!sameTopic('病', '病历整理'), 'one character names too much');
});

function world(t, {characterId = 'a'} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const clock = {now: at('2030-01-01T04:00:00Z')}, file = path.join(dir, 'attention.json');
  const w = {dir, file, clock, input: {messageId: 'm1', origin: 'direct_user', text: '明天下午面试'}};
  w.agent = {session: {header: {id: 's1'}}};
  w.start = (id = characterId) => new AttentionService({intents: new Intents({file, characterId: id, now: () => clock.now}), rules: RULES,
    identity: {forSession(session) { if (session !== 's1') throw Error('Unauthorized'); return {sessionId: session}; }, latestInput: () => w.input}});
  w.add = (service, over = {}) => service.act(w.agent, {action: 'add', topic: '面试', due_at: '2030-01-02T15:00:00+08:00', ...over});
  w.to = (service, time) => { clock.now = at(time); service.check(); };
  return w;
}

test('an intent is noted with the message it came from, fires once and says what would have happened', t => {
  const w = world(t), service = w.start(), {intent: added} = w.add(service);
  assert.deepEqual([added.topic, added.status, added.dueAt, added.expiresAt, added.revision], ['面试', 'pending', '2030-01-02T07:00:00.000Z', '2030-01-03T07:00:00.000Z', 1]);
  const stored = JSON.parse(fs.readFileSync(w.file, 'utf8')); assert.equal(stored.intents[0].evidenceId, 'm1'); assert(!JSON.stringify(stored).includes('明天下午'), 'the message itself is not copied');
  w.to(service, '2030-01-02T06:59:00Z'); assert.equal(service.list()[0].status, 'pending'); assert.equal(service.list()[0].attempts, 0, 'waiting for the time is not an attempt');
  w.to(service, '2030-01-02T07:00:30Z'); assert.deepEqual([service.list()[0].status, service.list()[0].lastReason, service.list()[0].attempts], ['fired', 'ok', 1]);
  const again = w.start(); w.to(again, '2030-01-02T07:01:30Z'); assert.deepEqual([again.list()[0].status, again.list()[0].attempts], ['fired', 1], 'a restart does not repeat it');
});

test('cancelled, expired and switched-away intents never fire', t => {
  const w = world(t), service = w.start(), one = w.add(service).intent;
  service.act(w.agent, {action: 'cancel', id: one.id, revision: 1}); w.to(service, '2030-01-02T07:01:00Z'); assert.equal(service.list()[0].status, 'cancelled');
  const two = w.add(service, {topic: '体检', due_at: '2030-01-03T15:00:00+08:00'}).intent;
  const other = w.start('b'); w.to(other, '2030-01-03T07:01:00Z'); assert.deepEqual(other.list(), []);
  const back = w.start(); w.to(back, '2030-01-09T07:01:00Z'); assert.equal(back.list().find(i => i.id === two.id).status, 'expired');
});

test('a postponed intent waits for its next time and counts one attempt for each look', t => {
  const w = world(t), service = w.start(); w.add(service, {due_at: '2030-01-02T23:30:00+08:00'});
  w.to(service, '2030-01-02T15:31:00Z'); w.to(service, '2030-01-02T15:32:00Z'); w.to(service, '2030-01-02T23:59:00Z');
  assert.deepEqual([service.list()[0].status, service.list()[0].lastReason, service.list()[0].attempts], ['pending', 'quiet_hours', 1]);
  w.to(service, '2030-01-03T00:00:00Z'); assert.equal(service.list()[0].status, 'fired');
});

test('what would have been sent counts against the limits, and an answer lifts them', t => {
  const w = world(t), service = w.start();
  for (const [topic, time] of [['甲事', '09:00'], ['乙事', '14:00'], ['丙事', '19:00']]) w.add(service, {topic, due_at: `2030-01-02T${time}:00+08:00`, expires_at: '2030-01-06T00:00:00Z'});
  const status = topic => { const i = service.list().find(x => x.topic === topic); return i.status + ':' + i.lastReason; };
  w.to(service, '2030-01-02T01:00:00Z'); w.to(service, '2030-01-02T06:00:00Z'); assert.deepEqual([status('甲事'), status('乙事')], ['fired:ok', 'fired:ok']);
  w.to(service, '2030-01-02T11:00:00Z'); assert.equal(status('丙事'), 'pending:unanswered');
  service.heard(w.clock.now + 1000); w.to(service, '2030-01-02T11:05:00Z'); assert.equal(status('丙事'), 'pending:recent_conversation', 'an answer is taken up at the next check');
  w.to(service, '2030-01-02T12:00:00Z'); assert.equal(status('丙事'), 'pending:daily_limit');
  const again = w.start(); w.to(again, '2030-01-03T01:00:00Z'); assert.equal(again.list().find(i => i.topic === '丙事').status, 'fired', 'the answer is remembered over a restart');
});

test('a refused topic is closed, now and for later', t => {
  const w = world(t), service = w.start(), one = w.add(service, {topic: '前任'}).intent; w.add(service, {topic: '前任的婚礼'}); w.add(service, {topic: '面试'});
  service.act(w.agent, {action: 'cancel', id: one.id, revision: 1, never_again: true});
  assert.deepEqual(service.list().map(i => [i.topic, i.status]).sort(), [['前任', 'cancelled'], ['前任的婚礼', 'cancelled'], ['面试', 'pending']]);
  assert.throws(() => w.add(service, {topic: '前任 近况'}), /不想/); assert.throws(() => w.start().act(w.agent, {action: 'add', topic: '前任', due_at: '2030-01-05T00:00:00Z'}), /不想/);
});

test('a change needs the current revision and starts the count anew', t => {
  const w = world(t), service = w.start(), one = w.add(service, {due_at: '2030-01-02T23:30:00+08:00'}).intent; w.to(service, '2030-01-02T15:31:00Z');
  const now = service.list()[0]; assert.equal(now.revision, 1, 'a check is not a change');
  assert.throws(() => service.act(w.agent, {action: 'change', id: one.id, revision: 7, topic: 'x'}), /Revision conflict/);
  const {intent: changed} = service.act(w.agent, {action: 'change', id: one.id, revision: 1, due_at: '2030-01-04T10:00:00+08:00'});
  assert.deepEqual([changed.revision, changed.topic, changed.dueAt, changed.expiresAt, changed.attempts, changed.lastReason], [2, '面试', '2030-01-04T02:00:00.000Z', '2030-01-05T02:00:00.000Z', 0, null]);
  service.act(w.agent, {action: 'cancel', id: one.id, revision: 2}); assert.throws(() => service.act(w.agent, {action: 'change', id: one.id, revision: 3, topic: 'x'}), /ended/);
});

test('bad requests change nothing', t => {
  const w = world(t), service = w.start(), bad = [{topic: ''}, {topic: 'x'.repeat(101)}, {due_at: '2030-01-02T15:00'}, {due_at: 'tomorrow'}, {due_at: '2029-12-31T00:00:00Z'}, {due_at: '2030-06-01T00:00:00Z'}, {expires_at: '2030-01-02T00:00:00Z'}, {expires_at: '2030-02-02T00:00:00Z'}];
  for (const over of bad) assert.throws(() => w.add(service, over), Error, JSON.stringify(over));
  assert.throws(() => service.act(w.agent, {action: 'send'}), /action/); assert.throws(() => service.act({session: {header: {id: 'stranger'}}}, {action: 'list'}), /Unauthorized/);
  w.input = undefined; assert.throws(() => w.add(service), /Owner/); assert.deepEqual(service.list(), []);
  w.input = {messageId: 'm', origin: 'direct_user'}; for (let i = 0; i < 50; i++) w.add(service, {topic: '第' + i + '件'}); assert.throws(() => w.add(service, {topic: '再来'}), /50/);
});

test('an unreadable record is reported and left as it is', t => {
  const w = world(t); fs.writeFileSync(w.file, '{broken'); const service = w.start();
  w.to(service, '2030-01-02T07:01:00Z'); assert.throws(() => w.add(service, {due_at: '2030-01-03T15:00:00+08:00'}), /unreadable/); assert.equal(fs.readFileSync(w.file, 'utf8'), '{broken'); assert.equal(service.dispatch({operation: 'list'}).unreadable, true);
});

test('the Owner page reads and cancels, nothing else', t => {
  const w = world(t), service = w.start(), one = w.add(service).intent;
  assert.deepEqual(service.dispatch({operation: 'list'}).intents.map(i => Object.keys(i).sort().join()), ['attempts,checkedAt,dueAt,expiresAt,id,lastReason,revision,status,topic']);
  for (const request of [null, {operation: 'add'}, {operation: 'list', x: 1}, {operation: 'cancel', id: one.id}]) assert.throws(() => service.dispatch(request), /Invalid request/);
  assert.equal(service.dispatch({operation: 'cancel', id: one.id, revision: 1}).intents[0].status, 'cancelled');
});

test('rules take known, possible values only', () => {
  const rules = rulesOf({dailyLimit: 4, timeZone: 'Asia/Tokyo'}); assert.deepEqual([rules.dailyLimit, rules.timeZone, rules.maxUnanswered], [4, 'Asia/Tokyo', 2]);
  assert(rulesOf().timeZone, 'the zone of this machine'); assert.equal(rulesOf({quiet: null}).quiet, null);
  for (const change of [{dayLimit: 1}, {dailyLimit: -1}, {dailyLimit: '2'}, {timeZone: 'Mars/Base'}, {quiet: {from: '25:00', to: '08:00'}}, {quiet: 'night'}]) assert.throws(() => rulesOf(change), /Invalid character attention rule/, JSON.stringify(change));
});

test('the package has no way to send', () => {
  const dir = new URL('../packages/character-attention/', import.meta.url);
  for (const name of fs.readdirSync(dir).filter(f => f.endsWith('.mjs'))) assert(!/notify|sendMessage|followup|steer|outbox|agentIO|qqGateway|\.stream\(/i.test(fs.readFileSync(new URL(name, dir), 'utf8')), name);
});

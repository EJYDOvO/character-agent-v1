// What is kept from a chat for memory extraction, and when the model is asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {Identity} from '../packages/character-identity/identity.mjs';
import {worthExtracting} from '../packages/character-memory-core/extraction.mjs';

const root = path.resolve(import.meta.dirname, '..'), MINUTE = 60000;

test('short facts are kept, small talk is not', () => {
  for (const text of ['我喜欢乌龙茶', '我叫小明', '我住在上海', '我对花生过敏', '下周三要考试', '我女儿五岁了', '别叫我老板', '我不吃香菜', '我在学日语', '生日是3月5号', '养了两只猫', '明天飞北京', '我是素食者', '不要发语音',
    'I like tea', 'I am Bob', "I'm vegan", '好的，我改喝乌龙茶了']) assert(worthExtracting(text), text);
  for (const text of ['在吗', '好的好的', '哈哈哈哈哈哈哈哈哈', '晚安晚安', '嗯嗯好的', '谢谢你', '收到收到收到收到', '早上好呀', 'ok ok ok ok', '？？？？？？？？？', '😂😂😂😂😂😂😂😂😂', '👍🏻👍🏻👍🏻👍🏻❤️', '好的知道了，谢谢！', 'hello hello', '', '        ', undefined,
    'confirm:abcdef123456']) assert(!worthExtracting(text), String(text));
  const started = performance.now(); worthExtracting('好的'.repeat(4000) + '。x'); assert(performance.now() - started < 200, 'long input stays cheap');
});

async function plugin(t, config = {}) {
  t.mock.timers.enable({apis: ['setInterval', 'Date'], now: Date.parse('2026-12-27T08:00:00Z')});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-batch-')), identity = new Identity({appId: 'app', ownerId: 'owner', characterId: 'c'}), live = new Map(), calls = [];
  let source = fs.readFileSync(root + '/packages/character-memory-core/index.mjs', 'utf8').replace("import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';",
    "class BlockAssembler{finish={kind:'stop'};push(text){this.text=text;}blocks(){return [{type:'text',text:this.text}];}} const createUserMessage=x=>x;");
  source = source.replace(/from '(\.\/[^']+)'/g, (_, s) => 'from ' + JSON.stringify(pathToFileURL(path.join(root, 'packages/character-memory-core', s)).href));
  let listener, cleanup, store, seq = 0, current, answer = () => ({memories: []});
  const f = {
    calls, status: 'idle', set answer(fn) { answer = fn; },
    open(sessionId) { live.clear(); live.set(sessionId, identity.bind({appId: 'app', scope: 'c2c', senderId: 'owner', peerId: 'owner', sessionId})); current = sessionId; },
    say(text) { const message = {sessionId: current, eventSeq: ++seq, messageId: 'm' + seq, origin: 'direct_user', text}; listener(live.get(current), message); return message; },
    async pass(ms) { for (let left = ms; left > 0; left -= 5000) { t.mock.timers.tick(5000); for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve)); } },
    jobs: () => store.db.prepare('SELECT session,status,attempts,error,evidence FROM extraction_jobs ORDER BY at,rowid').all(),
    memories: () => store.recall(live.get(current), '', 16000), get store() { return store; }, handle: () => live.get(current),
  };
  const service = {contractVersion: 1, authorize: (c, a) => identity.authorize(c, a), current: () => live.get(current), onEvidence: fn => { listener = fn; return () => {}; },
    forSession: id => { if (!live.has(id)) throw Error('Historical QQ Session is not authorized'); return live.get(id); }};
  const ctx = {get: () => service, provide: (_, s) => { store = s; }, on() {}, logger: {warn() {}}, effect: fn => { cleanup = fn(); },
    agents: {get: id => live.has(id) ? {status: f.status, session: {requestHeader: () => ({config: {provider: 'p', model: 'm'}})}} : undefined},
    llm: {async *stream(request) { const input = JSON.parse(request.messages[0].content[0].text); calls.push({purpose: request.purpose, session: request.sessionId, input}); const value = answer(input); if (value instanceof Error) throw value; yield JSON.stringify(value); }}};
  const {apply} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  apply(ctx, {database: path.join(dir, 'm.sqlite'), consolidation: false, ...config});
  t.after(() => { cleanup(); fs.rmSync(dir, {recursive: true, force: true}); });
  f.open('s1');
  return f;
}
const texts = call => call.input.messages.map(m => m.text);

test('a chat is extracted once, ten minutes after it went quiet', async t => {
  const f = await plugin(t);
  f.say('我喜欢乌龙茶'); await f.pass(4 * MINUTE); f.say('好的好的'); f.say('我女儿五岁了'); await f.pass(9 * MINUTE);
  assert.equal(f.calls.length, 0, 'every message restarts the wait');
  assert.equal(f.jobs().filter(j => j.status === 'pending').length, 2, 'messages are stored at once');
  await f.pass(MINUTE + 5000);
  assert.deepEqual(f.calls.map(texts), [['我喜欢乌龙茶', '我女儿五岁了']]);
  assert(f.jobs().every(j => j.status === 'done' && j.evidence === '{}'));
  await f.pass(30 * MINUTE); assert.equal(f.calls.length, 1);
});

test('twenty messages are enough, without waiting for quiet', async t => {
  const f = await plugin(t);
  for (let i = 1; i <= 21; i++) { f.say(`第${i}件事是去图书馆`); if (i === 19) { await f.pass(MINUTE); assert.equal(f.calls.length, 0); } }
  await f.pass(5000); assert.equal(f.calls.length, 0, 'not while a reply may be starting');
  await f.pass(10000); assert.deepEqual(f.calls.map(c => c.input.messages.length), [20]);
  await f.pass(10 * MINUTE); assert.deepEqual(f.calls.map(c => c.input.messages.length), [20, 1]);
});

test('a new session settles what the old one left', async t => {
  const f = await plugin(t);
  f.say('我喜欢乌龙茶'); await f.pass(MINUTE); f.open('s2'); f.say('我住在上海'); await f.pass(20000);
  assert.deepEqual(f.calls.map(c => [c.session, texts(c)]), [['s2', ['我喜欢乌龙茶']]], 'only the old session is due');
});

test('nothing runs while the character is answering', async t => {
  const f = await plugin(t);
  f.say('我喜欢乌龙茶'); f.status = 'running'; await f.pass(20 * MINUTE); assert.equal(f.calls.length, 0);
  f.status = 'idle'; await f.pass(5000); assert.equal(f.calls.length, 1);
});

test('each memory keeps the message it was quoted from', async t => {
  const f = await plugin(t);
  const first = f.say('我养了两只猫'), second = f.say('它们叫咪咪和花花');
  f.answer = () => ({memories: [
    {kind: 'semantic', statement: '用户养了两只猫。', quote: '养了两只猫', message: 1},
    {kind: 'semantic', statement: '用户的猫叫咪咪和花花。', quote: '咪咪和花花', message: 1}, // wrong number, quote decides
    {kind: 'semantic', statement: '用户养了一只狗。', quote: '一只狗', message: 2},
    {kind: 'semantic', statement: '拼接。', quote: '两只猫它们叫', message: 2},
  ]});
  await f.pass(11 * MINUTE);
  const found = Object.fromEntries(f.memories().map(m => [m.statement, JSON.parse(m.source)]));
  assert.deepEqual(Object.keys(found).sort(), ['用户养了两只猫。', '用户的猫叫咪咪和花花。'].sort());
  assert.equal(found['用户养了两只猫。'].messageId, first.messageId);
  assert.equal(found['用户的猫叫咪咪和花花。'].messageId, second.messageId);
  assert.deepEqual(f.jobs().map(j => JSON.parse(j.error).saved), [1, 1]);
});

test('a failed batch waits, then splits so one bad message cannot take the others down', async t => {
  const f = await plugin(t);
  for (let i = 1; i <= 6; i++) f.say(i === 3 ? '这一条会让模型出错' : `我喜欢第${i}种茶叶`);
  f.answer = input => input.messages.some(m => m.text.includes('出错')) ? Error('provider') : {memories: []};
  await f.pass(10 * MINUTE + 5000); assert.deepEqual(f.calls.map(c => c.input.messages.length), [6]);
  await f.pass(4 * MINUTE); assert.equal(f.calls.length, 1, 'no immediate retry');
  await f.pass(30 * MINUTE);
  assert.deepEqual(f.jobs().map(j => j.status), ['done', 'done', 'failed', 'done', 'done', 'done']);
  assert.equal(f.jobs()[2].attempts, 3);
});

test('a retired message leaves the batch without stopping it', async t => {
  const f = await plugin(t);
  const row = f.store.remember(f.handle(), {kind: 'semantic', statement: '旧地址在杭州西湖边。'}, {...f.say('旧地址在杭州西湖边'), text: undefined, quote: '旧地址在杭州西湖边'});
  f.say('我喜欢乌龙茶'); f.store.forget(f.handle(), row.id, row.revision);
  await f.pass(11 * MINUTE);
  assert.deepEqual(f.calls.map(texts), [['我喜欢乌龙茶']]);
});

test('each batch looks at the present: a reply or a forgotten message in between counts', async t => {
  const f = await plugin(t);
  f.say('我喜欢乌龙茶'); await f.pass(5000); f.open('s2'); f.say('我住在上海'); const message = f.say('旧地址在杭州西湖边');
  const row = f.store.remember(f.handle(), {kind: 'semantic', statement: '旧地址在杭州西湖边。'}, {...message, text: undefined, quote: message.text});
  f.answer = () => { if (f.calls.length === 1) f.status = 'running'; return {memories: []}; };
  f.status = 'running'; await f.pass(10 * MINUTE); f.status = 'idle'; await f.pass(5000);
  assert.deepEqual(f.calls.map(texts), [['我喜欢乌龙茶']], 'the second batch waits for the reply');
  assert.deepEqual(f.jobs().filter(j => j.session === 's2').map(j => [j.status, j.attempts]), [['pending', 0], ['pending', 0]]);
  f.store.forget(f.handle(), row.id, row.revision); f.status = 'idle'; await f.pass(5000);
  assert.deepEqual(texts(f.calls[1]), ['我住在上海']);
});

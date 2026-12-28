import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import {Speaking, spoken} from '../packages/character-media/speaking.mjs';
import {macProvider, macVoices, serverProvider} from '../packages/character-media/voices.mjs';
import {programs} from '../packages/character-media/programs.mjs';
import {readWave, writeWave} from '../packages/character-media/wave.mjs';
import {subprocess} from './fixtures/media.mjs';

const folder = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-'))), agent = {id: 'a'};
const tone = (seconds, rate) => Float32Array.from({length: seconds * rate}, (_, i) => Math.sin(i / 10) / 2);
/** A Host speech service with one provider, and a conversation that takes what `answers` say. */
function setup({sound = async function* () { yield writeWave(tone(1, 24000), 24000).subarray(44); }, id = 'character-voice', answers = [{status: 'sent'}], ...options} = {}) {
  const dir = folder(), sent = [], provider = {info: {id, audio: {sampleRate: 24000}}};
  const speech = {resolve: ({text}) => ({provider, text, voice: 'v'}), synthesize: (spec, signal) => sound(spec, signal)};
  const deliver = async (_agent, message, {key}) => { const file = message.attachments?.[0].resource.path; sent.push({key, text: message.text, wav: file && readWave(fs.readFileSync(file)), size: message.attachments?.[0].size}); return answers[sent.length - 1]; };
  return {dir, sent, speaking: new Speaking({speech: () => speech, deliver, folder: dir, file: path.join(dir, 'mode.json'), ...options})};
}

test('a voice reply is one recording with the words as they are read out, and leaves no file', async () => {
  let said; const {dir, sent, speaking} = setup({sound: async function* ({text}) { said = text; const pcm = writeWave(tone(2, 24000), 24000).subarray(44); yield pcm.subarray(0, 1001); yield pcm.subarray(1001); }});
  assert.match(await speaking.say(agent, '**别紧张**😀，\n你可以的'), /不要再用文字重复/); assert.equal(said, '别紧张， 你可以的');
  assert.equal(sent.length, 1); assert.equal(sent[0].wav.rate, 24000); assert.equal(sent[0].wav.samples.length, 48000); assert.equal(sent[0].size, 44 + 96000); assert.deepEqual(fs.readdirSync(dir), []);
  assert.equal(spoken('# 标题 `x`'), '标题 x');
});
test('without a voice the same words go out as text, once', async () => {
  const failures = {broken: {sound: async function* () { throw Error('engine'); }}, silent: {sound: async function* () { yield Buffer.alloc(10); }}, none: {speech: () => undefined}, foreign: {id: 'deepseek-tts'}, slow: {timeoutMs: 50, sound: async function* (_spec, signal) { await new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))); }}};
  for (const [name, options] of Object.entries(failures)) { const {sent, speaking} = setup(options); assert.match(await speaking.say(agent, ' 你好😀 '), /改用文字发出/, name); assert.deepEqual(sent.map(s => s.text), ['你好😀'], name); }
  const refused = setup({answers: [{status: 'not-sent', reason: 'upload'}, {status: 'sent'}]}); await refused.speaking.say(agent, '你好'); assert.deepEqual(refused.sent.map(s => [s.key.split(':')[0], !!s.wav]), [['voice', true], ['voice-text', false]]); assert.deepEqual(fs.readdirSync(refused.dir), []);
  await assert.rejects(setup({answers: [{status: 'not-sent'}, {status: 'not-sent'}]}).speaking.say(agent, '你好'), /直接用文字回答/);
});
test('a voice that may have arrived is not said again in text', async () => {
  for (const status of ['unknown', 'partial']) { const {sent, speaking} = setup({answers: [{status}]}); assert.match(await speaking.say(agent, '你好'), /没有收到确认/); assert.equal(sent.length, 1); }
});
test('stopping the reply sends nothing more', async () => {
  const stop = new AbortController(), {sent, speaking} = setup({sound: async function* () { stop.abort(Error('stopped')); throw Error('killed'); }});
  await assert.rejects(speaking.say(agent, '你好', {signal: stop.signal}), /stopped/); assert.equal(sent.length, 0);
});
test('voice switched off in the meantime: no sound goes out, the words do', async () => {
  const making = setup({sound: async function* () { making.speaking.setMode('off'); yield writeWave(tone(1, 24000), 24000).subarray(44); }}); await making.speaking.say(agent, '你好'); assert.deepEqual(making.sent.map(s => [s.text, !!s.wav]), [['你好', false]]); assert.deepEqual(fs.readdirSync(making.dir), ['mode.json']);
  // While it waits behind other messages: the gateway gives up what has not been handed over.
  const sent = [], waiting = setup(), {speaking} = waiting; speaking.deliver = async (_agent, message, {signal}) => { sent.push(message.text ?? 'voice'); if (message.text) return {status: 'sent'}; speaking.setMode('off'); return {status: signal.aborted ? 'not-sent' : 'sent', reason: 'cancelled'}; };
  await speaking.say(agent, '你好'); assert.deepEqual(sent, ['voice', '你好']); speaking.setMode('asked'); speaking.deliver = async (_agent, _message, {signal}) => { assert(!signal.aborted); return {status: 'sent'}; }; assert.match(await speaking.say(agent, '再说'), /用语音发出/);
});
test('the Owner decides how often; the choice stays', async () => {
  const {dir, sent, speaking} = setup(); assert.equal(speaking.mode(), 'follow'); assert.match(speaking.context(), /用户发来语音时.*不用记进长期记忆/); assert.match(new Speaking({folder: dir}).context(), /没有可用的声音/);
  speaking.setMode('off'); await assert.rejects(speaking.say(agent, '你好'), /关闭了语音/); assert.equal(sent.length, 0);
  const again = new Speaking({folder: dir, file: path.join(dir, 'mode.json'), mode: 'free'}); assert.equal(again.mode(), 'off'); again.setMode('random'); assert.match(speaking.context(), /偶尔/); fs.writeFileSync(path.join(dir, 'mode.json'), '{"mode":"free"}'); assert.equal(speaking.mode(), 'random', 'the name of an earlier version'); assert.equal(new Speaking({folder: dir, mode: 'free'}).mode(), 'random');
  fs.writeFileSync(path.join(dir, 'mode.json'), '{'); assert.equal(speaking.mode(), 'follow'); assert.throws(() => speaking.setMode('never'), /mode/); assert.throws(() => new Speaking({mode: 'x'}), /mode/);
  await assert.rejects(speaking.say(agent, '长'.repeat(201)), /200 字/); await assert.rejects(speaking.say(agent, '😀'), /没有可以说/);
});
test('the voices of a Mac: Chinese ones, the wanted or usual one first', () => {
  const listing = 'Albert              en_US    # Hello\nEddy (中文（中国大陆）)     zh_CN    # 你好\nMeijia              zh_TW    # 你好\nTingting (中文（中国大陆）) zh_CN    # 你好\nTingting (中文（中国大陆）) zh_CN    # 你好\n';
  assert.deepEqual(macVoices(listing), ['Tingting (中文（中国大陆）)', 'Eddy (中文（中国大陆）)', 'Meijia']); assert.equal(macVoices(listing, 'Meijia')[0], 'Meijia'); assert.equal(macVoices(listing, 'Eddy')[0], 'Eddy (中文（中国大陆）)'); assert.deepEqual(macVoices('Albert en_US # Hello'), []);
});
test('the voice of this Mac makes sound and leaves no file', {skip: process.platform === 'darwin' ? false : 'macOS only'}, async t => {
  const cache = folder(), run = programs(subprocess), provider = await macProvider({run, cache}).catch(() => undefined); if (!provider) return t.skip('no Chinese voice installed');
  const chunks = []; for await (const chunk of provider.synthesize({text: '-v 你好，今天过得怎么样？', voice: provider.info.voices[0]}, AbortSignal.timeout(30000))) chunks.push(chunk);
  const seconds = Buffer.concat(chunks).length / 48000; assert(seconds > 1 && seconds < 15, String(seconds)); assert.deepEqual(fs.readdirSync(cache), []);
});
test('a speech server on this computer: the request, another rate, and what is refused', async () => {
  for (const url of ['https://api.example/v1', 'http://192.168.1.2:8012/v1', 'http://user@localhost/v1', 'http://localhost/v1?key=x', 'file:///x', 'x']) assert.throws(() => serverProvider({url}), /voice.server.url/, url);
  let asked, answer = [200, writeWave(tone(1, 32000), 32000)]; const server = http.createServer((q, r) => { let body = ''; q.on('data', d => { body += d; }); q.on('end', () => { asked = {url: q.url, body: JSON.parse(body)}; r.writeHead(answer[0]); r.end(answer[1]); }); }); await new Promise(done => server.listen(0, '127.0.0.1', done));
  const provider = serverProvider({url: `http://127.0.0.1:${server.address().port}/v1/`, model: 'm', voice: 'mine'}), collect = async () => { const out = []; for await (const chunk of provider.synthesize({text: '你好', voice: 'mine'}, AbortSignal.timeout(5000))) out.push(chunk); return Buffer.concat(out); };
  try {
    assert.equal((await collect()).length, 48000); assert.deepEqual(asked, {url: '/v1/audio/speech', body: {model: 'm', voice: 'mine', input: '你好', response_format: 'wav'}});
    answer = [500, 'x']; await assert.rejects(collect(), /500/); answer = [200, 'not sound']; await assert.rejects(collect(), /WAV/);
  } finally { server.close(); }
});
test('the voice option of the install config', () => {
  const {voiceSettings} = createRequire(import.meta.url)('../scripts/build-settings.cjs'); assert.equal(voiceSettings(undefined), undefined);
  const voice = {replies: 'free', name: 'Meijia', server: {url: 'http://localhost:8012/v1'}}; assert.deepEqual(voiceSettings(voice), voice);
  for (const bad of [true, null, {replies: 'yes'}, {name: 1}, {server: {}}, {server: 'x'}, {other: 1}]) assert.throws(() => voiceSettings(bad), /voice must be/);
});

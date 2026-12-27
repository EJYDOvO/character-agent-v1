import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readWave, resample, speechPieces, writeWave} from '../packages/character-media/wave.mjs';
import {Hearing} from '../packages/character-media/hearing.mjs';

const tone = (rate, seconds, hertz = 440) => Float32Array.from({length: rate * seconds}, (_, i) => 0.5 * Math.sin(2 * Math.PI * hertz * i / rate));
const loudness = samples => Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length);
const crossings = samples => samples.reduce((n, v, i) => n + (i && v >= 0 !== samples[i - 1] >= 0 ? 1 : 0), 0);
// The rule of the Host's recognisers (validateWave in dsh-experimental-speech-to-text).
function assertCanonical(b) {
  assert.deepEqual([b.toString('latin1', 0, 4), b.readUInt32LE(4), b.toString('latin1', 8, 16), b.readUInt32LE(16)], ['RIFF', b.length - 8, 'WAVEfmt ', 16]);
  assert.deepEqual([b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt32LE(24), b.readUInt32LE(28), b.readUInt16LE(32), b.readUInt16LE(34)], [1, 1, 16000, 32000, 2, 16]);
  assert.deepEqual([b.toString('latin1', 36, 40), b.readUInt32LE(40), (b.length - 44) % 2], ['data', b.length - 44, 0]);
}

test('a recording of any usual rate becomes the form the recogniser takes, with the same sound', () => {
  for (const rate of [8000, 16000, 24000, 44100, 48000]) {
    const [piece, ...more] = speechPieces(writeWave(tone(rate, 2), rate));
    assertCanonical(piece.audio); assert.equal(more.length, 0);
    const {samples} = readWave(piece.audio);
    assert(Math.abs(samples.length - 32000) <= 1, rate + ': two seconds stay two seconds');
    assert(Math.abs(loudness(samples) - loudness(tone(16000, 2))) < 0.02, rate + ': as loud as before');
    assert(Math.abs(crossings(samples) - 2 * 440 * 2) <= 4, rate + ': the same pitch');
  }
});
test('stereo, other sample sizes, extra chunks and a length unknown while writing are read', () => {
  const chunk = (tag, body, size = body.length) => { const head = Buffer.alloc(8); head.write(tag, 0, 'latin1'); head.writeUInt32LE(size, 4); return Buffer.concat([head, body, Buffer.alloc(body.length % 2)]); };
  const file = ({kind = 1, channels, bits, body, size, extra = Buffer.alloc(0)}) => {
    const fmt = Buffer.alloc(16); fmt.writeUInt16LE(kind, 0); fmt.writeUInt16LE(channels, 2); fmt.writeUInt32LE(8000, 4); fmt.writeUInt32LE(8000 * channels * bits / 8, 8); fmt.writeUInt16LE(channels * bits / 8, 12); fmt.writeUInt16LE(bits, 14);
    return Buffer.concat([Buffer.from('RIFF\xff\xff\xff\xffWAVE', 'latin1'), extra, chunk('fmt ', fmt), chunk('data', body, size)]);
  };
  const near = (actual, expected) => { assert.equal(actual.length, expected.length); expected.forEach((v, i) => assert(Math.abs(actual[i] - v) < 0.01, `${actual[i]} is not ${v}`)); };
  const stereo = Buffer.alloc(8); [16384, 0, -16384, -16384].forEach((v, i) => stereo.writeInt16LE(v, i * 2));
  near(readWave(file({channels: 2, bits: 16, body: stereo, extra: chunk('LIST', Buffer.from('odd'))})).samples, [0.25, -0.5]);
  near(readWave(file({channels: 1, bits: 8, body: Buffer.from([128, 192])})).samples, [0, 0.5]);
  const float = Buffer.alloc(8); float.writeFloatLE(0.5, 0); float.writeFloatLE(-0.25, 4);
  near(readWave(file({kind: 3, channels: 1, bits: 32, body: float, size: 0xFFFFFFFF})).samples, [0.5, -0.25]);
  assert.throws(() => readWave(Buffer.from('\x02#!SILK_V3 and more', 'latin1')), /Not a WAV/);
  assert.throws(() => readWave(file({kind: 85, channels: 1, bits: 16, body: stereo})), /Unsupported WAV/);
  assert.equal(resample({rate: 16000, samples: new Float32Array(3)}).length, 3);
});

function speech({location = 'host-local', phase = 'ready', answer = () => '你好'} = {}) {
  const heard = [], cloud = {id: 'cloud-asr', location: 'cloud', preparation: {phase: 'ready'}};
  return {heard, snapshot: () => ({providers: [cloud, ...(location ? [{id: 'here', location, preparation: {phase}}] : [])], selection: {providerId: 'cloud-asr'}}),
    resolve: request => ({...request, provider: request.providerId}),
    async transcribe(spec, signal) { heard.push(spec); return {text: await answer(spec, signal), audioSeconds: 1, inferenceSeconds: 0.1}; }};
}
test('a voice is recognised on this computer only, also when a cloud provider is there and selected', async () => {
  const service = speech(), hearing = new Hearing({speech: () => service});
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'voice-')), 'voice.wav'); fs.writeFileSync(file, writeWave(tone(24000, 1), 24000));
  assert.equal(await hearing.transcribe(file), '你好');
  assert.deepEqual(service.heard.map(s => [s.provider, s.language]), [['here', 'auto']]); assertCanonical(service.heard[0].audio);
  const cloudOnly = speech({location: null}), none = new Hearing({speech: () => cloudOnly});
  assert.equal(none.state(), 'absent'); await assert.rejects(none.transcribe(file), /No local speech/); assert.equal(cloudOnly.heard.length, 0);
});
test('without the service or the model there is nothing to ask', async () => {
  assert.equal(new Hearing({speech: () => undefined}).state(), 'absent');
  for (const [phase, state] of [['unprepared', 'unprepared'], ['downloading', 'unprepared'], ['failed', 'unprepared'], ['cancelled', 'unprepared'], ['standby', 'ready'], ['waking', 'ready'], ['checking', 'ready']])
    assert.equal(new Hearing({speech: () => speech({phase})}).state(), state, phase);
  const service = speech({phase: 'unprepared'});
  await assert.rejects(new Hearing({speech: () => service}).transcribe(writeWave(tone(16000, 1))), /No local speech/); assert.equal(service.heard.length, 0);
});
test('a recording is cut where it is quiet, and nothing is lost', () => {
  const samples = Float32Array.from({length: 16000 * 25}, (_, i) => (i >= 16000 * 8 && i < 16000 * 8.5 ? 0 : Math.sin(i / 5) / 2)), pieces = speechPieces(writeWave(samples), 10);
  assert(pieces[1].start > 8 && pieces[1].start <= 8.5, 'in the pause: ' + pieces[1].start); assert(pieces.every(p => p.audio.length <= 44 + 320000)); assert.equal(pieces.reduce((sum, p) => sum + (p.audio.length - 44) / 2, 0), samples.length);
});
test('a long recording is heard in pieces that keep their time; silence says nothing', async () => {
  let n = 0; const service = speech({answer: () => ['第一段', '  ', '第三段'][n++]});
  const pieces = await new Hearing({speech: () => service}).pieces(writeWave(new Float32Array(16000 * 250)));
  assert.deepEqual(pieces, [{start: 0, text: '第一段'}, {start: 240, text: '第三段'}]);
  assert.deepEqual(service.heard.map(s => (s.audio.length - 44) / 32000), [120, 120, 10]);
});
test('a recogniser that does not answer is given up, and so is a call that was stopped', async () => {
  const never = (_spec, signal) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
  const hearing = new Hearing({speech: () => speech({answer: never}), timeoutMs: 20}), audio = writeWave(tone(16000, 1));
  await assert.rejects(hearing.transcribe(audio), {name: 'TimeoutError'});
  const stop = new AbortController(), call = hearing.transcribe(audio, {signal: stop.signal, timeoutMs: 5000}); setTimeout(() => stop.abort(Error('stopped')), 5);
  await assert.rejects(call, /stopped/);
});

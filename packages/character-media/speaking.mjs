// Voice replies: whether they are allowed, the sound, and the same words as text
// when there is no sound. The model decides what to say, never where it goes.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {PROVIDER} from './voices.mjs';
import {MODES} from './wishes.mjs';
import {writeWave} from './wave.mjs';

// Kept from earlier versions: what the character then decided itself.
const EARLIER = {free: 'random'};
const MAX_CHARACTERS = 200, RATE = 24000;
const SPOKEN = '时，程序会把你的短回复直接念成语音发出：写成口语就行，不要再调用 voice_reply，也不要写“这是语音”。';
const CONTEXT = {off: '用户关闭了语音回复，用文字回答。', asked: '用户要求时才用语音。', follow: '用户发来语音' + SPOKEN, random: '用户发来语音，或者偶尔聊天' + SPOKEN, always: '能念出来' + SPOKEN};
// Told to change it itself, the character only promised or noted it down as a memory.
const WISHES = '用户说起以后发不发语音，程序会自己照做：答应就行，不用记进长期记忆。';

/** Text as it is read out: no marks of formatting, no pictures. */
export const spoken = text => text.replace(/[*_`#~]|\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/\s+/g, ' ').trim();

const voiceMessage = file => ({attachments: [{kind: 'voice', name: 'voice.wav', size: fs.statSync(file).size, resource: {type: 'local', path: file}}]});

export class Speaking {
  /**
   * @param {{speech: () => any, deliver: (agent: any, message: any, options: any) => Promise<{status: string}>, folder: string, file?: string, mode?: string, timeoutMs?: number, log?: (text: string) => void}} options
   *   speech: the Host's `textToSpeech`, or nothing; deliver: into the Owner's current conversation; folder: for the sound until it is sent; file: the Owner's choice; mode: until there is one
   */
  constructor({speech, deliver, folder, file, mode = 'follow', timeoutMs = 45000, log = () => {}}) {
    mode = EARLIER[mode] ?? mode;
    if (!MODES.includes(mode)) throw Error('Invalid voice reply mode');
    Object.assign(this, {speech, deliver, folder, file, fallback: mode, timeoutMs, log, allowed: new AbortController()});
  }

  /** Whether there is a voice at all. */
  ready() { try { return this.speech()?.resolve({text: '好'}).provider.info.id === PROVIDER; } catch { return false; } }
  mode() {
    try { const {mode: saved} = JSON.parse(fs.readFileSync(this.file, 'utf8')), mode = EARLIER[saved] ?? saved; if (MODES.includes(mode)) return mode; } catch (error) { if (this.file && error.code !== 'ENOENT') this.log('The voice reply setting is unreadable'); }
    return this.fallback;
  }
  setMode(mode) {
    if (!MODES.includes(mode)) throw Error('mode 只能是 ' + MODES.join('、'));
    const draft = this.file + '.' + randomUUID(); fs.writeFileSync(draft, JSON.stringify({mode}), {mode: 0o600}); fs.renameSync(draft, this.file);
    // Also for a voice that is being made or waits to be sent.
    if (mode === 'off') { this.allowed.abort(Error('voice replies were switched off')); this.allowed = new AbortController(); }
    return mode;
  }
  /** What the character has to know beyond the tool's description. */
  context() { return (this.ready() ? CONTEXT[this.mode()] : '现在没有可用的声音，用文字回答。') + WISHES; }

  async #sound(text, signal) {
    const speech = this.speech(); if (!speech) throw Error('no speech service');
    const spec = speech.resolve({text}); if (spec.provider.info.id !== PROVIDER) throw Error('not the local voice');
    const chunks = []; for await (const chunk of speech.synthesize(spec, signal)) chunks.push(chunk);
    const samples = Buffer.concat(chunks); if (samples.length < RATE / 5) throw Error('no sound');
    const file = path.join(fs.realpathSync(this.folder), randomUUID() + '.wav');
    // The header of an empty recording, with the length of this one.
    const header = writeWave(new Float32Array(0), spec.provider.info.audio.sampleRate); header.writeUInt32LE(36 + samples.length, 4); header.writeUInt32LE(samples.length, 40);
    fs.writeFileSync(file, Buffer.concat([header, samples]), {mode: 0o600}); return file;
  }

  /** A reply as a voice message, for whoever sends it. Nothing when there is no sound: it goes out as text then. `done` removes the file. */
  async record(words, {signal, timeoutMs = 20000} = {}) {
    try {
      const file = await this.#sound(words, AbortSignal.any([AbortSignal.timeout(timeoutMs), this.allowed.signal, ...(signal ? [signal] : [])]));
      return {message: voiceMessage(file), done: () => fs.rmSync(file, {force: true})};
    } catch (error) { if (!signal?.aborted) this.log('Voice reply failed, sent as text: ' + error.message); return undefined; }
  }

  /** @returns {Promise<string>} what became of it, for the character */
  async say(agent, text, {signal} = {}) {
    if (this.mode() === 'off') throw Error('用户关闭了语音回复，直接用文字回答');
    const words = spoken(String(text ?? '')); if (!words) throw Error('没有可以说的内容');
    if (words.length > MAX_CHARACTERS) throw Error(`一条语音最多 ${MAX_CHARACTERS} 字，这段有 ${words.length} 字。缩短，或改用文字`);
    const key = createHash('sha256').update(words).digest('hex').slice(0, 16), wanted = AbortSignal.any([this.allowed.signal, ...(signal ? [signal] : [])]); let file, why;
    try {
      file = await this.#sound(words, AbortSignal.any([AbortSignal.timeout(this.timeoutMs), wanted])); wanted.throwIfAborted();
      const sent = await this.deliver(agent, voiceMessage(file), {key: 'voice:' + key, signal: wanted});
      if (sent.status === 'sent') return '已经用语音发出这段话，不要再用文字重复。没有别的要说就结束。';
      // It may have arrived: the same words again would be said twice.
      if (sent.status !== 'not-sent') return '语音已经交给 QQ，但没有收到确认。不要重发，也不要用文字重复。';
      why = sent.reason ?? 'not-sent';
    } catch (error) { signal?.throwIfAborted(); why = error.message; } finally { if (file) fs.rmSync(file, {force: true}); }
    signal?.throwIfAborted(); this.log('Voice reply failed, sent as text: ' + why);
    const sent = await this.deliver(agent, {text: String(text).trim()}, {key: 'voice-text:' + key, signal});
    if (sent.status === 'not-sent') throw Error('语音没有成功，文字也没有发出去。直接用文字回答');
    return '语音没有成功，这段话已经改用文字发出，不要再重复。没有别的要说就结束。';
  }
}

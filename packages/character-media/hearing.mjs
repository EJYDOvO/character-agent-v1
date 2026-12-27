// Speech to text on this computer, through the Host's own speech service. Only a
// recogniser that runs here is ever used: a recording is not sent to a cloud one,
// also when the Host has such a provider and somebody selects it for dictation.
import fs from 'node:fs/promises';
import {speechPieces} from './wave.mjs';

// 'checking' ends in one of the others; a call made then waits for it in the provider's queue.
const USABLE = new Set(['ready', 'standby', 'waking', 'checking']);

export class Hearing {
  /** @param {{speech: () => any}} options speech: the Host's `speechToText`, or nothing */
  constructor({speech, timeoutMs = 30000}) { Object.assign(this, {speech, timeoutMs}); }

  /** @returns {'ready' | 'unprepared' | 'absent'} unprepared: the Owner has not fetched the model yet */
  state() {
    const local = this.#local();
    return !local ? 'absent' : USABLE.has(local.preparation.phase) ? 'ready' : 'unprepared';
  }
  ready() { return this.state() === 'ready'; }

  #local() { return this.speech()?.snapshot().providers.find(p => p.location === 'host-local'); }

  /**
   * @param {string | Uint8Array} recording a WAV file or its bytes, at any rate
   * @returns {Promise<{start: number, text: string}[]>} what is said, by piece of at most `seconds`; `start` in seconds
   */
  async pieces(recording, {signal, timeoutMs = this.timeoutMs, seconds} = {}) {
    const speech = this.speech(), local = this.#local();
    if (!local || !this.ready()) throw Error('No local speech recognition');
    const bytes = typeof recording === 'string' ? await fs.readFile(recording, {signal}) : recording, out = [];
    for (const {start, audio} of speechPieces(bytes, seconds)) {
      const limit = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
      const {text} = await speech.transcribe(speech.resolve({audio, providerId: local.id, language: 'auto'}), limit);
      if (text.trim()) out.push({start, text: text.trim()});
    }
    return out;
  }

  /** The words of a short recording, '' when nobody speaks. */
  async transcribe(recording, options) { return (await this.pieces(recording, options)).map(p => p.text).join(' '); }
}

// Which replies go out as a voice. The program decides, not the character:
// left to it, a voice came only when it thought of the tool.
import {wishIn, wishPrompt, wishQuestion} from './wishes.mjs';

const LONGEST = 200, LONGEST_UNASKED = 60, SOMETIMES = 0.25;
// What is looked at or copied: code, links, lists, headings, quotes, tables.
const WRITTEN = /`|https?:\/\/|\]\(|^[ \t]*(?:[-+•][ \t]|\*[ \t]|\d+[.)、](?!\d)|#{1,6}[ \t]|>|\|)/m;

/** A reply as it is said: without what the character does, which stands apart between asterisks, and without marks. */
export const aloud = text => text.replace(/(?<=^|\s)\*(?![*\s])[^*\n]+\*(?=\s|$)/gm, '').replace(/[*_~#]|\p{Extended_Pictographic}|\uFE0F|\u200D/gu, '').replace(/\s+/g, ' ').trim();
/** Whether a reply can be said, in at most `limit` characters. */
export const sayable = (text, limit = LONGEST) => { const words = aloud(text); return /[\p{L}\p{N}]/u.test(words) && words.length <= limit && !WRITTEN.test(text); };

export class VoiceReplies {
  #talks = new WeakMap();
  #making = new Set();
  constructor({speaking, isCurrent, random = Math.random, waitMs = 3000, log = () => {}}) {
    Object.assign(this, {speaking, isCurrent, random, waitMs, log});
  }

  /** Classify each message once. An old Agent cannot delay a replacement or supply its context. */
  heard({agent, text, voice, ask}) {
    const current = () => this.isCurrent(agent);
    if (!current()) return undefined;
    const {speaking} = this;
    if (!this.#talks.has(agent)) this.#talks.set(agent, {wish: Promise.resolve()});
    const talk = this.#talks.get(agent);
    if (text.trim()) {
      const question = {text, previous: talk.previous};
      talk.previous = text.slice(0, 200);
      talk.wish = talk.wish.then(() => this.#follow(question, ask, current));
    }
    if (!speaking.ready()) return undefined;
    // Keep one draw for this message even as chunks arrive or the preference changes.
    let lucky;
    const limit = () => {
      const mode = speaking.mode();
      if (mode === 'always' || voice && ['follow', 'random'].includes(mode)) return LONGEST;
      return mode === 'random' && (lucky ??= this.random() < SOMETIMES) ? LONGEST_UNASKED : 0;
    };
    const initial = limit();
    if (!initial) return undefined; // never hold back a text-only reply
    const {wish} = talk;
    // fits() runs on every streamed chunk. Cache its bound and check the file again only at handoff.
    let bound = initial;
    wish.then(() => { if (current()) bound = limit(); }, () => { bound = 0; });
    const fits = reply => sayable(reply, bound);
    return {fits, current, record: async (reply, signal) => {
      if (!current() || !await within(wish, signal, this.waitMs)) return undefined;
      const allowed = () => current() && sayable(reply, limit());
      if (signal?.aborted || !allowed()) return undefined;
      const control = new AbortController(), job = {control, allowed};
      const stop = signal ? AbortSignal.any([control.signal, signal]) : control.signal;
      this.#making.add(job);
      let made, kept = false;
      try {
        made = await speaking.record(aloud(reply), {signal: stop});
        if (!made || stop.aborted || !allowed()) return undefined;
        kept = true;
        return {message: made.message, signal: control.signal, done: () => { this.#making.delete(job); made.done(); }};
      } finally {
        if (!kept) { this.#making.delete(job); made?.done(); }
      }
    }};
  }

  async #follow(question, ask, current) {
    for (let left = 2; left-- && current();) {
      try {
        const mode = wishIn(await ask(wishPrompt(this.speaking.mode()), wishQuestion(question)));
        if (mode && current() && mode !== this.speaking.mode()) {
          this.speaking.setMode(mode);
          for (const {control, allowed} of this.#making) if (!allowed()) control.abort();
          this.log('Voice replies: ' + mode);
        }
        return;
      } catch (error) { if (!left && current()) this.log('A wish about voice replies could not be read: ' + error.message); }
    }
  }
}

// Cancelling the reply does not discard an Owner preference. A slow decision falls back to text.
function within(wish, signal, ms) {
  if (signal?.aborted) return false;
  return new Promise(resolve => {
    const cancel = () => finish(false), timer = setTimeout(cancel, ms);
    function finish(ok) {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(ok);
    }
    signal?.addEventListener('abort', cancel, {once: true});
    wish.then(() => finish(true), cancel);
  });
}

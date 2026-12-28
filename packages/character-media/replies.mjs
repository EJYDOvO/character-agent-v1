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
  #wish = Promise.resolve(); #previous;
  /** @param {{speaking: import('./speaking.mjs').Speaking, isCurrent: (agent: any) => boolean, random?: () => number, log?: (text: string) => void}} options isCurrent: whether this is the Owner's conversation with the character */
  constructor({speaking, isCurrent, random = Math.random, log = () => {}}) { Object.assign(this, {speaking, isCurrent, random, log}); }

  /**
   * A message of the user. Reads a wish about voice in it, beside the answer, and says how the answer may go out.
   * @param {{agent: any, text: string, voice: boolean, ask: (system: string, question: string) => Promise<string>}} message text: his own words; voice: whether he spoke them
   * @returns {{fits: (reply: string) => boolean, record: (reply: string, signal?: AbortSignal) => Promise<{message: any, done: () => void} | undefined>} | undefined} nothing: as text
   */
  heard({agent, text, voice, ask}) {
    if (!this.isCurrent(agent)) return undefined;
    const {speaking} = this;
    if (text.trim()) { const question = {text, previous: this.#previous}; this.#previous = text; this.#wish = this.#wish.then(() => this.#follow(question, ask)); }
    if (!speaking.ready()) return undefined;
    const mode = speaking.mode(), limit = mode === 'always' || voice && ['follow', 'random'].includes(mode) ? LONGEST : mode === 'random' && this.random() < SOMETIMES ? LONGEST_UNASKED : 0;
    return limit ? {
      fits: reply => sayable(reply, limit),
      // The same message may have asked for text.
      record: async (reply, signal) => { await this.#wish; return ['follow', 'random', 'always'].includes(speaking.mode()) ? speaking.record(aloud(reply), {signal}) : undefined; },
    } : undefined;
  }

  async #follow(question, ask) {
    for (let left = 2; left--;) {
      try {
        const now = this.speaking.mode(), mode = wishIn(await ask(wishPrompt(now), wishQuestion(question)));
        if (mode && mode !== now) { this.speaking.setMode(mode); this.log('Voice replies: ' + mode); }
        return;
      } catch (error) { if (!left) this.log('A wish about voice replies could not be read: ' + error.message); }
    }
  }
}

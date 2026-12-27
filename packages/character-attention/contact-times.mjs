// When the Owner last wrote and was last contacted, by character: the limits
// protect one person, whichever character is on. Times only, no topics and no
// words. Every part is a copy of what its character has in its own record, so
// an unreadable file is made anew. One character runs at a time: one writer.
import fs from 'node:fs';
import path from 'node:path';

const KEPT = 40; // more than any daily limit

export class ContactTimes {
  constructor({file, characterId}) {
    Object.assign(this, {file, characterId, characters: {}});
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version === 1) this.characters = Object.fromEntries(Object.entries(saved.characters).filter(([, c]) => valid(c)));
    } catch { /* absent or unreadable: starts with this character's own times */ }
  }

  /** What the other characters know: {lastInputAt, contacts, refusedAt}, in milliseconds. */
  others() {
    const list = Object.entries(this.characters).filter(([id]) => id !== this.characterId).map(([, c]) => c);
    return {lastInputAt: Math.max(0, ...list.map(c => c.lastInputAt)), contacts: list.flatMap(c => c.contacts), refusedAt: Math.max(0, ...list.map(c => c.refusedAt))};
  }

  save({lastInputAt, contacts, refusedAt}) {
    const own = {lastInputAt: lastInputAt ?? 0, contacts: [...contacts].sort((a, b) => a - b).slice(-KEPT), refusedAt};
    if (JSON.stringify(own) === JSON.stringify(this.characters[this.characterId])) return;
    const next = {...this.characters, [this.characterId]: own}, temporary = this.file + '.tmp';
    fs.mkdirSync(path.dirname(this.file), {recursive: true});
    fs.writeFileSync(temporary, JSON.stringify({version: 1, characters: next}), {mode: 0o600});
    fs.renameSync(temporary, this.file);
    this.characters = next;
  }
}

const valid = c => c !== null && typeof c === 'object' && [c.lastInputAt, c.refusedAt].every(Number.isFinite) && Array.isArray(c.contacts) && c.contacts.every(Number.isFinite);

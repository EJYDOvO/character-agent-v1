// The stored intents of one character: one JSON file, this class its only writer.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {sameTopic} from './policy.mjs';

const FRESH = {attempts: 0, asked: 0, lastReason: null, checkedAt: null, nextCheckAt: null, eventId: null, text: null, sentAt: null};
const HOUR = 3600000, DAY = 24 * HOUR;
const MAX_PENDING = 50, KEEP_ENDED = 100, MAX_REFUSED = 200, MAX_TOPIC = 100, MAX_NOTE = 200, MAX_AHEAD = 90 * DAY, MAX_VALID = 7 * DAY;

export function moment(text, name) {
  // Without an offset the same text means different moments on different machines.
  if (typeof text !== 'string' || !/T.*(?:Z|[+-]\d\d:\d\d)$/i.test(text) || !Number.isFinite(Date.parse(text))) throw Error(name + ' must be a date and time with an explicit offset, for example 2030-01-02T15:00:00+08:00');
  return Date.parse(text);
}

export const clean = text => text.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim();
function topicOf(value) {
  const text = typeof value === 'string' ? clean(value) : '';
  if (!text || text.length > MAX_TOPIC) throw Error(`topic must be 1 to ${MAX_TOPIC} characters`);
  return text;
}
// Not over yet: waiting for its time, or a message on its way.
const open = i => i.status === 'pending' || i.status === 'sending';

export class Intents {
  constructor({file, characterId, now = Date.now}) {
    Object.assign(this, {file, characterId, now, broken: false});
    this.state = {version: 1, lastInputAt: null, refusedTopics: [], settings: {mode: 'natural'}, nextTopicAt: null, activities: [], intents: []};
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.intents) || !Array.isArray(saved.refusedTopics) || !saved.intents.every(valid)) throw Error('Unknown format');
      this.state = {...this.state, ...saved};
    } catch (error) { this.broken = error.code !== 'ENOENT'; }
  }

  list() { return this.state.intents.filter(i => i.characterId === this.characterId); }
  get(id) { return this.list().find(i => i.id === id); }

  /** own: thought of by the character itself, with what it looked up. */
  add({topic, note, dueAt, expiresAt, evidenceId = null, own = false, query = null, found = []}) {
    const intent = {id: randomUUID(), characterId: this.characterId, evidenceId, own, query, found, createdAt: new Date(this.now()).toISOString(), ...this.#checked({topic, note, dueAt, expiresAt}), status: 'pending', ...FRESH, revision: 1};
    if (this.list().filter(i => i.status === 'pending').length >= MAX_PENDING) throw Error(`At most ${MAX_PENDING} intents can wait at a time`);
    this.save({intents: [...this.state.intents, intent]});
    return intent;
  }

  change(id, revision, {topic, note, dueAt, expiresAt}) {
    const old = this.#open(id, revision);
    // A new time without its own end keeps the default length.
    const next = this.#checked({topic: topic ?? old.topic, note: note ?? old.note, dueAt: dueAt ?? old.dueAt, expiresAt: expiresAt ?? (dueAt === undefined ? old.expiresAt : undefined)}, {moved: dueAt !== undefined});
    return this.put({...old, ...next, ...FRESH, revision: old.revision + 1});
  }

  cancel(id, revision) { const intent = this.#open(id, revision); return this.put({...intent, status: 'cancelled', revision: intent.revision + 1}); }

  /** The Owner does not want to be asked about this: whatever waits with this topic ends, what was sent stays on record. */
  refuse(text) {
    const topic = topicOf(text), hit = i => i.characterId === this.characterId && i.status === 'pending' && sameTopic(i.topic, topic);
    this.save({
      intents: this.state.intents.map(i => (hit(i) ? {...i, status: 'cancelled', revision: i.revision + 1} : i)),
      refusedTopics: [...new Set([...this.state.refusedTopics, topic])].slice(-MAX_REFUSED),
    });
  }

  /** Stores the outcome of a check, or a changed intent. */
  put(intent) { this.save({intents: this.state.intents.map(i => (i.id === intent.id ? intent : i))}); return intent; }

  save(change) {
    if (this.broken) throw Error('The record of attention intents is unreadable; nothing was saved');
    const next = {...this.state, ...change}, ended = next.intents.filter(i => !open(i)), old = new Set(ended.slice(0, -KEEP_ENDED));
    next.intents = next.intents.filter(i => !old.has(i));
    const temporary = this.file + '.tmp', handle = fs.openSync(temporary, 'w', 0o600);
    try { fs.writeFileSync(handle, JSON.stringify(next, null, 1)); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    fs.renameSync(temporary, this.file);
    this.state = next;
  }

  /** The intent as it was shown; ended ones too. */
  current(id, revision) {
    const intent = this.get(id);
    if (!intent) throw Error('No such intent');
    if (intent.revision !== revision) throw Error('Revision conflict: read the intents again');
    return intent;
  }
  #open(id, revision) {
    if (this.get(id) && this.get(id).status !== 'pending') throw Error('This intent has ended');
    return this.current(id, revision);
  }

  #checked({topic, note = '', dueAt, expiresAt}, {moved = true} = {}) {
    const text = topicOf(topic), now = this.now();
    if (typeof note !== 'string' || clean(note).length > MAX_NOTE) throw Error(`note must be at most ${MAX_NOTE} characters`);
    if (this.state.refusedTopics.some(refused => sameTopic(refused, text))) throw Error('Owner 说过不想被主动问起这个话题，没有记录。他自己提起时照常回答');
    const due = moment(dueAt, 'due_at'), end = expiresAt === undefined ? due + DAY : moment(expiresAt, 'expires_at');
    if (moved && (due <= now || due > now + MAX_AHEAD)) throw Error('due_at must lie in the next 90 days');
    if (end <= due || end > due + MAX_VALID) throw Error('expires_at must be at most 7 days after due_at');
    return {topic: text, note: clean(note), dueAt: new Date(due).toISOString(), expiresAt: new Date(end).toISOString()};
  }
}

function valid(i) {
  return i !== null && typeof i === 'object' && ['id', 'characterId', 'topic', 'status', 'dueAt', 'expiresAt'].every(key => typeof i[key] === 'string') && [i.dueAt, i.expiresAt].every(t => Number.isFinite(Date.parse(t))) && Number.isInteger(i.revision);
}

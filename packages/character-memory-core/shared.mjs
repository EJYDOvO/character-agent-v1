// Facts the Owner lets every character know, in one file beside the characters.
// Each character's own database stays private: an entry is a copy of one memory,
// and it is withdrawn when that memory is forgotten, corrected or expires.
import {DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';

export const SHARED_LIMIT = 50, SHARED_LENGTH = 300, CATEGORIES = {basic: '基本情况', preference: '长期偏好', work: '工作资料'};
const COLUMNS = 'id,text,category,sourceCharacterId,sourceMemoryId,sourceRevision,sharedAt,revokedAt,expiresAt';
const now = () => new Date().toISOString();
// The Owner allowed certain words until a certain moment. Nothing that happens to the source memory may widen that.
const same = (a, b) => { const [x, y] = [a, b].map(text => text.normalize('NFKC').trim().replace(/[。.！!]+$/u, '')); return x === y; };
/** Until when a fact may be shared: 'forever', or a moment to come with its time zone. As stored: null or UTC. */
export function sharedUntil(value) {
  if (value === undefined || value === null || value === 'forever') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) || !(Date.parse(value) > Date.now())) throw Error('until must be "forever" or a future time such as 2030-01-31T18:00:00+08:00');
  return new Date(value).toISOString();
}
export const earlier = (a, b) => (a && b ? (a < b ? a : b) : a ?? b ?? null);

export class SharedFacts {
  #db;
  constructor(file) {
    mkdirSync(dirname(file), {recursive: true});
    this.#db = new DatabaseSync(file);
    this.#db.exec(`PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS shared_facts(id TEXT PRIMARY KEY, principal TEXT NOT NULL, project TEXT NOT NULL, text TEXT NOT NULL, category TEXT NOT NULL,
        sourceCharacterId TEXT NOT NULL, sourceMemoryId TEXT NOT NULL, sourceRevision INTEGER NOT NULL, sharedAt TEXT NOT NULL, revokedAt TEXT, expiresAt TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS shared_source ON shared_facts(principal, project, sourceCharacterId, sourceMemoryId) WHERE revokedAt IS NULL;`);
  }
  /** Entries in force, newest first. `scope` is [principal, character, project]; every character sees the same list. */
  list([principal, , project]) {
    return this.#db.prepare(`SELECT ${COLUMNS} FROM shared_facts WHERE principal=? AND project=? AND revokedAt IS NULL AND (expiresAt IS NULL OR expiresAt>?) ORDER BY sharedAt DESC, id`).all(principal, project, now());
  }
  /** The entry of this memory with these very words, whatever its end. */
  entry(scope, memory) { const fact = this.#mine(scope, memory.id); return fact?.text === memory.statement ? fact : undefined; }
  /** An earlier end for an entry. It takes away only, so it needs no permission. */
  shorten(scope, id, until) {
    const fact = this.list(scope).find(f => f.id === id);
    if (!fact || !until || earlier(fact.expiresAt, until) !== until) throw Error('Only an earlier end can be set');
    this.#db.prepare('UPDATE shared_facts SET expiresAt=? WHERE id=?').run(until, id);
    return {...fact, expiresAt: until};
  }
  /** Only with a fresh permission of the Owner for this very memory; `until`: the end it was given with. It never outlasts its source. */
  add(scope, memory, category, until = null) {
    const [principal, character, project] = scope, known = this.entry(scope, memory), end = earlier(until, memory.expires_at);
    if (known?.expiresAt === end) return known;
    if (known && end && earlier(known.expiresAt, end) === end) return this.shorten(scope, known.id, end);
    if (memory.statement.length > SHARED_LENGTH) throw Error(`A shared fact holds at most ${SHARED_LENGTH} characters`);
    this.#sweep(scope);
    const old = this.#mine(scope, memory.id);
    if (old) this.revoke(scope, old.id);
    if (this.list(scope).length >= SHARED_LIMIT) throw Error(`At most ${SHARED_LIMIT} facts can be shared; withdraw one first`);
    const id = 'shared:' + randomUUID();
    this.#db.prepare(`INSERT INTO shared_facts(principal,project,${COLUMNS}) VALUES(?,?,?,?,?,?,?,?,?,NULL,?)`).run(principal, project, id, memory.statement, category, character, memory.id, memory.revision, now(), end);
    return this.list(scope).find(f => f.id === id);
  }
  /** Withdraw one entry and erase its text; the row stays as a record of what happened. */
  revoke([principal, , project], id) {
    const at = now();
    if (this.#db.prepare("UPDATE shared_facts SET revokedAt=?,text='' WHERE id=? AND principal=? AND project=? AND revokedAt IS NULL").run(at, id, principal, project).changes !== 1) throw Error('Shared fact unavailable');
    return {id, revoked: true, revokedAt: at};
  }
  /** `source(id)` gives the memory as this character now holds it, null once it is no longer valid, undefined when unknown here. */
  settle(scope, source) {
    const [principal, character, project] = scope;
    this.#sweep(scope);
    for (const fact of this.#db.prepare(`SELECT ${COLUMNS} FROM shared_facts WHERE principal=? AND project=? AND sourceCharacterId=? AND revokedAt IS NULL`).all(principal, project, character)) {
      const memory = source(fact.sourceMemoryId);
      if (memory === undefined) continue;
      if (!memory || !same(memory.statement, fact.text)) this.revoke(scope, fact.id);
      else if (earlier(memory.expires_at, fact.expiresAt) !== fact.expiresAt) this.#db.prepare('UPDATE shared_facts SET expiresAt=? WHERE id=?').run(memory.expires_at, fact.id);
    }
  }
  /** The memory was merged into another one. The entry follows only if that one says the same, with the words and the end the Owner allowed. */
  follow(scope, from, memory) {
    this.#sweep(scope);
    const old = this.#mine(scope, from);
    if (!old || this.#mine(scope, memory.id) || !same(old.text, memory.statement)) return; // settled as withdrawn: its source is gone
    this.#db.prepare('UPDATE shared_facts SET sourceMemoryId=?,sourceRevision=?,expiresAt=? WHERE id=?').run(memory.id, memory.revision, earlier(memory.expires_at, old.expiresAt), old.id);
  }
  #mine(scope, memoryId) { return this.list(scope).find(f => f.sourceCharacterId === scope[1] && f.sourceMemoryId === memoryId); }
  /** What has ended is withdrawn like anything else: its text is erased. */
  #sweep([principal, , project]) { const at = now(); this.#db.prepare("UPDATE shared_facts SET revokedAt=?,text='' WHERE principal=? AND project=? AND revokedAt IS NULL AND expiresAt<=?").run(at, principal, project, at); }
  close() { this.#db.close(); }
}

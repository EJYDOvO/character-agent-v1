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
  add(scope, memory, category) {
    const [principal, character, project] = scope, list = this.list(scope), known = list.find(f => f.sourceCharacterId === character && f.sourceMemoryId === memory.id);
    if (known) return known;
    if (memory.statement.length > SHARED_LENGTH) throw Error(`A shared fact holds at most ${SHARED_LENGTH} characters`);
    if (list.length >= SHARED_LIMIT) throw Error(`At most ${SHARED_LIMIT} facts can be shared; withdraw one first`);
    const id = 'shared:' + randomUUID();
    this.#db.prepare(`INSERT INTO shared_facts(principal,project,${COLUMNS}) VALUES(?,?,?,?,?,?,?,?,?,NULL,?)`).run(principal, project, id, memory.statement, category, character, memory.id, memory.revision, now(), memory.expires_at ?? null);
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
    for (const fact of this.#db.prepare(`SELECT ${COLUMNS} FROM shared_facts WHERE principal=? AND project=? AND sourceCharacterId=? AND revokedAt IS NULL`).all(principal, project, character)) {
      const memory = source(fact.sourceMemoryId);
      if (memory === undefined) continue;
      if (!memory || memory.statement !== fact.text) this.revoke(scope, fact.id);
      else if ((memory.expires_at ?? null) !== fact.expiresAt) this.#db.prepare('UPDATE shared_facts SET expiresAt=? WHERE id=?').run(memory.expires_at ?? null, fact.id);
    }
  }
  /** The memory was merged into a near-identical one; the entry follows it. */
  follow(scope, from, memory) {
    const [, character] = scope, mine = this.list(scope).filter(f => f.sourceCharacterId === character), old = mine.find(f => f.sourceMemoryId === from);
    if (!old || mine.some(f => f.sourceMemoryId === memory.id)) return;
    this.#db.prepare('UPDATE shared_facts SET sourceMemoryId=?,sourceRevision=?,text=?,expiresAt=? WHERE id=?').run(memory.id, memory.revision, memory.statement, memory.expires_at ?? null, old.id);
  }
  close() { this.#db.close(); }
}

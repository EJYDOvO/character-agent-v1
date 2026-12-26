// The folders this character may write outside its own working folder. One JSON
// file per character; this class is its only writer. A record is only what the
// Owner once allowed: every use checks the folder on disk again.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {protectedReason, realFolder} from './paths.mjs';

export const MAX_FOLDERS = 5, MAX_HOURS = 720, DEFAULT_HOURS = 24;
const MAX_ACTIVE = 20, KEEP_ENDED = 50, MAX_PURPOSE = 200;

export class Grants {
  /** @param {{file: string, characterId: string, home: string, protect: string[], now?: () => number}} options */
  constructor({file, characterId, home, protect, now = Date.now}) {
    Object.assign(this, {file, characterId, places: {home, protect}, now, records: [], broken: false});
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.grants) || !saved.grants.every(valid)) throw Error('Unknown format');
      this.records = saved.grants;
    } catch (error) { this.broken = error.code !== 'ENOENT'; } // an unreadable file grants nothing and is not overwritten
  }

  active() {
    return this.records.filter(g => g.characterId === this.characterId && !g.revokedAt && Date.parse(g.expiresAt) > this.now());
  }

  /** Checks a request and resolves its folders; changes nothing. */
  plan({purpose, folders, hours = DEFAULT_HOURS}) {
    if (this.broken) throw Error('The record of folder grants is unreadable; nothing can be granted');
    const text = typeof purpose === 'string' ? purpose.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, MAX_PURPOSE) : '';
    if (!text) throw Error('Say what the folders are needed for');
    if (!Array.isArray(folders) || !folders.length || folders.length > MAX_FOLDERS) throw Error(`Name 1 to ${MAX_FOLDERS} folders`);
    if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) throw Error(`hours must be a whole number from 1 to ${MAX_HOURS}`);
    const real = [...new Set(folders.map(realFolder))];
    for (const folder of real) {
      const reason = protectedReason(folder, this.places);
      if (reason) throw Error(`This folder cannot be granted, ${reason}: ${folder}`);
    }
    return {purpose: text, folders: real, hours};
  }

  add(request) {
    const {purpose, folders, hours} = this.plan(request), at = this.now();
    if (this.active().length >= MAX_ACTIVE) throw Error('Too many folder grants in force; release some first');
    const grant = {id: randomUUID(), characterId: this.characterId, purpose, roots: folders.map(folder => ({path: folder, access: 'write'})),
      approvedBy: 'owner', approvedAt: new Date(at).toISOString(), expiresAt: new Date(at + hours * 3600000).toISOString(), revokedAt: null, revision: 1};
    this.#save([...this.records, grant]);
    return grant;
  }

  /** Ends one folder of every active grant, or with no folder all of them. */
  release(folder) {
    const hit = this.active().flatMap(g => g.roots.filter(r => folder === undefined || r.path === folder).map(r => r.path));
    if (!hit.length) throw Error('This folder is not granted');
    const live = new Set(this.active());
    this.#save(this.records.map(g => {
      if (!live.has(g)) return g;
      const roots = folder === undefined ? [] : g.roots.filter(r => r.path !== folder);
      if (roots.length === g.roots.length) return g;
      return {...g, ...(roots.length ? {roots} : {revokedAt: new Date(this.now()).toISOString()}), revision: g.revision + 1};
    }));
    return [...new Set(hit)];
  }

  revoke(id, revision) {
    const grant = this.active().find(g => g.id === id);
    if (!grant) throw Error('This grant is not in force');
    if (grant.revision !== revision) throw Error('Revision conflict: the grant changed');
    this.#save(this.records.map(g => (g === grant ? {...g, revokedAt: new Date(this.now()).toISOString(), revision: g.revision + 1} : g)));
  }

  /** Folders that may be written now: a missing, exchanged or protected one is left out, because the native sandbox would refuse every command over it. */
  writable() {
    const paths = new Set(this.active().flatMap(g => g.roots.filter(r => r.access === 'write').map(r => r.path)));
    return [...paths].filter(folder => { try { return realFolder(folder) === folder && !protectedReason(folder, this.places); } catch { return false; } });
  }

  #save(records) {
    const over = g => !!g.revokedAt || Date.parse(g.expiresAt) <= this.now(), old = new Set(records.filter(over).slice(0, -KEEP_ENDED));
    const kept = records.filter(g => !old.has(g));
    const temporary = this.file + '.tmp', handle = fs.openSync(temporary, 'w', 0o600);
    try { fs.writeFileSync(handle, JSON.stringify({version: 1, grants: kept}, null, 1)); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    fs.renameSync(temporary, this.file);
    this.records = kept;
  }
}

function valid(g) {
  return g !== null && typeof g === 'object' && ['id', 'characterId', 'purpose', 'approvedAt', 'expiresAt'].every(key => typeof g[key] === 'string') && Number.isFinite(Date.parse(g.expiresAt))
    && Number.isInteger(g.revision) && Array.isArray(g.roots) && g.roots.every(r => typeof r?.path === 'string' && ['read', 'write'].includes(r.access));
}

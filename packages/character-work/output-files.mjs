// What a task really changed in its folder, read by the Host before and after.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

const MAX_ENTRIES = 5000, MAX_LISTED = 200, MAX_TEXT = 1024 * 1024;

/** Every ordinary file below `dir` with the marks of its last change; undefined when there are too many to compare. Links are not followed. */
export function snapshot(dir) {
  const files = new Map(), open = [dir];
  let entries = 0;
  while (open.length) {
    const folder = open.pop();
    for (const entry of fs.readdirSync(folder, {withFileTypes: true})) {
      if (++entries > MAX_ENTRIES) return undefined;
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) open.push(full);
      else if (entry.isFile()) {
        const s = fs.statSync(full, {bigint: true});
        files.set(path.relative(dir, full).split(path.sep).join('/'), [s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':'));
      }
    }
  }
  return files;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const part of fs.createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

/** The texts of the listed files that are still as the task left them; large ones are left out. */
export function contents(files, dir) {
  return files.flatMap(({path: name, change, size, sha256: listed}) => {
    if (change === 'removed' || size > MAX_TEXT) return [];
    try {
      const data = fs.readFileSync(path.join(dir, name));
      return createHash('sha256').update(data).digest('hex') === listed ? [data.toString('utf8')] : [];
    } catch { return []; }
  });
}

/** @returns {Promise<{files: object[], unlisted: number} | {files: null}>} files is null when the folder holds too much to compare */
export async function changes(before, dir) {
  const after = before && snapshot(dir);
  if (!after) return {files: null};
  const names = [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name)).sort(), files = [];
  for (const name of names.slice(0, MAX_LISTED)) {
    if (!after.has(name)) { files.push({path: name, change: 'removed'}); continue; }
    const full = path.join(dir, name);
    files.push({path: name, change: before.has(name) ? 'changed' : 'added', size: fs.statSync(full).size, sha256: await sha256(full)});
  }
  return {files, unlisted: names.length - files.length};
}

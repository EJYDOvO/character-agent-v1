// Where a folder really is and whether it may be written on a grant. A string
// prefix misses links, letter case and Windows junctions, so folders are
// compared by file-system identity (as qqtk/scripts/private-path.cjs does).
import fs from 'node:fs';
import path from 'node:path';

const identity = file => { const s = fs.statSync(file, {bigint: true}); return s.ino === 0n ? undefined : `${s.dev}:${s.ino}`; };

/** Whether the existing `target` is the existing `dir`, or lies in it. */
export function isInside(target, dir) {
  if (!fs.existsSync(dir)) return false;
  const real = fs.realpathSync.native(dir), wanted = identity(real);
  for (let d = fs.realpathSync.native(target); ;) {
    if (path.relative(real, d) === '' || (wanted !== undefined && identity(d) === wanted)) return true;
    const up = path.dirname(d);
    if (up === d) return false;
    d = up;
  }
}

/** Where `target` is or would be made, with every link on the way resolved; undefined for a link that leads nowhere. */
export function futurePath(target) {
  const rest = [];
  for (let d = path.resolve(target); ;) {
    try { return path.join(fs.realpathSync.native(d), ...rest); } catch { /* look at the folder above */ }
    if (fs.lstatSync(d, {throwIfNoEntry: false})) return undefined; // it exists but leads nowhere, or cannot be read
    const up = path.dirname(d);
    if (up === d) return undefined;
    rest.unshift(path.basename(d));
    d = up;
  }
}

/** Whether `target`, which need not exist yet, is one of `roots` or lies in one. */
export function within(target, roots) {
  if (!path.isAbsolute(target)) return false;
  let existing = futurePath(target);
  if (!existing) return false;
  if (roots.includes(existing)) return true;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  return roots.some(root => isInside(existing, root));
}

/** The real path of an existing folder, or an error that names what is wrong with it. */
export function realFolder(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder) || folder.length > 1024) throw Error('A folder must be an absolute path');
  let real;
  try { real = fs.realpathSync.native(folder); } catch { throw Error('Folder does not exist: ' + folder); }
  if (!fs.statSync(real).isDirectory()) throw Error('Not a folder: ' + folder);
  if (/\p{Cc}/u.test(real)) throw Error('Folder name holds control characters');
  return real;
}

/**
 * `home: null` leaves out the rules about the user's home folder; `below: false`
 * is for the parent of a folder still to be made, which will hold nothing yet.
 * A grant covers everything below its folder, so a folder is refused both when
 * it lies in a protected place and when it contains one. Hidden folders and the
 * application data of the user hold keys, sign-ins and programs that start by themselves.
 */
export function protectedReason(real, {home, protect, below = true}) {
  for (const place of protect) if (isInside(real, place) || (below && fs.existsSync(place) && isInside(place, real))) return 'it holds this installation, its source or its settings';
  if (home === null) return undefined;
  if (isInside(home, real)) return 'it is the home folder or above it';
  if (isInside(real, home)) {
    const first = path.relative(fs.realpathSync.native(home), real).split(path.sep)[0].toLowerCase();
    if (first.startsWith('.') || ['library', 'appdata'].includes(first)) return 'it holds settings and sign-ins of other programs';
  }
  return undefined;
}

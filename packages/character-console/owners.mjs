// Which character each Owner Session belongs to, from the binding table every
// character keeps in its own directory. Only Session ids are read.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {DatabaseSync} from 'node:sqlite';

/** `directory`: the running character; `root`: with the character manager, the parent of all of them. */
export function sessionOwners({directory, root}) {
  const directories = new Set([directory]);
  if (root) for (const name of fs.readdirSync(root)) if (name.startsWith('character-')) directories.add(path.join(root, name));
  const owners = new Map(), seen = new Set();
  for (const candidate of directories) {
    let db;
    try {
      const dir = fs.realpathSync.native(candidate), file = path.join(dir, 'coordination.sqlite');
      if (seen.has(dir) || !fs.existsSync(file)) continue;
      seen.add(dir);
      const {characterId} = JSON.parse(fs.readFileSync(path.join(dir, 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
      // A cleanly closed database has no -wal file, and an ordinary read would
      // create one in that character's directory; immutable reads leave nothing.
      const at = pathToFileURL(file);
      if (!fs.existsSync(file + '-wal')) at.searchParams.set('immutable', '1');
      db = new DatabaseSync(at, {readOnly: true, timeout: 1000});
      for (const {session} of db.prepare('SELECT session FROM qq_bindings').all()) owners.set(session, characterId);
    } catch { /* a damaged character directory leaves its Sessions unassigned */ } finally { db?.close(); }
  }
  return owners;
}

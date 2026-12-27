// Replaces a small JSON file in one step, so a crash leaves the old or the new text.
import fs from 'node:fs';

export function saveJson(file, value) {
  const temporary = file + '.tmp', handle = fs.openSync(temporary, 'w', 0o600);
  try {
    try { fs.writeFileSync(handle, JSON.stringify(value, null, 1)); fs.fsyncSync(handle); } finally { fs.closeSync(handle); }
    fs.renameSync(temporary, file);
  } catch (error) { fs.rmSync(temporary, {force: true}); throw error; }
}

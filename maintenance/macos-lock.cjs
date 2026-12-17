const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

// BSD flock attaches to the open file description. The supervisor and its
// child share it, so a replacement supervisor must wait for an orphaned
// Host to exit even after the original supervisor was killed.
function acquireHomeLock(home, waitSeconds = 0) {
  const fd = fs.openSync(path.join(home, '.dsh-macos-host.lock'),
    fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW, 0o600);
  try {
    if (!fs.fstatSync(fd).isFile()) throw Error('Invalid Home lock');
    const result = spawnSync('/usr/bin/lockf', ['-s', '-t', String(waitSeconds), '3'], {
      stdio: ['ignore', 'ignore', 'ignore', fd],
    });
    if (result.status === 75) throw Error('This Home is already managed');
    if (result.status !== 0) throw Error('Cannot acquire macOS Home lock', {cause: result.error});
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

module.exports = {acquireHomeLock};

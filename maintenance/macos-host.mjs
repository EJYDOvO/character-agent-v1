// Preload before the official Desktop CLI, even if startup stalls before
// plugin activation. A forked worker may inherit --import but not this flag.
import fs from 'node:fs';
if (process.env.QQTK_MANAGED_HOST === '1') {
  delete process.env.QQTK_MANAGED_HOST;
  if (!process.connected || !fs.fstatSync(4).isFile()) throw Error('Supervisor and Home lock required');
  process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
  process.on('qqtk:gateway-ready', ready => {
    if (process.connected) process.send({type: 'qq-ready', ready: ready === true}, () => {});
  });
}

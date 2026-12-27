import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Screen} from '../packages/character-media/screen.mjs';

/** No picture of the real screen: the program is a stand-in. */
function setup({answer = async () => 'allowed-once', run = async argv => fs.writeFileSync(argv.at(-1), 'picture'), current = () => true} = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-')), asked = [], ran = [];
  const screen = new Screen({run: async (argv, options) => { ran.push(argv); return run(argv, options); }, approval: {request: async request => { asked.push(request); return answer(request); }}, isCurrent: current});
  return {workspace, asked, ran, screen, take: (options, purpose = '看报错') => screen.take({id: 'a'}, {purpose}, {workspace, ...options})};
}
test('each picture needs its own yes, and the Owner sees what is taken and why', async () => {
  const s = setup(), first = await s.take({callId: 'c1'}), file = /已截图：(.+)/.exec(first)[1]; assert.equal(path.dirname(file), path.join(s.workspace, 'pictures')); assert.equal(fs.readFileSync(file, 'utf8'), 'picture');
  await s.take(); assert.equal(s.asked.length, 2); assert.equal(s.asked[0].callId, 'c1'); assert.match(s.asked[0].reason, /全部内容[\s\S]*看报错/); assert(s.ran.every(argv => argv[0] === '/usr/sbin/screencapture' && argv.includes('-m')));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});
test('without a yes nothing is taken', async () => {
  for (const [outcome, said] of [['rejected', /拒绝/], ['cancelled', /没有回答/], ['unavailable', /没有回答/], [undefined, /没有回答/], ['allowed-always', /没有回答/]]) { const s = setup({answer: async () => outcome}); assert.match(await s.take(), said); assert.equal(s.ran.length, 0, String(outcome)); }
  const s = setup(); for (const bad of ['', ' ', '长'.repeat(101)]) await assert.rejects(s.take({}, bad), /purpose/); assert.equal(s.asked.length, 0);
});
test('a yes for a conversation that is over, or a stopped call, takes nothing', async () => {
  let current = true; const moved = setup({current: () => current, answer: async () => { current = false; return 'allowed-once'; }}); await assert.rejects(moved.take(), /Owning session/); assert.equal(moved.ran.length, 0);
  const stop = new AbortController(), stopped = setup({answer: async () => { stop.abort(Error('stopped')); return 'allowed-once'; }}); await assert.rejects(stopped.take({signal: stop.signal}), /stopped/); assert.equal(stopped.ran.length, 0);
});
test('one question at a time, and a new one after the answer', async () => {
  let answer; const s = setup({answer: () => new Promise(done => { answer = done; })}), first = s.take(); assert.match(await s.take(), /还没有回答/); assert.equal(s.asked.length, 1); answer('rejected'); await first;
  const again = s.take(); answer('allowed-once'); assert.match(await again, /已截图/);
  const broken = setup({answer: async () => { throw Error('outside a turn'); }}); await assert.rejects(broken.take(), /outside a turn/); assert.equal(broken.screen.asking, false);
});
test('a Mac that does not allow it is named, and no empty file stays', async () => {
  for (const run of [async () => { throw Error('could not create image'); }, async argv => fs.writeFileSync(argv.at(-1), '')]) { const s = setup({run}); assert.match(await s.take(), /系统设置/); assert.deepEqual(fs.readdirSync(path.join(s.workspace, 'pictures')), []); }
});

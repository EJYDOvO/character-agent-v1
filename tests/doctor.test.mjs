import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {diagnose, homeState, credentialState, nodeCheck} = require('../scripts/doctor.cjs');
const versions = require('../qqtk/versions.json');
const character = require('../package.json').version;

const temp = t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
};
const SECRET = 'sk-never-print-this-value';
// A prepared Home as portable writes it, reduced to what doctor reads.
function preparedHome(dir, {env = `MODEL_API_KEY=${SECRET}\nQQ_APP_SECRET=${SECRET}\n`, ...marker} = {}) {
  const home = path.join(dir, 'home');
  fs.mkdirSync(path.join(home, 'profiles/character'), {recursive: true});
  fs.writeFileSync(path.join(home, 'portable-profile.json'), JSON.stringify({schemaVersion: 1, kind: 'character', profileName: 'character',
    runtime: {root: path.join(dir, 'Host')}, qqEnabled: true, credentialEnv: ['MODEL_API_KEY', 'QQ_APP_SECRET'],
    versions, characterVersion: character, pins: [], ...marker}));
  fs.writeFileSync(path.join(home, 'build-config.private.json'), JSON.stringify({semanticRecall: {mode: 'off'}}));
  if (env !== null) fs.writeFileSync(path.join(home, '.env'), env, {mode: 0o600});
  return home;
}
const fakes = {
  // CI runs these tests before the QQTK dependencies are installed.
  dependencyCheck: () => ({status: 'ok', message: '', fix: null}),
  verifyHost: () => ({ok: true, pin: {version: versions.dsh}}),
  verifyHome: () => ({ok: true}),
  modelBudgets: async () => ({ok: true, problems: []}),
  service: () => ({lock: false, hosts: []}),
};
const run = async (options, deps = {}) => {
  const list = await diagnose(options, {...fakes, ...deps});
  for (const item of list) {
    assert.deepEqual(Object.keys(item), ['id', 'status', 'message', 'fix']);
    assert(['ok', 'warn', 'fail'].includes(item.status));
    if (item.status !== 'ok') assert(item.message && item.fix, `${item.id} explains the reason and the next step`);
  }
  assert.equal(new Set(list.map(i => i.id)).size, list.length, 'one result per check');
  return Object.fromEntries(list.map(i => [i.id, i]));
};

test('a complete Home passes every check and no credential value is reported', async t => {
  const home = preparedHome(temp(t)), seen = await run({home});
  for (const id of ['dependencies', 'host', 'home', 'packages', 'credentials', 'model', 'semantic', 'service']) assert.equal(seen[id].status, 'ok', id + ': ' + seen[id].message);
  assert(!JSON.stringify(seen).includes(SECRET));
});

test('Node versions outside the supported range are named', () => {
  const engines = '^24.22.3 || >=26.13.1', check = v => nodeCheck(v, engines).status;
  assert.equal(check('24.22.3'), 'ok');
  assert.equal(check('24.30.0'), 'ok');
  assert.equal(check('26.13.1'), 'ok');
  assert.equal(check('28.0.0'), 'ok');
  assert.equal(check('24.19.0'), 'warn');
  assert.equal(check('22.1.0'), 'fail');
  assert.equal(check('25.9.0'), 'fail');
  assert.equal(check('26.13.0'), 'fail');
});

test('missing, empty and placeholder credentials are named, never shown', t => {
  const dir = temp(t), home = preparedHome(dir, {env: `MODEL_API_KEY=REPLACE_LOCALLY\nQQ_APP_SECRET=\nOTHER=${SECRET}\n`});
  const m = JSON.parse(fs.readFileSync(path.join(home, 'portable-profile.json')));
  assert.deepEqual(credentialState(home, m).missing, ['MODEL_API_KEY', 'QQ_APP_SECRET']);
  // Without QQ only the model key is needed.
  assert.deepEqual(credentialState(home, {...m, qqEnabled: false}).missing, ['MODEL_API_KEY']);
  fs.writeFileSync(path.join(home, '.env'), `MODEL_API_KEY="${SECRET}"\nexport QQ_APP_SECRET=${SECRET}\n`);
  assert.deepEqual(credentialState(home, m).missing, []);
  fs.rmSync(path.join(home, '.env'));
  assert.equal(credentialState(home, m).exists, false);
});

test('a .env other users can read is a warning', {skip: process.platform === 'win32'}, async t => {
  const home = preparedHome(temp(t));
  fs.chmodSync(path.join(home, '.env'), 0o644);
  const {credentials} = await run({home});
  assert.equal(credentials.status, 'warn');
  assert.match(credentials.fix, /chmod 600/);
});

test('an interrupted preparation is not mistaken for an installed Home', async t => {
  const dir = temp(t), home = preparedHome(dir);
  assert.equal(homeState(home), 'prepared');
  fs.writeFileSync(path.join(home, '.portable-initializing'), 'private preparation\n');
  assert.equal(homeState(home), 'interrupted');
  const seen = await run({home});
  assert.equal(seen.home.status, 'fail');
  assert.equal(seen.packages, undefined, 'nothing further is judged on a half-written Home');
  assert.equal(homeState(path.join(dir, 'absent')), 'empty');
  fs.mkdirSync(path.join(dir, 'other'));
  assert.equal(homeState(path.join(dir, 'other')), 'empty');
  fs.writeFileSync(path.join(dir, 'other/file'), '');
  assert.equal(homeState(path.join(dir, 'other')), 'foreign');
});

test('a Home without an installation points at setup', async t => {
  const {home} = await run({home: path.join(temp(t), 'new')});
  assert.equal(home.status, 'fail');
  assert.match(home.fix, /setup/);
});

test('host problems are separated: absent, wrong version, not yet reviewed', async t => {
  const home = preparedHome(temp(t)), host = async reason => (await run({home}, {verifyHost: () => ({ok: false, reason})})).host;
  assert.equal((await host('Host version 0.2.3 is not the pinned 0.3.0-rc.5')).status, 'fail');
  assert.equal((await host('No reviewed win32 pin for Host 0.3.0-rc.5: pending')).status, 'warn');
  const absent = (await run({}, {hostCandidates: () => []})).host;
  assert.equal(absent.status, 'fail');
  assert.match(absent.fix, /--runtime/);
});

test('without a Home the first verified Host is chosen over an older one', async t => {
  const dir = temp(t), old = path.join(dir, 'old'), current = path.join(dir, 'current');
  for (const d of [old, current]) fs.mkdirSync(d);
  const verifyHost = root => root === current ? {ok: true, pin: {version: versions.dsh}} : {ok: false, reason: 'Host version 0.2.3 is not the pinned'};
  const {host} = await run({}, {verifyHost, hostCandidates: () => [old, current]});
  assert.equal(host.status, 'ok');
  assert(host.message.includes(current));
  // An explicit choice is never replaced by another Host.
  assert.equal((await run({runtime: old}, {verifyHost, hostCandidates: () => [current]})).host.status, 'fail');
});

test('package, version, model, search and lock problems each give their own next step', async t => {
  const home = preparedHome(temp(t), {characterVersion: '0.0.1'});
  fs.writeFileSync(path.join(home, 'build-config.private.json'), '{}');
  const seen = await run({home}, {
    verifyHome: () => { throw Error('Expected values to be strictly equal'); },
    modelBudgets: async () => ({ok: false, problems: ['Explicit valid contextWindow/maxTokens required']}),
    service: () => ({lock: true, hosts: []}),
  });
  assert.equal(seen.home.status, 'warn');
  assert.equal(seen.packages.status, 'fail');
  assert.equal(seen.model.status, 'warn');
  assert.equal(seen.semantic.status, 'warn');
  assert.match(seen.semantic.fix, /provision-semantic/);
  assert.equal(seen.service.status, 'warn');
  // The same lock while a Host runs is the normal running state.
  assert.equal((await run({home}, {service: () => ({lock: true, hosts: [1]})})).service.status, 'ok');
});

test('without the locked dependencies only the checks that need them are left out', async t => {
  const seen = await run({home: preparedHome(temp(t))}, {dependencyCheck: () => ({status: 'fail', message: 'missing', fix: 'npm run setup'})});
  assert.equal(seen.packages, undefined);
  assert.equal(seen.credentials.status, 'ok');
});

test('a check that crashes is a failure of that check, not of doctor', async t => {
  const seen = await run({home: preparedHome(temp(t))}, {service: () => { throw Error('launchctl exploded'); }});
  assert.equal(seen.service.status, 'fail');
  assert.equal(seen.packages.status, 'ok');
});

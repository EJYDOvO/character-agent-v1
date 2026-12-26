import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {collect, writeConfig, templateCard} = require('../scripts/setup-config.cjs');
const toolkit = require('../qqtk/scripts/portable.cjs');
const {cardBuildConfig} = require('../scripts/portable.cjs');

const CARD = path.resolve(import.meta.dirname, '../characters/template/card.yaml');
const FLAGS = {'character-id': 'sample', card: CARD, 'model-url': 'https://model.example.invalid/v1', 'model-id': 'm-1',
  'model-context': '128000', 'model-max-tokens': '8192', 'qq-app-id': 'app', 'qq-owner-id': 'owner'};
const temp = t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'setup-config-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
};

test('flags alone answer everything and nothing is asked', async () => {
  const a = await collect(FLAGS, {ask: () => assert.fail('must not ask')});
  assert.equal(a['character-id'], 'sample');
  assert.equal(a['model-context'], 128000);
});

test('without a terminal the missing answers are listed together', async () => {
  await assert.rejects(collect({'character-id': 'sample'}, {}), error => {
    for (const flag of ['--card', '--model-url', '--model-id']) assert(error.message.includes(flag), flag);
    return true;
  });
});

test('a wrong answer is asked again, a wrong flag is refused', async () => {
  const replies = {'character-id': ['Bad Id', 'good-id'], card: ['/no/such/card.yaml', `'${CARD}'`], 'model-url': ['ftp://x', 'https://x.invalid/v1'], 'model-id': ['m'],
    'model-context': [''], 'model-max-tokens': [''], 'qq-app-id': ['']};
  const said = [], a = await collect({}, {ask: field => replies[field.flag].shift(), say: line => said.push(line)});
  assert.equal(a['character-id'], 'good-id');
  assert.equal(a['model-url'], 'https://x.invalid/v1');
  assert.equal(a['qq-app-id'], undefined);
  assert.equal(a.card, CARD, 'a path dropped into the terminal may be quoted');
  assert.equal(said.length, 3);
  await assert.rejects(collect({...FLAGS, 'character-id': 'Bad Id'}, {}), /character-id/);
  await assert.rejects(collect({...FLAGS, 'model-url': 'https://user:pw@x.invalid/v1'}, {}), /model-url/);
  // Both sizes or neither: one alone cannot be recorded as a capacity.
  await assert.rejects(collect({...FLAGS, 'model-max-tokens': undefined}, {}), /model-max-tokens/);
  await assert.rejects(collect({...FLAGS, 'qq-owner-id': undefined}, {}), /qq-owner-id/);
});

test('the written config is private, complete and accepted by portable', async t => {
  const dir = temp(t), file = path.join(dir, 'new/portable.config.json'), card = path.join(dir, 'card.yaml');
  fs.writeFileSync(card, 'x'); fs.writeFileSync(path.join(dir, 'rules.md'), 'r');
  writeConfig(file, await collect({...FLAGS, card}, {}), {runtimeRoot: '/Host'});
  const c = toolkit.config(file);
  assert.equal(c.runtimeRoot, '/Host');
  assert.equal(c.qq.enabled, true);
  assert.deepEqual(c.inspector, {enabled: true, writable: false}, 'the management page can show memory, read only');
  assert.equal(c.skillsDirectory, 'skills');
  assert.deepEqual(fs.readdirSync(path.join(dir, 'new/skills')), [], 'an empty folder, ready for skills');
  assert.equal(c.model.contextWindow, 128000);
  assert(Number.isFinite(Date.parse(c.model.observedAt)), 'a declared capacity needs its date, or prepare stops half way');
  const own = cardBuildConfig(c, path.dirname(file));
  assert.equal(own.cardPath, card);
  assert.deepEqual(own.rules, {systemFile: path.join(dir, 'rules.md')}, 'rules beside the card are used when they exist');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.throws(() => writeConfig(file, {}, {runtimeRoot: '/Other'}), /EEXIST/);
  assert.equal(toolkit.config(file).runtimeRoot, '/Host');
});

test('without QQ the config stays valid and QQ is off', async t => {
  const file = path.join(temp(t), 'c.json'), {'qq-app-id': _, 'qq-owner-id': __, ...flags} = FLAGS;
  writeConfig(file, await collect(flags, {ask: () => ''}), {runtimeRoot: '/Host'});
  assert.equal(toolkit.config(file).qq.enabled, false);
});

test('a card under the home directory can be written with ~', async t => {
  const dir = temp(t), name = process.platform === 'win32' ? 'USERPROFILE' : 'HOME', before = process.env[name];
  t.after(() => { process.env[name] = before; });
  process.env[name] = dir; fs.writeFileSync(path.join(dir, 'my.yaml'), 'x');
  assert.equal((await collect({...FLAGS, card: '~/my.yaml'}, {})).card, path.join(dir, 'my.yaml'));
});

test('the template card is copied once and recognized until it is edited', t => {
  const dir = temp(t), card = templateCard.copy(dir);
  assert.equal(templateCard.unedited(card), true);
  fs.appendFileSync(card, '# mine\n');
  assert.equal(templateCard.copy(dir), card);
  assert.equal(templateCard.unedited(card), false);
  assert(fs.existsSync(path.join(dir, 'rules.md')) && fs.existsSync(path.join(dir, 'reminder.md')));
});

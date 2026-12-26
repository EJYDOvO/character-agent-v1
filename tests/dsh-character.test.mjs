import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
const require = createRequire(import.meta.url);
const {createCommands, parseArgs, serviceOwner} = require('../scripts/dsh-character.cjs');
const script = path.resolve(import.meta.dirname, '../scripts/dsh-character.cjs');

const temp = t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-character-cli-')));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
};
const FLAGS = {'character-id': 'sample', 'model-url': 'https://model.example.invalid/v1', 'model-id': 'm-1', 'qq-app-id': '', runtime: '/Host'};
// The real portable and service scripts are covered by their own tests and by
// scripts/run-setup.mjs; here they are recorded so only the order is judged.
function harness(t, {problems = {}, service = {}, platform = 'darwin', prepareFails} = {}) {
  const dir = temp(t), home = path.join(dir, 'home'), calls = [], said = [], card = path.join(dir, 'card.yaml');
  fs.writeFileSync(card, 'mine');
  let hosts = service.hosts ?? [], installed = false;
  const marker = {kind: 'character', profileName: 'character', qqEnabled: false, credentialEnv: ['MODEL_API_KEY', 'QQ_APP_SECRET']};
  const deps = {
    platform, say: line => said.push(line), sleep: async () => {}, waitSeconds: 1,
    dependencies: () => { calls.push('dependencies'); },
    diagnose: async ({home: h}) => {
      const list = [{id: 'host', status: 'ok', message: '', fix: null}];
      if (h) list.push({id: 'packages', status: installed ? 'ok' : 'fail', message: 'p', fix: 'f'},
        {id: 'credentials', status: /MODEL_API_KEY=\S/.test(fs.readFileSync(path.join(h, '.env'), 'utf8')) ? 'ok' : 'fail', message: 'no key', fix: 'fill it'});
      for (const [id, status] of Object.entries(problems)) list.push({id, status, message: id + ' problem', fix: 'fix ' + id});
      return list;
    },
    findHost: () => ({root: '/Host', result: {ok: true}}),
    verified: () => installed,
    catalogModel: (root, id) => id === 'm-1' ? {image: true} : undefined,
    inspectModel: async options => { calls.push('inspect'); deps.asked = options; return deps.found; }, applyToHome: (_, m) => { calls.push('apply ' + m.input.join('+')); },
    portable: (command, args) => {
      calls.push(command);
      if (command === 'prepare') {
        fs.writeFileSync(path.join(home, '.portable-initializing'), '');
        fs.writeFileSync(path.join(home, 'partial'), '');
        if (prepareFails) throw Error('角色卡缺少 name');
        fs.rmSync(path.join(home, '.portable-initializing'));
        fs.writeFileSync(path.join(home, 'portable-profile.json'), JSON.stringify(marker));
      } else if (command === 'install') installed = true;
    },
    foreground: async () => { calls.push('foreground'); },
    macosService: (command, args) => {
      calls.push('service ' + command);
      if (command === 'install' || command === 'start') hosts = [42];
      if (command === 'stop') hosts = [];
      return {loaded: hosts.length > 0, hosts, lock: hosts.length > 0, logs: path.join(home, 'logs')};
    },
    serviceOwner: () => service.owner,
    listening: async () => hosts.length > 0,
  };
  return {dir, home, card, calls, said, deps, commands: createCommands(deps), config: path.join(home + '-config', 'portable.config.json')};
}
const fill = home => fs.writeFileSync(path.join(home, '.env'), 'MODEL_API_KEY=x\n');

test('setup prepares, installs and stops for the key; the next run only starts', async t => {
  const h = harness(t), options = {home: h.home, flags: {...FLAGS, card: h.card}};
  assert.equal(await h.commands.setup(options), 1);
  assert.deepEqual(h.calls, ['dependencies', 'prepare', 'install']);
  assert.equal(fs.readFileSync(path.join(h.home, '.env'), 'utf8').includes('MODEL_API_KEY=\n'), true);
  assert(!fs.readFileSync(path.join(h.home, '.env'), 'utf8').includes('QQ_APP_SECRET'), 'QQ is off');
  if (process.platform !== 'win32') { assert.equal(fs.statSync(h.home).mode & 0o777, 0o700); assert.equal(fs.statSync(path.join(h.home, '.env')).mode & 0o777, 0o600); }
  assert(h.said.join('\n').includes(path.join(h.home, '.env')));
  fill(h.home); h.calls.length = 0;
  const before = fs.readFileSync(h.config, 'utf8');
  assert.equal(await h.commands.setup({home: h.home, flags: {}}), 0);
  assert(!h.calls.includes('prepare') && !h.calls.includes('install'));
  assert(h.calls.includes('service install'));
  assert.equal(fs.readFileSync(h.config, 'utf8'), before);
  assert.equal(fs.readFileSync(path.join(h.home, '.env'), 'utf8'), 'MODEL_API_KEY=x\n');
});

test('a failed preparation leaves no half-written Home, so setup can simply run again', async t => {
  const h = harness(t, {prepareFails: true});
  await assert.rejects(h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}}), error => error.message.includes('角色卡缺少 name') && error.message.includes(h.config));
  assert.equal(fs.existsSync(h.home), false);
  assert(fs.existsSync(h.config), 'the answers are kept');
});

test('setup never touches a directory it did not start empty', async t => {
  const h = harness(t, {prepareFails: true});
  fs.mkdirSync(h.home); fs.writeFileSync(path.join(h.home, 'mine'), 'x');
  await assert.rejects(h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}}), /别的文件/);
  fs.renameSync(path.join(h.home, 'mine'), path.join(h.home, '.portable-initializing'));
  await assert.rejects(h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}}), /半成品/);
  assert.deepEqual(fs.readdirSync(h.home), ['.portable-initializing']);
  assert(!h.calls.includes('prepare'));
});

test('setup refuses the source checkout and settings that an existing config would ignore', async t => {
  const h = harness(t), inside = path.resolve(import.meta.dirname, '../test-data/never-created');
  await assert.rejects(h.commands.setup({home: inside, flags: {}}), /源码/);
  assert.equal(fs.existsSync(inside), false);
  await h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}});
  await assert.rejects(h.commands.setup({home: h.home, flags: {'model-id': 'other'}}), /--model-id/);
});

test('setup stops before installing when the environment is not usable', async t => {
  const h = harness(t, {problems: {node: 'fail'}});
  assert.equal(await h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}}), 1);
  assert(!h.calls.includes('prepare'));
  assert.equal(fs.existsSync(h.config), false);
});

test('an unedited template card is not installed: a built-in card cannot be changed later', async t => {
  const h = harness(t), options = {home: h.home, flags: {...FLAGS, card: ''}};
  assert.equal(await h.commands.setup(options), 1);
  assert(!h.calls.includes('prepare'));
  const card = path.join(h.home + '-config', 'card.yaml');
  assert(h.said.join('\n').includes(card));
  fs.appendFileSync(card, '# edited\n');
  await h.commands.setup({home: h.home, flags: {}});
  assert(h.calls.includes('prepare'));
});

test('start reports a running Host instead of starting a second one', async t => {
  const h = harness(t, {service: {hosts: [7]}});
  fs.mkdirSync(h.home); fs.writeFileSync(path.join(h.home, 'portable-profile.json'), '{"kind":"character"}');
  assert.equal(await h.commands.start({home: h.home, flags: {}}), 0);
  assert.deepEqual(h.calls, ['service status']);
});

test('start explains a missing DSH instead of passing on the script error', async t => {
  const h = harness(t, {problems: {host: 'fail'}});
  fs.mkdirSync(h.home); fs.writeFileSync(path.join(h.home, 'portable-profile.json'), '{"kind":"character"}'); fill(h.home);
  h.deps.macosService = () => { throw Error('The Home names no existing DSH runtime'); };
  assert.equal(await createCommands(h.deps).start({home: h.home, flags: {}}), 1);
  assert.match(h.said.join('\n'), /host problem\n.*fix host/);
});

test('start and stop leave the service of another Home alone', async t => {
  const h = harness(t, {service: {owner: {home: '/another/home', script: 'x'}}});
  await h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}});
  fill(h.home); h.calls.length = 0;
  await assert.rejects(h.commands.start({home: h.home, flags: {}}), /--label/);
  await assert.rejects(h.commands.stop({home: h.home, flags: {}}), /\/another\/home/);
  assert(!h.calls.some(c => ['service install', 'service start', 'service stop'].includes(c)));
});

test('other platforms run in the foreground and say how to stop', async t => {
  const h = harness(t, {platform: 'win32'});
  await h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}});
  fill(h.home); h.calls.length = 0;
  await h.commands.start({home: h.home, flags: {}});
  assert.deepEqual(h.calls, ['foreground']);
  await assert.rejects(h.commands.stop({home: h.home, flags: {}}), /Ctrl\+C/);
});

test('arguments: unknown and incomplete ones are refused', () => {
  assert.deepEqual(parseArgs(['setup', '--home', 'x', '--no-start']).flags, {home: 'x', 'no-start': true});
  assert.equal(parseArgs(['setup', '--home=x y']).flags.home, 'x y');
  assert.equal(parseArgs(['setup', '--home', 'x', '--qq-app-id', '']).flags['qq-app-id'], '');
  assert.throws(() => parseArgs(['setup', '--hoem', 'x']), /--hoem/);
  assert.throws(() => parseArgs(['setup', '--home']), /--home/);
  assert.throws(() => parseArgs(['setup', '--home', '--no-start']), /--home/);
  // A key on the command line would end up in the shell history.
  assert.throws(() => parseArgs(['setup', '--model-key', 'x']), /--model-key/);
});

test('the owner of an installed service is read from its plist', t => {
  const file = path.join(temp(t), 'a.plist');
  assert.equal(serviceOwner(file), undefined);
  fs.writeFileSync(file, '<key>ProgramArguments</key><array><string>/exe</string><string>/repo/macos-service.cjs</string><string>run</string><string>--home</string><string>/a &amp; b</string></array>');
  assert.deepEqual(serviceOwner(file), {home: '/a & b', script: '/repo/macos-service.cjs'});
});

test('doctor --json prints only the results and fails when a check fails', t => {
  const r = spawnSync(process.execPath, [script, 'doctor', '--json', '--home', path.join(temp(t), 'new')], {encoding: 'utf8'});
  const list = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.equal(list.find(i => i.id === 'home').status, 'fail');
  assert(list.every(i => Object.keys(i).join() === 'id,status,message,fix'));
  assert.equal(spawnSync(process.execPath, [script, 'nonsense'], {encoding: 'utf8'}).status, 2);
});

test('model shows what the model can read and changes nothing until told to save', async t => {
  const h = harness(t), run = flags => h.commands.model({home: h.home, flags});
  await assert.rejects(run({}), /找不到配置文件/);
  await h.commands.setup({home: h.home, flags: {...FLAGS, card: h.card}});
  const config = () => JSON.parse(fs.readFileSync(h.config, 'utf8')).model;
  assert.deepEqual([config().input, config().inputSource.source], [['text', 'image'], 'catalog'], 'setup starts from the DSH catalog');
  await assert.rejects(run({}), /MODEL_API_KEY/);
  fill(h.home); const before = fs.readFileSync(h.config, 'utf8');
  h.deps.found = {image: false, source: 'image-test', contextWindow: 128000, maxTokens: 8192, notes: ['提醒']}; h.said.length = 0;
  assert.equal(await run({}), 0); assert.equal(h.deps.asked.testImage, undefined); assert.equal(h.deps.asked.key, 'x');
  assert.match(h.said.join('\n'), /只读文字（用图片实测）[^]*128000[^]*提醒[^]*现在的配置：能读图片/); assert.equal(fs.readFileSync(h.config, 'utf8'), before);
  fs.writeFileSync(path.join(h.home, 'portable-operation.lock'), ''); await assert.rejects(run({save: true}), /先停止/); fs.rmSync(path.join(h.home, 'portable-operation.lock'));
  assert.equal(await run({save: true, 'test-image': true}), 0); assert.equal(h.deps.asked.testImage, true);
  assert(h.calls.includes('apply text')); assert.deepEqual([config().input, config().inputSource.source, config().contextWindow, config().maxTokens, config().capabilitySource], [['text'], 'image-test', 128000, 8192, 'endpoint-discovery']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.config).mode & 0o777, 0o600);
  h.deps.found = {image: true, source: 'service', contextWindow: 5000, maxTokens: 10, notes: []}; await run({save: true}); assert.equal(config().contextWindow, 128000, 'known sizes stay');
  h.deps.found = {image: null, source: null, notes: []}; await assert.rejects(run({save: true}), /没有改动/); assert.deepEqual(config().input, ['text', 'image']);
  assert(!h.said.join('\n').includes('MODEL_API_KEY=')); assert.deepEqual(parseArgs(['model', '--test-image', '--save']).flags, {'test-image': true, save: true});
});

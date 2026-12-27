// The quick selection may run too much, never silently too little.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
const {reach, select, named, changedFiles, GATES, RULES, CORE} = createRequire(import.meta.url)('../scripts/test-select.cjs');

const REPO = {
  'packages/one/index.mjs': "import {x} from './part.mjs';", 'packages/one/part.mjs': '', 'packages/two/index.mjs': '', 'packages/one/README.md': '',
  'scripts/tool.cjs': "require('./toolkit-path.cjs');", 'scripts/toolkit-path.cjs': '', 'scripts/lonely.cjs': '', 'qqtk/lib.cjs': '',
  'tests/direct.test.mjs': "import '../packages/one/index.mjs';", 'tests/text.test.mjs': "fs.readFileSync(join(root, 'packages', 'two', 'index.mjs'))", 'tests/helper.test.mjs': "const run = s => spawn(join(root, 'scripts', s)); run('tool.cjs');",
  'tests/folder.test.mjs': "cpSync('packages/two', out)", 'tests/inner.test.mjs': `spawnSync(node, ['-e', "require('./scripts/tool.cjs')()"])`, 'tests/roles-host.mjs': '',
};
const files = Object.keys(REPO), graph = reach(files, f => REPO[f]), of = (...changed) => select(changed, graph), names = list => list.map(f => f.slice(6, -9));

test('a test is found through imports, paths it reads, scripts it runs and folders it copies', () => {
  assert.deepEqual(names(of('packages/one/part.mjs').tests), ['direct']); assert.deepEqual(names(of('packages/two/index.mjs').tests), ['folder', 'text']); assert.deepEqual(names(of('scripts/tool.cjs').tests), ['helper', 'inner']);
  assert.deepEqual(names(of('tests/direct.test.mjs').tests), ['direct'], 'a changed test runs itself'); const qqtk = of('qqtk/lib.cjs'); assert.deepEqual([names(qqtk.tests), qqtk.qqtk], [['helper', 'inner'], true]);
});

test('a file no test reaches runs all; text and what only a native gate runs do not', () => {
  const lonely = of('scripts/lonely.cjs', 'packages/one/part.mjs'); assert.deepEqual([lonely.all, lonely.tests.length], [['scripts/lonely.cjs'], 5]);
  for (const file of ['packages/one/README.md', 'docs/x.md', 'tests/roles-host.mjs']) assert.deepEqual(of(file).tests, [], file); assert.deepEqual(of('tests/roles-host.mjs').gates, ['roles']);
  assert.deepEqual(select(named(['one'], files), graph, {widen: false}).tests, ['tests/direct.test.mjs']); assert.throws(() => named(['three'], files), /No such module: three/);
});

test('naming a file in the rules or in this test is no coverage: it still runs all', () => {
  const extra = {...REPO, 'scripts/test-select.cjs': "RULES={'packages/three/':[],'scripts/lonely.cjs':[]}", 'packages/three/index.mjs': '', 'tests/test-select.test.mjs': "require('../scripts/test-select.cjs');pick('scripts/lonely.cjs','packages/three/index.mjs')"}, g = reach(Object.keys(extra), f => extra[f]);
  for (const file of ['scripts/lonely.cjs', 'packages/three/index.mjs']) { const {all, tests} = select([file], g); assert.deepEqual([all, tests.length], [[file], 6], file); }
  assert.deepEqual(names(select(['scripts/test-select.cjs'], g).tests), ['test-select']);
});

// ---- The real files of this repository.
const root = path.resolve(import.meta.dirname, '..'), git = (dir, ...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'});
const own = git(root, 'ls-files', '-co', '--exclude-standard').trim().split('\n').filter(f => fs.existsSync(path.join(root, f))), real = reach(own, f => fs.readFileSync(path.join(root, f), 'utf8')), pick = (...changed) => select(changed, real);

test('what a gate is made of leads to that gate: runner, launcher, stage script, scenarios, shared helpers', () => {
  const asks = (file, ...gates) => { assert(own.includes(file), file); const {gates: got} = pick(file); for (const gate of gates) assert(got.includes(gate), `${file} -> ${gate}, got ${got}`); return got; };
  assert.deepEqual(asks('scripts/run-setup.mjs', 'setup'), ['setup']); assert.deepEqual(asks('scripts/run-macos-switch.mjs', 'macos-switch'), ['macos-switch']); assert.deepEqual(asks('scripts/run-communication.ps1', 'communication'), ['communication']);
  for (const [file, ...gates] of [['tests/setup-probe-host.mjs', 'setup'], ['tests/fixtures/launchctl.mjs', 'setup'], ['scripts/dsh-character.cjs', 'setup'], ['tests/macos-switch-probe.mjs', 'macos-switch'], ['scripts/stage-character-manager.cjs', 'character-manager', 'macos-switch'], ['scripts/stage-communication.cjs', 'communication'], ['tests/communication-host.mjs', 'communication'],
    ['tests/executor-scenarios.mjs', 'character-manager'], ['scripts/stage-inspector.cjs', 'inspector', 'workers', 'schedule-restart'], ['tests/workers-host.mjs', 'workers'], ['tests/schedule-restart-host.mjs', 'schedule-restart'], ['tests/console-gate.mjs', 'lifecycle'], ['tests/chrome.mjs', 'web-console'], ['tests/semantic-host.mjs', 'semantic'], ['tests/schedule-migration-host.mjs', 'schedule-migration'],
    ['tests/lifecycle-sdk-resolver.mjs', 'lifecycle', 'roles', 'character-manager', 'communication', 'macos-switch']]) asks(file, ...gates);
  // What all of them stand on. The migration drill needs an older Host, so it is asked for by its own files only.
  const every = Object.keys(GATES).filter(g => g !== 'schedule-migration'); for (const file of ['scripts/run-gate.cjs', 'scripts/native-gates.cjs', 'scripts/run-native-gates.cjs', 'scripts/host-runtime.cjs', 'scripts/test-home.cjs', 'scripts/verify-host.cjs', 'scripts/toolkit-path.cjs', 'docs/evidence/native-host-pin.json']) asks(file, ...every);
});

test('permission, identity, storage, Schedule and the switch ask for the least set, with the gates of the module', () => {
  assert.deepEqual([...CORE].sort(), ['character-manager', 'lifecycle', 'macos-switch', 'roles']);
  for (const [place, ...more] of [['packages/character-identity/confirmation.mjs', 'schedule-restart'], ['packages/character-memory-core/shared.mjs', 'semantic'], ['packages/character-memory-tools/index.mjs', 'workers'], ['packages/character-work/grants.mjs', 'workers'], ['packages/character-work/tasks.mjs'], ['packages/long-tasks/service.mjs', 'schedule-restart'], ['packages/character-manager/index.mjs'], ['packages/character-attention/intents.mjs'], ['packages/character-definition/card-error.mjs', 'workers'],
    ['packages/character-qq-adapter/index.mjs', 'communication'], ['scripts/switch-profile.cjs', 'setup'], ['scripts/rollback.cjs'], ['qqtk/plugin-sources/dsh-agent-io/io.mjs', 'interaction', 'communication'], ['package-lock.json', 'setup']]) { assert(own.includes(place), place); const {gates} = pick(place); for (const gate of [...CORE, ...more]) assert(gates.includes(gate), `${place} -> ${gate}`); }
  assert.deepEqual(pick('packages/character-console/web/app.js').gates, ['web-console']); const both = pick('packages/character-console/web/app.js', 'packages/interaction-policy/index.mjs', 'docs/STATUS.md').gates; assert.deepEqual(both, ['web-console', 'interaction', 'communication'], 'several modules together');
});

test('no file of this repository but plain text is passed over in silence; one nobody knows is named', () => {
  assert(real.get('tests/test-select.test.mjs').size < 5, 'this test does not vouch for the files it names');
  const silent = own.filter(f => { const {tests, qqtk, gates} = pick(f); return !tests.length && !qqtk && !gates.length; }); for (const f of silent) assert(/(?:\.md|LICENSE[^/]*|\.gitignore|\.png|\.jpe?g|\.svg|^licenses\/.*)$/.test(f), f);
  assert.deepEqual(own.filter(f => pick(f).manual.length), [], 'every file has a rule or belongs to a gate or a test'); for (const f of ['docs/STATUS.md', 'README.md', 'packages/character-work/README.md']) assert.deepEqual(pick(f), {tests: [], qqtk: false, all: [], gates: [], manual: []}, f);
  assert(pick('characters/template/rules.md').gates.length, 'the text of a character is no documentation');
  for (const f of ['packages/brand-new/index.mjs', 'engine/core.rs', 'config.yaml']) { const {manual, tests, gates} = pick(f); assert.deepEqual([manual, tests.length], [[f], real.size], f); for (const gate of CORE) assert(gates.includes(gate), f); }
  for (const f of ['scripts/brand-new.cjs', 'tests/brand-new-host.mjs']) { const {manual, tests} = pick(f); assert.deepEqual([manual, tests.length], [[f], real.size], f); }
  // Deleted: still judged by its place, and everything runs, because nothing can be read from it.
  const {[0]: gone} = own.filter(f => f === 'packages/character-work/grants.mjs'), without = own.filter(f => f !== gone), after = select([gone], reach(without, f => fs.readFileSync(path.join(root, f), 'utf8'))); assert.deepEqual([after.all, after.gates.includes('workers')], [[gone], true]);
});

test('every rule has a place in the repository, and every gate can be started', () => {
  const runner = createRequire(import.meta.url)('../scripts/run-gate.cjs').GATES;
  for (const [place, gates] of Object.entries(RULES)) { assert(own.some(f => f.startsWith(place)), place); for (const gate of gates) assert(GATES[gate], `${place}: ${gate}`); }
  for (const [gate, command] of Object.entries(GATES)) { const [, script, name] = command.split(' '); assert(own.includes(script), command); if (name) assert(runner[name] || name === 'workers', command); assert(real.gates.get(gate).size > 1, `${gate}: nothing of it was found in the sources`); }
  assert.deepEqual(Object.keys(runner).filter(name => !GATES[name]), [], 'a new gate needs its place here');
});

test('changed: committed, staged, unstaged, new, deleted, and renamed under both names', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test-select-')); t.after(() => fs.rmSync(dir, {recursive: true, force: true})); const put = (name, text = name.repeat(20)) => { fs.mkdirSync(path.dirname(path.join(dir, name)), {recursive: true}); fs.writeFileSync(path.join(dir, name), text); }, commit = () => { git(dir, 'add', '-A'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'x'); };
  git(dir, 'init', '-q', '-b', 'main'); for (const name of ['kept', 'packages/character-work/old.mjs', 'gone', 'edited', 'staged', 'committed']) put(name); put('.gitignore', 'ignored\n'); commit(); git(dir, 'checkout', '-qb', 'work'); assert.deepEqual(changedFiles('main', dir), []);
  put('committed', 'new'); fs.mkdirSync(path.join(dir, 'lib')); git(dir, 'mv', 'packages/character-work/old.mjs', 'lib/moved.mjs'); commit(); put('staged', 'new'); git(dir, 'add', 'staged'); put('edited', 'new'); fs.rmSync(path.join(dir, 'gone')); put('文件 new.mjs'); put('ignored');
  const changed = changedFiles('main', dir); assert.deepEqual(changed.sort(), ['committed', 'edited', 'gone', 'lib/moved.mjs', 'packages/character-work/old.mjs', 'staged', '文件 new.mjs'].sort()); assert(select(changed, real).gates.includes('workers'), 'moving a file out of its module does not lose its gates');
  assert.throws(() => changedFiles('nowhere', dir), /unknown here/);
});

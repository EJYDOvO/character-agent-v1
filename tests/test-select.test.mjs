// The quick selection may run too much, never silently too little.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
const {reach, select, named, GATES} = createRequire(import.meta.url)('../scripts/test-select.cjs');

const REPO = {
  'packages/one/index.mjs': "import {x} from './part.mjs';", 'packages/one/part.mjs': '', 'packages/two/index.mjs': '', 'packages/one/README.md': '',
  'scripts/tool.cjs': "require('./toolkit-path.cjs');", 'scripts/toolkit-path.cjs': '', 'scripts/lonely.cjs': '', 'scripts/run-one.cjs': '', 'qqtk/lib.cjs': '',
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
  for (const file of ['packages/one/README.md', 'docs/x.md', 'scripts/run-one.cjs', 'tests/roles-host.mjs']) assert.deepEqual(of(file).tests, [], file); assert.deepEqual(of('tests/roles-host.mjs').gates, ['roles']);
  assert.deepEqual(select(named(['one'], files), graph, {widen: false}).tests, ['tests/direct.test.mjs']); assert.throws(() => named(['three'], files), /No such module: three/);
});

test('the paths behind the advised gates exist, and every gate can be run', () => {
  const root = new URL('../', import.meta.url), runner = fs.readFileSync(new URL('scripts/run-gate.cjs', root), 'utf8');
  for (const [gate, paths] of Object.entries(GATES)) {
    if (gate !== 'workers') assert(runner.includes(gate), gate);
    for (const place of paths) { const at = place.lastIndexOf('/') + 1, folder = place.slice(0, at), start = place.slice(at); assert(fs.readdirSync(new URL(folder, root)).some(name => name.startsWith(start)), place); }
  }
});

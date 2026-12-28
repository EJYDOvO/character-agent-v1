// End-to-end check of scripts/dsh-character.cjs on macOS: an empty directory
// becomes a ready Home on the real signed Host, with QQ off, an unreachable
// model address and made-up keys. launchctl is replaced by a stand-in and HOME
// points into the test directory, so no login item is registered.
//   DSH_CHARACTER_HOST_ROOT=<DeepSeek Harness.app> node scripts/run-setup.mjs
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require = createRequire(import.meta.url);
const project = path.dirname(import.meta.dirname), runtime = process.env.DSH_CHARACTER_HOST_ROOT;
assert.equal(process.platform, 'darwin'); assert(runtime && path.isAbsolute(runtime), 'Set DSH_CHARACTER_HOST_ROOT');
const base = path.join(require('./test-home.cjs').testRoot(), 'setup-' + randomUUID()), bin = path.join(base, 'bin'), user = path.join(base, 'user');
for (const dir of [bin, user]) fs.mkdirSync(dir, {recursive: true});
fs.writeFileSync(path.join(bin, 'launchctl'), `#!/bin/sh\nexec "${process.execPath}" "${project}/tests/fixtures/launchctl.mjs" "$@"\n`, {mode: 0o755});
const {DSH_INSTALL_ROOT: _, DSH_QQTK_PROJECT: __, DSH_RESOURCES_DIR: ___, ...inherited} = process.env;
const env = {...inherited, HOME: user, PATH: bin + path.delimiter + process.env.PATH, FAKE_LAUNCHD_STATE: path.join(base, 'launchd.json')};
const home = path.join(base, 'my home'), KEY = 'made-up-' + randomUUID();// a space, as in real folder names
let shown = '';
const run = (code, command, ...args) => {
  const started = Date.now(), r = spawnSync(process.execPath, [path.join(project, 'scripts/dsh-character.cjs'), command, '--home', home, ...args], {cwd: base, env, encoding: 'utf8', timeout: 240000});
  shown += r.stdout + r.stderr;
  assert.equal(r.status, code, `${command} exited ${r.status}\n${r.stdout}\n${r.stderr}`);
  console.log(`${command} ${args.filter(a => a.startsWith('--')).join(' ')}: exit ${code}, ${((Date.now() - started) / 1000).toFixed(1)}s`);
  return r.stdout;
};
const status = () => JSON.parse(run(status.expect, 'status', '--json'));
const digest = () => Object.fromEntries([home + '-config/portable.config.json', home + '/.env', home + '/portable-profile.json', home + '/profiles/character/cordis.patch.yml']
  .map(f => [path.basename(f), createHash('sha256').update(fs.readFileSync(f)).digest('hex')]));
const model = ['--character-id', 'sample', '--model-url', 'http://127.0.0.1:9/v1', '--model-id', 'fixture', '--model-context', '128000', '--model-max-tokens', '8192', '--qq-app-id', '', '--runtime', runtime];
try {
  // A broken card fails, explains itself and leaves the directory free.
  const card = path.join(base, 'card.yaml'), good = fs.readFileSync(path.join(project, 'characters/template/card.yaml'), 'utf8');
  fs.writeFileSync(card, good.replace(/^ {2}name: .*$/m, '  name: ""'));
  run(1, 'setup', ...model, '--card', card);
  assert.match(shown, /name/); assert.equal(fs.existsSync(home), false);
  // The same command again, now with a usable card and the kept answers.
  fs.writeFileSync(card, good.replace('示例角色', '测试角色'));
  const answers = home + '-config/portable.config.json'; fs.writeFileSync(answers, JSON.stringify({...JSON.parse(fs.readFileSync(answers, 'utf8')), voice: {replies: 'random'}}, null, 2));
  assert.match(run(1, 'setup', '--runtime', runtime), /MODEL_API_KEY/);
  fs.writeFileSync(home + '/.env', `MODEL_API_KEY=${KEY}\n`);
  const before = digest();
  assert.match(run(0, 'setup'), /已就绪/);
  assert.deepEqual(digest(), before, 'a second setup changes no configuration');
  status.expect = 0; const up = status();
  assert(up.ready && up.background && up.hosts.length === 1);
  // The installed packages serve the Owner page and its read-only memory view.
  const login = fs.readFileSync(home + '/logs/service.out.log', 'utf8').match(/dsh web:\s+(http:\/\/\S+)/g).at(-1).replace(/^dsh web:\s+/, ''), origin = new URL(login).origin;
  const cookie = (await fetch(login, {redirect: 'manual'})).headers.get('set-cookie').split(';', 1)[0];
  assert.equal((await fetch(origin + '/character/')).status, 401);
  for (const file of ['', 'app.js', 'main.js', 'style.css']) assert.equal((await fetch(origin + '/character/' + file, {headers: {cookie}})).status, 200, file);
  const post = async (where, operation) => { const r = await fetch(origin + where, {method: 'POST', headers: {cookie, origin, 'content-type': 'application/json'}, body: JSON.stringify({operation})}); assert.equal(r.status, 200, where); return r.json(); };
  const page = await post('/character/api', 'status'); assert.deepEqual([page.host.state, page.character.id, page.usage.state], ['ok', 'sample', 'ok']);
  assert.equal((await post('/memory-inspector/api', 'contexts')).writable, false);
  // A plugin that is not installed answers in a way the page reads as "not enabled".
  const absent = await fetch(origin + '/character-manager/api', {method: 'POST', headers: {cookie, origin, 'content-type': 'application/json'}, body: '{"operation":"list"}'});
  assert([404, 405].includes(absent.status), 'not installed: ' + absent.status);
  assert.match(run(0, 'start'), /已经在运行/);
  assert.deepEqual(status().hosts, up.hosts, 'no second Host');
  const checks = JSON.parse(run(0, 'doctor', '--json'));
  assert.deepEqual(checks.filter(c => c.status === 'fail'), []);
  run(0, 'stop'); status.expect = 1;
  const down = status(); assert(!down.running && !down.lock);
  assert.match(run(0, 'start'), /已就绪/);
  run(0, 'stop');
  // What the character is given on this Home: its own skills, no computer use.
  const skill = (dir, name) => { fs.mkdirSync(path.join(dir, name), {recursive: true}); fs.writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} fixture\n---\n`); };
  skill(home + '-config/skills', 'own-skill'); skill(home + '/workspace/.agents/skills', 'shared-skill');
  const result = path.join(base, 'probe.json'), patch = home + '/profiles/character/cordis.patch.yml', yaml = require('js-yaml'), dialect = require('./deployment-plan.cjs').entryYaml(yaml);
  const probe = {id: 'setup-probe', name: pathToFileURL(path.join(project, 'tests/setup-probe-host.mjs')).href, config: {cwd: home + '/workspace', result, presets: ['qq-character', 'cordis', 'worker-executor']}};
  fs.writeFileSync(patch, dialect.dump([...dialect.load(fs.readFileSync(patch, 'utf8')), {insert: [probe]}], {noRefs: true}));
  assert.match(run(0, 'start'), /已就绪/);
  for (let i = 0; i < 900 && !fs.existsSync(result); i++) await new Promise(resolve => setTimeout(resolve, 100));
  const seen = JSON.parse(fs.readFileSync(result, 'utf8')); run(0, 'stop'); assert(!seen.error, seen.error);
  const own = seen['qq-character'], creator = seen.cordis;
  assert(creator.skills.includes('shared-skill') && creator.skills.includes('dsh-doc'), 'the control Preset sees project and Creator skills');
  // The registry also holds two entries that the official skill tool never lists.
  assert.deepEqual(own.skills.filter(id => !['official-plugins', 'personalized-pages'].includes(id)), ['office', 'own-skill'], 'the character sees its own folder and Office only');
  for (const [preset, view] of Object.entries({own, creator})) assert(!view.tools.includes('cua_run_code') && !view.system.includes('computer-use:dsh-cua'), 'computer use is off: ' + preset);
  assert(own.tools.includes('bash') && own.tools.includes('skill'), 'the native tools stay');
  assert.deepEqual(seen['worker-executor'].tools, ['apply_patch', 'edit', 'glob', 'grep', 'read', 'read_image', 'write'], 'the installed Executor has file tools only');
  assert.deepEqual(seen.speech, {providers: [['sensevoice-local', 'host-local', 'unprepared']], heard: 'unprepared'}, 'voices are recognised here only, and the model waits for the Owner');
  assert(!fs.existsSync(home + '/speech-to-text'), 'nothing was downloaded'); delete seen.speech;
  assert.equal(seen.voice.mode, 'random', 'the option of the config reaches the plugin beside its other settings'); assert.deepEqual(seen.heard, {agent: true, text: '你好', voice: true, ask: 'function'}, 'the reply policy of the character asks who decides about voices'); delete seen.heard;
  if (process.platform === 'darwin' && seen.voice.providers.length) { assert.deepEqual(seen.voice.providers, [['character-voice', 'host-local']]); assert(seen.voice.seconds > 0.8 && seen.voice.seconds < 15, 'a voice of this Mac: ' + seen.voice.seconds); }
  const {voice} = seen; delete seen.voice;
  // A document from beginning to end with what the Host ships: write, convert, read back.
  const made = seen.documents; delete seen.documents;
  for (const part of ['共 2 页', '[第 1 页]\nRevenue grew 12 percent', '第 2 页没有文字']) assert(made.pdf.includes(part), made.pdf);
  for (const tool of ['document_render', 'document_convert', 'document_recalculate']) assert(!own.tools.includes(tool) && made.toolsAfterSkill.includes(tool), tool + ' comes with the Office skill');
  const sample = /核对过：(.+\.pdf)$/m.exec(made.written)?.[1]; assert(sample && fs.existsSync(sample.replace(/pdf$/, 'docx')), 'a report as PDF and Word: ' + made.written);
  for (const part of ['2 条结论都', '第 2 页没有文字', '材料 2（broken.pdf）缺：这个 PDF 打不开', '材料 3（talk.wav）缺：没有字幕，本机的语音识别也还没准备好']) assert(made.written.includes(part), made.written);
  // To look at it: DSH_REPORT_SAMPLE names a folder.
  if (process.env.DSH_REPORT_SAMPLE) for (const end of ['pdf', 'docx']) fs.copyFileSync(sample.replace(/pdf$/, end), path.join(process.env.DSH_REPORT_SAMPLE, 'sample.' + end));
  assert(made.python.startsWith(home + '/dsh-runtimes/'), 'the Office skill gets the Python of DSH, copied out of the signed app'); assert.match(made.convertedText, /Every claim has a source/);
  assert(own.tools.includes('voice_reply') && !seen.cordis.tools.includes('voice_reply'), 'only the character speaks'); assert.equal(own.tools.includes('take_screenshot'), process.platform === 'darwin'); assert(!seen.cordis.tools.includes('take_screenshot') && !seen['worker-executor'].tools.includes('take_screenshot'), 'only the character asks for a picture of the screen'); assert(own.tools.includes('read_material') && !seen.cordis.tools.includes('read_material') && !seen['worker-executor'].tools.includes('load_workspace_dependencies'), 'only the character reads material');
  console.log(JSON.stringify({given: Object.fromEntries(Object.entries(seen).map(([id, v]) => [id, {systemChars: v.system.length, tools: v.tools.length, skills: v.skills.length}]))}));
  assert(!shown.includes(KEY) && !/token=/.test(shown), 'neither the key nor the login link is printed');
  assert.deepEqual(fs.readdirSync(path.join(user, 'Library/LaunchAgents')), ['local.dsh-character.plist']);
  console.log(JSON.stringify({ok: true, checks: Object.fromEntries(checks.map(c => [c.id, c.status])), qqNetwork: false, realModel: false, launchd: 'stand-in'}));
} finally {
  spawnSync(path.join(bin, 'launchctl'), ['bootout'], {env});
}

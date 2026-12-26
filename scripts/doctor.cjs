// Read-only diagnosis of this checkout, the DSH Host and one portable Home.
// Every result is {id, status: ok|warn|fail, message, fix}. Nothing is written,
// started or downloaded. Credentials are reported by variable name only.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const {parseEnv} = require('node:util'), {pathToFileURL} = require('node:url');
const project = path.resolve(__dirname, '..');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const ok = message => ({status: 'ok', message, fix: null});
const warn = (message, fix) => ({status: 'warn', message, fix});
const fail = (message, fix) => ({status: 'fail', message, fix});
const q = value => `"${value}"`;// a path as a shell argument, spaces included
const command = (name, home) => `node scripts/dsh-character.cjs ${name}${home ? ' --home ' + q(home) : ''}`;

// Supports the two forms package.json uses: ^x.y.z and >=x.y.z.
function nodeCheck(version, engines) {
  const parts = v => v.split('.').map(Number), wanted = engines.split('||').map(r => /^\s*(\^|>=)(\d+\.\d+\.\d+)\s*$/.exec(r));
  if (wanted.some(r => !r)) throw Error('Unsupported engines range: ' + engines);
  const current = parts(version), atLeast = v => { const i = v.findIndex((n, k) => n !== current[k]); return i < 0 || current[i] > v[i]; };
  if (wanted.some(([, op, v]) => atLeast(parts(v)) && (op === '>=' || current[0] === parts(v)[0]))) return ok('Node ' + version);
  const next = '安装 Node 24.22.3 或更新的 24.x，再重试';
  if (wanted.some(([, op, v]) => op === '^' && current[0] === parts(v)[0])) return warn(`Node ${version} 低于已验证的版本（${engines}）`, next);
  return fail(`Node ${version} 不受支持（需要 ${engines}）`, next);
}

function dependencyCheck() {
  const wrong = [];
  for (const dir of [project, path.join(project, 'qqtk')]) {
    const {dependencies = {}, devDependencies = {}} = readJson(path.join(dir, 'package.json')), locked = readJson(path.join(dir, 'package-lock.json')).packages;
    for (const name of Object.keys({...dependencies, ...devDependencies})) {
      const file = path.join(dir, 'node_modules', name, 'package.json');
      if (!fs.existsSync(file) || readJson(file).version !== locked['node_modules/' + name]?.version) wrong.push((dir === project ? '' : 'qqtk/') + name);
    }
  }
  return wrong.length ? fail(`项目依赖缺失或版本不对：${wrong.slice(0, 4).join('、')}${wrong.length > 4 ? ' 等' : ''}`, '在仓库根目录运行 npm run setup') : ok('项目依赖与锁文件一致');
}

// Usual places of the official app. Other locations are named with --runtime.
function hostCandidates() {
  const app = 'DeepSeek Harness.app', list = [process.env.DSH_CHARACTER_HOST_ROOT, process.env.DSH_INSTALL_ROOT].filter(Boolean);
  if (process.platform === 'darwin') {
    const own = path.join(os.homedir(), 'Applications');
    list.push(path.join('/Applications', app), path.join(own, app));
    if (fs.existsSync(own)) for (const e of fs.readdirSync(own, {withFileTypes: true})) if (e.isDirectory() && !e.name.endsWith('.app')) list.push(path.join(own, e.name, app));
  }
  return list.filter(root => path.isAbsolute(root) && fs.existsSync(root));
}
/** The Host to use: the named one, or the first usual place that verifies. */
function findHost(runtime, {verifyHost, hostCandidates: candidates}) {
  const seen = (runtime ? [runtime] : candidates()).map(root => ({root, result: verifyHost(root)}));
  return seen.find(h => h.result.ok) ?? seen[0];
}
function hostCheck(host) {
  const {dsh} = require('../qqtk/versions.json');
  const install = `从 DSH 官方渠道安装桌面版 ${dsh}；装在别处时用 --runtime <路径> 指定`;
  if (!host) return fail('没有找到 DSH 桌面版', install);
  const {root, result} = host;
  if (result.ok) return ok(`DSH ${result.pin.version}，签名和文件核对通过：${root}`);
  if (/^No reviewed /.test(result.reason)) return warn(`这个平台的 DSH ${dsh} 还没有核对记录，无法确认文件是否完整：${root}`, `确认它是从官方渠道下载的 ${dsh}`);
  return fail(`DSH 不可用：${result.reason}（${root}）`, install);
}

/** empty (or absent), prepared, interrupted (half-written) or foreign. */
function homeState(home) {
  if (!fs.existsSync(home)) return 'empty';
  if (fs.existsSync(path.join(home, '.portable-initializing'))) return 'interrupted';
  if (fs.existsSync(path.join(home, 'portable-profile.json'))) return 'prepared';
  return fs.readdirSync(home).length ? 'foreign' : 'empty';
}
function homeCheck(home, state, m) {
  if (state === 'empty') return fail('这个目录还没有安装：' + home, command('setup', home));
  if (state === 'interrupted') return fail('上次安装中断，这个目录是半成品：' + home, '确认里面没有你自己的文件，删掉整个目录后重新运行 setup');
  if (state === 'foreign') return fail('这个目录里有别的文件，不是安装目录：' + home, '换一个空目录');
  const versions = require('../qqtk/versions.json'), own = readJson(path.join(project, 'package.json')).version;
  if (m.kind !== 'character') return fail('这是单独的 QQ 安装，不含角色', '换一个空目录运行 setup');
  if (m.versions?.dsh !== versions.dsh || m.characterVersion !== own) {
    return warn(`安装时是 Character ${m.characterVersion} / DSH ${m.versions?.dsh}，当前源码是 ${own} / ${versions.dsh}`, '按 docs/INTEGRATION.md 安装到新目录再迁移数据；在那之前用原来那份源码运行');
  }
  return ok('已安装：' + home);
}

const unset = value => !value?.trim() || value === 'REPLACE_LOCALLY' || /^<.*>$/.test(value);
/** Which credentials .env still lacks. Returns names, never values. */
function credentialState(home, m) {
  const file = path.join(home, '.env'), [model, ...rest] = m.credentialEnv, needed = m.qqEnabled ? [model, ...rest] : [model];
  if (!fs.existsSync(file)) return {file, exists: false, missing: needed, exposed: false};
  const values = parseEnv(fs.readFileSync(file, 'utf8'));
  return {file, exists: true, missing: needed.filter(name => unset(values[name])), exposed: process.platform !== 'win32' && (fs.statSync(file).mode & 0o077) !== 0};
}
function credentialCheck(home, m) {
  const {file, exists, missing, exposed} = credentialState(home, m);
  if (missing.length) return fail(exists ? `密钥还没填：${missing.join('、')}` : '没有密钥文件 .env', `在 ${file} 里填写 ${missing.join('、')}`);
  return exposed ? warn('本机其他用户可能读到 .env', 'chmod 600 ' + q(file)) : ok('密钥已填写（只检查是否填写，不验证是否有效）');
}

async function modelBudgets(home, m) {
  const {checkProfileBudgets} = await import(pathToFileURL(path.join(project, 'qqtk/maintenance/model-budget-check.mjs')));
  return checkProfileBudgets({profile: path.join(home, 'profiles', m.profileName), runtime: require('../qqtk/versions.json').dsh});
}
async function semanticCheck(home) {
  const {semanticSettings} = require('./semantic-settings.cjs'), file = path.join(home, 'build-config.private.json');
  const s = semanticSettings(readJson(file).semanticRecall, {install: home, dataDirectory: home});
  if (s.mode === 'off') return ok('语义检索已关闭，记忆使用关键词检索');
  const {MODELS, RUNTIME, MANIFEST} = await import(pathToFileURL(path.join(project, 'packages/memory-semantic/models.mjs')));
  const ready = fs.existsSync(path.join(s.runtimeDir, 'node_modules', RUNTIME.package, 'package.json'))
    && Object.values(MODELS).some(model => fs.existsSync(path.join(s.modelDir, model.repo, MANIFEST)));
  return ready ? ok('语义检索的模型已备好') : warn('语义检索的模型没有准备，记忆只用关键词检索',
    `可选，约下载 900 MB：设置环境变量 DSH_INSTALL_ROOT=${q(home)} 和 DSH_CHARACTER_BUILD_CONFIG=${q(file)}，再运行 node scripts/provision-semantic.cjs`);
}
/** Lock and Host processes of a Home. Processes can only be listed on macOS. */
function service(home) {
  if (process.platform !== 'darwin') return {lock: fs.existsSync(path.join(home, 'portable-operation.lock')), hosts: null};
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, 'macos-service.cjs'), 'status', '--home', home], {encoding: 'utf8'});
  if (r.status !== 0) throw Error(r.stderr.trim() || 'macos-service status failed');
  return JSON.parse(r.stdout);
}
function serviceCheck(home, {lock, hosts}) {
  if (hosts?.length) return ok('正在运行');
  if (!lock) return ok('没有在运行');
  if (hosts) return warn('上次没有正常退出，留下了操作锁，现在无法启动', `node scripts/macos-service.cjs unlock --home ${q(home)}`);
  return warn('有操作锁：正在运行，或上次没有正常退出', '如果确认没有在运行，删除 ' + path.join(home, 'portable-operation.lock'));
}

const REAL = {
  hostCandidates, modelBudgets, service, dependencyCheck,
  verifyHost: root => require('./verify-host.cjs').verifyHost(root),
  verifyHome: home => require('../qqtk/scripts/portable.cjs').verify(home),
};
/**
 * @param {{home?: string, runtime?: string}} target  without home only the checkout and the Host are checked
 * @returns {Promise<{id: string, status: 'ok'|'warn'|'fail', message: string, fix: string|null}[]>}
 */
async function diagnose({home, runtime} = {}, deps = {}) {
  const d = {...REAL, ...deps}, results = [];
  // One broken check must not hide the others.
  const check = async (id, run) => {
    let r; try { r = await run(); } catch (error) { r = fail('检查没有完成：' + String(error.message).split('\n')[0], '先处理其他失败项再重试'); }
    results.push({id, ...r}); return r;
  };
  await check('node', () => nodeCheck(process.versions.node, readJson(path.join(project, 'package.json')).engines.node));
  await check('platform', () => ['darwin', 'win32'].includes(process.platform) ? ok(process.platform === 'darwin' ? 'macOS' : 'Windows')
    : warn('只在 macOS 和 Windows 上验证过', '换用 macOS 或 Windows，或自行承担风险'));
  const dependencies = await check('dependencies', d.dependencyCheck);
  let m; const state = home && homeState(home);
  if (state === 'prepared') try { m = readJson(path.join(home, 'portable-profile.json')); } catch { /* reported by the home check */ }
  await check('host', () => hostCheck(findHost(runtime ?? m?.runtime?.root, d)));
  if (!home) return results;
  await check('home', () => state === 'prepared' && !m ? fail('安装记录损坏：' + path.join(home, 'portable-profile.json'), '从备份恢复这个文件，或安装到新目录') : homeCheck(home, state, m));
  if (!m || m.kind !== 'character') return results;
  if (dependencies.status !== 'fail') {// these load the locked dependencies
    await check('packages', () => { try { d.verifyHome(home); return ok('已安装的包和补丁核对通过'); }
      catch (error) { return fail('已安装的包缺失或被改动：' + String(error.message).split('\n')[0], command('setup', home)); } });
    await check('model', async () => { const r = await d.modelBudgets(home, m); return r.ok ? ok('模型容量已声明')
      : warn('模型容量没有声明，或声明需要复核：' + r.problems.join('；'), '按 qqtk/docs/RESTORE.md 的“自定义模型预算门禁”填写 contextWindow 和 maxTokens'); });
  }
  await check('credentials', () => credentialCheck(home, m));
  await check('semantic', () => semanticCheck(home));
  await check('service', () => serviceCheck(home, d.service(home)));
  return results;
}
module.exports = {diagnose, nodeCheck, homeState, credentialState, findHost, service, REAL};

// The one entry for installing and running a Character Home. It only decides the
// order and explains the outcome; portable.cjs, verify-host.cjs and
// macos-service.cjs do the work and remain usable on their own.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), cp = require('node:child_process');
const project = path.resolve(__dirname, '..'), qqtk = path.join(project, 'qqtk');
const {isInside} = require('../qqtk/scripts/private-path.cjs');
const modelCheck = require('./model-check.cjs'), {parseEnv} = require('node:util');
const doctor = require('./doctor.cjs'), {FIELDS, collect, writeConfig, templateCard} = require('./setup-config.cjs');

const HELP = `用法：node scripts/dsh-character.cjs <命令> --home <目录>

  setup    检查、配置、安装并启动。可以重复运行，不会覆盖已有的配置和数据
  doctor   只检查，说明原因和下一步（--json 输出机器可读结果）
  start    启动。macOS 在后台运行并在登录时自动启动，其他系统在前台运行
  stop     停止后台运行（macOS）
  status   查看是否在运行（--json）
  model    查看模型能不能读图片、上下文多长（--test-image 发一张小图实测，--save 写入配置）

选项：
  --home <目录>      安装目录，放在源码仓库之外
  --runtime <路径>   DSH 桌面版的位置，默认自动查找
  --config <文件>    私有配置，默认 <目录>-config/portable.config.json
  --no-start         setup 完成后不启动
  --foreground       在前台运行
  --label <名称>     macOS 后台服务的名称，默认 local.dsh-character

setup 没有配置文件时会逐项询问，也可以直接给出：
${FIELDS.map(f => `  --${f.flag.padEnd(17)}${f.ask}`).join('\n')}

密钥不在这里输入，由你自己填进 <目录>/.env。`;
const SWITCHES = ['json', 'no-start', 'foreground', 'test-image', 'save'];
const VALUES = ['home', 'runtime', 'config', 'label', ...FIELDS.map(f => f.flag)];
function parseArgs(argv) {
  const [command, ...rest] = argv, flags = {};
  for (let i = 0; i < rest.length; i++) {
    const [, name, inline] = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(rest[i]) ?? [];
    if (SWITCHES.includes(name) && inline === undefined) flags[name] = true;
    else if (!VALUES.includes(name)) throw Error('不认识的参数：' + rest[i].split('=')[0]);
    else {
      const value = inline ?? rest[++i];
      if (value === undefined || inline === undefined && value.startsWith('--')) throw Error(`--${name} 后面缺少内容`);
      flags[name] = value;
    }
  }
  return {command, flags};
}

const unxml = s => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
/** Which Home and checkout an installed launchd agent runs, or undefined. */
function serviceOwner(plist) {
  if (!fs.existsSync(plist)) return undefined;
  const args = [...fs.readFileSync(plist, 'utf8').matchAll(/<string>([^<]*)<\/string>/g)].map(m => unxml(m[1])), at = args.indexOf('--home');
  return at < 0 ? {} : {home: args[at + 1], script: args.find(a => a.endsWith('macos-service.cjs'))};
}
const sameDir = (a, b) => { try { return fs.realpathSync.native(a) === fs.realpathSync.native(b); } catch { return false; } };

// Whether one of these Hosts answers HTTP on this computer. Any answer counts:
// an anonymous request is refused with 401, and the login link stays private.
async function listening(pids) {
  for (const pid of pids) {
    const out = cp.spawnSync('lsof', ['-a', '-p', String(pid), '-iTCP', '-sTCP:LISTEN', '-Fn', '-n', '-P'], {encoding: 'utf8'}).stdout ?? '';
    for (const [, port] of out.matchAll(/^n(?:127\.0\.0\.1|\[::1\]|\*):(\d+)$/gm)) {
      try { await fetch(`http://127.0.0.1:${port}/`, {redirect: 'manual', signal: AbortSignal.timeout(2000)}); return true; } catch { /* another port may answer */ }
    }
  }
  return false;
}
function runScript(name, args) {
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, name), ...args], {cwd: project, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 26});
  if (r.status !== 0) throw Error((r.stderr || r.error?.message || `${name} 失败（退出码 ${r.status}）`).trim());
  return r;
}
const REAL = {
  platform: process.platform, say: line => console.log(line), sleep: ms => new Promise(r => setTimeout(r, ms)), waitSeconds: 90, listening,
  diagnose: target => doctor.diagnose(target), findHost: runtime => doctor.findHost(runtime, doctor.REAL),
  // What DSH's own catalog says about a model; a damaged or unknown Host simply has no answer.
  catalogModel(root, id) {
    let archive; try { archive = require('./host-archive.cjs').openArchive(root); return modelCheck.catalogModel(archive, id); } catch { return undefined; } finally { archive?.close(); }
  },
  inspectModel: modelCheck.inspectModel, applyToHome: modelCheck.applyToHome,
  verified: home => { try { doctor.REAL.verifyHome(home); return true; } catch { return false; } },
  // The locked dependencies of this checkout; npm ci is skipped when they are in place.
  async dependencies(say) {
    if ((await doctor.diagnose()).find(r => r.id === 'dependencies').status !== 'fail') return;
    say('安装项目依赖…');
    const r = cp.spawnSync('npm', ['run', 'setup'], {cwd: project, stdio: 'inherit', shell: process.platform === 'win32'});
    if (r.status !== 0) throw Error('项目依赖安装失败，请检查网络后重试');
  },
  portable(command, args) {
    const r = runScript('portable.cjs', [command, '--qqtk', qqtk, ...args]);
    if (r.stderr.trim()) console.error(r.stderr.trim());// character card warnings
  },
  foreground: home => require('./portable.cjs').toolkit(qqtk).start(home, {noOpen: false}),
  macosService: (command, args) => JSON.parse(runScript('macos-service.cjs', [command, ...args]).stdout),
  serviceOwner: label => serviceOwner(path.join(os.homedir(), 'Library/LaunchAgents', label + '.plist')),
};

const MARK = {ok: '✓', warn: '!', fail: '✗'};
function createCommands(overrides = {}) {
  const d = {...REAL, ...overrides}, mac = d.platform === 'darwin';
  const report = (list, {all = true} = {}) => { for (const r of list) if (all || r.status !== 'ok') { d.say(`${MARK[r.status]} ${r.message}`); if (r.fix) d.say('  → ' + r.fix); } };
  const failed = list => list.some(r => r.status === 'fail');
  const labelOf = flags => flags.label ?? 'local.dsh-character';
  const service = (command, home, flags) => d.macosService(command, ['--label', labelOf(flags), ...(home ? ['--home', home] : [])]);
  // One label is one launchd agent; installing over it would replace another Home's service.
  function ownService(home, flags) {
    const owner = d.serviceOwner(labelOf(flags));
    if (owner && !sameDir(owner.home, home)) throw Error(`后台服务 ${labelOf(flags)} 属于另一个安装目录：${owner.home}。用 --label <别的名称> 区分`);
    return owner;
  }
  const installed = home => { if (doctor.homeState(home) !== 'prepared') throw Error(`还没有安装：${home}。先运行 setup`); };

  async function status({home, flags}) {
    installed(home);
    if (!mac) {
      const lock = fs.existsSync(path.join(home, 'portable-operation.lock'));
      if (flags.json) d.say(JSON.stringify({home, lock}));
      else d.say(lock ? '正在运行，或上次没有正常退出（这个系统上无法区分）' : '没有在运行');
      return lock ? 0 : 1;
    }
    const s = service('status', home, flags), owner = d.serviceOwner(labelOf(flags)), background = !!owner && sameDir(owner.home, home) && s.loaded === true;
    const ready = s.hosts.length > 0 && await d.listening(s.hosts) && (!s.watchdog || s.watchdog.ready);
    if (flags.json) d.say(JSON.stringify({home, running: s.hosts.length > 0, ready, background, hosts: s.hosts, lock: s.lock, logs: s.logs}));
    else {
      d.say(!s.hosts.length ? '没有在运行' : (ready ? '正在运行，已就绪' : '正在启动，还没有就绪') + (background ? '（后台服务）' : '（前台）'));
      d.say('日志：' + s.logs);
    }
    return ready ? 0 : 1;
  }

  async function start({home, flags}) {
    installed(home);
    let running = false;
    try { running = mac && service('status', home, flags).hosts.length > 0; } catch { /* the checks below name the cause */ }
    if (running) { d.say('已经在运行'); return 0; }
    const list = await d.diagnose({home, runtime: flags.runtime});
    if (failed(list)) { report(list, {all: false}); return 1; }
    if (!mac || flags.foreground) { d.say('在前台启动，按 Ctrl+C 停止'); await d.foreground(home); return 0; }
    const owner = ownService(home, flags), current = owner?.script === path.join(__dirname, 'macos-service.cjs') && service('status', home, flags).loaded;
    service(current ? 'start' : 'install', home, flags);
    d.say('已在后台启动，等待就绪…');
    let s;
    for (let i = 0; i < d.waitSeconds; i++) {
      s = service('status', home, flags);
      if (s.hosts.length && await d.listening(s.hosts) && (!s.watchdog || s.watchdog.ready)) {
        d.say('已就绪。登录这台 Mac 时会自动启动，用 stop 停止');
        d.say(s.watchdog ? '网页登录链接在 ' + path.join(home, 'data/maintenance/macos-login-url') + '（不要分享）'
          : '网页登录链接在 ' + path.join(home, 'logs/service.out.log') + ' 最后一条 “dsh web:”（不要分享）');
        d.say('登录后把地址里 / 后面的部分改成 character/，就是角色管理页');
        return 0;
      }
      await d.sleep(1000);
    }
    throw Error(`${d.waitSeconds} 秒内没有就绪。查看日志：${path.join(home, 'logs/service.err.log')}`);
  }

  async function stop({home, flags}) {
    installed(home);
    if (!mac) throw Error('这个系统上是前台运行：在运行它的窗口按 Ctrl+C');
    const owner = ownService(home, flags), s = service('status', home, flags);
    if (!s.hosts.length && !s.pid) { d.say('没有在运行'); return 0; }
    if (!owner || !s.loaded) throw Error('它是在前台启动的：在运行它的窗口按 Ctrl+C');
    service('stop', undefined, flags);
    for (let i = 0; i < d.waitSeconds; i++) {
      const now = service('status', home, flags);
      if (!now.hosts.length && !now.lock) { d.say('已停止。下次登录这台 Mac 时会再次启动'); return 0; }
      await d.sleep(1000);
    }
    throw Error('还没有停止，稍后用 status 查看');
  }

  async function setup({home, flags, ask}) {
    if (isInside(home, project)) throw Error('安装目录不能放在源码仓库里：' + home);
    const file = path.resolve(flags.config ?? home + '-config/portable.config.json'), state = doctor.homeState(home);
    if (isInside(file, project)) throw Error('私有配置不能放在源码仓库里：' + file);
    if (state === 'foreign') throw Error('这个目录里有别的文件，请换一个空目录：' + home);
    if (state === 'interrupted') throw Error(`上次安装中断，这个目录是半成品：${home}。确认里面没有你自己的文件，删掉整个目录后重试`);
    const given = FIELDS.map(f => f.flag).filter(f => flags[f] !== undefined);
    if (given.length && (state === 'prepared' || fs.existsSync(file))) throw Error(`配置已经存在，这些设置不会生效：${given.map(f => '--' + f).join('、')}。改 ${file}，或换一个安装目录`);

    await d.dependencies(d.say);
    if (state === 'empty') {
      const list = await d.diagnose({runtime: flags.runtime});
      report(list, {all: false});
      if (failed(list)) return 1;
      if (!fs.existsSync(file)) {
        const answers = await collect(flags, {ask, say: d.say});
        answers.card ??= templateCard.copy(path.dirname(file));
        const {root} = d.findHost(flags.runtime), catalog = d.catalogModel(root, answers['model-id']);
        writeConfig(file, answers, {runtimeRoot: root, catalog});
        d.say('配置已写入 ' + file);
      }
      const {card} = JSON.parse(fs.readFileSync(file, 'utf8')), cardFile = typeof card === 'string' && path.resolve(path.dirname(file), card);
      if (cardFile && fs.existsSync(cardFile) && templateCard.unedited(cardFile)) {
        d.say(`角色卡还是空白模板。填好 ${cardFile} 后再运行一次 setup（角色会写进安装结果，装好以后不能直接改）`);
        return 1;
      }
      d.say('生成安装文件…');
      const created = !fs.existsSync(home);
      fs.mkdirSync(home, {recursive: true, mode: 0o700});
      try { d.portable('prepare', ['--config', file, '--home', home]); }
      catch (error) {
        // The directory was empty before this call, so everything in it is ours.
        for (const name of fs.readdirSync(home)) fs.rmSync(path.join(home, name), {recursive: true, force: true});
        if (created) fs.rmdirSync(home);
        throw Error(`${error.message}\n修正后重新运行 setup。配置文件：${file}`, {cause: error});
      }
    }
    if (!d.verified(home)) { d.say('安装固定版本的包…'); d.portable('install', ['--home', home]); }

    const env = path.join(home, '.env');
    if (!fs.existsSync(env)) {
      const {credentialEnv: [model, ...rest], qqEnabled} = JSON.parse(fs.readFileSync(path.join(home, 'portable-profile.json'), 'utf8'));
      fs.writeFileSync(env, `# 在等号后面填写，不要分享这个文件\n${[model, ...(qqEnabled ? rest : [])].map(name => name + '=\n').join('')}`, {flag: 'wx', mode: 0o600});
    }
    const list = await d.diagnose({home, runtime: flags.runtime});
    report(list, {all: false});
    if (failed(list)) {
      if (list.every(r => r.status !== 'fail' || r.id === 'credentials')) d.say(`已安装。在 ${env} 填好密钥后，再运行一次 setup 就会启动`);
      return 1;
    }
    d.say('已安装，检查通过');
    return flags['no-start'] ? 0 : start({home, flags});
  }
  const reads = image => image ? '能读图片' : '只读文字';
  async function model({home, flags}) {
    const file = path.resolve(flags.config ?? home + '-config/portable.config.json');
    if (!fs.existsSync(file)) throw Error('找不到配置文件：' + file);
    const config = JSON.parse(fs.readFileSync(file, 'utf8')), m = config.model, env = path.join(home, '.env');
    const key = fs.existsSync(env) ? parseEnv(fs.readFileSync(env, 'utf8'))[m.apiKeyEnv]?.trim() : undefined;
    if (!key) throw Error(`还没有填写 ${m.apiKeyEnv}：${env}`);
    if (flags.save && fs.existsSync(path.join(home, 'portable-operation.lock'))) throw Error('先停止再保存：dsh-character.cjs stop --home ' + home);
    const found = await d.inspectModel({model: m, key, catalog: d.catalogModel(config.runtimeRoot, m.id), testImage: flags['test-image']});
    const origin = {'image-test': '用图片实测', service: '服务提供的信息', catalog: 'DSH 自带目录，未实测'}[found.source];
    if (flags.json) d.say(JSON.stringify({model: m.id, configured: m.input ?? ['text'], ...found}));
    else {
      d.say(`${m.id}：${found.image === null ? '查不到能不能读图片' : `${reads(found.image)}（${origin}）`}`);
      if (found.contextWindow) d.say(`上下文长度 ${found.contextWindow}${found.maxTokens ? `，单次最大输出 ${found.maxTokens}` : ''}（服务提供的信息）`);
      for (const note of found.notes) d.say('! ' + note);
      d.say(`现在的配置：${reads(m.input?.includes('image'))}`);
    }
    if (!flags.save) return 0;
    if (found.image === null) throw Error('没有查到结果，配置没有改动');
    const at = new Date().toISOString();
    Object.assign(m, {input: found.image ? ['text', 'image'] : ['text'], inputSource: {source: found.source, at}});
    // Sizes the Owner wrote stay; missing ones are filled only as a pair.
    if (m.contextWindow === undefined && m.maxTokens === undefined && found.contextWindow && found.maxTokens) Object.assign(m, {contextWindow: found.contextWindow, maxTokens: found.maxTokens, observedAt: at, capabilitySource: 'endpoint-discovery'});
    if (doctor.homeState(home) === 'prepared') d.applyToHome(home, m);
    modelCheck.replace(file, JSON.stringify(config, null, 2) + '\n');
    if (!flags.json) d.say('已保存，下次启动生效');
    return 0;
  }

  return {
    setup, start, stop, status, model,
    async doctor({home, flags}) {
      const list = await d.diagnose({home, runtime: flags.runtime});
      if (flags.json) d.say(JSON.stringify(list, null, 2)); else report(list);
      return failed(list) ? 1 : 0;
    },
  };
}

async function main() {
  let command, flags;
  try { ({command, flags} = parseArgs(process.argv.slice(2))); } catch (error) { console.error(error.message + '\n\n' + HELP); return 2; }
  const commands = createCommands();
  if (!Object.hasOwn(commands, command ?? '')) { console.log(HELP); return ['help', '--help', undefined].includes(command) ? 0 : 2; }
  if (!flags.home && command !== 'doctor') { console.error('需要 --home <目录>'); return 2; }
  if (flags.runtime) flags.runtime = path.resolve(flags.runtime);
  const home = flags.home && path.resolve(flags.home);
  let rl;
  const ask = command === 'setup' && process.stdin.isTTY ? field => {
    rl ??= require('node:readline/promises').createInterface({input: process.stdin, output: process.stdout});
    return rl.question(field.ask + '：');
  } : undefined;
  try { return await commands[command]({home, flags, ask}); } finally { rl?.close(); }
}
if (require.main === module) main().then(code => { process.exitCode = code; }, error => { console.error(error.message); process.exitCode = 1; });
module.exports = {createCommands, parseArgs, serviceOwner, listening};

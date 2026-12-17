import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import lock from './macos-lock.cjs';
import characterSwitch from './character-switch.cjs';
import versions from '../versions.json' with {type: 'json'};

const HOUR = 3600000;
const WAIT_MS = 20000;
const TICK_MS = 500;
const FRESH_MS = 3000;
const healthModule = new URL('./macos-host-health.mjs', import.meta.url).href;
const guardModule = new URL('./macos-host.mjs', import.meta.url).href;

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function writePrivate(file, payload) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, payload, {flag: 'wx', mode: 0o600});
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, {force: true});
  }
}

// One source of truth: the same portable profile used by the launchd service
// and by foreground starts. No independent launch agent or second DSH install.
export function managerConfig(home, profile) {
  if (profile.kind !== 'character' || profile.characterManager !== true ||
      profile.dataDirectory !== 'data' || profile.versions?.dsh !== versions.dsh ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(profile.profileName ?? '') ||
      typeof profile.qqEnabled !== 'boolean') throw Error('Invalid managed Character profile');
  home = fs.realpathSync(home);
  const data = path.join(home, 'data');
  const state = path.join(data, 'maintenance');
  if (fs.realpathSync(state) !== state) throw Error('Invalid Character maintenance directory');
  const {exe, resources} = profile.runtime;
  if (!path.isAbsolute(exe) || !path.isAbsolute(resources)) throw Error('Invalid Desktop runtime');
  const entry = path.join(resources, 'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js');
  return {home, data, state, exe, resources, entry, profile: profile.profileName, qqEnabled: profile.qqEnabled};
}

function expect(call, name, ...args) {
  const result = call(name, ...args);
  if (result.code !== 0) throw Error(result.out?.reason ?? name + ' failed');
  return result.out;
}

async function restorePrevious(call, host) {
  try {
    await host.stop();
    expect(call, 'revert');
    await host.start('previous');
  } catch (error) {
    expect(call, 'finish', 'retry', error.message);
    throw error;
  }
}

export async function processSwitch(call, host) {
  const recovery = call('recover');
  if (recovery.code === 0) {
    if (recovery.out.link !== 'previous' || !host.verifies('previous')) {
      await restorePrevious(call, host);
    }
    expect(call, 'finish', 'fail', 'interrupted', 'true');
    return;
  }
  if (recovery.code !== 3) throw Error('Cannot recover the switch journal');
  // recover may have just republished an already committed result. Start the
  // current Host before accepting another request.
  if (host.alive && !host.alive()) return;
  const pending = call('pending');
  if ([3, 4].includes(pending.code)) return;
  if (pending.code !== 0) throw Error('Cannot accept the character switch');
  let checked;
  try {
    checked = call('check');
  } catch (error) {
    expect(call, 'finish', 'fail', error.message, 'false');
    return;
  }
  if (![0, 5].includes(checked.code)) {
    expect(call, 'finish', 'fail', 'Current character could not be verified', 'false');
    return;
  }
  let stopped = false;
  try {
    if (checked.code === 5) {
      if (!host.verifies('target')) throw Error('Target character is not ready');
    } else {
      if (!await host.stopWhenIdle()) {
        expect(call, 'finish', 'fail', 'Host is busy', String(host.verifies('previous')));
        return;
      }
      stopped = true;
      expect(call, 'apply');
      await host.start('target');
    }
  } catch (error) {
    if (stopped || checked.code === 5) {
      await restorePrevious(call, host);
      expect(call, 'finish', 'fail', error.message, 'true');
    } else {
      // A failed shutdown may complete later. Leave recovery in charge of the link.
      expect(call, 'finish', 'retry', error.message);
      throw error;
    }
    return;
  }
  // A failure to publish the outcome must not trigger a second link change.
  expect(call, 'finish', 'ok');
}

function createHost(config, fd, call, {noOpen = true, imports = []}) {
  const overlay = path.join(config.state, 'macos-host.patch.yml');
  const login = path.join(config.state, 'macos-login-url');
  const patch = [{insert: [{id: 'qqtk-macos-supervisor-health', name: healthModule}]}];
  writePrivate(overlay, JSON.stringify(patch));
  fs.rmSync(login, {force: true});
  let running;
  const alive = () => !!running && !running.exited;
  const fresh = () => alive() && running.health && Date.now() - running.health.at < FRESH_MS;
  const verifies = role => {
    if (!fresh()) return false;
    const {child, startedAt} = running;
    if (config.qqEnabled && !running.qqReady) return false;
    if (role) return call('verify', startedAt, child.pid, role).code === 0;
    const health = readJson(path.join(config.data, 'character-current', 'runtime-health.json'));
    const characterId = expect(call, 'current').characterId;
    return characterSwitch.checkHealth(health, {target: characterId, pids: [child.pid], startedAt, allowNeutral: true}).ok;
  };
  function snapshot() {
    if (!alive()) return {pid: null, ready: false, idle: false};
    const ready = verifies();
    return {pid: running.child.pid, ready, idle: ready && running.health.idle === true,
      origin: fresh() ? running.health.origin : null};
  }
  async function waitForExit(instance, signal) {
    const cancel = new AbortController();
    const timeout = delay(WAIT_MS, false, {
      ref: false, signal: signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal,
    });
    try { return await Promise.race([timeout, instance.exit.then(() => true)]); }
    finally { cancel.abort(); }
  }
  async function stop() {
    if (!alive()) return;
    const instance = running;
    instance.child.kill('SIGTERM');
    if (!await waitForExit(instance)) throw Error('Managed Host did not exit');
  }
  async function stopWhenIdle() {
    if (!snapshot().idle) return false;
    const instance = running;
    let listener;
    const busy = new Promise(resolve => {
      listener = message => { if (message?.type === 'busy') resolve(true); };
      instance.child.on('message', listener);
    });
    const cancel = new AbortController();
    try {
      instance.child.send({type: 'stop-when-idle'}, () => {});
      if (await Promise.race([busy, waitForExit(instance, cancel.signal).then(exited => {
        if (!exited) throw Error('Managed Host did not exit after the idle check');
        return false;
      })])) return false;
      return true;
    } finally {
      cancel.abort();
      instance.child.off('message', listener);
    }
  }
  async function start(role) {
    if (alive()) throw Error('A managed Host is already running');
    const startedAt = Date.now();
    const child = spawn(config.exe, ['--expose-internals', '--import', guardModule,
      ...imports.flatMap(url => ['--import', url]), config.entry,
      '--profile', config.profile, '--patch', overlay, '--host', '127.0.0.1', '--port', '0',
      ...(noOpen || role ? ['--no-open'] : [])], {
      cwd: config.home,
      env: {...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: config.home,
        DSH_RESOURCES_DIR: config.resources, QQTK_MANAGED_HOST: '1'},
      stdio: ['ignore', 'ignore', 'ignore', 'ipc', fd],
    });
    const instance = {child, startedAt, exited: false};
    running = instance;
    instance.exit = new Promise(resolve => {
      const ended = (code, signal) => {
        instance.exitStatus = signal ?? code;
        instance.exited = true;
        fs.rmSync(login, {force: true});
        resolve();
      };
      child.once('exit', ended);
      child.on('error', () => { if (!child.pid) ended(); });
    });
    child.on('message', message => {
      if (running !== instance || instance.exited) return;
      if (message?.type === 'qq-ready') instance.qqReady = message.ready === true;
      if (message?.type === 'health') instance.health = {...message, at: Date.now()};
      if (message?.type === 'entry') {
        if (typeof message.url === 'string') writePrivate(login, message.url + '\n');
        else fs.rmSync(login, {force: true});
      }
    });
    const deadline = Date.now() + WAIT_MS;
    while (alive() && Date.now() < deadline) {
      if (verifies(role)) return;
      await delay(100);
    }
    throw Error('Managed Host did not report matching readiness'
      + (instance.exitStatus == null ? '' : '; exited with ' + instance.exitStatus));
  }
  return {alive, snapshot, verifies, stop, stopWhenIdle, start};
}

export async function supervise(home, profile, verify, options = {}) {
  if (process.platform !== 'darwin') throw Error('This supervisor requires macOS');
  const config = managerConfig(home, profile);
  const stateFile = path.join(config.state, 'watchdog-state.json');
  const journal = path.join(config.state, 'character-switch.inprogress.json');
  const request = path.join(config.state, 'character-switch.json');
  // The old Host can still be unwinding startup after the supervisor died.
  // Wait for its inherited lease only when there is a transaction to recover.
  const fd = lock.acquireHomeLock(config.home, fs.existsSync(journal) ? WAIT_MS / 1000 : 0);
  const abort = new AbortController();
  const stop = () => abort.abort();
  let host;
  let startTimes = [];
  function publish(status, reason) {
    startTimes = startTimes.filter(at => Date.now() - at < HOUR);
    const enabled = status === 'running';
    const value = {status, enabled, checkedAt: enabled ? new Date().toISOString() : null, pid: process.pid,
      startsLastHour: startTimes.length, startTimes, host: host?.snapshot(), ...(reason ? {reason} : {})};
    writePrivate(stateFile, JSON.stringify(value));
  }
  try {
    if (fs.existsSync(path.join(config.home, 'portable-operation.lock'))) throw Error('A portable maintenance lock exists');
    verify();
    const features = readJson(path.join(config.state, 'features.json'))?.watchdog;
    if (features?.enabled !== true) throw Error('Enable watchdog in the instance features.json');
    const max = features.maxStartsPerHour ?? 3;
    if (!Number.isInteger(max) || max < 1) throw Error('Invalid maxStartsPerHour');
    const prior = readJson(stateFile)?.startTimes;
    startTimes = Array.isArray(prior) ? prior.map(x => typeof x === 'number' ? x : Date.parse(x)).filter(Number.isFinite) : [];
    const call = characterSwitch.forCharacterRoot(config.data);
    host = createHost(config, fd, call, options);
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    process.once('SIGHUP', stop);
    while (!abort.signal.aborted) {
      startTimes = startTimes.filter(at => Date.now() - at < HOUR);
      if (fs.existsSync(journal)) {
        await processSwitch(call, host);
      } else if (!host.alive()) {
        if (startTimes.length >= max) publish('start-budget-exhausted');
        else {
          startTimes.push(Date.now());
          publish('starting');
          try { await host.start(); }
          catch (error) {
            await host.stop();
            publish('start-failed', error.message);
          }
        }
      } else if (fs.existsSync(request)) {
        const pending = characterSwitch.parseRequest(fs.readFileSync(request, 'utf8'));
        if (!pending.request || host.snapshot().idle) await processSwitch(call, host);
      }
      if (host.alive()) publish('running');
      try { await delay(TICK_MS, undefined, {signal: abort.signal}); }
      catch (error) { if (!abort.signal.aborted) throw error; }
    }
    await host.stop();
    publish('stopped');
  } catch (error) {
    if (host) {
      try { await host.stop(); } catch {}
      // Stop the heartbeat. The UI will reject switches when it becomes stale.
      try { publish('blocked', error.message); } catch {}
    }
    throw error;
  } finally {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    process.off('SIGHUP', stop);
    fs.closeSync(fd);
  }
}

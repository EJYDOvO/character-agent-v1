// Tasks the character hands to the Executor: one folder to write, named files
// and folders to read, nothing else. The binding is stored before the Executor
// starts and every file operation asks roots() again, so an ended task, a
// withdrawn grant or an exchanged folder closes access at once.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {futurePath, isInside, protectedReason, within} from './paths.mjs';
import {changes, contents, snapshot} from './output-files.mjs';
import {saveJson} from './json-file.mjs';

const MAX_RUNNING = 3, MAX_INPUTS = 20, KEEP_ENDED = 50, MAX_TITLE = 60, MAX_TEXT = 8000, MAX_REPORT = 4000, MAX_RUN_MS = 24 * 3600000;
const ENDS = {completed: 'finished', aborted: 'cancelled'};

function text(value, name, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > max) throw Error(`${name} must be 1 to ${max} characters`);
  return clean;
}
const unchanged = place => { try { return fs.realpathSync.native(place) === place; } catch { return false; } };

/** Whether `done` settled within the time. */
async function atMost(done, ms) {
  let timer;
  const late = new Promise(resolve => { timer = setTimeout(resolve, ms, false); });
  try { return await Promise.race([done.then(() => true), late]); } finally { clearTimeout(timer); }
}

export class WorkTasks {
  /**
   * @param {{file: string, characterId: string, home: string, protect: string[], writable: () => string[], now?: () => number,
   *   start: (spec: {childId: string, parent: object, cwd: string, label: string, prompt: string, signal: AbortSignal}) => Promise<{result: Promise<object>, dispose: () => Promise<void>}>}} parts
   *   writable: the folders granted to the character now
   */
  constructor(parts) {
    Object.assign(this, {now: Date.now, ...parts, records: [], runs: new Map(), broken: false, closing: false, held: () => false});
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.tasks) || !saved.tasks.every(valid)) throw Error('Unknown format');
      this.records = saved.tasks;
    } catch (error) { this.broken = error.code !== 'ENOENT'; }
    // Whatever ran in an earlier Host process is over; the Executor does not go on by itself.
    if (this.records.some(t => t.status === 'running')) this.#save(this.records.map(t => (t.status === 'running' ? {...t, status: 'interrupted', endedAt: this.#at()} : t)));
  }

  list() { return this.records.filter(t => t.characterId === this.characterId); }
  get(id) { const task = this.list().find(t => t.id === id); if (!task) throw Error('No such task'); return task; }

  async delegate(parent, request, {workspace, signal}) {
    if (this.broken) throw Error('The record of tasks is unreadable; nothing can be handed over');
    if (this.closing || this.held()) throw Error('正在切换角色，不再接新任务');
    const {title, goal, acceptance, inputs, output, fresh} = this.#plan(request, workspace);
    const task = {id: randomUUID(), characterId: this.characterId, childSessionId: randomUUID(), parentSessionId: parent.id, title, goal, acceptance, inputs, output, workspace,
      status: 'running', startedAt: this.#at(), expiresAt: new Date(this.now() + MAX_RUN_MS).toISOString(), endedAt: null, report: null, files: null, unlisted: 0};
    // Taken in the same step as the check, before anything is awaited: a second start already sees this one.
    const stop = new AbortController(), run = {output, stopping: false, stop: () => { run.stopping = true; stop.abort(); }};
    run.ended = new Promise(resolve => { run.end = resolve; });
    this.runs.set(task.id, run);
    let started;
    try {
      fs.mkdirSync(output, {recursive: true});
      const before = snapshot(output);
      this.#save([...this.records, task]);
      const starting = Promise.resolve().then(() => this.start({childId: task.childSessionId, parent, cwd: output, label: title, prompt: brief(task), signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal}));
      run.dispose = () => run.gone ??= starting.then(s => s.dispose(), () => {});
      started = await starting;
      void started.result.catch(() => ({stopReason: 'error', output: []})).then(result => this.#finish(task, before, result, run)).catch(() => this.#release(task.id, run));
    } catch (error) {
      if (fresh) try { fs.rmdirSync(output); } catch { /* not empty: something is in it, so it stays */ }
      if (!this.closing) this.#update(task.id, {status: run.stopping ? 'cancelled' : 'failed', endedAt: this.#at()});
      this.#release(task.id, run);
      throw error;
    }
    // Stopped, or its folder taken back, while it was starting: it must not go on unseen.
    if (run.stopping || this.closing || !this.roots(task.childSessionId)) {
      run.stopping = true;
      void run.dispose().catch(() => {});
      throw Error('任务在启动时被停止，或产出文件夹的授权已经收回');
    }
    return {id: task.id, status: 'running', output};
  }

  /** The files and folders this Session may use now; undefined: none. */
  roots(sessionId) {
    const task = this.list().find(t => t.childSessionId === sessionId);
    if (!task || task.status !== 'running' || this.runs.get(task.id)?.stopping || Date.parse(task.expiresAt) <= this.now() || !unchanged(task.output) || !this.#mayWrite(task.output, task.workspace)) return undefined;
    return {read: [...task.inputs.filter(unchanged), task.output], write: [task.output]};
  }

  /** The task as the Host recorded it. The Executor's last message may arrive a moment before its files are listed. */
  async result(id, waitMs = 3000) {
    const run = this.runs.get(this.get(id).id);
    if (run) await atMost(run.ended, waitMs);
    return this.get(id);
  }

  /** What a check of this task can go by; undefined when there is no such task. */
  reviewable(id) {
    const task = this.list().find(t => t.id === id);
    if (!task) return undefined;
    if (task.status !== 'finished') throw Error('Only a run that went through can be checked');
    return {title: task.title, endedAt: task.endedAt, report: task.report ?? '', records: contents(task.files ?? [], task.output), verification: task.verification};
  }
  /** Runs that went through since then and that nobody has judged. */
  unreviewed(since) { return this.list().filter(t => t.status === 'finished' && !t.verification && Date.parse(t.endedAt) >= since).map(({id, title, endedAt}) => ({id, title, endedAt})); }
  setVerification(id, verification) { this.#update(this.get(id).id, {verification}); }

  /** Closes access first: the Host waits for the model to react, which can take long. */
  async cancel(id, waitMs = 10000) {
    const run = this.runs.get(this.get(id).id);
    if (!run) throw Error('This task is not running');
    run.stop();
    if (!await atMost(Promise.all([run.dispose(), run.ended]), waitMs)) throw Error('The Executor has no access to files any more but has not stopped yet');
    return this.get(id);
  }

  close() { this.closing = true; for (const run of this.runs.values()) run.stop(); }

  #plan(request, workspace) {
    const title = text(request.title, 'title', MAX_TITLE).replace(/[\p{Cc}\p{Cf}]+/gu, ' '), goal = text(request.goal, 'goal', MAX_TEXT), acceptance = text(request.acceptance, 'acceptance', MAX_TEXT);
    const {inputs = [], output} = request;
    if (!Array.isArray(inputs) || inputs.length > MAX_INPUTS || inputs.some(i => typeof i !== 'string' || !i)) throw Error(`inputs must be up to ${MAX_INPUTS} paths`);
    if (output !== undefined && (typeof output !== 'string' || !output)) throw Error('output must be a folder path');
    if (this.runs.size >= MAX_RUNNING) throw Error(`At most ${MAX_RUNNING} tasks can run at a time`);
    const real = [...new Set(inputs.map(input => {
      let place;
      try { place = fs.realpathSync.native(path.resolve(workspace, input)); } catch { throw Error('Input does not exist: ' + input); }
      const reason = this.#reason(place, workspace);
      if (reason) throw Error(`This input cannot be handed over, ${reason}: ${input}`);
      return place;
    }))];
    const folder = title.replace(/[\\/:*?"<>|]+/g, '-').replace(/^[. ]+|[. ]+$/g, '') || 'task';
    const target = futurePath(path.resolve(workspace, output ?? `${folder}-${randomUUID().slice(0, 4)}`)), fresh = !!target && !fs.existsSync(target);
    if (!target || !this.#mayWrite(target, workspace)) throw Error('The output folder is outside the workspace and not granted; ask for it with work_grant first: ' + output);
    if (!fresh && !fs.statSync(target).isDirectory()) throw Error('output must be a folder: ' + output);
    if ([...this.runs.values()].some(run => within(target, [run.output]) || within(run.output, [target]))) throw Error('The output folder is in use by another task');
    return {title, goal, acceptance, inputs: real, output: target, fresh};
  }

  #reason(place, workspace, below = true) {
    // The workspace lies inside the protected Home of the installation; what holds the workspace does not protect it from its own character.
    if (within(place, [workspace])) return protectedReason(place, {home: null, protect: this.protect.filter(p => !isInside(workspace, p)), below});
    return protectedReason(place, {home: this.home, protect: this.protect, below});
  }

  /** Never more than the character itself may write without asking again. A folder still to be made is judged by the one it will be made in. */
  #mayWrite(folder, workspace) {
    if (!within(folder, [workspace, ...this.writable()])) return false;
    let existing = folder;
    while (!fs.existsSync(existing)) existing = path.dirname(existing);
    return !this.#reason(existing, workspace, existing === folder);
  }

  async #finish(task, before, {stopReason, output}, run) {
    let listed = {files: null};
    try { listed = await changes(before, task.output); } catch { /* the folder is gone or unreadable: no list, and the page says so */ }
    // Recorded before the folder is free for another task. A Host that is stopping records nothing: the next one says interrupted.
    if (!this.closing) {
      const report = (output ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n').slice(0, MAX_REPORT);
      // Access ended when it was stopped, so a "completed" that came in after that is none.
      this.#update(task.id, {status: run.stopping ? 'cancelled' : ENDS[stopReason] ?? 'failed', endedAt: this.#at(), report, files: listed.files, unlisted: listed.unlisted ?? 0});
    }
    this.#release(task.id, run);
  }
  #release(id, run) { this.runs.delete(id); run.end(); }

  #at() { return new Date(this.now()).toISOString(); }
  #update(id, change) { this.#save(this.records.map(t => (t.id === id ? {...t, ...change} : t))); }
  #save(records) {
    const old = new Set(records.filter(t => t.status !== 'running').slice(0, -KEEP_ENDED)), kept = records.filter(t => !old.has(t));
    saveJson(this.file, {version: 1, tasks: kept});
    this.records = kept;
  }
}

function brief({title, goal, acceptance, inputs, output}) {
  return [`任务：${title}`, `目标：\n${goal}`, `可以读取：\n${inputs.map(i => '- ' + i).join('\n') || '- 没有另外的材料，只有产出文件夹'}`,
    `产出文件夹（也是你的工作目录，只能在这里新建、修改和删除）：\n- ${output}`, `验收条件：\n${acceptance}`].join('\n\n');
}

function valid(t) {
  return t !== null && typeof t === 'object' && ['id', 'characterId', 'childSessionId', 'title', 'output', 'workspace', 'status', 'startedAt', 'expiresAt'].every(key => typeof t[key] === 'string')
    && Number.isFinite(Date.parse(t.expiresAt)) && Array.isArray(t.inputs) && t.inputs.every(i => typeof i === 'string');
}

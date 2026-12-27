// Tasks the character hands to the Executor: one folder to write, named files
// and folders to read, nothing else. The binding is stored before the Executor
// starts and every file operation asks roots() again, so an ended task, a
// withdrawn grant or an exchanged folder closes access at once.
//
// A start may never answer. What waits for it waits for the end of the run as
// well, so a stop, a withdrawn grant or the time limit settles it at once; an
// Executor that appears afterwards is disposed of and changes nothing.
//
// A run is starting, running or settling (its files are being listed), then it
// is over. Only the start needs the record on disk. How a run ended is a fact
// whether or not it can be written: it counts in memory at once, frees slot,
// folder and access, and is written as soon as the disk allows (`unsaved`).
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {futurePath, isInside, protectedReason, within} from './paths.mjs';
import {changes, contents, snapshot} from './output-files.mjs';
import {saveJson} from './json-file.mjs';

const MAX_RUNNING = 3, MAX_INPUTS = 20, KEEP_ENDED = 50, MAX_TITLE = 60, MAX_TEXT = 8000, MAX_REPORT = 4000, MAX_RUN_MS = 24 * 3600000, GRACE_MS = 30000, START_MS = 120000, RETRY_MS = 30000;
const ENDS = {completed: 'finished', aborted: 'cancelled'};

function text(value, name, max) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean || clean.length > max) throw Error(`${name} must be 1 to ${max} characters`);
  return clean;
}
const unchanged = place => { try { return fs.realpathSync.native(place) === place; } catch { return false; } };

const removeEmpty = folders => { for (const folder of folders) try { fs.rmdirSync(folder); } catch { break; } };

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
   *   writable: the folders granted to the character now; graceMs: how long an Executor may take to end after it was stopped; startMs: how long its start may take;
   *   retryMs: between two attempts to write a record that could not be written
   */
  constructor(parts) {
    Object.assign(this, {now: Date.now, maxRunMs: MAX_RUN_MS, graceMs: GRACE_MS, startMs: START_MS, retryMs: RETRY_MS, ...parts, records: [], spentKeys: [], runs: new Map(), broken: false, unsaved: false, closing: false, held: () => false});
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.tasks) || !saved.tasks.every(valid) || !texts(saved.spent)) throw Error('Unknown format');
      this.records = saved.tasks;
      this.spentKeys = saved.spent ?? [];
    } catch (error) { this.broken = error.code !== 'ENOENT'; }
    // Whatever ran in an earlier Host process is over; the Executor does not go on by itself.
    if (this.records.some(t => t.status === 'running')) this.#settle(this.records.map(t => (t.status === 'running' ? {...t, status: 'interrupted', endedAt: this.#at()} : t)));
  }

  list() { return this.records.filter(t => t.characterId === this.characterId); }
  /** What a run does now: 'starting', 'running' or 'settling'; undefined once it is over. */
  phase(id) { return this.runs.get(id)?.phase; }
  get(id) { const task = this.list().find(t => t.id === id); if (!task) throw Error('No such task'); return task; }

  async delegate(parent, request, {workspace, signal}) {
    if (this.broken) throw Error('The record of tasks is unreadable; nothing can be handed over');
    if (this.closing || this.held()) throw Error('正在切换角色，不再接新任务');
    const {title, goal, acceptance, inputs, output, created} = this.#plan(request, workspace);
    const task = {id: randomUUID(), characterId: this.characterId, childSessionId: randomUUID(), parentSessionId: parent.id, title, goal, acceptance, inputs, output, workspace,
      status: 'running', startedAt: this.#at(), expiresAt: new Date(this.now() + this.maxRunMs).toISOString(), endedAt: null, report: null, files: null, unlisted: 0};
    // Taken in the same step as the check, before anything is awaited: a second start already sees this one.
    const stop = new AbortController(), run = {output, phase: 'starting', stopping: false, before: null, timers: []};
    run.ended = new Promise(resolve => { run.end = resolve; });
    run.stop = () => {
      if (run.stopping || run.phase === 'settling') return;
      run.stopping = true;
      const {phase} = run;
      stop.abort();
      // Nothing runs yet that could need time to end.
      if (phase === 'starting') return void this.#finish(task, {stopReason: 'aborted', output: []}, run);
      // It has no access any more. One that never answers must not hold slot, folder and character switch for good.
      this.#later(run, this.graceMs, () => this.#finish(task, {stopReason: 'aborted', output: []}, run));
    };
    this.runs.set(task.id, run);
    let starting;
    try {
      fs.mkdirSync(output, {recursive: true});
      run.before = snapshot(output);
      this.#save([...this.records, task]);
      run.created = created;
      starting = Promise.resolve().then(() => stop.signal.throwIfAborted() ?? this.start({childId: task.childSessionId, parent, cwd: output, label: title, prompt: brief(task), signal: signal ? AbortSignal.any([signal, stop.signal]) : stop.signal}));
    } catch (error) {
      removeEmpty(created);
      this.#release(task.id, run);
      throw error;
    }
    run.dispose = () => run.gone ??= starting.then(s => s.dispose(), () => {});
    this.#later(run, this.maxRunMs, () => { run.stop(); return run.dispose(); });
    let late = false;
    this.#later(run, this.startMs, () => { if (run.phase !== 'starting') return undefined; late = true; const done = this.#finish(task, {stopReason: 'error', output: []}, run); stop.abort(); return done; });
    signal?.addEventListener('abort', run.stop, {once: true});
    if (signal?.aborted) run.stop();
    let started, failure;
    try { started = await Promise.race([starting, run.ended]); } catch (error) { failure = error; }
    signal?.removeEventListener('abort', run.stop);
    // Stopped, or its folder taken back, while it was starting: it must not go on unseen.
    if (started && run.phase === 'starting' && !this.roots(task.childSessionId)) run.stop();
    if (started && run.phase === 'starting') {
      run.phase = 'running';
      void started.result.catch(() => ({stopReason: 'error', output: []})).then(result => this.#finish(task, result, run));
      return {id: task.id, status: 'running', output};
    }
    if (failure) void this.#finish(task, {stopReason: 'error', output: []}, run);
    starting.then(s => { s.result.catch(() => {}); return run.dispose(); }).catch(() => {});
    await run.ended;
    if (late) throw Error(`Executor 在 ${Math.ceil(this.startMs / 1000)} 秒内没有启动，任务没有执行`);
    if (failure && !run.stopping) throw failure;
    throw Error('任务在启动时被停止，或产出文件夹的授权已经收回');
  }

  /** A grant was taken back. A start that may no longer write ends now, not when it answers. */
  recheck() { for (const task of this.list()) if (this.phase(task.id) === 'starting' && !this.roots(task.childSessionId)) this.runs.get(task.id).stop(); }

  /** The files and folders this Session may use now; undefined: none. */
  roots(sessionId) {
    const task = this.list().find(t => t.childSessionId === sessionId);
    if (!task || task.status !== 'running' || this.runs.get(task.id)?.stopping || this.phase(task.id) === 'settling' || Date.parse(task.expiresAt) <= this.now() || !unchanged(task.output) || !this.#mayWrite(task.output, task.workspace)) return undefined;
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
    return {title: task.title, endedAt: task.endedAt, report: task.report ?? '', records: contents(task.files ?? [], task.output), verification: task.verification, judged: task.judged, experience: task.experience};
  }
  /** Every kept run that went through, with the verdict on it. */
  finished() { return this.list().filter(t => t.status === 'finished').map(({id, title, endedAt, verification, judged}) => ({id, title, endedAt, verification, judged})); }
  /** The title of every kept task, whatever became of it. */
  names() { return this.list().map(t => t.title); }
  /** The Owner's messages used up by tasks that are no longer kept. */
  spent() { return this.spentKeys; }
  /** The verdict, the messages it took and what memory still has to do: one write, or nothing (review.mjs). */
  setVerification(id, verification, {judged, experience} = {}) { this.#save(this.#with(this.get(id).id, {verification, judged, experience})); }
  /** What is left for memory after the verdict of that moment; a later verdict has its own. */
  setExperience(id, at, experience) { if (this.get(id).verification?.at === at) this.#save(this.#with(id, {experience})); }
  /** Verdicts that long-term memory has not followed yet. */
  unsettled() { return this.list().filter(t => t.experience?.pending).map(({id, title, verification, experience}) => ({id, title, verification, experience})); }

  /** Closes access first: the Host waits for the model to react, which can take long. */
  async cancel(id, waitMs = 10000) {
    const run = this.runs.get(this.get(id).id);
    if (!run) throw Error('This task is not running');
    // One that has not started has nothing to dispose of yet; delegate() does it if it ever comes.
    const started = run.phase !== 'starting';
    run.stop();
    // What is settling already ended by itself: its result stands.
    if (!await atMost(Promise.all([started && run.stopping && !run.over ? run.dispose() : undefined, run.ended]), waitMs)) throw Error(`The Executor has no access to files any more but has not stopped yet; it is given up after ${Math.ceil(this.graceMs / 1000)} seconds`);
    return this.get(id);
  }

  close() {
    this.closing = true;
    clearTimeout(this.retry);
    if (this.unsaved) try { this.#save(this.records); } catch { /* the next Host finds it running and says interrupted */ }
    for (const run of this.runs.values()) run.stop();
  }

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
    const target = futurePath(path.resolve(workspace, output ?? `${folder}-${randomUUID().slice(0, 4)}`));
    if (!target || !this.#mayWrite(target, workspace)) throw Error('The output folder is outside the workspace and not granted; ask for it with work_grant first: ' + output);
    const created = []; // innermost first
    for (let folder = target; !fs.existsSync(folder); folder = path.dirname(folder)) created.push(folder);
    if (!created.length && !fs.statSync(target).isDirectory()) throw Error('output must be a folder: ' + output);
    if ([...this.runs.values()].some(run => within(target, [run.output]) || within(run.output, [target]))) throw Error('The output folder is in use by another task');
    return {title, goal, acceptance, inputs: real, output: target, created};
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

  async #finish(task, {stopReason, output}, run) {
    if (run.over || run.phase === 'settling') return; // given up before, and what comes in now changes nothing
    // Access ended when it was stopped, so a "completed" that came in after that is none. A stop after this moment is too late.
    const status = run.stopping ? 'cancelled' : ENDS[stopReason] ?? 'failed';
    const started = run.phase !== 'starting';
    run.phase = 'settling';
    let listed = {files: null}, report = '';
    try { report = (output ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n').slice(0, MAX_REPORT); } catch { /* no readable report */ }
    try { listed = await changes(run.before, task.output); } catch { /* the folder is gone or unreadable: no list, and the page says so */ }
    // Recorded before the folder is free for another task. A Host that is stopping records nothing: the next one says interrupted.
    if (!this.closing) this.#settle(this.#with(task.id, {status, endedAt: this.#at(), report, files: listed.files, unlisted: listed.unlisted ?? 0}));
    // Only what was made for this task, only while it is empty, and before another task can have the folder.
    if (!started) removeEmpty(run.created);
    this.#release(task.id, run);
  }
  #release(id, run) { run.over = true; run.timers.forEach(clearTimeout); this.runs.delete(id); run.end(); }
  #later(run, ms, act) {
    const timer = setTimeout(() => void Promise.resolve(act()).catch(() => {}), ms);
    timer.unref();
    run.timers.push(timer);
  }

  #at() { return new Date(this.now()).toISOString(); }
  #with(id, change) { return this.records.map(t => (t.id === id ? {...t, ...change} : t)); }
  /** Something that is to happen: only once it is on disk. */
  #save(records) {
    const ended = records.filter(t => t.status !== 'running'), old = new Set(ended.slice(0, -KEEP_ENDED).filter(t => !t.experience?.pending)), kept = records.filter(t => !old.has(t));
    // A message stays used when its task goes, for good: 32 characters for each verdict the Owner ever typed.
    const spentKeys = [...this.spentKeys, ...[...old].flatMap(t => t.judged ?? [t.verification?.message?.messageId].filter(Boolean))];
    saveJson(this.file, {version: 1, tasks: kept, ...(spentKeys.length ? {spent: spentKeys} : {})});
    this.records = kept;
    this.spentKeys = spentKeys;
    this.unsaved = false;
  }
  /** Something that has happened: it counts at once, and is written now or later. */
  #settle(records) {
    this.records = records;
    try { this.#save(records); } catch (error) {
      if (!this.unsaved) this.warn?.('The record of handed-over tasks could not be written and is kept in memory: ' + (error.code ?? error.message));
      this.unsaved = true;
      clearTimeout(this.retry);
      if (!this.closing) (this.retry = setTimeout(() => { if (this.unsaved) this.#settle(this.records); }, this.retryMs)).unref();
    }
  }
}

function brief({title, goal, acceptance, inputs, output}) {
  return [`任务：${title}`, `目标：\n${goal}`, `可以读取：\n${inputs.map(i => '- ' + i).join('\n') || '- 没有另外的材料，只有产出文件夹'}`,
    `产出文件夹（也是你的工作目录，只能在这里新建、修改和删除）：\n- ${output}`, `验收条件：\n${acceptance}`].join('\n\n');
}

const texts = list => list === undefined || (Array.isArray(list) && list.every(x => typeof x === 'string'));
function valid(t) {
  return t !== null && typeof t === 'object' && ['id', 'characterId', 'childSessionId', 'title', 'output', 'workspace', 'status', 'startedAt', 'expiresAt'].every(key => typeof t[key] === 'string')
    && Number.isFinite(Date.parse(t.expiresAt)) && Array.isArray(t.inputs) && t.inputs.every(i => typeof i === 'string') && texts(t.judged);
}

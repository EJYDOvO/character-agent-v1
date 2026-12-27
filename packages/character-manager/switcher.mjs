// What happens to running work when the Owner switches the character. The Owner
// sees what is running and chooses: wait for it, or stop it. The request to the
// watchdog is written only when nothing runs any more. A wait is kept on disk,
// so it goes on after a Host restart, and ends by itself after a day.
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {currentId} from './registry.mjs';
import {readJsonFile, writeJsonAtomic} from './compiled.mjs';
import {RESULT_FILE, checkSwitch, isPending, requestSwitch} from './switch.mjs';

export const WAIT_FILE = 'character-switch-wait.json';
export const WAIT_MS = 24 * 60 * 60 * 1000;
// The last results get this long to reach QQ before the Host stops.
export const DELIVERY_MS = 2 * 60 * 1000;
// The Host stops within moments of the request. Until then no new task may start, but a request nobody carries out blocks no longer than this.
export const HOLD_MS = 5 * 60 * 1000;

const revisionOf = tasks => createHash('sha256').update(JSON.stringify(tasks.map(t => `${t.kind}:${t.id}`).sort())).digest('hex').slice(0, 16);

export class Switcher {
  /**
   * @param {{root: string, maintenanceDirectory: string, featuresFile: string, now?: () => number, work: {
   *   tasks: () => Promise<{kind: string, id: string, title: string, startedAt: string|null}[]>, stop: () => Promise<void>,
   *   hold: (held: () => boolean) => void, reminders: () => Promise<{id: string, title: string|null, nextAt: string}[]>, pendingOutbox: () => number}}} parts
   */
  constructor({root, maintenanceDirectory, featuresFile, now = Date.now, work}) {
    Object.assign(this, {options: {root, maintenanceDirectory, featuresFile}, now, work, chain: Promise.resolve(), idleSince: undefined, problem: undefined});
    this.file = path.join(maintenanceDirectory, WAIT_FILE);
  }

  /** What a switch would interrupt or leave behind. `revision` names the running work the Owner saw. */
  async preflight() {
    const [tasks, reminders] = await Promise.all([this.work.tasks(), this.work.reminders()]);
    return {tasks, reminders, pendingOutbox: this.work.pendingOutbox(), revision: revisionOf(tasks), waiting: this.waiting()};
  }

  /** The switch that waits for running work, or null. */
  waiting() {
    const wait = this.#read();
    return wait && {target: wait.target, requestedAt: wait.requestedAt, expiresAt: wait.expiresAt, ...(this.problem ? {problem: this.problem} : {})};
  }

  /** @param {{id: string, revision: string, policy?: 'wait'|'cancel'}} request */
  switch({id, revision, policy}) {
    return this.#serial(async () => {
      if (policy !== undefined && !['wait', 'cancel'].includes(policy)) throw new Error('切换方式只能是等待完成或停止任务。');
      // Refusals come first: nothing is stopped for a switch that cannot happen.
      const {previous} = checkSwitch(this.#target(id));
      const tasks = await this.work.tasks();
      if (revision !== revisionOf(tasks)) throw new Error('运行中的任务刚刚有变化，请重新查看后再选（Revision conflict）。');
      if (tasks.length && policy === undefined) throw new Error('有任务正在运行，请选择等待完成或停止它们。');
      if (tasks.length && policy === 'wait') {
        const at = this.now(), wait = {target: id, previous, requestedAt: at, expiresAt: at + WAIT_MS, nonce: randomUUID()};
        this.problem = this.idleSince = undefined;
        writeJsonAtomic(this.file, wait);
        return {status: 'waiting', target: id, expiresAt: wait.expiresAt};
      }
      if (tasks.length) {
        this.work.hold(() => true);
        try {
          await this.work.stop();
          if ((await this.work.tasks()).length) throw new Error('还有任务没有停下来，没有切换。请稍后再试。');
        } catch (error) { this.work.hold(() => false); throw error; }
      }
      const request = this.#request(id);
      this.#clear();
      return {status: 'requested', ...request};
    });
  }

  /** Gives up a waiting switch. Running work goes on. */
  cancelWait() {
    return this.#serial(() => {
      const had = this.#read() !== null;
      this.#clear();
      return {ok: had};
    });
  }

  /** Looks at a waiting switch; called every few seconds. */
  tick() {
    return this.#serial(async () => {
      const wait = this.#read(), {root, maintenanceDirectory} = this.options, now = this.now();
      if (!wait) return;
      // Switched in another way meanwhile, or this is the target after the switch.
      if (currentId(root) !== wait.previous) return this.#clear();
      if (now >= wait.expiresAt) {
        writeJsonAtomic(path.join(maintenanceDirectory, RESULT_FILE), {at: now, ok: false, target: wait.target, nonce: wait.nonce, reason: '等待超过 24 小时，已取消'});
        return this.#clear();
      }
      if ((await this.work.tasks()).length) { this.idleSince = undefined; return; }
      this.idleSince ??= now;
      if (this.work.pendingOutbox() > 0 && now - this.idleSince < DELIVERY_MS) return;
      // The watchdog may be back in a moment, so a refusal is shown and tried again.
      try { this.#request(wait.target); } catch (error) { this.problem = error.message; return; }
      this.#clear();
    });
  }

  #request(id) {
    try {
      const request = requestSwitch(this.#target(id));
      this.work.hold(() => this.now() - request.requestedAt < HOLD_MS && isPending(this.options.maintenanceDirectory));
      return request;
    } catch (error) { this.work.hold(() => false); throw error; }
  }
  #target(target) { return {...this.options, target, now: this.now()}; }
  #clear() { this.problem = this.idleSince = undefined; fs.rmSync(this.file, {force: true}); }
  #serial(work) { const run = this.chain.then(work); this.chain = run.catch(() => {}); return run; }
  // A file that cannot be used is no request: nobody is switched by accident.
  #read() {
    let wait;
    try { wait = readJsonFile(this.file); } catch { return null; }
    return wait && typeof wait.target === 'string' && typeof wait.previous === 'string' && Number.isFinite(wait.expiresAt) ? wait : null;
  }
}

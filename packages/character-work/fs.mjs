// The file service of the Executor Preset. The Preset isolates `fs` and mounts
// the native file tools on this service, so every read and write of theirs asks
// here first. The native reading methods do not say who reads; the task comes
// from the tools/execute wrapper through AsyncLocalStorage. No task: no file.
import LocalFileSystem from '@deepseek-ai/dsh-fs-local';
import {FsError} from '@deepseek-ai/dsh-fs';
import {AsyncLocalStorage} from 'node:async_hooks';
import path from 'node:path';
import {within} from './paths.mjs';

const READ = ['stat', 'readText', 'streamText', 'readBytes', 'readByteRange', 'listDir', 'watch'], WRITE = ['writeText', 'writeBytes', 'editText', 'patchText', 'deleteFile'];
// Names of files without opening them, and the locks around the calls below.
const HARMLESS = ['constructor', 'processPath', 'processPathFromHostPath', 'fileUrl', 'contains', 'withLock', 'withLocks'];
const OWN = ['resolve', 'lstat', 'moveFile'];

export default class TaskFileSystem extends LocalFileSystem {
  static Config = undefined;
  static inject = ['tools', 'workingDirectory', 'characterWork'];

  constructor(ctx) {
    // Relative paths come with the Session's folder; one that does not is looked for at the root and refused.
    super(ctx, {cwd: path.parse(process.cwd()).root, diffBasisMaxBytes: 10 * 1024 * 1024});
    // A later DSH may read or write in a new way. Not knowing it, the Executor does not start.
    const known = new Set([...READ, ...WRITE, ...HARMLESS, ...OWN]), unknown = [];
    for (let p = LocalFileSystem.prototype; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
      if (!Object.hasOwn(p, 'resolve')) break; // the general service classes above the file service
      unknown.push(...Object.getOwnPropertyNames(p).filter(name => !known.has(name)));
    }
    if (unknown.length) throw Error('The file service of this DSH has methods that were not reviewed: ' + unknown.join(', '));
    const work = ctx.get('characterWork');
    this.call = new AsyncLocalStorage();
    ctx.on('tools/execute', (exec, next) => this.call.run(() => work.rootsOf(exec.agent?.id), async () => {
      if (exec.host !== undefined) deny('on another machine');
      // The search tools start ripgrep themselves and never ask this service.
      if (exec.name === 'glob' || exec.name === 'grep') {
        if (!exec.agent) deny('without a task');
        const {path: where} = exec.arguments ?? {};
        if (where !== undefined && typeof where !== 'string') deny('at an unknown place');
        this.allow(path.resolve(await ctx.workingDirectory.ensure(exec.agent, exec.signal), where ?? '.'), 'read');
      }
      return next();
    }));
  }

  allow(file, access) {
    const roots = this.call.getStore()?.();
    if (!roots) deny('without a running task');
    let ok = false;
    try { ok = within(file, roots[access]); } catch { /* unreadable: not inside */ }
    if (!ok) deny(access === 'read' ? 'outside the files of this task' : 'outside the output folder of this task');
  }

  async resolve(file, options) {
    if (!this.call.getStore()?.()) deny('without a running task');
    const target = await super.resolve(file, options);
    this.allow(this.processPath(target), 'read');
    return target;
  }
  async lstat(file, options, signal) { await this.resolve(file, {...options, signal}); return super.lstat(file, options, signal); }
  async moveFile(from, to, ...rest) { this.allow(this.processPath(from), 'write'); this.allow(this.processPath(to), 'write'); return super.moveFile(from, to, ...rest); }
}

function deny(where) { throw new FsError(`WORK_SCOPE_DENIED: file access ${where} is refused. Report needs_input and name what is missing.`, 'FS_PERMISSION_DENIED'); }

for (const [names, access] of [[READ, 'read'], [WRITE, 'write']]) for (const name of names) {
  Object.defineProperty(TaskFileSystem.prototype, name, {configurable: true, writable: true, async value(target, ...rest) {
    this.allow(this.processPath(target), access);
    return LocalFileSystem.prototype[name].call(this, target, ...rest);
  }});
}

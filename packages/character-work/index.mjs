// Host plugin: folders the Owner lets this character write, kept across
// restarts. Provides `characterWork` and, with a Web listener, the Owner page's
// operations. The model's tools are a Preset plugin of their own (tools.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Grants} from './grants.mjs';
import {WorkService} from './service.mjs';
import {WorkTasks} from './tasks.mjs';

export const name = 'character-work';
export const inject = ['characterIdentity', 'sandboxPolicy', 'approval', 'subagents'];
const API_PATH = '/character-work/api', EXECUTOR = 'worker-executor';

/**
 * @param {object} ctx
 * @param {{directory: string, protect?: string[]}} config
 *   directory: data of the running character; protect: files and folders that no grant may reach
 */
export function apply(ctx, config = {}) {
  const {directory, protect = []} = config;
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw Error('Invalid character work option: directory');
  if (!Array.isArray(protect) || protect.some(place => typeof place !== 'string' || !path.isAbsolute(place))) throw Error('Invalid character work option: protect');
  const {characterId} = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (typeof characterId !== 'string' || !characterId) throw Error('The character binding names no character');
  const places = {home: os.homedir(), protect: [...protect, directory, ...(process.env.DSH_HOME ? [path.resolve(process.env.DSH_HOME)] : [])]};
  const grants = new Grants({file: path.join(directory, 'work-grants.json'), characterId, ...places});
  const tasks = new WorkTasks({
    file: path.join(directory, 'work-tasks.json'), characterId, ...places, writable: () => grants.writable(),
    start: ({childId, parent, cwd, label, prompt, signal}) => ctx.subagents.startActivation({provider: 'spawn', agentPreset: EXECUTOR, childId, parent, cwd, label, prompt: [{type: 'text', text: prompt}], signal, delivery: 'parent', maxDepth: 1}),
  });
  tasks.warn = text => ctx.logger?.warn(text);
  if (tasks.unsaved) tasks.warn('The record of handed-over tasks could not be written and is kept in memory');
  ctx.effect(() => () => tasks.close());
  if (tasks.broken) ctx.logger?.warn('The record of handed-over tasks is unreadable; the Executor gets no file');
  if (grants.broken) ctx.logger?.warn('The record of folder grants is unreadable; no folder is granted');
  const service = new WorkService({
    grants, tasks, workspaceOf: session => ctx.sandboxPolicy.resolve({session}).workspaceRoot, identity: ctx.get('characterIdentity'), approval: ctx.get('approval'),
    memory: () => ctx.get('characterMemory'), background: () => ctx.get('longTasks'),
    register: (session, folder) => ctx.sandboxPolicy.registerWritableRoot(session, folder),
  });
  service.warn = text => ctx.logger?.warn(text);
  ctx.inject(['characterMemory'], inner => { const memory = inner.get('characterMemory'); inner.effect(() => { memory.followVerdicts(() => service.unsettled()); return () => memory.followVerdicts(null); }); });
  ctx.on('agent/disposed', ({agent}) => service.forget(agent));
  ctx.provide('characterWork', service);

  ctx.inject(['webServer', 'connection', 'connection.authentication', 'ownerHttp'], web => {
    if (!['127.0.0.1', '::1'].includes(web.webServer.host)) return;
    let closed = false;
    const handler = web.ownerHttp.handler({
      connection: web.connection, origin: () => web.webServer.getOrigin(), path: API_PATH, maxBytes: 4096, isClosed: () => closed,
      dispatch: request => service.dispatch(request), unavailable: 'Folder grants unavailable', code: 'work',
      failure: error => (/Revision conflict|not in force|not running|No such task/.test(error.message) ? {status: 409, message: '这一项已经变了，请刷新后再试。'} : {status: 400, message: 'Request could not be answered'}),
    });
    web.effect(() => {
      const release = web.webServer.register({kind: 'prefix', path: '/character-work', auth: 'required', handler});
      return () => { closed = true; release(); };
    });
  });
}

// Host plugin: the read-only status and usage of this Character installation,
// and the Owner's management page at /character/. It registers no tool and no
// writable operation of its own.
import fs from 'node:fs';
import path from 'node:path';
import {backgroundUsage} from './background.mjs';
import {consoleHttp} from './http.mjs';
import {sessionOwners} from './owners.mjs';
import {statusReader} from './status.mjs';
import {summarize, usageProjection, usageReader} from './usage.mjs';

export const name = 'character-console';
export const inject = ['sessions', 'sessionData', 'sessionPersistence', 'sessionProjections'];

/**
 * @param {object} ctx
 * @param {{directory: string, root?: string, rolePresets?: string[], timeZone?: string}} config
 *   directory: data of the running character; root: parent of all characters (character manager only)
 */
export async function apply(ctx, config = {}) {
  const {directory, root, rolePresets = [], timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone} = config;
  for (const [key, value] of Object.entries({directory, ...(root === undefined ? {} : {root})})) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error(`Invalid character console option: ${key}`);
  }
  if (!Array.isArray(rolePresets) || rolePresets.some(id => typeof id !== 'string' || !id)) throw Error('Invalid character console option: rolePresets');
  summarize([], {timeZone}); // refuses an unknown zone at start, not on the first read

  const projection = await ctx.sessionProjections.register(usageProjection);
  const reader = usageReader({
    stateOf: session => projection.stateOf(session), sessions: ctx.sessions, persistence: ctx.sessionPersistence, sessionData: ctx.sessionData,
    attribution: () => ({owners: sessionOwners({directory, root}), works: ctx.get('characterWork')?.sessionTasks?.() ?? new Map(), tasks: ctx.get('longTasks')?.sessionTasks() ?? new Map(), rolePresets: new Set(rolePresets)}),
  });
  const background = backgroundUsage({
    file: path.join(root ?? directory, 'background-usage.sqlite'), warn: text => ctx.logger?.warn(text),
    character: () => JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8').replace(/^\uFEFF/, '')).characterId,
  });
  ctx.effect(() => () => background.close());
  ctx.on('llm/stream', background.watch, {global: true}); // the LLM service dispatches outside this plugin's scope
  async function read() {
    const {rows, ...coverage} = await reader.read(), outside = background.rows();
    return {rows: [...rows, ...(outside ?? [])], ...coverage, backgroundMissing: outside === null};
  }
  const service = Object.freeze({
    status: statusReader({startedAt: performance.timeOrigin, timeZone, identity: () => ctx.get('characterIdentity'), longTasks: () => ctx.get('longTasks'), usage: read}),
    /** Daily usage rows; `from` and `to` are inclusive YYYY-MM-DD days in `timeZone`. */
    async usage({from, to} = {}) {
      for (const day of [from, to]) if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid usage date');
      const {rows, ...coverage} = await read();
      return {timeZone, ...coverage, ...summarize(rows, {timeZone, from, to})};
    },
  });
  ctx.provide('characterConsole', service);

  // The page needs the Web listener; without one the service still works.
  ctx.inject(['webServer', 'connection', 'connection.authentication', 'ownerHttp'], web => {
    if (!['127.0.0.1', '::1'].includes(web.webServer.host)) { web.logger?.warn('The character page needs a loopback Web listener and is not served'); return; }
    let closed = false;
    const handler = consoleHttp({ownerHttp: web.ownerHttp.handler, connection: web.connection, origin: () => web.webServer.getOrigin(), service, isClosed: () => closed});
    web.effect(() => {
      const release = web.webServer.register({kind: 'prefix', path: '/character', auth: 'required', handler});
      return () => { closed = true; release(); };
    });
  });
}

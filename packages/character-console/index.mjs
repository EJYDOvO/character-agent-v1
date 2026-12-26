// Host plugin: the read-only status and usage of this Character installation,
// for the Owner's management page. It registers no tool, no route and no
// writable operation; the page that serves it authenticates the Owner.
import path from 'node:path';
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
    attribution: () => ({owners: sessionOwners({directory, root}), tasks: ctx.get('longTasks')?.sessionTasks() ?? new Map(), rolePresets: new Set(rolePresets)}),
  });
  ctx.provide('characterConsole', Object.freeze({
    status: statusReader({startedAt: performance.timeOrigin, timeZone, identity: () => ctx.get('characterIdentity'), longTasks: () => ctx.get('longTasks'), usage: reader.read}),
    /** Daily usage rows; `from` and `to` are inclusive YYYY-MM-DD days in `timeZone`. */
    async usage({from, to} = {}) {
      for (const day of [from, to]) if (day !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('Invalid usage date');
      const {rows, ...coverage} = await reader.read();
      return {timeZone, ...coverage, ...summarize(rows, {timeZone, from, to})};
    },
  }));
}

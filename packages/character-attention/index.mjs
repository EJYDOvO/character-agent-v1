// Host plugin: what the character would ask the Owner about, and when. Record
// only. Provides `characterAttention` and, with a Web listener, the Owner
// page's operations. The model's tool is a Preset plugin of its own (tools.mjs).
import fs from 'node:fs';
import path from 'node:path';
import {Intents} from './intents.mjs';
import {AttentionService} from './service.mjs';
import {minuteOf} from './policy.mjs';

export const name = 'character-attention';
export const inject = ['characterIdentity'];
const API_PATH = '/character-attention/api', CHECK_MS = 60000;
// Starting points; real use decides later.
const RULES = {timeZone: undefined, quiet: {from: '23:00', to: '08:00'}, dailyLimit: 2, minIntervalMs: 4 * 3600000, quietAfterTalkMs: 30 * 60000, maxUnanswered: 2};

/** The defaults with the configured changes; anything unknown or impossible stops the plugin. */
export function rulesOf(changes = {}) {
  const rules = {...RULES, ...changes}, bad = key => { throw Error('Invalid character attention rule: ' + key); };
  for (const key of Object.keys(changes)) if (!(key in RULES)) bad(key);
  for (const key of ['dailyLimit', 'minIntervalMs', 'quietAfterTalkMs', 'maxUnanswered']) if (!Number.isSafeInteger(rules[key]) || rules[key] < 0) bad(key);
  try { rules.timeZone = new Intl.DateTimeFormat('en', {timeZone: rules.timeZone}).resolvedOptions().timeZone; } catch { bad('timeZone'); }
  if (rules.quiet !== null) try { minuteOf(rules.quiet.from); minuteOf(rules.quiet.to); } catch { bad('quiet'); }
  return rules;
}

/**
 * @param {object} ctx
 * @param {{directory: string, rules?: object}} config directory: data of the running character
 */
export function apply(ctx, config = {}) {
  const {directory} = config;
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw Error('Invalid character attention option: directory');
  const {characterId} = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (typeof characterId !== 'string' || !characterId) throw Error('The character binding names no character');
  const identity = ctx.get('characterIdentity');
  const intents = new Intents({file: path.join(directory, 'attention-intents.json'), characterId});
  if (intents.broken) ctx.logger?.warn('The record of attention intents is unreadable; nothing is checked');
  const service = new AttentionService({intents, identity, rules: rulesOf(config.rules)});
  // A program check once a minute: no model, no Session, no Schedule entry. Times are
  // stored, so what came due while the Host was off is looked at when it starts.
  const check = () => { try { service.check(); } catch { ctx.logger?.warn('Attention check failed; tried again in a minute'); } };
  ctx.effect(() => identity.onIngress((_trusted, input) => service.heard(input.receivedAt)));
  ctx.effect(() => { check(); const timer = setInterval(check, CHECK_MS); return () => clearInterval(timer); });
  ctx.provide('characterAttention', service);

  ctx.inject(['webServer', 'connection', 'connection.authentication', 'ownerHttp'], web => {
    if (!['127.0.0.1', '::1'].includes(web.webServer.host)) return;
    let closed = false;
    const handler = web.ownerHttp.handler({
      connection: web.connection, origin: () => web.webServer.getOrigin(), path: API_PATH, maxBytes: 4096, isClosed: () => closed,
      dispatch: request => service.dispatch(request), unavailable: 'Attention intents unavailable', code: 'attention',
      failure: error => (/Revision conflict|has ended|No such intent/.test(error.message) ? {status: 409, message: '这一条已经变了，请刷新后再试。'} : {status: 400, message: 'Request could not be answered'}),
    });
    web.effect(() => {
      const release = web.webServer.register({kind: 'prefix', path: '/character-attention', auth: 'required', handler});
      return () => { closed = true; release(); };
    });
  });
}

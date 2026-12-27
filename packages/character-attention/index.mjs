// Host plugin: what the character wants to ask the Owner about, and when it does.
// Provides `characterAttention` and, with a Web listener, the Owner page's
// operations. The model's tool is a Preset plugin of its own (tools.mjs).
import fs from 'node:fs';
import path from 'node:path';
import {ContactTimes} from './contact-times.mjs';
import {Intents} from './intents.mjs';
import {AttentionService, RULES} from './service.mjs';
import {decider, transcript} from './contact.mjs';
import {explorer} from './topics.mjs';
import {minuteOf} from './policy.mjs';

export const name = 'character-attention';
export const inject = ['characterIdentity', 'llm'];
const API_PATH = '/character-attention/api', CHECK_MS = 60000;

/** The defaults with the configured changes; anything unknown or impossible stops the plugin. */
export function rulesOf(changes = {}) {
  const rules = {...RULES, ...changes}, bad = key => { throw Error('Invalid character attention rule: ' + key); };
  for (const key of Object.keys(changes)) if (!(key in RULES)) bad(key);
  for (const key of ['dailyLimit', 'minIntervalMs', 'quietAfterTalkMs', 'maxUnanswered', 'topicAfterTalkMs']) if (!Number.isSafeInteger(rules[key]) || rules[key] < 0) bad(key);
  try { rules.timeZone = new Intl.DateTimeFormat('en', {timeZone: rules.timeZone}).resolvedOptions().timeZone; } catch { bad('timeZone'); }
  if (rules.quiet !== null) try { minuteOf(rules.quiet.from); minuteOf(rules.quiet.to); } catch { bad('quiet'); }
  return rules;
}

/**
 * @param {object} ctx
 * @param {{directory: string, rules?: object, persona?: {prefix?: string, suffix?: string, reminder?: string}, compiledFile?: string, contactTimes?: string}} config
 *   directory: data of the running character; contactTimes: file shared by the characters of the Owner; persona: its text, or compiledFile: where the character manager keeps it
 */
export function apply(ctx, config = {}) {
  const {directory, contactTimes} = config, absolute = value => typeof value === 'string' && path.isAbsolute(value);
  if (!absolute(directory)) throw Error('Invalid character attention option: directory');
  if (contactTimes !== undefined && !absolute(contactTimes)) throw Error('Invalid character attention option: contactTimes');
  const {characterId} = JSON.parse(fs.readFileSync(path.join(directory, 'binding.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (typeof characterId !== 'string' || !characterId) throw Error('The character binding names no character');
  const identity = ctx.get('characterIdentity');
  const intents = new Intents({file: path.join(directory, 'attention-intents.json'), characterId});
  if (intents.broken) ctx.logger?.warn('The record of attention intents is unreadable; nothing is checked');
  const {timeZone} = rulesOf(config.rules);
  let port;
  const live = () => { const id = port.session(); return id ? ctx.get('agents')?.get(id) : undefined; };
  const model = {
    llm: ctx.llm, timeZone, persona: () => personaText(config),
    // The model of the running conversation, else the Host's default.
    route() {
      const own = live()?.session.requestHeader?.()?.config, {provider, model} = own?.provider && own.model ? own : ctx.get('agentDefaultModel')?.currentSelection?.() ?? {};
      if (!provider || !model) throw Error('No model for a contact');
      return {provider, model};
    },
    // After a restart the conversation is on disk until the Owner writes again.
    async talk() {
      const id = port.session(), events = live()?.session.snapshotEvents?.();
      if (events || !id) return transcript(events ?? []);
      const stored = await ctx.get('sessionPersistence').open(id, 'read');
      try { return transcript((await stored.read()).events); } finally { await stored.close(); }
    },
  };
  const explore = explorer({...model,
    work: () => (ctx.get('characterWork')?.tasks.list() ?? []).filter(t => t.status === 'finished' && t.verification?.outcome !== 'failed').slice(-5).map(t => t.title),
    search: async (request, signal) => { const web = ctx.get('web'); if (!web) throw Error('No web service'); return web.search(request, signal); },
  });
  const service = new AttentionService({intents, times: contactTimes && new ContactTimes({file: contactTimes, characterId}), identity, explore, decide: decider(model), rules: {...config.rules, timeZone}, open: allowed => (port = identity.proactive(allowed)), busy: () => live()?.status === 'running'});
  // A program check once a minute, no Schedule entry; a model is asked only when the
  // rules allow a contact. Times are stored, so what came due while the Host was off
  // is looked at when it starts.
  const check = () => void service.check().catch(() => ctx.logger?.warn('Attention check failed; tried again in a minute'));
  ctx.effect(() => identity.onOwnerInput(time => service.heard(time)));
  ctx.effect(() => { check(); const timer = setInterval(check, CHECK_MS); return () => { clearInterval(timer); service.close(); }; });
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

/** The character as its own conversation has it; without it nothing is said. */
function personaText({persona, compiledFile}) {
  const {owner, reminder} = compiledFile ? JSON.parse(fs.readFileSync(compiledFile, 'utf8')) : {owner: persona, reminder: persona?.reminder};
  const text = [owner?.prefix, owner?.suffix, reminder].filter(part => typeof part === 'string' && part.trim()).join('\n\n');
  if (!text) throw Error('No persona for a contact');
  return text;
}

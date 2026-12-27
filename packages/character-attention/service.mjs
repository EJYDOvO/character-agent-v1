// From a stored intent to at most one message: the rules, then the model, then
// the rules again when Identity's Outbox hands the message over. Every step is
// stored before it is taken, so an interrupted one is settled, never repeated.
import {evaluate, minuteOf} from './policy.mjs';
import {localTime} from './contact.mjs';

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const RETRY_MS = 15 * MINUTE, MAX_ASKED = 8, TOLD_MS = 3 * DAY, TOLD = 3;
/** Starting points; real use decides later. */
export const RULES = {timeZone: undefined, quiet: {from: '23:00', to: '08:00'}, dailyLimit: 2, minIntervalMs: 4 * HOUR, quietAfterTalkMs: 30 * MINUTE, maxUnanswered: 2};
// Presets of the same few numbers, nothing else. `custom` has the Owner's own.
const MODES = {silent: {dailyLimit: 0, minIntervalMs: 0}, low: {dailyLimit: 1, minIntervalMs: 20 * HOUR}, natural: {dailyLimit: 2, minIntervalMs: 4 * HOUR}, active: {dailyLimit: 4, minIntervalMs: 2 * HOUR}, custom: {}};
const ENDS = {expired: 'expired', topic_refused: 'dropped'};
const refuse = () => { throw Error('Invalid request'); };
const view = i => ({id: i.id, revision: i.revision, topic: i.topic, note: i.note ?? '', dueAt: i.dueAt, expiresAt: i.expiresAt, status: i.status, attempts: i.attempts, lastReason: i.lastReason, checkedAt: i.checkedAt, text: i.status === 'sent' ? i.text : null, sentAt: i.status === 'sent' ? i.sentAt : null});

export class AttentionService {
  #port; #running; #stop = new AbortController();
  /**
   * @param {{intents: import('./intents.mjs').Intents, rules: object, identity: {forSession: Function, latestInput: Function},
   *   open: (allowed: (eventId: string) => boolean) => object, decide: Function, busy: () => boolean}} parts
   *   rules: configured changes; open: Identity's `proactive`
   */
  constructor({intents, rules, identity, open, decide, busy}) {
    Object.assign(this, {intents, rules, identity, decide, busy, lastInputAt: intents.state.lastInputAt});
    this.#port = open(eventId => this.#allowed(eventId));
  }

  close() { this.#stop.abort(); this.#port.close(); }

  /** The Owner wrote something. Stored with the next check, not on every message. */
  heard(time) { this.lastInputAt = Math.max(time, this.lastInputAt ?? 0); }

  get #settings() { return this.intents.state.settings; }
  #rules() {
    const {mode, quiet, dailyLimit, minIntervalMs} = this.#settings;
    // Configured rules stand above a preset, the Owner's own settings above both.
    return {...RULES, ...MODES[mode], ...this.rules, ...(mode === 'custom' ? {dailyLimit, minIntervalMs} : {}), ...(quiet ? {quiet} : {}), silent: mode === 'silent'};
  }
  #judge(intent) {
    const all = this.intents.list().filter(i => i.id !== intent.id), times = status => all.filter(i => status.includes(i.status) && i.sentAt).map(i => Date.parse(i.sentAt));
    return evaluate({...intent, status: 'pending'}, {...this.#rules(), now: this.intents.now(), lastInputAt: this.lastInputAt, busy: this.busy(),
      contacts: times(['sent', 'sending']), refusedAt: Math.max(0, ...times(['not_sent'])), refusedTopics: this.intents.state.refusedTopics});
  }
  /** Asked by the Outbox at the moment a message is handed over. */
  #allowed(eventId) {
    const intent = this.#stop.signal.aborted ? undefined : this.intents.list().find(i => i.status === 'sending' && i.eventId === eventId);
    return intent !== undefined && this.#judge(intent).allow;
  }

  /** One round. While a contact is on its way the next round waits for it. */
  check() { return this.#running ??= this.#check().finally(() => { this.#running = undefined; }); }
  async #check() {
    if (this.intents.broken || this.#stop.signal.aborted) return;
    const now = this.intents.now(), iso = ms => new Date(ms).toISOString();
    if (this.lastInputAt !== this.intents.state.lastInputAt) this.intents.save({lastInputAt: this.lastInputAt});
    // Left by a process that ended in between.
    for (const intent of this.intents.list().filter(i => i.status === 'sending')) this.#settle(intent, this.#port.status(intent.eventId));
    if (!this.#port.attached()) return;
    for (const intent of this.intents.list().filter(i => i.status === 'pending').sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))) {
      // An answer of the Owner can lift a limit at any time; everything else waits for its own time.
      if (intent.nextCheckAt && now < Date.parse(intent.nextCheckAt) && now < Date.parse(intent.expiresAt) && !(this.lastInputAt > Date.parse(intent.checkedAt) && intent.lastReason === 'unanswered')) continue;
      const result = this.#judge(intent);
      if (result.reason === 'not_due') continue;
      const looked = {...intent, attempts: intent.attempts + 1, lastReason: result.reason, checkedAt: iso(now), nextCheckAt: result.retryAt === undefined ? null : iso(result.retryAt)};
      if (result.allow) { await this.#contact(looked); return; } // the others meet the new state in the next round
      this.intents.put({...looked, status: ENDS[result.reason] ?? 'pending'});
    }
  }

  async #contact(intent) {
    const asked = (intent.asked ?? 0) + 1, {signal} = this.#stop, later = (reason, ms) => ({lastReason: reason, nextCheckAt: new Date(this.intents.now() + ms).toISOString()});
    const wait = RETRY_MS * 2 ** (asked - 1);
    // Stored first: a process that ends during the call does not ask again at once.
    this.intents.put({...intent, asked, nextCheckAt: later('', wait).nextCheckAt});
    const decision = await Promise.resolve().then(() => this.decide(intent, signal)).catch(() => ({action: 'failed'}));
    const current = this.intents.get(intent.id);
    if (signal.aborted || current?.revision !== intent.revision) return; // cancelled or changed meanwhile
    if (decision.action === 'drop') { this.intents.put({...current, status: 'dropped', lastReason: 'model_drop'}); return; }
    if (decision.action !== 'send') {
      const change = decision.action === 'later' ? later('model_later', decision.hours * HOUR) : later('model_failed', wait);
      this.intents.put({...current, ...change, status: asked < MAX_ASKED ? 'pending' : 'dropped'}); return;
    }
    const result = this.#judge(current);
    if (!result.allow) { this.intents.put({...current, status: ENDS[result.reason] ?? 'pending', lastReason: result.reason, nextCheckAt: result.retryAt === undefined ? null : new Date(result.retryAt).toISOString()}); return; }
    const sending = this.intents.put({...current, status: 'sending', eventId: `attention:${intent.id}:${current.revision}:${asked}`, text: decision.text, sentAt: new Date(this.intents.now()).toISOString()});
    const status = await this.#port.send({eventId: sending.eventId, text: sending.text});
    this.#settle(sending, status);
  }

  #settle(intent, status) {
    if (status === 'pending') status = this.#port.withdraw(intent.eventId) ? 'cancelled' : this.#port.status(intent.eventId);
    if (status === 'sending') return;
    const change = {sent: {status: 'sent', lastReason: 'ok'}, unknown: {status: 'sent', lastReason: 'unknown'}, partial: {status: 'sent', lastReason: 'unknown'}, 'not-sent': {status: 'not_sent', lastReason: 'platform_refused'}}[status]
      ?? {status: 'pending', lastReason: 'not_delivered', nextCheckAt: new Date(this.intents.now() + RETRY_MS).toISOString(), eventId: null, text: null, sentAt: null};
    this.intents.put({...intent, ...change});
  }

  list() { return this.intents.list().map(view); }

  /** Told to the character in its conversation: an answer may refer to these. */
  context(agent) {
    try { this.identity.forSession(agent.session.header.id); } catch { return ''; }
    const now = this.intents.now(), told = this.intents.list().filter(i => i.status === 'sent' && now - Date.parse(i.sentAt) < TOLD_MS).sort((a, b) => (a.sentAt < b.sentAt ? -1 : 1)).slice(-TOLD);
    return told.length ? '你最近主动给用户发过的 QQ 消息（不在这个会话的记录里，他接下来的话可能是在回答它们）：\n' + told.map(i => `- ${localTime(Date.parse(i.sentAt), this.rules.timeZone)}：${i.text}`).join('\n') : '';
  }

  /** The model's one tool. */
  act(agent, {action, id, revision, topic, note, due_at: dueAt, expires_at: expiresAt, never_again: neverAgain, mode}) {
    const owner = this.identity.forSession(agent.session.header.id), asked = () => {
      const input = this.identity.latestInput(owner);
      if (input?.origin !== 'direct_user') throw Error('This needs a message of the Owner');
      return input;
    };
    if (action === 'list') return {mode: this.#settings.mode, intents: this.list().filter(i => i.status === 'pending'), refusedTopics: this.intents.state.refusedTopics};
    if (action === 'add') return {intent: view(this.intents.add({topic, note, dueAt, expiresAt, evidenceId: asked().messageId})), mode: this.#settings.mode};
    if (action === 'change') return {intent: view(this.intents.change(id, revision, {topic, note, dueAt, expiresAt}))};
    if (action === 'cancel') return {intent: view(this.intents.cancel(id, revision, {neverAgain: neverAgain === true}))};
    if (action === 'mode') {
      if (!Object.hasOwn(MODES, mode) || mode === 'custom') throw Error('Unknown mode');
      asked(); this.#set({...this.#settings, mode}); return {mode};
    }
    throw Error('Unknown action');
  }

  #set(settings) {
    // Waits that the old setting caused end now; one the model asked for stays.
    this.intents.save({settings, intents: this.intents.state.intents.map(i => (i.status === 'pending' && i.lastReason && !/^(model_|not_delivered)/.test(i.lastReason) ? {...i, nextCheckAt: null} : i))});
  }
  #shown() {
    const {quiet, dailyLimit, minIntervalMs} = this.#rules();
    return {mode: this.#settings.mode, quietFrom: quiet?.from ?? '00:00', quietTo: quiet?.to ?? '00:00', dailyLimit, minIntervalHours: minIntervalMs / HOUR};
  }

  /** The Owner page's operations. */
  dispatch(request) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request, keys = Object.keys(args).sort().join();
    if (operation === 'cancel' && keys === 'id,revision' && typeof args.id === 'string' && Number.isInteger(args.revision)) this.intents.cancel(args.id, args.revision);
    else if (operation === 'settings') this.#set(settingsOf(args, keys));
    else if (operation !== 'list' || keys) refuse();
    return {unreadable: this.intents.broken, settings: this.#shown(), intents: this.list()};
  }
}

function settingsOf({mode, quietFrom, quietTo, dailyLimit, minIntervalHours}, keys) {
  const custom = mode === 'custom', whole = (value, from, to) => Number.isInteger(value) && value >= from && value <= to;
  if (typeof mode !== 'string' || !Object.hasOwn(MODES, mode) || keys !== (custom ? 'dailyLimit,minIntervalHours,mode,quietFrom,quietTo' : 'mode,quietFrom,quietTo')) refuse();
  try { minuteOf(quietFrom); minuteOf(quietTo); } catch { refuse(); }
  if (custom && !(whole(dailyLimit, 1, 20) && whole(minIntervalHours, 0, 72))) refuse();
  return {mode, quiet: {from: quietFrom, to: quietTo}, ...(custom ? {dailyLimit, minIntervalMs: minIntervalHours * HOUR} : {})};
}

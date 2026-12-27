// From a stored intent to at most one message: the rules, then the model, then
// the rules again when Identity's Outbox hands the message over. Every step is
// stored before it is taken, so an interrupted one is settled, never repeated.
import {evaluate, minuteOf, sameTopic} from './policy.mjs';
import {moment} from './intents.mjs';
import {localTime} from './model.mjs';

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const RETRY_MS = 15 * MINUTE, MAX_ASKED = 8, TOLD_MS = 3 * DAY, TOLD = 3;
/** Starting points; real use decides later. */
export const RULES = {timeZone: undefined, quiet: {from: '23:00', to: '08:00'}, dailyLimit: 2, minIntervalMs: 4 * HOUR, quietAfterTalkMs: 30 * MINUTE, maxUnanswered: 2, topicAfterTalkMs: 2 * HOUR};
// Presets of the same few numbers, nothing else. `custom` has the Owner's own.
const MODES = {silent: {dailyLimit: 0, minIntervalMs: 0}, low: {dailyLimit: 1, minIntervalMs: 20 * HOUR}, natural: {dailyLimit: 2, minIntervalMs: 4 * HOUR}, active: {dailyLimit: 4, minIntervalMs: 2 * HOUR}, custom: {}};
// Looking for a topic of its own: a day apart at no fixed hour, and only around a recent conversation.
const TOPICS = ['off', 'think', 'search'], TOPIC_AWAY_MS = 3 * DAY, TOPIC_VALID_MS = 12 * HOUR, KEEP_ACTIVITIES = 10;
const ENDS = {expired: 'expired', topic_refused: 'dropped', topics_off: 'dropped'};
// Waits that no setting caused: the model or a failed step asked for them.
const OWN_WAIT = /^(?:ok$|model_|not_delivered)/;
const refuse = () => { throw Error('Invalid request'); };
const view = i => ({id: i.id, revision: i.revision, topic: i.topic, note: i.note ?? '', dueAt: i.dueAt, expiresAt: i.expiresAt, status: i.status, attempts: i.attempts, lastReason: i.lastReason, checkedAt: i.checkedAt, text: i.status === 'sent' ? i.text : null, sentAt: i.status === 'sent' ? i.sentAt : null,
  own: i.own === true, query: i.query ?? null, found: (i.found ?? []).map(({title, url}) => ({title, url}))});

export class AttentionService {
  #port; #running; #stop = new AbortController();
  /**
   * @param {{intents: import('./intents.mjs').Intents, rules: object, identity: {forSession: Function, latestInput: Function},
   *   open: (allowed: (eventId: string) => boolean) => object, decide: Function, explore: Function, busy: () => boolean, random?: () => number, times?: import('./contact-times.mjs').ContactTimes}} parts
   *   rules: configured changes; open: Identity's `proactive`; times: shared by the characters of the Owner
   */
  constructor({intents, rules, identity, open, decide, explore, busy, random = Math.random, times}) {
    Object.assign(this, {intents, rules, identity, decide, explore, busy, random, times, lastInputAt: intents.state.lastInputAt});
    this.#share();
    this.#port = open(eventId => this.#allowed(eventId));
  }

  close() { this.#stop.abort(); this.#port.close(); }

  /** The Owner wrote something. Stored at once: the process may end before the next check. */
  heard(time) {
    if (time <= (this.lastInputAt ?? 0)) return;
    this.lastInputAt = time;
    if (!this.intents.broken) this.intents.save({lastInputAt: time});
    this.#share();
  }
  #times() {
    const at = (...status) => this.intents.list().filter(i => status.includes(i.status) && i.sentAt).map(i => Date.parse(i.sentAt));
    return {lastInputAt: this.lastInputAt, contacts: at('sent', 'sending'), refusedAt: Math.max(0, ...at('not_sent'))};
  }
  /** Without the common file each character counts for itself; a failure to write it stops nothing. */
  #share() { try { if (!this.intents.broken) this.times?.save(this.#times()); } catch { /* tried again with the next change */ } }

  // A mode set for some time (`until`) gives way to the lasting one (`then`) by itself.
  get #settings() {
    const {until = null, then = null, ...settings} = this.intents.state.settings;
    return !until ? {...settings, until: null, then: null} : this.intents.now() < Date.parse(until) ? {...settings, until, then} : {...settings, mode: then, until: null, then: null};
  }
  get #topics() { return this.#settings.topics ?? 'think'; }
  #rules() {
    const {mode, quiet, dailyLimit, minIntervalMs} = this.#settings;
    // Configured rules stand above a preset, the Owner's own settings above both.
    return {...RULES, ...MODES[mode], ...this.rules, ...(mode === 'custom' ? {dailyLimit, minIntervalMs} : {}), ...(quiet ? {quiet} : {}), silent: mode === 'silent'};
  }
  #judge(intent) {
    const own = this.#times(), {contacts, lastInputAt, refusedAt} = this.times?.others() ?? {contacts: [], lastInputAt: 0, refusedAt: 0};
    // The message being judged is no contact yet.
    const self = intent.status === 'sending' ? own.contacts.indexOf(Date.parse(intent.sentAt)) : -1;
    return evaluate({...intent, status: 'pending'}, {...this.#rules(), now: this.intents.now(), lastInputAt: Math.max(own.lastInputAt ?? 0, lastInputAt) || null, busy: this.busy(),
      contacts: [...own.contacts.filter((_, index) => index !== self), ...contacts], refusedAt: Math.max(own.refusedAt, refusedAt), refusedTopics: this.intents.state.refusedTopics, ownTopics: this.#topics !== 'off'});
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
    // Left by a process that ended in between.
    for (const intent of this.intents.list().filter(i => i.status === 'sending')) this.#settle(intent, this.#port.status(intent.eventId));
    if (!this.#port.attached()) return;
    // A setting for some time ended: what it held back is looked at now, once.
    const {until} = this.intents.state.settings, ended = until && now >= Date.parse(until) ? until : '';
    for (const intent of this.intents.list().filter(i => i.status === 'pending').sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1))) {
      // An answer of the Owner can lift a limit at any time; everything else waits for its own time.
      const lapsed = intent.checkedAt < ended && !OWN_WAIT.test(intent.lastReason);
      if (!lapsed && intent.nextCheckAt && now < Date.parse(intent.nextCheckAt) && now < Date.parse(intent.expiresAt) && !(this.lastInputAt > Date.parse(intent.checkedAt) && intent.lastReason === 'unanswered')) continue;
      const result = this.#judge(intent);
      if (result.reason === 'not_due') continue;
      const looked = {...intent, attempts: intent.attempts + 1, lastReason: result.reason, checkedAt: iso(now), nextCheckAt: result.retryAt === undefined ? null : iso(result.retryAt)};
      if (result.allow) { await this.#contact(looked); return; } // the others meet the new state in the next round
      this.intents.put({...looked, status: ENDS[result.reason] ?? 'pending'});
    }
    await this.#lookForTopic();
  }

  /** Quiet time: at most one question to the model a day. What it finds becomes an intent. */
  async #lookForTopic() {
    const now = this.intents.now(), topics = this.#topics, {nextTopicAt} = this.intents.state, plan = ms => this.intents.save({nextTopicAt: new Date(ms).toISOString()});
    if (topics === 'off') return;
    if (!nextTopicAt) { plan(now + HOUR + this.random() * 6 * HOUR); return; }
    const own = this.lastInputAt ?? 0, silence = now - Math.max(own, this.times?.others().lastInputAt ?? 0);
    if (now < Date.parse(nextTopicAt) || now - own > TOPIC_AWAY_MS || silence < this.#rules().topicAfterTalkMs) return;
    // There is something to talk about already.
    if (this.intents.list().some(i => i.status === 'pending' && Date.parse(i.dueAt) < now + DAY)) return;
    // Whether a contact is allowed at all. Time goes on between these lines, so what is judged stays valid for a while.
    const judge = topic => this.#judge({topic, own: true, dueAt: new Date(now).toISOString(), expiresAt: new Date(now + TOPIC_VALID_MS).toISOString()}), result = judge('');
    if (result.reason === 'quiet_hours') plan(result.retryAt + this.random() * 6 * HOUR); // not every day at its very end
    if (!result.allow) return;
    plan(now + (20 + this.random() * 8) * HOUR); // stored first: a failure waits as well
    const earlier = this.intents.list().filter(i => i.own), {refusedTopics} = this.intents.state;
    // Read when it is asked: the Owner can refuse a topic while the model or the search is still at work.
    const refused = text => this.intents.state.refusedTopics.some(topic => sameTopic(topic, text)), known = topic => refused(topic) || this.intents.list().some(i => i.own && sameTopic(i.topic, topic));
    const note = entry => this.intents.save({activities: [...this.intents.state.activities, {at: new Date(now).toISOString(), topic: null, ...entry}].slice(-KEEP_ACTIVITIES)});
    try {
      // Asked again right before the search: the answer of the model takes time. By then the Owner may have changed the setting,
      // refused the topic or begun to talk. What was refused goes to no search service, whatever the model says; neither do its words as a query.
      const maySearch = ({topic = '', query = ''} = {}) => !this.#stop.signal.aborted && this.#topics === 'search' && !known(topic) && !refused(query)
        && judge(topic).allow;
      const idea = await this.explore({web: topics === 'search', maySearch, past: earlier.slice(-KEEP_ACTIVITIES).map(i => i.topic), refused: refusedTopics}, this.#stop.signal);
      if (this.#stop.signal.aborted || this.#topics === 'off') return;
      if (!idea || known(idea.topic)) { note({result: 'none'}); return; }
      const from = this.intents.now();
      this.intents.add({...idea, own: true, dueAt: new Date(from + 1000).toISOString(), expiresAt: new Date(from + TOPIC_VALID_MS).toISOString()});
      note({result: 'topic', topic: idea.topic});
    } catch { if (!this.#stop.signal.aborted) note({result: 'failed'}); }
  }

  async #contact(intent) {
    const asked = (intent.asked ?? 0) + 1, {signal} = this.#stop, later = (reason, ms) => ({lastReason: reason, nextCheckAt: new Date(this.intents.now() + ms).toISOString()});
    const wait = RETRY_MS * 2 ** (asked - 1);
    // Stored first: a process that ends during the call does not ask again at once.
    this.intents.put({...intent, asked, nextCheckAt: later('', wait).nextCheckAt});
    const decision = await Promise.resolve().then(() => this.decide({...intent, refused: this.intents.state.refusedTopics}, signal)).catch(() => ({action: 'failed'}));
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
    this.#share();
    const status = await this.#port.send({eventId: sending.eventId, text: sending.text});
    this.#settle(sending, status);
  }

  #settle(intent, status) {
    if (status === 'pending') status = this.#port.withdraw(intent.eventId) ? 'cancelled' : this.#port.status(intent.eventId);
    if (status === 'sending') return;
    const change = {sent: {status: 'sent', lastReason: 'ok'}, unknown: {status: 'sent', lastReason: 'unknown'}, partial: {status: 'sent', lastReason: 'unknown'}, 'not-sent': {status: 'not_sent', lastReason: 'platform_refused'}}[status]
      ?? {status: 'pending', lastReason: 'not_delivered', nextCheckAt: new Date(this.intents.now() + RETRY_MS).toISOString(), eventId: null, text: null, sentAt: null};
    this.intents.put({...intent, ...change});
    this.#share();
  }

  list() { return this.intents.list().map(view); }

  /** Told to the character in its conversation: an answer may refer to these. */
  context(agent) {
    try { this.identity.forSession(agent.session.header.id); } catch { return ''; }
    const told = this.#told().slice(-TOLD);
    return told.length ? '你最近主动给用户发过的 QQ 消息（不在这个会话的记录里，他接下来的话可能是在回答它们）：\n' + told.map(i => `- ${localTime(Date.parse(i.sentAt), this.rules.timeZone)}「${i.topic}」：${i.text}`).join('\n')
      + '\n他说以后别再问其中哪件事时，马上用 character_attention 的 cancel，topic 填「」里的话题，never_again 设为 true。' : '';
  }
  #told() {
    const now = this.intents.now();
    return this.intents.list().filter(i => i.status === 'sent' && now - Date.parse(i.sentAt) < TOLD_MS).sort((a, b) => (a.sentAt < b.sentAt ? -1 : 1));
  }

  /** The model's one tool. */
  act(agent, {action, id, revision, topic, note, due_at: dueAt, expires_at: expiresAt, never_again: neverAgain, mode, until, topics}) {
    const owner = this.identity.forSession(agent.session.header.id), asked = () => {
      const input = this.identity.latestInput(owner);
      if (input?.origin !== 'direct_user') throw Error('This needs a message of the Owner');
      return input;
    };
    if (action === 'list') return {mode: this.#settings.mode, intents: this.list().filter(i => i.status === 'pending'), sent: this.#told().map(view), refusedTopics: this.intents.state.refusedTopics};
    if (action === 'add') return {intent: view(this.intents.add({topic, note, dueAt, expiresAt, evidenceId: asked().messageId})), mode: this.#settings.mode};
    if (action === 'change') return {intent: view(this.intents.change(id, revision, {topic, note, dueAt, expiresAt}))};
    if (action === 'cancel') {
      if (neverAgain !== true) return {intent: view(this.intents.cancel(id, revision))};
      const refused = id === undefined ? topic : this.intents.current(id, revision).topic;
      this.intents.refuse(refused);
      return {...(id === undefined ? {} : {intent: view(this.intents.get(id))}), refusedTopics: this.intents.state.refusedTopics};
    }
    if (action === 'mode') {
      if (mode === undefined ? topics === undefined : !Object.hasOwn(MODES, mode) || mode === 'custom') throw Error('Unknown mode');
      if (topics === 'search') throw Error('Only the Owner can turn on web search, on the page');
      if (topics !== undefined && !TOPICS.includes(topics)) throw Error('Unknown topics');
      const now = this.intents.now(), old = this.#settings, end = until === undefined || until === 'none' ? null : moment(until, 'until');
      // Models leave out optional values, and a silence without an end is easily forgotten.
      if (until === undefined && ['silent', 'low'].includes(mode)) throw Error('Nothing was changed. until is missing: if the Owner named a time ("these two days", "tonight"), give its end as a date and time with offset; if not, give "none"');
      if (end !== null && (!mode || end <= now || end > now + 90 * DAY)) throw Error('until needs a mode and must lie in the next 90 days');
      asked(); this.#set({...old, ...(mode ? {mode, until: end && new Date(end).toISOString(), then: end && (old.then ?? old.mode)} : {}), ...(topics ? {topics} : {})});
      return {mode: this.#settings.mode, until: this.#settings.until, topics: this.#topics};
    }
    throw Error('Unknown action');
  }

  #set(settings) {
    // Waits that the old setting caused end now; one the model asked for stays.
    this.intents.save({settings, intents: this.intents.state.intents.map(i => (i.status === 'pending' && i.lastReason && !OWN_WAIT.test(i.lastReason) ? {...i, nextCheckAt: null} : i))});
  }
  #shown() {
    const {quiet, dailyLimit, minIntervalMs} = this.#rules();
    return {mode: this.#settings.mode, until: this.#settings.until, then: this.#settings.then, topics: this.#topics, quietFrom: quiet?.from ?? '00:00', quietTo: quiet?.to ?? '00:00', dailyLimit, minIntervalHours: minIntervalMs / HOUR};
  }

  /** The Owner page's operations. */
  dispatch(request) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request, keys = Object.keys(args).sort().join();
    if (operation === 'cancel' && keys === 'id,revision' && typeof args.id === 'string' && Number.isInteger(args.revision)) this.intents.cancel(args.id, args.revision);
    else if (operation === 'settings') this.#set(settingsOf(args, keys));
    else if (operation !== 'list' || keys) refuse();
    return {unreadable: this.intents.broken, settings: this.#shown(), intents: this.list(), activities: this.intents.state.activities};
  }
}

function settingsOf({mode, topics, quietFrom, quietTo, dailyLimit, minIntervalHours}, keys) {
  const custom = mode === 'custom', whole = (value, from, to) => Number.isInteger(value) && value >= from && value <= to;
  if (typeof mode !== 'string' || !Object.hasOwn(MODES, mode) || keys !== (custom ? 'dailyLimit,minIntervalHours,mode,quietFrom,quietTo,topics' : 'mode,quietFrom,quietTo,topics') || !TOPICS.includes(topics)) refuse();
  try { minuteOf(quietFrom); minuteOf(quietTo); } catch { refuse(); }
  if (custom && !(whole(dailyLimit, 1, 20) && whole(minIntervalHours, 0, 72))) refuse();
  return {mode, topics, quiet: {from: quietFrom, to: quietTo}, ...(custom ? {dailyLimit, minIntervalMs: minIntervalHours * HOUR} : {})};
}

// Runs the rules over the stored intents. Record only: the result of a check is
// written down as what would have happened; this package has no way to send.
import {evaluate} from './policy.mjs';

const ENDS = {expired: 'expired', topic_refused: 'dropped'};
const refuse = () => { throw Error('Invalid request'); };
const view = i => ({id: i.id, revision: i.revision, topic: i.topic, dueAt: i.dueAt, expiresAt: i.expiresAt, status: i.status, attempts: i.attempts, lastReason: i.lastReason, checkedAt: i.checkedAt});

export class AttentionService {
  /** @param {{intents: import('./intents.mjs').Intents, rules: object, identity: {forSession: Function, latestInput: Function}}} parts */
  constructor(parts) { Object.assign(this, parts); this.lastInputAt = this.intents.state.lastInputAt; }

  /** The Owner wrote something. Stored with the next check, not on every message. */
  heard(time) { this.lastInputAt = Math.max(time, this.lastInputAt ?? 0); }

  check() {
    if (this.intents.broken) return;
    const now = this.intents.now(), iso = ms => new Date(ms).toISOString();
    if (this.lastInputAt !== this.intents.state.lastInputAt) this.intents.save({lastInputAt: this.lastInputAt});
    const waiting = this.intents.list().filter(i => i.status === 'pending').sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
    for (const intent of waiting) {
      // An answer of the Owner can lift a limit at any time; everything else waits for its own time.
      if (intent.nextCheckAt && now < Date.parse(intent.nextCheckAt) && now < Date.parse(intent.expiresAt) && !(this.lastInputAt > Date.parse(intent.checkedAt) && intent.lastReason === 'unanswered')) continue;
      const contacts = this.intents.list().filter(i => i.firedAt).map(i => Date.parse(i.firedAt));
      const result = evaluate(intent, {...this.rules, now, lastInputAt: this.lastInputAt, contacts, refusedTopics: this.intents.state.refusedTopics});
      if (result.reason === 'not_due') continue;
      const looked = {...intent, attempts: intent.attempts + 1, lastReason: result.reason, checkedAt: iso(now), nextCheckAt: result.retryAt === undefined ? null : iso(result.retryAt)};
      this.intents.put(result.allow ? {...looked, status: 'fired', firedAt: iso(now)} : {...looked, status: ENDS[result.reason] ?? 'pending'});
    }
  }

  list() { return this.intents.list().map(view); }

  /** The model's one tool. */
  act(agent, {action, id, revision, topic, due_at: dueAt, expires_at: expiresAt, never_again: neverAgain}) {
    const owner = this.identity.forSession(agent.session.header.id);
    if (action === 'list') return {intents: this.list().filter(i => i.status === 'pending'), refusedTopics: this.intents.state.refusedTopics};
    if (action === 'add') {
      const input = this.identity.latestInput(owner);
      if (input?.origin !== 'direct_user') throw Error('An intent needs a message of the Owner');
      return {intent: view(this.intents.add({topic, dueAt, expiresAt, evidenceId: input.messageId})), note: '只记录，不会主动发消息'};
    }
    if (action === 'change') return {intent: view(this.intents.change(id, revision, {topic, dueAt, expiresAt}))};
    if (action === 'cancel') return {intent: view(this.intents.cancel(id, revision, {neverAgain: neverAgain === true}))};
    throw Error('Unknown action');
  }

  /** The Owner page's operations. */
  dispatch(request) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request, keys = Object.keys(args).sort().join();
    if (operation === 'cancel' && keys === 'id,revision' && typeof args.id === 'string' && Number.isInteger(args.revision)) this.intents.cancel(args.id, args.revision);
    else if (operation !== 'list' || keys) refuse();
    return {unreadable: this.intents.broken, intents: this.list()};
  }
}

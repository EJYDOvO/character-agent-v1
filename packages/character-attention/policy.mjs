// Whether the character would contact the Owner about one intent now. Pure:
// everything it knows is in its arguments, so the same rules decide before the
// model is asked and again when the message is handed over.
const MINUTE = 60000, DAY_MINUTES = 1440, DAY = DAY_MINUTES * MINUTE;

const formats = new Map();
function wall(ms, timeZone) {
  if (!formats.has(timeZone)) formats.set(timeZone, new Intl.DateTimeFormat('en-CA', {timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'}));
  const part = Object.fromEntries(formats.get(timeZone).formatToParts(ms).map(p => [p.type, p.value]));
  return {day: `${part.year}-${part.month}-${part.day}`, minute: Number(part.hour) * 60 + Number(part.minute)};
}
export const minuteOf = text => {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  if (!match) throw Error('Expected a time of day as HH:MM');
  return Number(match[1]) * 60 + Number(match[2]);
};
/** The next moment after `now` at which the clock on the wall shows `minute`, also across a change of summer time. */
function nextAt(now, minute, timeZone) {
  const start = Math.floor(now / MINUTE) * MINUTE, ahead = (minute - wall(start, timeZone).minute + DAY_MINUTES) % DAY_MINUTES || DAY_MINUTES;
  const guess = start + ahead * MINUTE, off = (wall(guess, timeZone).minute - minute + DAY_MINUTES * 1.5) % DAY_MINUTES - DAY_MINUTES / 2;
  return guess - off * MINUTE;
}
const inside = (minute, from, to) => (from <= to ? minute >= from && minute < to : minute >= from || minute < to);

const plain = topic => topic.normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu, '');
/** Whether one topic names the other; a single character is too little to tell. */
export function sameTopic(a, b) {
  const [short, long] = [plain(a), plain(b)].sort((x, y) => x.length - y.length);
  return short === long || (short.length > 1 && long.includes(short));
}

/**
 * @param {{status: string, topic: string, own?: boolean, dueAt: string, expiresAt: string}} intent
 * @param {{now: number, timeZone: string, quiet: {from: string, to: string} | null, lastInputAt: number | null, contacts: number[],
 *   refusedTopics: string[], dailyLimit: number, minIntervalMs: number, quietAfterTalkMs: number, maxUnanswered: number,
 *   silent?: boolean, busy?: boolean, refusedAt?: number, ownTopics?: boolean}} context
 *   contacts: when the Owner was contacted before; lastInputAt: when the Owner last wrote;
 *   silent: the Owner wants no contacts; busy: the character is working; refusedAt: when QQ last refused one;
 *   ownTopics: false when the character may not bring up topics of its own
 * @returns {{allow: boolean, reason: string, retryAt?: number}} no retryAt: this intent is over
 */
export function evaluate(intent, context) {
  const {now, timeZone, quiet, lastInputAt, contacts} = context, no = (reason, retryAt) => ({allow: false, reason, ...(retryAt === undefined ? {} : {retryAt})});
  if (intent.status !== 'pending') return no('not_pending');
  if (now >= Date.parse(intent.expiresAt)) return no('expired');
  if (context.refusedTopics.some(topic => sameTopic(topic, intent.topic))) return no('topic_refused');
  if (intent.own && context.ownTopics === false) return no('topics_off');
  if (now < Date.parse(intent.dueAt)) return no('not_due', Date.parse(intent.dueAt));
  // Changing the setting clears the wait.
  if (context.silent) return no('silent', now + 15 * MINUTE);
  if (quiet && inside(wall(now, timeZone).minute, minuteOf(quiet.from), minuteOf(quiet.to))) return no('quiet_hours', nextAt(now, minuteOf(quiet.to), timeZone));
  if (context.busy) return no('busy', now + 5 * MINUTE);
  if (lastInputAt !== null && now - lastInputAt < context.quietAfterTalkMs) return no('recent_conversation', lastInputAt + context.quietAfterTalkMs);
  if (context.refusedAt && now - context.refusedAt < DAY) return no('platform_refused', context.refusedAt + DAY);
  // Only the Owner's next message ends this one; look again now and then.
  if (contacts.filter(time => lastInputAt === null || time > lastInputAt).length >= context.maxUnanswered) return no('unanswered', now + 15 * MINUTE);
  const today = wall(now, timeZone).day;
  if (contacts.filter(time => wall(time, timeZone).day === today).length >= context.dailyLimit) return no('daily_limit', nextAt(now, 0, timeZone));
  const last = Math.max(...contacts, -Infinity);
  if (now - last < context.minIntervalMs) return no('min_interval', last + context.minIntervalMs);
  return {allow: true, reason: 'ok'};
}

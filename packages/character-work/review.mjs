// Whether a finished run did what was asked. Three things are kept apart: that it
// ended, what the character found when it checked, and what the Owner said. A run's
// own words are never evidence of its success: that takes something the Host
// recorded itself (the files, the tool results), or the Owner's verdict on this very
// run. A lesson can only come from such a check.
//
// What the Owner means is for the character to understand; no pattern here reads it.
// This module holds to what a program can know: that the Owner did write a message
// after the run had ended, that it is new to this run, which of two came later, and
// the words themselves, which are kept from the Host's copy. The character says what
// it recorded, and the Owner's next word changes it or takes it back.
//
// The record of the run is the only source of truth. One write of it holds the
// verdict, the Owner's messages used up for it (`judged`) and what long-term
// memory still has to do (`experience`). Memory follows afterwards, in one
// transaction that can be repeated; until then it withholds what the verdict
// took away (LayeredMemory.followVerdicts). So a failed write changes nothing,
// and a crash at any point is made good from the record.
import {createHash} from 'node:crypto';

// CLOCK_MS: how far the platform's clock may be behind this computer's. Nobody reads a result and answers faster than that.
const OWNER_MS = 600000, CLOCK_MS = 5000, MAX_EVIDENCE = 500, WORDS = {passed: '通过', failed: '不通过'};

/** The one form that needs no understanding: a message that is exactly "任务名：通过" or "任务名：不通过". Compared, not interpreted. */
const plain = text => text.trim().replace(/\s*[:：]\s*/gu, '：').replace(/[。.！!]+$/u, '');
/** The same words, whatever breaks and marks stand between them. */
const bare = text => (typeof text === 'string' ? text : '').normalize('NFKC').replace(/[\s\p{P}]/gu, '');
const commandOn = (text, title) => Object.keys(WORDS).find(outcome => plain(text) === plain(`${title}：${WORDS[outcome]}`));

/**
 * What identifies one message of the Owner for good: the conversation (it stands for platform, account and Owner) and the platform's id of the message.
 * The Session is left out: the same message may be delivered again into a later one. Without an id only this one event is known.
 */
const messageKey = (input, conversation = '') => createHash('sha256').update(JSON.stringify(input.messageId ? [conversation, input.messageId] : [conversation, input.sessionId, input.eventSeq, input.receivedAt])).digest('hex').slice(0, 32);
const iso = time => new Date(time).toISOString();
/** A verdict from before `judged` was kept still names its message. */
const isFrom = (message, input) => !!message?.messageId && message.messageId === input.messageId;
/** The last moment at which a run may have ended for this message to speak about it. */
const written = ({receivedAt, sentAt}) => (sentAt === undefined ? receivedAt : Math.min(receivedAt, sentAt + CLOCK_MS));

/**
 * Whether a message not used before may replace the Owner's verdict: not when it was written before the one in force and only arrives late.
 * A run judged by an older version has no list of used messages. Then only the platform's own time can show that this one is new.
 */
function isLater({sentAt}, {message, at}, judged) {
  if (sentAt === undefined) return judged.length > 0;
  return sentAt >= Date.parse(message?.sentAt ?? message?.at ?? at);
}

/**
 * @param {{ledgers: object[], agent: object, conversation?: string, memory?: {settle: Function}, now?: number,
 *   input?: {text: string, origin: string, receivedAt: number, sentAt?: number, sessionId: string, messageId: string, eventSeq: number}}} host
 *   each ledger has reviewable(agent, id) → {title, endedAt, report, records, verification, judged, experience} | undefined, finished(agent) → {id, title, endedAt, verification, judged}[],
 *   spent() → the messages used by runs that are no longer kept, setVerification(agent, id, verification, {judged, experience}) as one write, and setExperience(agent, id, at, experience).
 *   report: what the run says itself; records: what the Host recorded of it; memory.settle: see settle()
 * @param {{run: string, outcome: 'passed'|'failed'|'unverified', by?: 'owner'|'character', evidence?: string, lesson?: string, scope?: string}} args
 *   by: whose verdict it is; only the plain form of the Owner does without. evidence: the Owner's words on this very task, or what the character's own check rests on. 'unverified' takes a verdict back, for the Owner only.
 */
export async function review({ledgers, agent, input, conversation, memory, now = Date.now()}, {run: id, outcome, by, evidence, lesson, scope}) {
  if (!Object.hasOwn(WORDS, outcome) && !(outcome === 'unverified' && lesson === undefined)) throw Error('outcome must be passed or failed, or unverified without a lesson');
  if (![undefined, 'owner', 'character'].includes(by)) throw Error('by must be owner or character');
  let ledger, run;
  for (ledger of ledgers) if ((run = await ledger.reviewable(agent, id))) break;
  if (!run) throw Error('No such run');
  const quote = typeof evidence === 'string' && evidence.length <= MAX_EVIDENCE ? evidence.trim() : '';
  const {title, endedAt, report = '', records = [], verification: earlier, judged = [], experience} = run;
  const opposite = () => Error(`Owner 刚说的是“${input.text.trim().slice(0, 50)}”，与这个结论相反；什么都没有记录`);
  const fromOwner = input?.origin === 'direct_user' && now >= input.receivedAt && now - input.receivedAt <= OWNER_MS, key = fromOwner ? messageKey(input, conversation) : undefined;
  const used = list => list.includes(key) || (!!input.messageId && list.includes(input.messageId)), uses = o => used(o.judged ?? []) || isFrom(o.verification?.message, input);

  // This message has spoken about this run already: called twice, or delivered again. It decides nothing any more.
  if (by !== 'character' && fromOwner && uses({judged, verification: earlier})) {
    if (!(earlier.by === 'owner' && (judged.at(-1) === key || isFrom(earlier.message, input)))) throw Error('这条回复以前用过，之后 Owner 又给了新的结论；什么都没有改变');
    if (earlier.outcome !== outcome) throw Error(`这条回复已经记为${WORDS[earlier.outcome] ?? '撤回结论'}，不能再改用它；什么都没有改变。要改就请 Owner 再说一句`);
    const answer = {run: id, title, verification: earlier, repeated: true};
    if (lesson === undefined) return answer;
    // Only the turn it came with may still add the one lesson.
    if (experience?.taught || earlier.message?.sessionId !== input.sessionId || earlier.message.eventSeq !== input.eventSeq) return {...answer, lesson: {saved: false, reason: '这条回复已经用过，没有重复记录'}};
    return record(answer, earlier, judged);
  }

  // A verdict of an older version kept only the platform's id of its message.
  const before = judged.length || !earlier?.message?.messageId ? judged : [earlier.message.messageId];
  // The Owner's last message counts when it was written after the run had ended.
  const spoken = fromOwner && Math.min(input.receivedAt, written(input)) >= Date.parse(endedAt);
  const others = spoken ? (await Promise.all(ledgers.map(l => l.finished(agent)))).flat().filter(o => o.id !== id) : [];
  // One message may speak of several tasks, but only of one run of the same name. What became of runs no longer kept is unknown.
  const taken = spoken && (others.some(o => o.title === title && uses(o)) || ledgers.some(l => used(l.spent?.() ?? [])));
  // The plain form means the latest run of that name when it was written, whatever the character makes of it.
  const command = spoken ? commandOn(input.text, title) : undefined, latest = !others.some(o => o.title === title && o.endedAt > endedAt && Date.parse(o.endedAt) <= written(input));
  const owner = by === 'owner' || (command !== undefined && latest && !taken && !uses({judged, verification: earlier}));
  if (!owner && by === undefined) throw Error('没有记录：by 要写清这是谁的结论，owner 或 character');
  if (owner) {
    if (!spoken) throw Error('没有记录：没有 Owner 在这次任务结束之后、十分钟之内说的话可以作依据。请他现在说一下结果怎么样');
    if (taken) throw Error(`没有记录：这条回复已经用于另一次“${title}”或一次较早的任务，不能再算到这一次`);
    if (command ? !latest : others.some(o => commandOn(input.text, o.title))) throw Error(`没有记录：Owner 刚说的是“${input.text.trim().slice(0, 50)}”，指的不是这一次任务`);
    if (command && command !== outcome) throw opposite();
    // Copied, so that whoever records it has looked at the words on this task; that they were said is all the Host can tell.
    if (!command && !(bare(quote) && bare(input.text).includes(bare(quote)))) throw Error(`没有记录：evidence 要照抄 Owner 原话里说到“${title}”的那几个字，再按这几个字判断。他刚说的是“${input.text.trim().slice(0, 200)}”`);
    if (earlier?.by === 'owner' && !isLater(input, earlier, judged)) throw Error(judged.length ? '这条回复写在 Owner 现有的结论之前，现在才送到；什么都没有改变' : '现有结论是旧版本记下的，无法确认这条回复比它新；什么都没有改变。请 Owner 现在再说一次');
    if (outcome === 'unverified' && !Object.hasOwn(WORDS, earlier?.outcome ?? '')) throw Error('这次任务还没有结论，不用撤回');
  } else {
    if (outcome === 'unverified' || earlier?.by === 'owner') throw Error(`Owner 给过或撤回过的结论，只有 Owner 能改变；什么都没有记录。他刚刚明确说了的话，by 填 owner`);
    const found = list => quote.length >= 4 && list.some(text => text.includes(quote));
    if (!found(records) && !(outcome === 'failed' && found([report]))) throw Error(`没有记录：你自己核对时，依据必须是产物或工具结果里的原文，执行者自己的说法不能证明通过。Owner 刚刚明确说了结论的话，by 填 owner；没有说就请他看一下“${title}”的结果`);
  }
  const {receivedAt, sentAt, sessionId, messageId, eventSeq} = input ?? {};
  const verification = {outcome, by: owner ? 'owner' : 'character', evidence: owner ? input.text.trim().slice(0, MAX_EVIDENCE) : quote, at: iso(now),
    ...(owner ? {message: {sessionId, messageId, eventSeq, at: iso(receivedAt), ...(sentAt === undefined ? {} : {sentAt: iso(sentAt)})}} : {})};
  const was = Object.hasOwn(WORDS, earlier?.outcome ?? '') ? `，原来是${WORDS[earlier.outcome]}` : '';
  const tell = owner ? {tell: `用一句话告诉用户：“${title}”${outcome === 'unverified' ? '的结论已撤回' : `已记为${WORDS[outcome]}`}${was}${command ? '' : `，依据是他说的“${quote}”`}；记错了直接说，马上改`} : {};
  return record({run: id, title, verification, ...tell}, verification, owner ? [...before, key] : before);

  /** One write, then memory. `lesson` is what the caller proposed. */
  async function record(answer, verdict, messages) {
    const proposed = lesson !== undefined && memory ? [{lesson, scope, by: verdict.by, evidence: verdict.evidence, at: verdict.at}] : [];
    // What an earlier verdict of the same outcome taught and memory has not taken yet is still true.
    const lessons = [...(experience?.pending && earlier?.outcome === outcome ? experience.lessons ?? [] : []), ...proposed];
    // Once the verdict turned, nothing taught before that holds, whichever verdict taught it; also when it turned twice before memory could follow.
    const turned = (!!earlier && earlier.outcome !== outcome) || !!(experience?.pending && experience.turned);
    const next = turned || lessons.length ? {pending: true, lessons, ...(turned ? {turned} : {}), ...(proposed.length ? {taught: true} : {})} : undefined;
    await ledger.setVerification(agent, id, verdict, {judged: messages, experience: next});
    let results;
    if (next && memory) try { results = await settle({ledger, agent, memory}, {id, title, verification: verdict, experience: next}); } catch { /* it stays in the record and is done later */ }
    if (lesson === undefined) return {...answer, ...(next && memory && !results ? {note: '结论已经记下。长期记忆暂时写不进去，稍后自动更新'} : {})};
    if (!memory) return {...answer, lesson: {saved: false, reason: 'No long-term memory is available'}};
    if (!results) return {...answer, lesson: {saved: false, reason: '结论已经记下。长期记忆暂时写不进去，这条经验稍后自动补上，不要重复提交'}};
    const {refused, ...row} = results.at(-1);
    return {...answer, lesson: refused === undefined ? {saved: true, ...row} : {saved: false, reason: refused}};
  }
}

/**
 * Brings long-term memory in line with the verdict on a run: what was taught before the verdict turned goes, its own lessons come. `memory.settle` does
 * this as one synchronous transaction and gives the same end however often it runs, so a mark that cannot be written only means doing it again.
 */
export async function settle({ledger, agent, memory}, {id, title, verification, experience}) {
  const results = memory.settle({id, title, outcome: verification.outcome, turned: !!experience.turned}, experience.lessons ?? []);
  try { await ledger.setExperience?.(agent, id, verification.at, experience.taught && results.at(-1)?.refused === undefined ? {taught: true} : undefined); } catch { /* still pending: done once more */ }
  return results;
}

// Whether a finished run did what was asked. Three things are kept apart: that it
// ended, what the character found when it checked, and what the Owner said. A run's
// own words are never evidence of its success: that takes something the Host
// recorded itself (the files, the tool results), or the Owner's plain verdict on
// this very run. A lesson can only come from such a check.
//
// The record of the run is the only source of truth. One write of it holds the
// verdict, the Owner's messages used up for it (`judged`) and what long-term
// memory still has to do (`experience`). Memory follows afterwards, in one
// transaction that can be repeated; until then it withholds what the verdict
// took away (LayeredMemory.followVerdicts). So a failed write changes nothing,
// and a crash at any point is made good from the record.
import {createHash} from 'node:crypto';

// CLOCK_MS: how far the platform's clock may be behind this computer's. Nobody reads a result and answers faster than that.
const OWNER_MS = 600000, RECENT_MS = 24 * 3600000, CLOCK_MS = 5000, MAX_EVIDENCE = 500;

// Closed on purpose: a verdict that is not recognised costs one question, never a wrong "passed".
const PASS = /^(?:通过|合格|没(?:有)?问题|(?:做|完成)得(?:很好|不错)|(?:很)?满意|完全正确)了?$/u, BESIDE = /^(?:可以|好|好的|行|对|嗯|很好|不错|谢谢|辛苦)了?$/u;
const FAIL = /^(?:还|都|也|是)?(?:不(?:通过|合格|行|可以|对|满意|正确)|[没未](?:有)?(?:通过|完成|做完|做好|做对)|有(?:点|些|很多)?问题|重做|重来|返工|(?:做|弄|搞|写)?错|失败)了?$/u;
const LEAD = /^的?(?:这个|这次的?|刚才的?)?(?:任务|结果|产物|报告)?的?(?:验收|核对|检查)?/u, ASKING = /[?？吗么]|是不是|有没有|吧$/u;
// Words nobody uses about anything but finished work. "没问题" alone may answer some other question.
const OWN_WORDS = /任务|结果|产物|报告|验收|核对|通过|合格|满意|做得|完成|做[完好对错]|重做|返工/u;
// Wider, and only ever a reason to refuse: a clause that ends like a verdict, whatever it is about. `ALL` stands before one on several tasks.
const ENDS_PASS = /^[^不没未无才再]*(?:通过|合格)了?$/u, ENDS_FAIL = /(?:不太?(?:通过|合格|行|可以|对|满意|正确)|[没未]有?(?:通过|过|完成|做[完好对])|(?<![没不无])有(?:点|些|很多)?问题|重做|重来|返工|(?<!没|没有|不)错|失败)了?$/u;
const FINE = /^(?:可以|行|对|很好|不错|过|ok)了?$/iu, ALL = /^(?:和|跟|与|及)?(?:这?[两二三四几]个|全部)?(?:任务)?(?:都|也|全)?/u, SEVERAL = /^(?:和|跟|与|及)?(?:这?[两二三四几]个|全部|都|全)/u;
// A clause that asks or supposes gives no verdict.
const OPEN = /[吗么哪]|是不是|有没有|是否|如果|要是|假如|吧$|(\p{L}{1,2})不\1/u, SPLIT = /[\s\p{P}]+/u, EDGE = /[\s\p{P}\uE000]/u;
const NAME = '\uE000', LABEL = /的|这个|这次|刚才|任务|结果|产物|报告|验收|核对|检查|结论|关于|对于/gu;

/**
 * What the Owner's message says, read against the names of all tasks: `name`, the one task it names; `outcome`, 'passed' or 'failed' when it is a plain verdict;
 * `mixed`, when it gives a verdict but names several tasks or says both, so that it decides nothing at all; `several`, a verdict on "both" or "all" without names.
 */
export function verdictOf(text, titles) {
  const names = []; let rest = text;
  // The longest first. A name that is part of a longer one counts only where it stands as a name, before a verdict or by itself:
  // neither "需要重新整理" nor "整理的顺序不对" speaks of the task "整理".
  const stands = (before, after) => /^(?:和|跟|与|及)?$/u.test(before.split(EDGE).at(-1).replace(LEAD, '')) && [PASS, FAIL, FINE, /^(?:[和跟与及都].*)?$/u].some(form => form.test(after.split(EDGE)[0].replace(LEAD, '')));
  const known = [...new Set(titles)].filter(Boolean).sort((a, b) => b.length - a.length);
  for (const title of known) {
    const parts = rest.split(title);
    if (parts.length < 2 || (known.some(other => other !== title && other.includes(title)) && !parts.slice(1).some((after, i) => stands(parts[i], after)))) continue;
    names.push(title); rest = parts.join(NAME);
  }
  const clauses = rest.replace(/[?？]/gu, '吗，').split(SPLIT), partsOf = list => list.flatMap(clause => clause.split(NAME)).map(part => part.replace(LEAD, '')).filter(Boolean);
  const parts = partsOf(clauses), plain = partsOf(clauses.filter(clause => !OPEN.test(clause))), bare = part => part.replace(ALL, '');
  const good = part => PASS.test(bare(part)) || ENDS_PASS.test(part), bad = part => !good(part) && (FAIL.test(bare(part)) || ENDS_FAIL.test(part));
  // "不通过，格式合格" is one verdict with a remark; "不通过，发票通过" is two, when there is a task "整理发票".
  const against = part => PASS.test(bare(part)) || !plain.some(other => FAIL.test(bare(other))) || known.some(title => { const about = part.replace(/(?:[都也是])?(?:通过|合格)了?$/u, ''); return about.length > 1 && title.includes(about) && !names.includes(title); });
  const own = names.length > 0 || OWN_WORDS.test(rest), verdict = plain.some(part => good(part) || bad(part));
  const mixed = names.length > 1 ? verdict || plain.some(part => FINE.test(bare(part))) : own && plain.some(bad) && plain.some(part => good(part) && against(part));
  // "整理会议：不通过" is not about "整理", even when nothing is known of the longer name.
  const label = /([^\s\p{P}]*\uE000[^\s\p{P}]*)\s*[：:]/u.exec(rest)?.[1].replace(/^[我嗯那好][^\uE000]*/u, '').replaceAll(NAME, '').replace(LABEL, '');
  let outcome;
  if (own && !mixed && !label && !ASKING.test(rest)) {
    if (plain.some(part => FAIL.test(part))) outcome = 'failed';
    else if (parts.some(part => PASS.test(part)) && parts.every(part => PASS.test(part) || BESIDE.test(part))) outcome = 'passed';
  }
  return {name: names.length === 1 ? names[0] : undefined, outcome, mixed, several: !names.length && plain.some(part => SEVERAL.test(part) && (PASS.test(bare(part)) || FAIL.test(bare(part))))};
}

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
 * Whether a verdict of the Owner can only mean this run. By name it is the latest run of that name when the message was written;
 * an older one cannot be told apart. Without a name it is the only recent run nobody has judged: never one that has a verdict.
 * 'unclear': without a name, and another run waits just as well.
 */
function means(input, name, {title, endedAt, earlier}, others) {
  const at = written(input), before = others.filter(o => Date.parse(o.endedAt) <= at);
  if (name !== undefined) return name === title && !before.some(o => o.title === title && o.endedAt > endedAt);
  const recent = end => at - Date.parse(end) <= RECENT_MS;
  return !earlier && recent(endedAt) && (before.some(o => !o.verification && recent(o.endedAt)) ? 'unclear' : true);
}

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
 *   names(agent) → the titles of all its tasks, also of those that run or never finished (optional), spent() → the messages used by runs that are no longer kept, setVerification(agent, id, verification, {judged, experience}) as one write, and setExperience(agent, id, at, experience).
 *   report: what the run says itself; records: what the Host recorded of it; memory.settle: see settle()
 * @param {{run: string, outcome: string, evidence: string, lesson?: string, scope?: string}} args
 */
export async function review({ledgers, agent, input, conversation, memory, now = Date.now()}, {run: id, outcome, evidence, lesson, scope}) {
  if (!['passed', 'failed'].includes(outcome)) throw Error('outcome must be passed or failed');
  const quote = typeof evidence === 'string' ? evidence.trim() : '';
  if (!quote || quote.length > MAX_EVIDENCE) throw Error(`evidence must be 1 to ${MAX_EVIDENCE} characters`);
  let ledger, run;
  for (ledger of ledgers) if ((run = await ledger.reviewable(agent, id))) break;
  if (!run) throw Error('No such run');
  const {title, endedAt, report = '', records = [], verification: earlier, judged = [], experience} = run;
  const opposite = () => Error(`Owner 刚说的是“${input.text.trim().slice(0, 50)}”，与这个结论相反；什么都没有记录`);
  const fromOwner = input?.origin === 'direct_user' && now >= input.receivedAt && now - input.receivedAt <= OWNER_MS, key = fromOwner ? messageKey(input, conversation) : undefined;
  const used = list => list.includes(key) || (!!input.messageId && list.includes(input.messageId)), uses = o => used(o.judged ?? []) || isFrom(o.verification?.message, input);

  // This message has spoken about this run already: called twice, or delivered again. It decides nothing any more.
  if (fromOwner && uses({judged, verification: earlier})) {
    if (!(earlier.by === 'owner' && (judged.at(-1) === key || isFrom(earlier.message, input)))) throw Error('这条回复以前用过，之后 Owner 又给了新的结论；什么都没有改变');
    if (earlier.outcome !== outcome) throw opposite();
    const answer = {run: id, title, verification: earlier, repeated: true};
    if (lesson === undefined) return answer;
    // Only the turn it came with may still add the one lesson.
    if (experience?.taught || earlier.message?.sessionId !== input.sessionId || earlier.message.eventSeq !== input.eventSeq) return {...answer, lesson: {saved: false, reason: '这条回复已经用过，没有重复记录'}};
    return record(answer, earlier, judged);
  }

  // A verdict of an older version kept only the platform's id of its message.
  const before = judged.length || !earlier?.message?.messageId ? judged : [earlier.message.messageId];
  // The Owner's last message counts when it came after the run ended and can only mean this run.
  const spoken = input?.origin === 'direct_user' && now >= input.receivedAt && Math.min(input.receivedAt, written(input)) >= Date.parse(endedAt);
  const others = spoken ? (await Promise.all(ledgers.map(l => l.finished(agent)))).flat().filter(o => o.id !== id) : [];
  const {name, outcome: verdict, mixed, several} = spoken ? verdictOf(input.text, [title, ...others.map(o => o.title), ...ledgers.flatMap(l => l.names?.(agent) ?? [])]) : {};
  const unclear = why => Error(`没有记录，这条回复也没有用掉：${why}。请 Owner 一条一条回复，每条只说一个任务和一个结论，例如“${title}：通过”或“${title}：不通过”。在那之前不要自己记结论`);
  // It decides nothing for any run, and no other proof may stand in for what the Owner has yet to say clearly.
  if (mixed) throw unclear('Owner 这条回复说了几个任务，或者同时说了通过和不通过，不能确定怎么算');
  const said = fromOwner ? verdict : undefined, taken = said && (others.find(uses) ?? (ledgers.some(l => used(l.spent?.() ?? [])) ? {title: '一次较早的任务'} : undefined));
  const meaning = fromOwner && (said || several) && !taken && means(input, name, {title, endedAt, earlier}, others), meant = said && meaning === true;
  if (meaning === 'unclear') throw unclear('有几次任务都在等验收，Owner 这条回复没有说是哪一个');
  if (meant && earlier?.by === 'owner' && !isLater(input, earlier, judged)) throw Error(judged.length ? '这条回复写在 Owner 现有的结论之前，现在才送到；什么都没有改变' : `现有结论是旧版本记下的，无法确认这条回复比它新；什么都没有改变。请 Owner 现在再回复一次“${title}：通过”或“${title}：不通过”`);
  if (meant && said !== outcome) throw opposite();
  // The Host read that message itself, so it is the evidence; how the character repeats it decides nothing.
  if (!meant) {
    if (earlier?.by === 'owner') throw Error(`Owner 已经对这次任务给出结论，只有 Owner 能改变它，而且要说出任务名：“${title}：通过”或“${title}：不通过”；什么都没有记录`);
    const found = list => quote.length >= 4 && list.some(text => text.includes(quote));
    if (!found(records) && !(outcome === 'failed' && found([report]))) {
      if (taken) throw Error(`这条回复已经用于${taken.title === title ? '另一次' : ''}“${taken.title}”，不能再算到这一次；什么都没有记录`);
      throw Error(`没有记录：依据必须是产物或工具结果里的原文，执行者自己的说法不能证明通过。没有这样的依据时，请 Owner 验收，让他回复“${title}：通过”或“${title}：不通过”，再用整条回复作依据`);
    }
  }
  const {receivedAt, sentAt, sessionId, messageId, eventSeq} = input ?? {};
  const verification = {outcome, by: meant ? 'owner' : 'character', evidence: meant ? input.text.trim().slice(0, MAX_EVIDENCE) : quote, at: iso(now),
    ...(meant ? {message: {sessionId, messageId, eventSeq, at: iso(receivedAt), ...(sentAt === undefined ? {} : {sentAt: iso(sentAt)})}} : {})};
  return record({run: id, title, verification}, verification, meant ? [...before, key] : before);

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

// Whether a finished run did what was asked. Three things are kept apart: that it
// ended, what the character found when it checked, and what the Owner said. A run's
// own words are never evidence of its success: that takes something the Host
// recorded itself (the files, the tool results), or the Owner's plain verdict on
// this very run. A lesson can only come from such a check.
const OWNER_MS = 600000, RECENT_MS = 24 * 3600000, MAX_EVIDENCE = 500;

// Closed on purpose: a verdict that is not recognised costs one question, never a wrong "passed".
const PASS = /^(?:通过|合格|没(?:有)?问题|(?:做|完成)得(?:很好|不错)|(?:很)?满意|完全正确)了?$/u, BESIDE = /^(?:可以|好|好的|行|对|嗯|很好|不错|谢谢|辛苦)了?$/u;
const FAIL = /^(?:还|都|也|是)?(?:不(?:通过|合格|行|可以|对|满意|正确)|[没未](?:有)?(?:通过|完成|做完|做好|做对)|有(?:点|些|很多)?问题|重做|重来|返工|(?:做|弄|搞|写)?错|失败)了?$/u;
const LEAD = /^的?(?:这个|这次的?|刚才的?)?(?:任务|结果|产物|报告)?的?(?:验收|核对|检查)?/u, ASKING = /[?？吗么]|是不是|有没有|吧$/u;
// Words nobody uses about anything but finished work. "没问题" alone may answer some other question.
const OWN_WORDS = /任务|结果|产物|报告|验收|核对|通过|合格|满意|做得|完成|做[完好对错]|重做|返工/u;
/** What the Owner's message says about a run: 'passed', 'failed', or undefined when it is no plain verdict or may be about something else. */
export function verdictOf(text, title) {
  const rest = text.split(title).join('，');
  if (ASKING.test(rest) || (rest === text && !OWN_WORDS.test(rest))) return undefined;
  const parts = rest.split(/[\s\p{P}]+/u).map(part => part.replace(LEAD, '')).filter(Boolean);
  if (parts.some(part => FAIL.test(part))) return 'failed';
  return parts.some(part => PASS.test(part)) && parts.every(part => PASS.test(part) || BESIDE.test(part)) ? 'passed' : undefined;
}

/** Whether a stored verdict came from this message. The platform may deliver one message twice, so its id decides. */
const isFrom = (message, input) => !!message && (input.messageId ? message.messageId === input.messageId : message.at === new Date(input.receivedAt).toISOString());

/**
 * Whether a verdict of the Owner can only mean this run. By name it is the latest run of that name when the message came;
 * an older one cannot be told apart. Without a name it is the only recent run nobody has judged: never one that has a verdict.
 */
function means({text, receivedAt}, {title, endedAt, earlier}, others) {
  const before = others.filter(o => Date.parse(o.endedAt) <= receivedAt);
  if (text.includes(title)) return !before.some(o => (o.title === title ? o.endedAt > endedAt : o.title.includes(title) && text.includes(o.title)));
  const recent = at => receivedAt - Date.parse(at) <= RECENT_MS;
  return !earlier && recent(endedAt) && !before.some(o => !o.verification && recent(o.endedAt));
}

/**
 * @param {{ledgers: object[], agent: object, input?: {text: string, origin: string, receivedAt: number, sessionId: string, messageId: string, eventSeq: number}, memory?: {reviewed: Function, learn: Function}, now?: number}} host
 *   each ledger has reviewable(agent, id) → {title, endedAt, report, records, verification} | undefined, finished(agent) → {id, title, endedAt, verification}[] and
 *   setVerification(agent, id, verification). report: what the run says itself; records: what the Host recorded of it
 * @param {{run: string, outcome: string, evidence: string, lesson?: string, scope?: string}} args
 */
export async function review({ledgers, agent, input, memory, now = Date.now()}, {run: id, outcome, evidence, lesson, scope}) {
  if (!['passed', 'failed'].includes(outcome)) throw Error('outcome must be passed or failed');
  const quote = typeof evidence === 'string' ? evidence.trim() : '';
  if (!quote || quote.length > MAX_EVIDENCE) throw Error(`evidence must be 1 to ${MAX_EVIDENCE} characters`);
  let ledger, run;
  for (ledger of ledgers) if ((run = await ledger.reviewable(agent, id))) break;
  if (!run) throw Error('No such run');
  const {title, endedAt, report = '', records = [], verification: earlier} = run;
  // The Owner's last message counts when it came after the run ended and can only mean this run.
  const said = input?.origin === 'direct_user' && now >= input.receivedAt && now - input.receivedAt <= OWNER_MS && input.receivedAt >= Date.parse(endedAt) ? verdictOf(input.text, title) : undefined;
  const others = said ? (await Promise.all(ledgers.map(l => l.finished(agent)))).flat().filter(o => o.id !== id) : [];
  const used = others.find(o => isFrom(o.verification?.message, input)), meant = said && !used && (isFrom(earlier?.message, input) || means(input, {title, endedAt, earlier}, others));
  if (meant && said !== outcome) throw Error(`Owner 刚说的是“${input.text.trim().slice(0, 50)}”，与这个结论相反；什么都没有记录`);
  // The Host read that message itself, so it is the evidence; how the character repeats it decides nothing.
  if (!meant) {
    if (earlier?.by === 'owner') throw Error(`Owner 已经对这次任务给出结论，只有 Owner 能改变它，而且要说出任务名：“${title}：通过”或“${title}：不通过”；什么都没有记录`);
    const found = list => quote.length >= 4 && list.some(text => text.includes(quote));
    if (!found(records) && !(outcome === 'failed' && found([report]))) {
      if (used) throw Error(`这条回复已经用于${used.title === title ? '另一次' : ''}“${used.title}”，不能再算到这一次；什么都没有记录`);
      throw Error(`没有记录：依据必须是产物或工具结果里的原文，执行者自己的说法不能证明通过。没有这样的依据时，请 Owner 验收，让他回复“${title}：通过”或“${title}：不通过”，再用整条回复作依据`);
    }
  }
  const verification = {outcome, by: meant ? 'owner' : 'character', evidence: meant ? input.text.trim().slice(0, MAX_EVIDENCE) : quote, at: new Date(now).toISOString(),
    ...(meant ? {message: {sessionId: input.sessionId, messageId: input.messageId, eventSeq: input.eventSeq, at: new Date(input.receivedAt).toISOString()}} : {})};
  // Lessons of the opposite verdict go first: whatever fails after this, none of them outlives it.
  memory?.reviewed({id, outcome});
  await ledger.setVerification(agent, id, verification);
  const answer = {run: id, title, verification};
  if (lesson === undefined) return answer;
  try {
    if (!memory) throw Error('No long-term memory is available');
    const row = memory.learn({lesson, scope, run: {id, title, ...verification}});
    return {...answer, lesson: {saved: true, id: row.id, statement: row.statement}};
  } catch (error) { return {...answer, lesson: {saved: false, reason: error.message}}; }
}

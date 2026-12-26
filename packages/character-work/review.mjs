// Whether a finished run did what was asked, with evidence the Host can find:
// words from the result itself, or the Owner's own answer. A run's statement
// about its success is never enough. A lesson can only come from such a check.
const OWNER_MS = 600000, MAX_EVIDENCE = 500;

/**
 * @param {{ledgers: object[], agent: object, input?: {text: string, origin: string, receivedAt: number}, memory?: {reviewed: Function, learn: Function}, now?: number}} host
 *   each ledger has reviewable(agent, id) → {title, texts} | undefined and setVerification(agent, id, verification)
 * @param {{run: string, outcome: string, evidence: string, lesson?: string, scope?: string}} args
 */
export async function review({ledgers, agent, input, memory, now = Date.now()}, {run: id, outcome, evidence, lesson, scope}) {
  if (!['passed', 'failed'].includes(outcome)) throw Error('outcome must be passed or failed');
  const quote = typeof evidence === 'string' ? evidence.trim() : '';
  if (!quote || quote.length > MAX_EVIDENCE) throw Error(`evidence must be 1 to ${MAX_EVIDENCE} characters`);
  let ledger, run;
  for (ledger of ledgers) if ((run = await ledger.reviewable(agent, id))) break;
  if (!run) throw Error('No such run');
  // The whole message: a part of "不可以" must not count as "可以".
  const byOwner = input?.origin === 'direct_user' && now >= input.receivedAt && now - input.receivedAt <= OWNER_MS && input.text.trim() === quote;
  if (!byOwner && !(quote.length >= 4 && run.texts.some(text => text.includes(quote)))) throw Error('The evidence is neither in the result nor the whole last message of the Owner; nothing was recorded');
  const verification = {outcome, by: byOwner ? 'owner' : 'character', evidence: quote, at: new Date(now).toISOString()};
  await ledger.setVerification(agent, id, verification);
  const answer = {run: id, title: run.title, verification};
  try {
    memory?.reviewed({id, outcome});
    if (lesson === undefined) return answer;
    if (!memory) throw Error('No long-term memory is available');
    const row = memory.learn({lesson, scope, run: {id, title: run.title, outcome, by: verification.by, evidence: quote}});
    return {...answer, lesson: {saved: true, id: row.id, statement: row.statement}};
  } catch (error) { return {...answer, lesson: {saved: false, reason: error.message}}; }
}

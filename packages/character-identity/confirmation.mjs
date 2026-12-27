// Sharing a memory with every character. Permission is for one fact in exactly
// the words that become visible. The Owner's own message gives it only when it
// is nothing but one plain request around that fact: whatever else it says (a
// second fact, a "not", a question, a quotation, a condition) leaves something
// over, and then the Owner is asked. This list is closed on purpose; a phrase
// that is missing here costs one question, never a wrong share.
//
// The fact itself is held to the same rule. The model chooses what one memory
// holds, so its text may carry a second fact or a limit along. Only one short
// clause without any punctuation is read as one fact; inside it every word that
// could limit, deny, join or doubt something, or speak to the character, means
// asking. QUALIFIED is wide on purpose and need not be complete: it only keeps
// questions away from plain facts. The approval is the way for all the rest.
const WHO='(?:所有|全部|每个|每一个|各个|其他|其它|别的)的?角色们?(?:全都|都|也)*',KNOW='(?:记住|记得|记下|知道|了解)';
const REQUEST=new RegExp('^请?(?:'+WHO+'(?:要|得)?(?:记住|记下)|'+WHO+'(?:要|得)'+KNOW+'|(?:让|叫)'+WHO+'(?:要|能)?'+KNOW+'|(?:共享|同步|分享|告诉)给?'+WHO+')$','u');
const CLAUSE=/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u,MAX_CLAUSE=40,SPACED=/\p{Script=Han} \p{Script=Han}/u,SUBJECT=/我|用户|主人/gu;
const QUALIFIED=/[不没无未勿别莫仅只除但却若如果假且并而或暂免禁你您]|可能|也许|大概|好像|似乎|应该|以及|同时|还有|保密|秘密|私下|隐私|角色|知道|告诉|直到|之前|之后|\b(?:not?|never|only|just|except|unless|if|but|or|and|until|maybe|perhaps|secret|private|you|your)\b/iu;
const single=fact=>fact.length<=MAX_CLAUSE&&CLAUSE.test(fact)&&!SPACED.test(fact)&&!QUALIFIED.test(fact)&&(fact.match(SUBJECT)??[]).length<=1;
const trimmed=text=>text.replace(/^[\s，,：:；;。.！!]+|[\s，,：:；;。.！!]+$/gu,'');
const unclear=()=>Object.assign(Error('需要 Owner 亲口同意'),{code:'SHARE_UNCLEAR'});
/** The Owner's current message as permission to share `memory`, when it is exactly that request. */
export function shareEvidence(input,memory,now=Date.now()){
  if(input?.origin!=='direct_user'||!(now-input.receivedAt<=600000)||now<input.receivedAt)throw unclear();
  const text=input.text.normalize('NFKC'),fact=trimmed(memory.statement.normalize('NFKC')),parts=fact?text.split(fact).map(trimmed):[];
  if(parts.length!==2||!parts.includes('')||!REQUEST.test(parts.join(''))||!single(fact))throw unclear();
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text};
}
/**
 * The Owner's permission to share `memory` as it is now: the message itself, or the answer to a question that shows the text.
 * @param {(text: string) => Promise<string>} [ask] DSH's native approval; without it only the message counts
 */
export async function sharePermission(input,memory,ask){
  try{return shareEvidence(input,memory);}catch(error){if(error.code!=='SHARE_UNCLEAR')throw error;}
  // Only an answer that would count is suggested.
  if(!ask)throw Error('需要 Owner 亲口同意。'+(single(trimmed(memory.statement.normalize('NFKC')))?'请让 Owner 回复：所有角色都记住：'+memory.statement:'这条记忆不止一件事，或带有限定，现在没有办法让 Owner 看着原文同意；先拆成只说一件事的短句，再逐条请 Owner 同意'));
  const until=memory.expires_at?`到 ${new Date(memory.expires_at).toLocaleString('zh-CN')} 为止`:'长期有效，可以随时撤回';
  const shown=`让所有角色都知道下面这一条，${until}：\n${memory.statement}`,outcome=await ask(shown);
  if(outcome!=='allowed-once')throw Error('Owner 没有同意共享，什么都没有改变。停下来告诉用户，不要换个说法再申请');
  return {origin:'direct_user',channel:'native-approval',quote:shown};
}
// QQ-specific confirmation remains in the Character identity integration.
export function confirmationEvidence(input, memory, quote, now=Date.now()) {
  if (!input || input.origin!=='direct_user' || now-input.receivedAt>600000 || now<input.receivedAt) throw Error('Recent Owner evidence required');
  if (typeof quote!=='string' || input.text.trim()!==quote.trim()) throw Error('Complete Owner message required; excerpts cannot confirm');
  const statement=quote.trim().replace(/^(?:请)?确认(?:记忆)?[：:\s]*/u,'').replace(/[。！!]$/u,'').trim();
  if (!/^(?:请)?确认/u.test(quote.trim()) || ![memory.id,memory.statement].includes(statement)) throw Error('Explicit confirmation of exact memory required');
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text,confirmedAt:new Date(now).toISOString()};
}

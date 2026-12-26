const EVERYONE='(?:所有|全部|每个|每一个|各个|其他|其它|别的)的?角色们?',NOT='(?:不要|不用|不必|不想|不许|不能|不准|不该|不希望|无需|禁止|别(?!的|忘))';
const SHARE=new RegExp('(?:'+EVERYONE+'(?:全都|都|也)?(?:要|得|能|应该|可以|给我|一起)?(?:记住|记得|记下|记一下|知道|了解|共享)|(?:共享|同步|分享|告诉|说)(?:给|到|一下)?'+EVERYONE+')(?!了?(?:吗|么|没|嘛|[?？]))','u');
const REFUSED=new RegExp(NOT+'[^，。,；;！!？?\\n：:]{0,8}'+EVERYONE,'u');
/** The Owner's current message as permission to share `memory`; `supported` says that the memory was taken from it. */
export function shareEvidence(input,memory,{supported=false}={},now=Date.now()){
  if(!input||input.origin!=='direct_user'||now-input.receivedAt>600000||now<input.receivedAt)throw Error('Recent Owner evidence required');
  // A negation inside the fact itself must not count, so the fact is cut out first.
  const named=input.text.includes(memory.statement),request=input.text.replaceAll(memory.statement,'。');
  if(!(named||supported)||!SHARE.test(request)||REFUSED.test(request))throw Error('需要 Owner 亲口同意。请让 Owner 回复：所有角色都记住：'+memory.statement);
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text};
}
// QQ-specific confirmation remains in the Character identity integration.
export function confirmationEvidence(input, memory, quote, now=Date.now()) {
  if (!input || input.origin!=='direct_user' || now-input.receivedAt>600000 || now<input.receivedAt) throw Error('Recent Owner evidence required');
  if (typeof quote!=='string' || input.text.trim()!==quote.trim()) throw Error('Complete Owner message required; excerpts cannot confirm');
  const statement=quote.trim().replace(/^(?:请)?确认(?:记忆)?[：:\s]*/u,'').replace(/[。！!]$/u,'').trim();
  if (!/^(?:请)?确认/u.test(quote.trim()) || ![memory.id,memory.statement].includes(statement)) throw Error('Explicit confirmation of exact memory required');
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text,confirmedAt:new Date(now).toISOString()};
}

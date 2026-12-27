/** The platform's own time of a message, the same when it is delivered again. It cannot be later than its arrival; undefined when the platform names none. */
export function writtenAt(timestamp,receivedAt){
  const time=typeof timestamp==='number'?timestamp:Date.parse(timestamp);
  return Number.isFinite(time)&&time>0?Math.min(time,receivedAt):undefined;
}

// Sharing a memory with every character is a proposal of the model that the
// Owner decides on in the native approval: this text, for all characters, until
// this moment. No wording of a chat message is a permission. What a sentence
// limits ("for a day", "only if", "except") cannot be read from it reliably, and
// the model chooses what one memory says, so the end is a field of its own and
// the Owner sees it beside the text. The Owner page shares directly: there the
// Owner acts on the entry itself.
const WHO='(?:所有|全部|每个|每一个|各个|其他|其它|别的)的?角色们?(?:全都|都|也)*',KNOW='(?:记住|记得|记下|知道|了解)';
const REQUEST=new RegExp('^请?(?:'+WHO+'(?:要|得)?(?:记住|记下)|'+WHO+'(?:要|得)'+KNOW+'|(?:让|叫)'+WHO+'(?:要|能)?'+KNOW+'|(?:共享|同步|分享|告诉)给?'+WHO+')$','u');
const trimmed=text=>text.replace(/^[\s，,：:；;。.！!]+|[\s，,：:；;。.！!]+$/gu,'');
const unclear=()=>Object.assign(Error('需要 Owner 亲口同意'),{code:'SHARE_UNCLEAR'});
/** Whether the Owner's current message asks for exactly this text to be shared, and says nothing else. It only decides how the question is put. */
export function shareEvidence(input,memory,now=Date.now()){
  if(input?.origin!=='direct_user'||!(now-input.receivedAt<=600000)||now<input.receivedAt)throw unclear();
  const text=input.text.normalize('NFKC'),fact=trimmed(memory.statement.normalize('NFKC')),parts=fact?text.split(fact).map(trimmed):[];
  if(parts.length!==2||!parts.includes('')||!REQUEST.test(parts.join('')))throw unclear();
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text};
}
/**
 * The Owner's permission to share `memory` as it is now, until `until` (null: until it is withdrawn).
 * `grant` names what was allowed; the store shares nothing else with it.
 * @param {(text: string) => Promise<string>} [ask] DSH's native approval
 */
export async function sharePermission(input,memory,ask,{until=memory.expires_at??null,category}={}){
  if(!ask)throw Error('现在没有办法让 Owner 看着原文同意，什么都没有改变。请 Owner 在 /character/ 的“记忆”页里共享这一条');
  let said='';try{shareEvidence(input,memory);}catch{if(input?.origin==='direct_user'&&input.text?.trim())said=`\n你刚才说的是：“${input.text.trim().slice(0,200)}”`;}
  const shown=`让所有角色都知道下面这一条：\n${memory.statement}\n\n对象：你的全部角色，包括以后新建的\n有效期：${until?`到 ${new Date(until).toLocaleString('zh-CN',{dateStyle:'full',timeStyle:'medium'})} 为止，到时自动失效`:'长期有效，直到撤回'}\n正文里写的期限、条件或例外不会自动生效，只有上面的有效期算数。${said}`;
  const outcome=await ask(shown);
  if(outcome!=='allowed-once')throw Error((outcome==='rejected'?'Owner 拒绝了，':'没有得到 Owner 的回答，')+'所以没有共享，什么都没有改变。停下来告诉用户，不要换个说法再申请');
  return {origin:'direct_user',channel:'native-approval',quote:shown,grant:{memoryId:memory.id,revision:memory.revision,statement:memory.statement,category,until}};
}
// QQ-specific confirmation remains in the Character identity integration.
export function confirmationEvidence(input, memory, quote, now=Date.now()) {
  if (!input || input.origin!=='direct_user' || now-input.receivedAt>600000 || now<input.receivedAt) throw Error('Recent Owner evidence required');
  if (typeof quote!=='string' || input.text.trim()!==quote.trim()) throw Error('Complete Owner message required; excerpts cannot confirm');
  const statement=quote.trim().replace(/^(?:请)?确认(?:记忆)?[：:\s]*/u,'').replace(/[。！!]$/u,'').trim();
  if (!/^(?:请)?确认/u.test(quote.trim()) || ![memory.id,memory.statement].includes(statement)) throw Error('Explicit confirmation of exact memory required');
  return {sessionId:input.sessionId,eventSeq:input.eventSeq,messageId:input.messageId,origin:'direct_user',quote:input.text,confirmedAt:new Date(now).toISOString()};
}

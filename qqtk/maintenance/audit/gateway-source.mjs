// The reviewed gateway, SDK and QQ sources of an explicit code-only fixture, shared by
// the QQTK audit and Character's joint audit; never instantiates QQBot or contacts QQ.
import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {createConversations} from '../../plugin-sources/dsh-agent-io/conversation.mjs';
import {createAgentIO} from '../../plugin-sources/dsh-agent-io/io.mjs';
import {createTurnControls} from '../qq-conversation-fixture.mjs';
const sdk=process.env.QQBOT_AUDIT_SDK_DIR,qq=process.env.QQBOT_AUDIT_DIST;
assert(sdk&&qq,'Set QQBOT_AUDIT_SDK_DIR and QQBOT_AUDIT_DIST to isolated code-only fixture directories');
const {StreamSession}=await import(pathToFileURL(path.join(sdk,'streaming.js')));
const {MessageApi}=await import(pathToFileURL(path.join(sdk,'protocol/api/messages.js')));
const {ApiClient}=await import(pathToFileURL(path.join(sdk,'protocol/api/api-client.js')));
const {ApiError}=await import(pathToFileURL(path.join(sdk,'protocol/types.js')));
const {concurrencyGuard}=await import(pathToFileURL(path.join(sdk,'middleware/concurrency-guard.js')));
const {ReplyLimiter}=await import(pathToFileURL(path.join(qq,'transport/reply-limiter.js')));
const {cacheMsgId,getCachedReplyIds,createReplyIdCache}=await import(pathToFileURL(path.join(qq,'transport/msgid-cache.js')));
const {ConfigSchema}=await import(pathToFileURL(path.join(qq,'config.js')));
// The reviewed QQ text adapter (no imports) from this checkout.
const {createQQTextAdapter,classifyQQError}=await import(new URL('../qqbot-src/dist/transport/qq-text-adapter.js',import.meta.url));
const source=fs.readFileSync(new URL('../qqbot-src/dist/gateway/bootstrap.js',import.meta.url),'utf8');
const targetSource=fs.readFileSync(path.join(qq,'transport/reply-target.js'),'utf8').replace(/^import .*;\r?\n/gm,'').replaceAll('export function','function');
const {resolveReplyTarget,sendResolvedMarkdown}=vm.runInNewContext(targetSource+'\n;({resolveReplyTarget,sendResolvedMarkdown});',{getCachedReplyIds,MsgType:{MARKDOWN:2}});
const slice=(start,end)=>{const a=source.indexOf(start),b=source.indexOf(end,a);assert(a>=0&&b>a,start);return source.slice(a,b);};
const makeSender=vm.runInNewContext('(function(bot,deliveryRecorder,replyIds=createReplyIdCache()){'+slice('    const replyLimiter =','    // Optional Agent policy')+'return {sender,replyLimiter,replyIds};})',{ReplyLimiter,resolveReplyTarget,sendResolvedMarkdown,createReplyIdCache});
const makeOutbound=vm.runInNewContext(slice('export function createInteractionOutbound','export async function bootstrapGateway').replace(/^export (async )?function/gm,'$1function')+';createInteractionOutbound;',{AbortController,AbortSignal,createTurnControls,randomUUID:()=> 'fixture-0000-4000',createOutboundHandler:()=>()=>{}});
// The gateway's own Unified Agent I/O adapter registration (the only chat output path).
const registerAdapter=vm.runInNewContext('(function(conversation,config,chunkMarkdownText,sender,diagnostics,outboundHandler,ctx){'+slice('    // Unified Agent I/O text adapter',"    ctx\n        .on('session/event'")+'})',{createQQTextAdapter});
const micro=()=>new Promise(r=>setImmediate(r));
// Line-based stand-in for the markdown chunker (the real one is covered by the light tests).
const chunk=(text,limit)=>{const out=[];let cur='';for(const line of text.split('\n')){const next=cur?cur+'\n'+line:line;if(cur&&next.length>limit){out.push(cur);cur=line;}else cur=next;}if(cur)out.push(cur);return out.length?out:[text];};
// The caller supplies the Interaction policy class: QQTK has none of its own.
// The real Interaction policy, gateway bridge, Unified Agent I/O, shared Conversation
// wiring, QQ text adapter, gateway sender, reply limiter and SDK MessageApi.
export const gatewayFixture=Interaction=>function fixture(t,{rejectOver=Infinity,onRequest,diagnostics,limit=4500}={}){
 const payloads=[],agent={session:{header:{id:'fixture'}},status:'running'},timers=new Map();let timer=0;
 const policy=new Interaction(agent,{throttleMs:0},{now:Date.now,set:fn=>{timers.set(++timer,fn);return timer;},clear:id=>timers.delete(id)});t.after(()=>policy.dispose());
 const api=new MessageApi({async request(_token,_method,_path,body){payloads.push(structuredClone(body));if((body.markdown?.content??body.content_raw??'').length>rejectOver)throw Error('fixture: over platform limit');if(onRequest)await onRequest(body);return {id:'synthetic-receipt'};}},{getAccessToken:async()=> 'synthetic-token'},{markdownSupport:true});
 const bot={sendMarkdown:(target,text)=>api.sendRaw(target.scope,target.targetId,{appId:'fixture',clientSecret:'dummy'},{markdown:{content:text},msg_id:target.msgId}),send:opts=>api.sendRaw(opts.target.scope,opts.target.targetId,{appId:'fixture',clientSecret:'dummy'},{markdown:opts.markdown,...opts.extra}),openStream(){throw Error('QQ chat output never opens an SDK stream');}};
 const {sender,replyLimiter}=makeSender(bot,diagnostics);
 const record={agent,sessionKey:'fixture',sessionId:'fixture',scope:'c2c',peerId:'fixture-owner',replyTarget:{scope:'c2c',targetId:'fixture-owner',msgId:'fixture-message'}};
 const manager={getOrCreate:async()=>record,getSessionRecord:()=>record,isCurrentSession:r=>r===record,findBySessionId:()=>record};
 // The shared Conversation wiring supplies the policy and the route, as in the Gateway.
 const io=createAgentIO(),config={textChunkLimit:limit};
 const conversation=createConversations(io,{createInput:m=>m,interactionPolicy:()=>policy})({platform:'qq-official',adapter:'qq-official-gateway',accountId:'fixture',manager,scopes:{direct:'c2c',group:'group'},admits:()=>true});
 const outbound=makeOutbound({get:()=>{throw Error('policy comes from the Conversation wiring');}},manager,sender,config,{warn(){},debug(){},error(){}},undefined,diagnostics,io,conversation);
 registerAdapter(conversation,config,chunk,sender,diagnostics,outbound,{effect(){}});
 const event=(type,data={})=>outbound(agent.session,{type,data});
 // What the shared handoff does for an admitted QQ input: QQ tracking, then the policy.
 manager.registerInteractionInput=(r,m)=>{manager.trackInteractionInput(r,m);policy.admitInput(m);};
 const input={id:'native-fixture-input',source:{kind:'user'}};manager.registerInteractionInput(record,input);event('turn/start',{turn:1});event('user/message',{turn:1,message:input});
 const final=text=>event('assistant/message',{turn:1,message:{content:[{type:'text',text}]}});
 const texts=()=>payloads.map(b=>b.markdown?.content);
 return {policy,record,manager,sender,replyLimiter,payloads,event,final,timers,io,texts};
};
export {createConversations,createAgentIO,sdk,StreamSession,MessageApi,ApiClient,ApiError,concurrencyGuard,ReplyLimiter,cacheMsgId,getCachedReplyIds,createReplyIdCache,ConfigSchema,createQQTextAdapter,classifyQQError,source,targetSource,resolveReplyTarget,sendResolvedMarkdown,slice,makeSender,makeOutbound,registerAdapter,micro,chunk,qq};

import { LayeredMemory } from './layered.mjs';
import { SharedFacts } from './shared.mjs';
import { processJobs, worthExtracting, EXTRACTION_PROMPT } from './extraction.mjs';
import { CONSOLIDATION_PROMPT } from './personality.mjs';
import { observeLifecycle } from './lifecycle.mjs';
import { BlockAssembler, createUserMessage } from '@deepseek-ai/dsh-llm';
import { isAbsolute } from 'node:path';
import { requireMemoryIdentity } from './identity-contract.mjs';
export const name='character-memory-core';
export const inject=['memoryIdentity','llm','agents','agentDefaultModel'];
export function apply(ctx,config){
 if(!config.database||!isAbsolute(config.database))throw Error('An explicit absolute project database path is required');
 if(config.sharedDatabase!==undefined&&!isAbsolute(config.sharedDatabase))throw Error('sharedDatabase must be an absolute path');
 const identity=requireMemoryIdentity(ctx.get('memoryIdentity'));
 // The installed SDK uses a character heuristic. The store uses a more
 // conservative Unicode-aware estimate; it is not a model tokenizer.
 const store=new LayeredMemory(config.database,(c,a)=>identity.authorize(c,a),{consolidateIntervalMs:config.consolidateIntervalMs??21600000,...(config.sharedDatabase?{shared:new SharedFacts(config.sharedDatabase)}:{})});
 let closed=false,busy=false,lastActivity=Date.now();const abort=new AbortController();
 ctx.provide('characterMemory',store);ctx.provide('dshMemory',store);
 const removeIngress=identity.onEvidence((trusted,evidence)=>{
  lastActivity=Date.now();
  try{store.noteInput(trusted,evidence);}catch{ctx.logger?.warn('Memory topic rejected');}
  if(config.autoCapture===false)return;
  try{if(worthExtracting(evidence.text))store.enqueue(trusted,evidence);}catch{ctx.logger?.warn('Memory evidence rejected');}
 });
 ctx.on('session/event',(session,event)=>{
  if(config.autoCapture===false)return;
  try{if(observeLifecycle(store,identity,ctx.agents,session,event))lastActivity=Date.now();}catch{ctx.logger?.warn('Memory lifecycle requires a trusted live Session');}
 });
 async function generate(trusted,input,system,purpose){
  const agent=ctx.agents.get(trusted.sessionId);if(!agent||agent.status==='running')throw Error('Memory work requires idle Agent');
  const route=agent.session.requestHeader()?.config??ctx.agentDefaultModel.currentSelection();
  if(!route?.provider||!route.model)throw Error('Memory model route unavailable');
  const assembler=new BlockAssembler(),signal=AbortSignal.any([abort.signal,AbortSignal.timeout(config.extractTimeoutMs??90000)]);
  for await(const chunk of ctx.llm.stream({provider:route.provider,model:route.model,system,messages:[createUserMessage({content:[{type:'text',text:JSON.stringify(input)}],source:{kind:purpose}})],sessionId:trusted.sessionId,maxTokens:4000,purpose,signal}))assembler.push(chunk);
  signal.throwIfAborted();if(assembler.finish.kind!=='stop')throw Error('Memory stream incomplete');
  const blocks=assembler.blocks();if(blocks.some(b=>!['text','reasoning'].includes(b.type)))throw Error('Non-text memory output');
  const text=blocks.filter(b=>b.type==='text').map(b=>b.text).join('');if(!text.trim())throw Error('Empty memory output');return text;
 }
 // The current Session still shows its own chat, so memories mostly matter in the
 // next one: a Session is read once it is quiet, holds a full batch or was replaced.
 const idleMs=config.idleMs??600000,batchSize=config.batchSize??20,retryMs=config.retryMs??300000,settleMs=Math.min(idleMs,10000),BATCH_CHARS=16000;
 let retryAt=0;
 // A failed batch is retried in smaller parts, so one message cannot fail the rest.
 const limits=[batchSize,Math.ceil(batchSize/4),1];
 // Each batch is chosen when its turn comes: the call before it may take a minute.
 function* due(quiet){
  const groups=store.db.prepare("SELECT session,scope,count(*) n FROM extraction_jobs WHERE status='pending' AND attempts<3 GROUP BY session,scope ORDER BY min(at)").all();
  for(const {session,scope,n} of groups){
   let trusted,replaced=false;try{trusted=identity.forSession(session);}catch{replaced=true;try{trusted=identity.current(JSON.parse(scope));}catch{continue;}}
   const agent=ctx.agents.get(trusted.sessionId);if(!agent||agent.status==='running'||!(quiet||replaced||n>=batchSize))continue;
   const pending=store.db.prepare("SELECT * FROM extraction_jobs WHERE status='pending' AND attempts<3 AND session=? AND scope=? ORDER BY attempts,at,rowid LIMIT ?").all(session,scope,batchSize);
   const jobs=[];let chars=0;
   for(const job of pending){
    if(job.attempts!==pending[0].attempts||jobs.length===limits[job.attempts]||(jobs.length&&chars+job.evidence.length>BATCH_CHARS))break;
    chars+=job.evidence.length;jobs.push(job);
   }
   if(jobs.length)yield {trusted,jobs};
  }
 }
 async function extract({trusted,jobs}){
  const settle=(job,status,error,done)=>store.db.prepare("UPDATE extraction_jobs SET status=?,error=?"+(done?",evidence='{}'":'')+" WHERE id=? AND status='running'").run(status,error,job.id);
  const usable=jobs.filter(job=>{
   store.db.prepare("UPDATE extraction_jobs SET status='running',attempts=attempts+1 WHERE id=?").run(job.id);
   try{store.assertReusableEvidence(trusted,JSON.parse(job.evidence));return true;}catch{settle(job,'failed','source_review_required');return false;}
  });
  if(!usable.length)return;
  try{
   const results=await processJobs(store,identity,usable,input=>generate(trusted,input,EXTRACTION_PROMPT,'memory-extraction'));
   if(!closed)usable.forEach((job,i)=>settle(job,'done',JSON.stringify(results[i]),true));
  }catch(error){if(!closed){ctx.logger?.warn('Memory extraction failed: '+(error instanceof SyntaxError?'the answer is not JSON':error.message));retryAt=Date.now()+retryMs;for(const job of usable)settle(job,job.attempts+1>=3?'failed':'pending','extraction_failed');}}
 }
 async function drain(){
  const waited=Date.now()-lastActivity;
  if(busy||closed||config.autoCapture===false||waited<settleMs)return;busy=true;
  try{
   const quiet=waited>=idleMs;
   if(Date.now()>=retryAt)for(const batch of due(quiet)){if(closed||Date.now()<retryAt)break;await extract(batch);}
   if(!closed&&quiet&&config.consolidation!==false)for(const trusted of store.activeContexts()){
    if(closed)break;
    const agent=ctx.agents.get(trusted.sessionId);if(!agent||agent.status==='running')continue;
    try{await store.consolidate(trusted,input=>generate(trusted,input,CONSOLIDATION_PROMPT,'memory-consolidation'));}catch{ctx.logger?.warn('Memory consolidation deferred or rejected');}
   }
  }finally{busy=false;}
 }
 ctx.effect(()=>{const timer=setInterval(()=>void drain().catch(()=>ctx.logger?.warn('Memory background cycle failed')),5000);return()=>{closed=true;abort.abort();clearInterval(timer);removeIngress();store.close();};});
}

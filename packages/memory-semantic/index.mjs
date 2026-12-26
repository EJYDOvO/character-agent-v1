// Semantic recall for the layered Memory Core (D1). The Character Core bundle declares it, so a normal
// Character installation runs it; the provisioned model and runtime decide whether it can work.
//
//   mode: active  (default) dense ranking + exact identifier pin + similarity floor; FTS5 on any failure
//         shadow  vectors are built and compared, but every caller still receives the FTS5 result
//         off     nothing is loaded; recall is byte-for-byte the FTS5 path
//
// If the model, runtime or index cannot be used, Memory starts normally on FTS5 and layers_status
// reports semantic.mode 'unavailable' with the reason.
//
// The Memory Core stays the only authority: it decides which rows are valid for a trusted handle,
// re-reads every returned row, and owns identity, ACL, provenance, conflicts, revisions, expiry and
// forgetting. This plugin owns a model, a derived sidecar index and an indexer. Nothing else.
import path from 'node:path';
import fs from 'node:fs';

// The sidecar must never be the Memory Core database or one of its journal files, under any spelling:
// relative segments, hard links and directory links included. Same file = same device and inode, or the
// same real path for files that do not exist yet. NTFS ids exceed 2^53, so they are compared as bigints.
function sameFile(a,b){
 try{const x=fs.statSync(a,{bigint:true}),y=fs.statSync(b,{bigint:true});if(x.ino&&y.ino)return x.dev===y.dev&&x.ino===y.ino;}catch{}
 const real=p=>{try{return fs.realpathSync.native(p);}catch{try{return path.join(fs.realpathSync.native(path.dirname(p)),path.basename(p));}catch{return path.resolve(p);}}};
 const ra=real(a),rb=real(b);return process.platform==='win32'?ra.toLowerCase()===rb.toLowerCase():ra===rb;
}
function assertSeparateFromCore(indexFile,store){
 let core;try{core=store.db?.location?.();}catch{}
 if(!core)return;
 for(const suffix of ['','-wal','-shm','-journal'])if(sameFile(indexFile,core+suffix)||sameFile(indexFile+suffix,core))throw Error('indexFile must not be the Memory Core database or one of its journal files');
}
import {resolveModel,modelVersion} from './models.mjs';
import {VectorIndex} from './vector-index.mjs';
import {SemanticRanker} from './ranker.mjs';
import {createProvider} from './provider.mjs';

export const name='memory-semantic';
export const inject=['dshMemory','agents'];

const number=(value,fallback,min,max)=>{const n=value??fallback;if(!Number.isFinite(n)||n<min||n>max)throw Error('Invalid semantic recall setting');return n;};
const unitVector=(v,dim)=>{if(!(v instanceof Float32Array)||v.length!==dim)return null;let n=0;for(const x of v){if(!Number.isFinite(x))return null;n+=x*x;}n=Math.sqrt(n);if(!(n>0))return null;return v.map(x=>x/n);};
const brief=error=>String(error?.message??error).replace(/[A-Za-z]:[\\/][^\s'"]+|\/[^\s'"]{12,}/g,'<path>').slice(0,160);

// Usable without cordis (tests, evaluation): returns the attached runtime, or null for mode off.
// `busy()` (optional) reports that the Host is doing foreground work; indexing then waits.
export function attach(store,config={},{provider:injected,logger,busy}={}){
 const mode=config.mode??'active';
 if(!['off','shadow','active'].includes(mode))throw Error('Invalid semantic recall mode');
 if(mode==='off')return null;
 for(const method of ['setSemanticRanker','semanticCandidates','semanticOrphans','activeContexts'])if(typeof store?.[method]!=='function')throw Error('Memory Core without semantic recall support: '+method);
 if(typeof config.indexFile!=='string'||!path.isAbsolute(config.indexFile))throw Error('An explicit absolute indexFile is required');
 assertSeparateFromCore(config.indexFile,store);
 const model=resolveModel(config.model),provider=injected??createProvider(config.provider,model);
 const version=modelVersion(model,provider.identity?.()??{kind:'custom'});
 let index;try{index=new VectorIndex(config.indexFile,version,model.dim);}catch(error){if(!injected)try{provider.close?.();}catch{}throw error;}
 if(index.recreated)logger?.warn?.('Semantic index was unreadable and has been recreated empty; it will be rebuilt');
 const ranker=new SemanticRanker({mode,index,provider,model,modelVersion:version,topK:number(config.topK,50,1,64),minCoverage:number(config.minCoverage,0.9,0,1),prepareTimeoutMs:number(config.prepareTimeoutMs,250,10,5000)});
 const batch=number(config.indexBatch,8,1,64),interval=number(config.indexIntervalMs,5000,200,3600000),sweepEvery=number(config.sweepIntervalMs,600000,1000,86400000),maxDeferMs=number(config.maxIndexDeferMs,120000,0,3600000),quietMs=number(config.quietAfterQueryMs,2000,0,60000);
 const state={busy:false,closed:false,lastSweep:0,lastRun:Date.now(),indexed:0,removed:0,cycles:0,deferred:0,lastIndexError:null,recreated:index.recreated};
 // One indexer step. Every row is an independent atomic upsert, so stopping anywhere is safe; the
 // statement comes from Core for a handle Core itself considers live, and is re-checked before the
 // write so a correction or forget that happened during the model call is never overwritten.
 async function cycle({force=false}={}){
  if(state.busy||state.closed)return {skipped:true};
  // Foreground work first: while an Agent of this store is running, wait (bounded, so a Host that is
  // never idle still gets its index eventually).
  // The model encodes one text at a time and cannot be interrupted, so a query that arrives while a long
  // record is being indexed waits for it. Messages come in bursts: stay out of the way for a moment
  // after every query as well.
  if(!force&&maxDeferMs>0&&Date.now()-state.lastRun<maxDeferMs){let active=Date.now()-(ranker.lastQueryAt??0)<quietMs;if(!active)try{active=busy?.()===true;}catch{}if(active){state.deferred++;return {deferred:true};}}
  state.busy=true;
  try{
   state.cycles++;state.lastRun=Date.now();let embedded=0;
   // sweepDue is cleared only once the sweep has finished, so a delete that fails again is retried next cycle.
   if(ranker.sweepDue||Date.now()-state.lastSweep>=sweepEvery){state.lastSweep=Date.now();ranker.sweepDue=true;for(const id of store.semanticOrphans(index.entries())){index.remove(id);state.removed++;}ranker.sweepDue=false;}
   for(const ctx of store.activeContexts()){
    if(state.closed||embedded>=batch)break;
    let rows;try{rows=store.semanticCandidates(ctx);}catch{continue;}
    const todo=rows.filter(r=>!index.current(r)).slice(0,batch-embedded);if(!todo.length)continue;
    const vectors=await provider.embed(todo.map(r=>r.statement),'document');
    if(state.closed)break;
    let live;try{live=new Map(store.semanticCandidates(ctx).map(r=>[r.id,r]));}catch{continue;}
    todo.forEach((row,i)=>{const now=live.get(row.id),vector=unitVector(vectors[i],model.dim);if(now&&now.fingerprint===row.fingerprint&&vector){index.upsert(row.id,now.revision,now.fingerprint,vector);embedded++;}});
   }
   index.flushRebinds();index.scrub();state.indexed+=embedded;state.lastIndexError=null;if(mode==='shadow')ranker.persist();
   return {embedded};
  }catch(error){state.lastIndexError=brief(error);return {error:state.lastIndexError};}
  finally{state.busy=false;}
 }
 const status=ranker.status.bind(ranker);
 ranker.status=()=>({...status(),indexer:{indexed:state.indexed,removed:state.removed,cycles:state.cycles,deferred:state.deferred,recreated:state.recreated,lastError:state.lastIndexError},worker:provider.usage?.()});
 store.setSemanticRanker(ranker);
 const timer=setInterval(()=>void cycle(),interval);timer.unref?.();
 logger?.info?.('Semantic recall '+mode+' with '+version);
 return {mode,model,modelVersion:version,ranker,index,provider,cycle,
  close(){if(state.closed)return;state.closed=true;clearInterval(timer);try{store.setSemanticRanker(null);}catch{}ranker.persist();try{provider.close?.();}catch{}try{index.close();}catch{}}};
}

// Stands in when semantic recall was requested but cannot run: every call answers "not available", so
// Core uses FTS5, and the reason is visible in layers_status instead of only in a log line.
export function unavailableRanker(requested,error){
 const reason=brief(error);
 return {mode:'active',prepare:async()=>false,awaitQuery:async()=>false,rank:()=>null,status:()=>({mode:'unavailable',requested,reason})};
}

export function apply(ctx,config={}){
 // A broken model, runtime or index must never stop the Host or Memory: report and stay on FTS5.
 let runtime=null,store=null,fallback=null;
 try{
  store=ctx.get('dshMemory');let agents=null;try{agents=ctx.get('agents');}catch{}
  const busy=()=>{for(const handle of store.activeContexts())if(agents?.get?.(handle.sessionId)?.status==='running')return true;return false;};
  runtime=attach(store,config,{logger:ctx.logger,busy});
 }catch(error){
  ctx.logger?.warn?.('Semantic recall unavailable, using FTS5: '+brief(error));
  if((config.mode??'active')!=='off'&&typeof store?.setSemanticRanker==='function')try{fallback=unavailableRanker(config.mode??'active',error);store.setSemanticRanker(fallback);}catch{fallback=null;}
 }
 ctx.effect(()=>()=>{runtime?.close();if(fallback)try{store.setSemanticRanker(null);}catch{}});
}

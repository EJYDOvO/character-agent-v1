// Native capability probe for the Alpha.2/RC.4 baseline (scripts/capability-baseline.cjs).
// Runs inside an official Host on an isolated Home with a deterministic model:
// the native Creator (Preset cordis) as shipped, no Character or QQ code.
// Phase 1 records the actual tool list, a real tool call, approval behaviour,
// services, Skills, Spawn with an explicit model, a model switch of an
// existing child and concurrent children; phase 2 is a new Host process that
// cold-restores the parent and child Sessions. Synthetic data only.
import fs from 'node:fs';import {randomUUID} from 'node:crypto';
import {LlmAdapter,createUserMessage} from '@deepseek-ai/dsh-llm';
export const name='capability-probe';
export const inject=['agents','agentPresets','llm','tools','sessions','subagents'];
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const PROVIDER='cap-fixture',CONTEXT=new Set(['runtime-context','skill-catalog','time-context','agent-instructions','ptc-mode','todo-reminder','latest-reminder','plugin-reference']);
// A child's prompt arrives wrapped ("Agent lead sent a message: ", prompt, completion note) as separate blocks.
const textOf=message=>{const texts=(message?.content??[]).filter(b=>b.type==='text').map(b=>b.text);return texts.find(t=>/^probe-[a-z0-9-]+$/.test(t))??texts.join('');};
export function apply(ctx,config){
 const requests=[];
 // Every route declares its capacity, as docs/INTEGRATION.md requires for real models:
 // RC.4 checks context pressure for the target before a switched route runs.
 class Fixture extends LlmAdapter{
 async resolveModel(provider,model,signal){const base=typeof super.resolveModel==='function'?await super.resolveModel(provider,model,signal):{};return {...base,provider,id:model,name:base?.name||model,context:{contextWindow:128000}};}
 async *stream(request){
  const inputs=request.messages.filter(m=>m.role==='user'&&!CONTEXT.has(m.source?.kind)),input=textOf(inputs.at(-1));
  const toolResults=request.messages.filter(m=>m.role==='tool').length;
  const skills=request.messages.filter(m=>m.source?.kind==='skill-catalog').flatMap(m=>m.source.entries??[]).map(e=>e.name);
  const contextKinds=[...new Set(request.messages.filter(m=>m.role==='user').map(m=>m.source?.kind).filter(Boolean))].sort();
  // The child's own log, read while it runs: a switched child is not resident afterwards.
  const selections=(ctx.agents.get(request.sessionId)?.session.snapshotEvents?.()??[]).filter(e=>e.type==='model/selection').map(e=>e.data?.model);
  requests.push({sessionId:request.sessionId,selections,provider:request.provider,model:request.model,input,toolResults,tools:(request.tools??[]).map(t=>t.name).sort(),skills,contextKinds});
  const call=(name,args)=>({type:'tool-call-delta',index:0,id:'call-'+randomUUID(),name,argumentsDelta:JSON.stringify(args)});
  const last=request.messages.at(-1);
  if(last?.role==='user'&&input==='probe-read')yield call('read',{file_path:config.cwd+'/probe.txt'});
  else if(last?.role==='user'&&input.startsWith('probe-write-')){const kind=input.slice('probe-write-'.length);
   yield call('write',{file_path:config.outside+'/'+kind+'.txt',content:'x',...(kind==='plain'?{}:{sandbox_permissions:'danger-full-access',justification:'probe '+kind})});}
  else if(last?.role==='user'&&input==='probe-spawn')yield call('subagent',{description:'probe child',prompt:'probe-child',provider:PROVIDER,model:'m2'});
  else if(last?.role==='user'&&input==='probe-spawn-denied')yield call('subagent',{description:'probe denied',prompt:'probe-child',provider:PROVIDER,model:'not-allowed'});
  else if(last?.role==='user'&&input==='probe-concurrent'){
   yield call('subagent',{description:'probe a',prompt:'probe-child-a',provider:PROVIDER,model:'m2'});
   yield {...call('subagent',{description:'probe b',prompt:'probe-child-b',provider:PROVIDER,model:'m3'}),index:1};
  }else yield {type:'text-delta',index:0,text:input.startsWith('probe-child')?'child-ok '+request.model:'ok '+request.model};
  yield {type:'finish',reason:{kind:'stop'}};
 }}
 ctx.llm.registerAdapter([PROVIDER],new Fixture());
 const names=agent=>{try{return (ctx.tools.getAll?ctx.tools.getAll(agent):ctx.tools.schemas(agent)).map(t=>t.name).sort();}catch(error){return {error:error.message};}};
 const create=async(preset,sessionId=randomUUID())=>(await ctx.agents.create({sessionId,meta:{cwd:config.cwd,agentPreset:preset},agentOptions:{provider:PROVIDER,model:'m1'},setup:async c=>{await ctx.agentPresets.mount(c,preset);}})).agent;
 const resume=async(sessionId,preset)=>(await ctx.agents.resume({resumeSessionId:sessionId,agentOptions:{provider:PROVIDER,model:'m1'},setup:async c=>{if(preset)await ctx.agentPresets.mount(c,preset);}})).agent;
 const say=async(agent,text)=>{const before=requests.length;agent.followup(createUserMessage({content:[{type:'text',text}],source:{kind:'user'}}));await agent.whenIdle();return requests.slice(before);};
 const events=agent=>agent.session.snapshotEvents?agent.session.snapshotEvents():[];
 const waitFor=async(test,ms=20000)=>{const until=Date.now()+ms;while(Date.now()<until){if(test())return true;await sleep(50);}return false;};
 const service=id=>{try{return ctx.get(id)!==undefined;}catch{return false;}};
 // approval/request is a waterfall: a listener decides or passes the request on.
 // Only this probe's own writes are answered.
 const approvals=[];let onAsk;
 ctx.on('approval/request',(req,next)=>{
  const kind=/probe (approved|rejected|cancelled)$/.exec(req?.reason??'')?.[1];if(!kind)return next();
  approvals.push(kind);onAsk?.(kind);
  return kind==='approved'?'allowed-once':kind==='rejected'?'rejected':new Promise(()=>{});
 },{prepend:true});
 ctx.effect(()=>{const timer=setTimeout(()=>void run(),1500);return()=>clearTimeout(timer);});
 async function run(){
  const report={runId:config.runId,phase:config.phase,host:config.version,ok:false,facts:{}};const f=report.facts;
  try{
   if(config.phase===1){
    fs.writeFileSync(config.cwd+'/probe.txt','probe-content');
    const creator=await create('cordis');
    f.creatorTools=names(creator);
    f.services=Object.fromEntries(['mcpManager','skills','schedule','subagents','subagentModelSelection','computerUse','im','approval','userQuestions','sessionPersistence','jobs'].map(id=>[id,service(id)]));
    // A real read through the native tool path.
    const read=await say(creator,'probe-read');
    const readResult=events(creator).filter(e=>e.type==='tool/result').at(-1);
    f.toolCall={tool:'read',steps:read.length,resultSeen:!!readResult,isError:readResult?.data?.message?.isError??readResult?.data?.isError??null,
     content:JSON.stringify(readResult?.data??{}).includes('probe-content')};
    f.firstRequest={tools:read[0]?.tools,skills:[...new Set(read[0]?.skills)].sort(),contextKinds:read[0]?.contextKinds};
    // Writes outside the workspace on their own Session: without a request the sandbox
    // refuses; with one, the file exists only after an approval. "cancelled" stops the
    // turn while the request is still open.
    const writer=await create('cordis');f.outsideWrite={};
    for(const kind of ['plain','approved','rejected','cancelled']){
     const before=approvals.length,seen=events(writer).length;
     onAsk=kind==='cancelled'?()=>setTimeout(()=>writer.cancel({kind:'user'}),100):undefined;
     await say(writer,'probe-write-'+kind);await sleep(100);
     const own=events(writer).slice(seen),result=own.filter(e=>e.type==='tool/result').at(-1);
     f.outsideWrite[kind]={approvalRequests:approvals.length-before,decided:own.filter(e=>e.type==='approval/decided').at(-1)?.data?.outcome??null,
      fileCreated:fs.existsSync(config.outside+'/'+kind+'.txt'),isError:result?.data?.message?.isError??result?.data?.isError??null};
    }
    f.outsideWrite.policy=events(writer).filter(e=>['approval/policy','permission/preset','sandbox/mode'].includes(e.type)).map(e=>e.type+':'+JSON.stringify(e.data)).slice(0,3);
    // Spawn with an explicit allowed model, then a route outside the allowlist.
    const parentBefore=creator.model?.current?.();
    await say(creator,'probe-spawn');
    await waitFor(()=>requests.some(r=>r.input==='probe-child'&&r.sessionId!==creator.id));
    const childRequest=requests.find(r=>r.input==='probe-child'&&r.sessionId!==creator.id);
    await waitFor(()=>requests.some(r=>r.sessionId===creator.id&&r.toolResults>=2));
    f.spawn={childModel:childRequest?.model,childTools:childRequest?.tools.length,parentModelAfter:requests.filter(r=>r.sessionId===creator.id).at(-1)?.model,
     parentSelectionUnchanged:JSON.stringify(parentBefore)===JSON.stringify(creator.model?.current?.())};
    const deniedFrom=requests.length;await say(creator,'probe-spawn-denied');await sleep(500);
    const denied=events(creator).filter(e=>e.type==='tool/result').at(-1);
    f.spawnDenied={childStarted:requests.slice(deniedFrom).some(r=>r.sessionId!==creator.id&&r.input==='probe-child'),isError:denied?.data?.message?.isError??denied?.data?.isError??null,result:JSON.stringify(denied?.data??{}).slice(0,240)};
    // Switch the existing (finished, continuable) child's model through the native
    // subagent manager (RC.4 selectModel); nothing else may change.
    const childId=childRequest?.sessionId;
    if(childId&&typeof ctx.subagents?.selectModel==='function'){
     const residentAtSwitch=await waitFor(()=>!ctx.agents.get(childId),15000).then(released=>!released);
     const recorded=await ctx.subagents.selectModel(childId,{provider:PROVIDER,model:'m3'},{kind:'ancestor',agent:creator},AbortSignal.timeout(20000));
     const before=requests.length;const sent=await ctx.subagents.sendMessage(creator,childId,[{type:'text',text:'probe-child-2'}],{signal:AbortSignal.timeout(20000)}).then(id=>({id}),e=>({error:e?.code??String(e?.message??e).slice(0,200)}));
     await waitFor(()=>requests.slice(before).some(r=>r.sessionId===childId&&r.input==='probe-child-2'));
     const switched=requests.slice(before).filter(r=>r.sessionId===childId&&r.input==='probe-child-2');
     const other=await create('cordis');const otherReq=await say(other,'probe-other');
     f.switch={recorded,childModel:switched.at(-1)?.model,childToolsSame:switched.at(-1)?.tools.join()===childRequest.tools.join(),
      parentSelection:creator.model.current(),newSessionModel:otherReq.at(-1)?.model,selectionEvent:switched.at(-1)?.selections.at(-1)==='m3',api:'subagents.selectModel',sent,residentAtSwitch};
    }else f.switch={unsupported:true,api:typeof ctx.subagents?.selectModel};
    // Two children in one assistant message, each on its own route.
    await say(creator,'probe-concurrent');
    await waitFor(()=>['probe-child-a','probe-child-b'].every(t=>requests.some(r=>r.input===t)));
    f.concurrent=Object.fromEntries(['probe-child-a','probe-child-b'].map(t=>[t,requests.find(r=>r.input===t)?.model??null]));
    // The trusted selectModel API validates only that a route resolves; allowedModels governs model-authored Spawn.
    const childB=requests.find(r=>r.input==='probe-child-b')?.sessionId;
    if(childB&&typeof ctx.subagents?.selectModel==='function'){await waitFor(()=>!ctx.agents.get(childB),15000);
     f.selectOutsideAllowlist=await ctx.subagents.selectModel(childB,{provider:PROVIDER,model:'not-allowed'},{kind:'ancestor',agent:creator},AbortSignal.timeout(20000)).then(()=>'accepted',e=>e?.code??e?.message);}
    // Parent -> child message to a finished child that was not switched.
    const childA=requests.find(r=>r.input==='probe-child-a')?.sessionId;
    if(childA&&typeof ctx.subagents?.sendMessage==='function'){const before=requests.length;
     const sent=await ctx.subagents.sendMessage(creator,childA,[{type:'text',text:'probe-child-a2'}],{signal:AbortSignal.timeout(20000)}).then(id=>({id}),e=>({error:e?.code??String(e?.message??e).slice(0,200)}));
     await waitFor(()=>requests.slice(before).some(r=>r.sessionId===childA));
     f.message={sent:!!sent.id,error:sent.error,childRan:requests.slice(before).some(r=>r.sessionId===childA),model:requests.slice(before).filter(r=>r.sessionId===childA).at(-1)?.model??null,
      resident:!!ctx.agents.get(childA),tail:(ctx.agents.get(childA)?.session.snapshotEvents()??[]).slice(-4).map(e=>e.type)};}
    await ctx.sessions.flush(creator.session);
    fs.writeFileSync(config.cwd+'/phase1.json',JSON.stringify({parent:creator.id,child:childId}));
   }else{
    const saved=JSON.parse(fs.readFileSync(config.cwd+'/phase1.json','utf8'));
    const parent=await resume(saved.parent,'cordis');const parentReq=await say(parent,'probe-after-restart');
    f.restore={parentModel:parentReq.at(-1)?.model,parentEvents:events(parent).length};
    // The parent continues the cold child natively; the child must keep its switched route.
    if(saved.child&&typeof ctx.subagents?.sendMessage==='function'){const before=requests.length;
     await ctx.subagents.sendMessage(parent,saved.child,[{type:'text',text:'probe-child-after-restart'}],{signal:AbortSignal.timeout(20000)}).catch(e=>{f.restore.childError=String(e?.message??e).slice(0,200);});
     await waitFor(()=>requests.slice(before).some(r=>r.sessionId===saved.child));
     f.restore.childModel=requests.slice(before).filter(r=>r.sessionId===saved.child).at(-1)?.model??null;}
   }
   report.ok=true;
  }catch(error){report.error=String(error?.stack??error).slice(0,1200);}
  fs.writeFileSync(config.result,JSON.stringify(report,null,2));
 }
}

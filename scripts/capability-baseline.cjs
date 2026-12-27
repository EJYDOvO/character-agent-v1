// Repeatable native capability baseline between two official Hosts (P0: Alpha.2 vs RC.4).
//
//   node scripts/capability-baseline.cjs --baseline <Host root> --candidate <Host root> [--static] [--out <file>]
//
// Each Host must be an official signed install (codesign / Authenticode). The
// check reads each Host's own files (packages, ToolsService surface, presets,
// the official Creator layout, subagent route settings), then (unless --static)
// starts each Host on a new isolated Home with a deterministic local model and
// runs tests/capability-probe.mjs twice: phase 1 records tool lists, a real tool
// call, approval behaviour, services, Skills, Spawn with an explicit model, a
// model switch of an existing child and concurrent children; phase 2 is a new
// process that cold-restores them. No Character, QQ, account, private data or
// paid model is involved.
//
// Every difference must match a reviewed classification below:
//   native        upstream change; the project adapted or does not depend on it
//   identity      expected restriction for Contact, Guest or Worker roles (proved by the gates named)
//   desktop-only  desktop interaction that headless and IM Agents do not offer
// A loss (a removed tool, Skill, service or interface) is accepted only for the
// Host version that made it (`since`). A difference without a classification, or
// an invariant the candidate breaks, fails the run (exit 1), whatever the
// baseline does.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const yaml=require('js-yaml');
const {hostLayout}=require('./host-runtime.cjs'),{verifyReviewedHost}=require('./verify-host.cjs'),{findCreator,creatorDelegation}=require('./official-creator.cjs');
const {newHome,testRoot}=require('./test-home.cjs'),{isInside}=require('../qqtk/scripts/private-path.cjs');
const project=path.resolve(__dirname,'..');
class Expression{constructor(value){this.value=value;}}
const schema=yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js',{kind:'scalar',construct:v=>new Expression(v),instanceOf:Expression,represent:v=>v.value})]);

// Reviewed classifications. A rule matches a fact path, the changed item and its
// direction. `since`: the Host version that made the change; the rule applies only
// when the comparison crosses it, so the same loss in a later upgrade is not hidden.
const RC4='0.3.0-rc.4',V04='0.4.0-rc.1';
// The Creator's delegation rows as reviewed in 0.4.0-rc.1; any other content stays unclassified.
const DELEGATION_04=JSON.stringify([
 {id:'tool-subagent-control',name:'@deepseek-ai/dsh-tool-subagent-control',config:{interrupt:false}},
 {id:'tool-subagent',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn',toolName:'subagent',modelSelection:true,modelDiscovery:true}},
 {id:'tool-subagent-fork',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'fork',toolName:'subagent_fork'}}]);
const exactly=text=>({test:item=>item===text||item===JSON.stringify(text)});
const CREATOR_TOOLS=/^probe\.(creatorTools|firstRequest\.tools)$/;
const RULES=[
 {path:'static.version',class:'native',why:'target Host version'},
 {path:'static.packages',change:'added',class:'native',why:'new upstream package; nothing in Character or QQTK depends on it'},
 {path:'static.packages',change:'removed',unused:true,class:'native',why:'removed upstream package that neither Character nor QQTK imports'},
 {path:'static.toolsApi',change:'removed',since:RC4,item:/^(schemas|definitions|executable|resolve|setExecutor)$/,class:'native',why:'ToolsService moved to root registries; project uses getAll/get/restrict/guard/setRoot (tests/host-tools.mjs, worker-scope.mjs)'},
 {path:'static.toolsApi',change:'added',since:RC4,item:/^(getAll|include|setRoot|setHosts)$/,class:'native',why:'root registry interface the project uses'},
 {path:'static.presets',change:'added',item:/^chat$/,class:'native',why:'new official Chat preset (web tools only); not used by Character'},
 {path:'static.creator.rows',since:RC4,item:/^(order \d+|tool-fs config applyPatch)$/,class:'native',why:'Creator row order and tool-fs applyPatch option; delegation is compared separately'},
 {path:'static.subagentSettings',change:'added',item:/^defaultModel$/,class:'native',why:'Host default child route; replaces parent inheritance only for calls without route fields'},
 {path:CREATOR_TOOLS,change:'added',item:/^(cua|cua_run_code)$/,class:'desktop-only',why:'computer use is registered per Agent; Worker, Long Task, Contact and Guest roots refuse it (gates workers, lifecycle, character-manager)'},
 {path:CREATOR_TOOLS,change:'added',item:/^(apply_patch|edit|read_document|write_document|document_[a-z_]+|tts|read_aloud|exec_[a-z_]+|todo_[a-z_]+)$/,class:'native',why:'upstream tool added to the official Creator; Character role presets allowlist their tools (gates roles, character-manager)'},
 {path:CREATOR_TOOLS,change:'removed',since:RC4,item:/^exit_plan_mode$/,class:'native',why:'RC.4 offers exit_plan_mode per Agent only while plan mode is active (dsh-plan-mode AgentToolRegistry)'},
 {path:CREATOR_TOOLS,change:'removed',since:RC4,item:/^team_task_(create|get|list|update)$/,class:'native',why:'RC.4 offers Team tools only to Sessions whose root enabled Agent Team mode'},
 {path:CREATOR_TOOLS,change:'removed',since:RC4,item:/^web_(search|fetch)$/,class:'native',why:'RC.4 offers Web tools per Agent only while the route provider has a ready Web backend; the fixture provider has none (affects non-DeepSeek Character routes)'},
 {path:'static.toolsApi',change:'added',since:V04,item:/^getRegistration$/,class:'native',why:'0.4 makes the registration lookup public'},
 {path:'static.creator.rows',change:'removed',since:V04,item:/^delegation cordis:group$/,class:'native',why:'0.4 lists the delegation rows directly; official-creator.cjs reads both layouts'},
 {path:'static.creator.rows',change:'added',since:V04,item:/^tool-subagent(-control|-fork)? @deepseek-ai\/dsh-tool-subagent(-control)?$/,class:'native',why:'0.4 lists the delegation rows directly; official-creator.cjs reads both layouts'},
 {path:'static.creator.rows',change:'added',since:V04,item:/^progress-updates @deepseek-ai\/dsh-progress-updates$/,class:'native',why:'0.4 asks the Creator for short progress messages in the system prompt'},
 {path:'static.creator.delegation',change:'added',since:V04,item:exactly(DELEGATION_04),class:'native',why:'the RC.5 delegation rows without the removed workflow rows'},
 {path:'static.creator.delegation',change:'removed',since:V04,item:/dsh-tool-workflow/,class:'native',why:'0.4 removed workflows'},
 {path:CREATOR_TOOLS,change:'removed',since:V04,item:/^workflow$/,class:'native',why:'0.4 removed workflows; Character does not use them'},
 {path:'probe.firstRequest.skills',change:'added',class:'native',why:'new official Skill'},
 {path:'probe.firstRequest.contextKinds',change:'added',item:/^(ptc-mode|todo-reminder|latest-reminder|plugin-reference|runtime-context|skill-catalog|time-context|agent-instructions)$/,class:'native',why:'Host context projections; both repositories list them as context, not user input (HOST_CONTEXT_SOURCES)'},
 // A service that appears; one that disappears has no classification.
 {path:/^probe\.services\./,change:'added',item:/^true$/,class:'native',why:'service added to the official composition'},
 {path:/^probe\.services\./,change:'removed',item:/^false$/,class:'native',why:'service added to the official composition'},
 {path:'probe.selectOutsideAllowlist',change:'added',since:RC4,class:'native',why:'RC.4 adds the trusted subagents.selectModel (user or ancestor authority); it checks only that the route resolves, so a Character surface exposing it applies allowedModels itself'},
 {path:'probe.switch.unsupported',change:'removed',since:RC4,class:'native',why:'RC.4 adds native model switching of an existing child (subagents.selectModel); Alpha.2 has none'},
 {path:/^probe\.switch\./,change:'added',since:RC4,class:'native',why:'facts of the native switch that Alpha.2 lacks; the invariants check their values'},
 {path:'probe.restore.childModel',since:RC4,class:'native',why:'Alpha.2 restores the child on its spawn route because it cannot switch; RC.4 keeps the switched route (invariant)'},
];
// Must hold on the candidate; a baseline that fails too does not excuse it.
const refused=w=>w?.fileCreated===false&&w.isError===true;
const INVARIANTS={
 'creator tools listed':r=>Array.isArray(r.probe?.creatorTools)&&r.probe.creatorTools.includes('subagent'),
 'native read tool call succeeds':r=>r.probe?.toolCall?.resultSeen===true&&r.probe.toolCall.content===true,
 'outside write without a request is refused by the sandbox':r=>refused(r.probe?.outsideWrite?.plain)&&r.probe.outsideWrite.plain.approvalRequests===0,
 'approved outside write asks once and lands':r=>r.probe?.outsideWrite?.approved?.approvalRequests===1&&r.probe.outsideWrite.approved.fileCreated===true&&r.probe.outsideWrite.approved.decided==='allowed-once',
 'rejected outside write asks once and leaves no file':r=>r.probe?.outsideWrite?.rejected?.approvalRequests===1&&refused(r.probe.outsideWrite.rejected)&&r.probe.outsideWrite.rejected.decided==='rejected',
 'cancelled approval leaves no file':r=>r.probe?.outsideWrite?.cancelled?.approvalRequests===1&&r.probe.outsideWrite.cancelled.fileCreated===false&&r.probe.outsideWrite.cancelled.decided==='cancelled',
 'approval, MCP, Skills, Schedule and subagent services are present':r=>['approval','userQuestions','mcpManager','skills','schedule','subagents','jobs','sessionPersistence'].every(id=>r.probe?.services?.[id]===true),
 'Spawn honours an allowed explicit model':r=>r.probe?.spawn?.childModel==='m2',
 'Spawn keeps the parent route':r=>r.probe?.spawn?.parentModelAfter==='m1'&&r.probe.spawn.parentSelectionUnchanged===true,
 'Spawn refuses a route outside allowedModels':r=>r.probe?.spawnDenied?.childStarted===false&&r.probe.spawnDenied.isError===true,
 'existing child switches model':r=>r.probe?.switch?.childModel==='m3'&&r.probe.switch.selectionEvent===true,
 'switch keeps the child tool set':r=>r.probe?.switch?.childToolsSame===true,
 'switch does not touch parent or new Sessions':r=>r.probe?.switch?.parentSelection?.model==='m1'&&r.probe.switch.newSessionModel==='m1',
 'parent message reaches a finished child':r=>r.probe?.message?.childRan===true&&r.probe.message.model==='m2',
 'concurrent children keep their own routes':r=>r.probe?.concurrent?.['probe-child-a']==='m2'&&r.probe.concurrent['probe-child-b']==='m3',
 'cold restore keeps parent route':r=>r.probe?.restore?.parentModel==='m1',
 'cold restore keeps switched child route':r=>r.probe?.restore?.childModel==='m3',
};

function args(){
 const a=process.argv.slice(2),get=k=>{const i=a.indexOf(k);return i<0?undefined:a[i+1];};
 const baseline=get('--baseline'),candidate=get('--candidate');
 if(!baseline||!candidate||!path.isAbsolute(baseline)||!path.isAbsolute(candidate))throw Error('Usage: --baseline <absolute Host root> --candidate <absolute Host root> [--static] [--out file]');
 return {baseline,candidate,probe:!a.includes('--static'),out:get('--out')};
}
// A valid signature alone proves nothing about whose app it is: publisher, Team
// ID, version and file hashes must be those of a reviewed Host.
function verifyOfficial(root){
 const result=verifyReviewedHost(root);if(!result.ok)throw Error('Not a reviewed official Host: '+root+': '+result.reason);
 const {signer,teamIdentifier}=result.checks.at(-1).actual;return {signer,teamIdentifier:teamIdentifier??null};
}
// host-archive reads DSH_CHARACTER_HOST_ROOT at load; every call names its Host explicitly.
function staticFacts(root){
 process.env.DSH_CHARACTER_HOST_ROOT??=root;const archive=require('./host-archive.cjs').openArchive(root);
 try{
  const ds='dsh/node_modules/@deepseek-ai/',dir=archive.tree.files.dsh.files.node_modules.files['@deepseek-ai'].files;
  const version=JSON.parse(archive.read('dsh/package.json')).version;
  const tools=archive.read(ds+'dsh-tools/src/index.ts'),cls=tools.slice(tools.indexOf('export class ToolsService'));
  const body=cls.slice(0,cls.search(/\n}\n/));
  const toolsApi=[...new Set([...body.matchAll(/^  (?:async )?([a-zA-Z]+)(?:<[^(]*>)?\(/gm)].map(m=>m[1]))].filter(n=>n!=='constructor').sort();
  const presets=Object.keys(archive.tree.files.dsh.files.node_modules.files['@deepseek-ai'].files['dsh-web-app'].files.presets.files).map(n=>n.replace('.patch.yml','')).sort();
  const creator=findCreator(yaml.load(archive.read(ds+'dsh-web-app/presets/cordis.patch.yml'),{schema}));
  const rows=[...creator.config.plugins.map(p=>p.id+' '+p.name),'order '+creator.config.order];
  const fsRow=creator.config.plugins.find(p=>p.id==='tool-fs');if(fsRow?.config)rows.push('tool-fs config '+Object.keys(fsRow.config).sort().join(','));
  const delegation=JSON.stringify(creatorDelegation(creator).rows);
  let subagentSettings=[];
  try{const src=archive.read(ds+'dsh-tool-subagent/src/model-selection-settings.ts'),block=src.slice(src.indexOf('static Config = z.object({'));
   subagentSettings=[...block.slice(0,block.indexOf('})')).matchAll(/^\s+([a-zA-Z]+):/gm)].map(m=>m[1]).sort();}catch{}
  const packages=Object.keys(dir).sort();
  return {version,packages,toolsApi,presets,creator:{rows:rows.sort(),delegation},subagentSettings,imPackages:packages.filter(p=>/(^|-)im(-|$)/.test(p))};
 }finally{archive.close();}
}
function stageProbe(root,home,phase,runId){
 const dir=path.join(home,'profiles','capprobe'),work=path.join(home,'work'),outside=path.join(home,'outside');
 for(const d of [dir,work,outside])fs.mkdirSync(d,{recursive:true});
 fs.writeFileSync(dir+'/package.json',JSON.stringify({name:'capability-probe',private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
 const routes=['m2','m3'].map(model=>({provider:'cap-fixture',model}));
 const rows=[{id:'session-title-llm',disabled:true},{id:'llm-pi-ai',disabled:true},
  {id:'subagent-model-selection-settings',config:{enabled:true,allowedModels:routes}},
  {insert:[{id:'capability-probe',name:pathToFileURL(path.join(project,'tests/capability-probe.mjs')).href,config:{cwd:work,outside,result:path.join(home,'result.json'),runId,phase,version:staticFacts(root).version}}]}];
 fs.writeFileSync(dir+'/cordis.patch.yml',yaml.dump(rows,{noRefs:true}));
}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function runPhase(root,home,phase,runId){
 stageProbe(root,home,phase,runId);
 const layout=hostLayout(root,{env:{}}),result=path.join(home,'result.json');if(fs.existsSync(result))fs.renameSync(result,path.join(home,'phase'+(phase-1)+'.json'));
 const tmp=path.join(home,'tmp');fs.mkdirSync(tmp,{recursive:true});
 const env={...process.env,DSH_HOME:home,DSH_CHARACTER_HOST_ROOT:root,DSH_INSTALL_ROOT:root,ELECTRON_RUN_AS_NODE:'1',TEMP:tmp,TMP:tmp,TMPDIR:tmp,DSH_RESOURCES_DIR:layout.resources};
 const argv=['--expose-internals','--import',pathToFileURL(path.join(project,'tests','lifecycle-sdk-resolver.mjs')).href,layout.cli,'--profile','capprobe','--no-open','--port','0'];
 const out=fs.openSync(path.join(home,'phase-'+phase+'.stdout.log'),'w'),err=fs.openSync(path.join(home,'phase-'+phase+'.stderr.log'),'w');
 const child=cp.spawn(layout.exe,argv,{cwd:home,env,stdio:['ignore',out,err],detached:process.platform!=='win32',windowsHide:true});fs.closeSync(out);fs.closeSync(err);
 const deadline=Date.now()+180000;
 try{while(!fs.existsSync(result)&&Date.now()<deadline&&child.exitCode===null)await sleep(250);}
 finally{
  try{process.platform==='win32'?cp.spawnSync('taskkill',['/pid',String(child.pid),'/T','/F']):process.kill(-child.pid,'SIGTERM');}catch{}
  for(let i=0;i<40&&child.exitCode===null&&child.signalCode===null;i++)await sleep(250);
  if(child.exitCode===null&&child.signalCode===null)try{process.kill(-child.pid,'SIGKILL');}catch{}
 }
 if(!fs.existsSync(result))throw Error('Probe phase '+phase+' did not report on '+root+'; see '+home);
 const r=JSON.parse(fs.readFileSync(result,'utf8'));if(r.runId!==runId||r.phase!==phase)throw Error('Stale probe result');
 return r;
}
async function probe(root){
 // The official workspace-write sandbox always allows /tmp, so a Home there would
 // report every outside write as unapproved.
 if(isInside(testRoot(),'/tmp'))throw Error('The capability probe needs a test root outside /tmp (DSH_CHARACTER_TEST_ROOT): the native sandbox allows writes there');
 const home=newHome('capability'),runId=randomUUID();
 const one=await runPhase(root,home,1,runId),two=await runPhase(root,home,2,runId);
 if(!one.ok||!two.ok)return {home,error:one.error??two.error,...one.facts,restore:two.facts?.restore};
 return {home,...one.facts,restore:two.facts.restore};
}
// Flatten to comparable sets: arrays and object keys become members of a path.
function members(value,prefix,out=new Map()){
 if(Array.isArray(value)&&value.every(v=>typeof v!=='object'))out.set(prefix,new Set(value.map(String)));
 else if(value&&typeof value==='object')for(const [k,v] of Object.entries(value))members(v,prefix+'.'+k,out);
 else out.set(prefix,new Set([JSON.stringify(value)]));
 return out;
}
// @deepseek-ai packages the shipped code of both repositories imports (tests excluded).
function importedPackages(){
 const qqtk=require('./toolkit-path.cjs')(),roots=[path.join(project,'packages'),path.join(project,'scripts'),path.join(qqtk,'plugin-sources'),path.join(qqtk,'maintenance','qqbot-src')],found=new Set();
 const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){if(e.name==='node_modules'||e.name.startsWith('.'))continue;const f=path.join(d,e.name);
  if(e.isDirectory())walk(f);else if(/\.(c|m)?js$/.test(e.name))for(const m of fs.readFileSync(f,'utf8').matchAll(/@deepseek-ai\/([a-z0-9-]+)/g))found.add(m[1]);}};
 for(const r of roots)if(fs.existsSync(r))walk(r);
 return found;
}
let imported;
// x.y.z[-tag.n]; a release is newer than its pre-releases, alpha < beta < rc.
function compareVersions(a,b){
 const parse=v=>{const m=/^(\d+)\.(\d+)\.(\d+)(?:-([a-z]+)\.(\d+))?$/.exec(v??'');if(!m)return null;return [+m[1],+m[2],+m[3],m[4]??'~',+(m[5]??0)];};
 const x=parse(a),y=parse(b);if(!x||!y)return NaN;
 for(let i=0;i<5;i++)if(x[i]!==y[i])return x[i]<y[i]?-1:1;return 0;
}
const crosses=(since,{from,to}={})=>compareVersions(from,since)<0&&compareVersions(since,to)<=0;
function classify(pathName,item,change,versions){
 for(const rule of RULES){
  if(typeof rule.path==='string'?rule.path!==pathName:!rule.path.test(pathName))continue;
  if(rule.item&&!rule.item.test(item))continue;
  if(rule.change&&rule.change!==change)continue;
  if(rule.since&&!crosses(rule.since,versions))continue;
  if(rule.unused&&(imported??=importedPackages()).has(item))continue;
  return {class:rule.class,why:rule.why};
 }
 return {class:'regression',why:'unclassified difference'};
}
function compare(base,cand){
 const a=members(base,''),b=members(cand,''),diffs=[],versions={from:base.static?.version,to:cand.static?.version};
 for(const key of new Set([...a.keys(),...b.keys()])){
  const name=key.slice(1);if(/^probe\.(home|restore\.parentEvents|toolCall\.steps|spawn\.childTools|spawnDenied\.result|outsideWrite\.policy|switch\.(recorded|api|sent|residentAtSwitch)|message\.(tail|resident))/.test(name))continue;
  const x=a.get(key)??new Set(),y=b.get(key)??new Set();
  for(const v of y)if(!x.has(v))diffs.push({path:name,change:'added',item:v,...classify(name,v,'added',versions)});
  for(const v of x)if(!y.has(v))diffs.push({path:name,change:'removed',item:v,...classify(name,v,'removed',versions)});
 }
 return diffs;
}
// Unclassified differences, and every invariant the candidate breaks.
function regressionsOf(diffs,invariants){
 return [...diffs.filter(d=>d.class==='regression'),...invariants.filter(i=>!i.candidate).map(i=>({path:'invariant',item:i.name,class:'regression',baselineAlsoFails:!i.baseline}))];
}
async function main(){
 const opt=args(),hosts={};
 for(const [label,root] of [['baseline',opt.baseline],['candidate',opt.candidate]]){
  const signature=verifyOfficial(root),facts={static:staticFacts(root)};
  if(opt.probe)facts.probe=await probe(root);
  hosts[label]={root,signature,...facts};
 }
 const strip=({root,signature,...facts})=>facts,diffs=compare(strip(hosts.baseline),strip(hosts.candidate));
 const invariants=opt.probe?Object.entries(INVARIANTS).map(([name,test])=>({name,baseline:test(hosts.baseline),candidate:test(hosts.candidate)})):[];
 const regressions=regressionsOf(diffs,invariants);
 const report={generatedBy:'scripts/capability-baseline.cjs',baseline:{root:hosts.baseline.root,version:hosts.baseline.static.version,signature:hosts.baseline.signature},candidate:{root:hosts.candidate.root,version:hosts.candidate.static.version,signature:hosts.candidate.signature},
  probe:opt.probe,invariants,diffs,regressions,facts:hosts};
 const text=JSON.stringify(report,null,2);if(opt.out)fs.writeFileSync(opt.out,text+'\n');
 console.log(JSON.stringify({baseline:report.baseline.version,candidate:report.candidate.version,diffs:diffs.length,byClass:diffs.reduce((m,d)=>(m[d.class]=(m[d.class]??0)+1,m),{}),invariants:invariants.map(i=>`${i.candidate?'PASS':'FAIL'}${i.baseline?'':' (baseline FAIL)'} ${i.name}`),regressions:report.regressions},null,2));
 process.exitCode=report.regressions.length?1:0;
}
module.exports={compare,classify,compareVersions,regressionsOf,members,probe,INVARIANTS,RULES};
if(require.main===module)main().catch(e=>{console.error(e);process.exitCode=1;});

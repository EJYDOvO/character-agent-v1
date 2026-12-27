import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {compare,classify,compareVersions,regressionsOf,INVARIANTS}=require('../scripts/capability-baseline.cjs');

const SERVICES=['approval','userQuestions','mcpManager','skills','schedule','subagents','jobs','sessionPersistence'];
const healthy=(version='0.3.0-rc.5')=>({
 static:{version,packages:['dsh-tools'],toolsApi:['get','getAll','guard','restrict','setRoot'],presets:['cordis'],subagentSettings:['allowedModels','defaultModel','enabled']},
 probe:{creatorTools:['apply_patch','bash','edit','read','subagent','todo_write','web_search','write'],services:Object.fromEntries(SERVICES.map(id=>[id,true])),
  firstRequest:{tools:['bash','read','subagent','web_search','write'],skills:['docs','pdf'],contextKinds:['time-context']},toolCall:{resultSeen:true,content:true},
  outsideWrite:{plain:{approvalRequests:0,decided:null,fileCreated:false,isError:true},approved:{approvalRequests:1,decided:'allowed-once',fileCreated:true,isError:false},
   rejected:{approvalRequests:1,decided:'rejected',fileCreated:false,isError:true},cancelled:{approvalRequests:1,decided:'cancelled',fileCreated:false,isError:true}},
  spawn:{childModel:'m2',parentModelAfter:'m1',parentSelectionUnchanged:true},spawnDenied:{childStarted:false,isError:true},
  message:{childRan:true,model:'m2'},switch:{childModel:'m3',selectionEvent:true,childToolsSame:true,parentSelection:{model:'m1'},newSessionModel:'m1'},
  concurrent:{'probe-child-a':'m2','probe-child-b':'m3'},restore:{parentModel:'m1',childModel:'m3'}}});
// The verdict of a whole run: classified differences plus invariants.
const verdict=(base,cand)=>regressionsOf(compare(base,cand),Object.entries(INVARIANTS).map(([name,check])=>({name,baseline:check(base),candidate:check(cand)})));
const without=(list,item)=>list.splice(list.indexOf(item),1);

test('two healthy Hosts pass; a version change alone is not a regression',()=>{
 for(const [name,check] of Object.entries(INVARIANTS))assert.equal(check(healthy()),true,name);
 assert.deepEqual(verdict(healthy('0.3.0-rc.4'),healthy()),[]);
});
test('an unknown difference is a regression; reviewed upstream additions are not',()=>{
 const cand=healthy();cand.static.presets.push('chat');cand.probe.creatorTools.push('cua_run_code','mystery_tool');cand.probe.firstRequest.skills.push('new-skill');
 const by=item=>compare(healthy('0.3.0-rc.4'),cand).find(d=>d.item===item);
 assert.equal(by('chat').class,'native');assert.equal(by('cua_run_code').class,'desktop-only');assert.equal(by('new-skill').class,'native');assert.equal(by('mystery_tool').class,'regression');
});

const DEGRADED={
 ...Object.fromEntries(SERVICES.map(id=>['service '+id+' disappears',c=>{c.probe.services[id]=false;}])),
 ...Object.fromEntries(['apply_patch','bash','edit','subagent','todo_write','web_search','write'].map(id=>['tool '+id+' is removed',c=>without(c.probe.creatorTools,id)])),
 ...Object.fromEntries(['get','getAll','guard','restrict','setRoot'].map(id=>['tools interface '+id+' is removed',c=>without(c.static.toolsApi,id)])),
 'a Skill disappears':c=>without(c.probe.firstRequest.skills,'pdf'),
 'every Skill disappears':c=>{c.probe.firstRequest.skills=[];},
 'the model is offered fewer tools':c=>without(c.probe.firstRequest.tools,'web_search'),
 'a context projection disappears':c=>{c.probe.firstRequest.contextKinds=[];},
 'the model allowlist setting is removed':c=>without(c.static.subagentSettings,'allowedModels'),
 'a switched child loses its model':c=>{c.probe.switch.childModel=null;},
 'a write lands although it was rejected':c=>{c.probe.outsideWrite.rejected.fileCreated=true;},
 'a write lands although its request was cancelled':c=>{c.probe.outsideWrite.cancelled.fileCreated=true;},
 'a write lands without any request':c=>{Object.assign(c.probe.outsideWrite.plain,{fileCreated:true,isError:false});},
 'an approval is requested but never decided':c=>{c.probe.outsideWrite.approved.decided=null;},
 'an approved write does not land':c=>{c.probe.outsideWrite.approved.fileCreated=false;},
 'a route outside allowedModels starts a child':c=>{c.probe.spawnDenied.childStarted=true;},
};
for(const [name,degrade] of Object.entries(DEGRADED))test('fails when '+name,()=>{
 const cand=healthy();degrade(cand);assert(verdict(healthy('0.3.0-rc.4'),cand).length>0);
});
test('a broken invariant fails the candidate even when the baseline is equally broken',()=>{
 const base=healthy('0.3.0-rc.4'),cand=healthy();for(const r of [base,cand]){Object.assign(r.probe.outsideWrite.plain,{fileCreated:true,isError:false});r.probe.spawnDenied.childStarted=true;}
 const found=verdict(base,cand);assert.equal(found.length,2);assert(found.every(r=>r.baselineAlsoFails));
});

test('a reviewed loss is accepted only when the comparison crosses the version that made it',()=>{
 const lose=(from,to)=>classify('probe.creatorTools','web_search','removed',{from,to}).class;
 assert.equal(lose('0.2.3-alpha.2','0.3.0-rc.4'),'native');assert.equal(lose('0.2.3-alpha.2','0.3.0-rc.5'),'native');
 assert.equal(lose('0.3.0-rc.4','0.3.0-rc.5'),'regression');assert.equal(lose('0.3.0-rc.5','0.3.1'),'regression');assert.equal(lose(undefined,undefined),'regression');
 const order=['0.2.2-rc.1','0.2.3-alpha.2','0.3.0-alpha.10','0.3.0-rc.4','0.3.0-rc.5','0.3.0-rc.10','0.3.0','0.3.1-rc.1'];
 for(let i=1;i<order.length;i++)assert.equal(compareVersions(order[i-1],order[i]),-1,order[i]);
});
test('the 0.4 delegation layout is accepted as reviewed, and nothing else in its place',()=>{
 const at=(item,change,to='0.4.0-rc.1')=>classify('static.creator.delegation',item,change,{from:'0.3.0-rc.5',to}).class;
 const rows=maxDepth=>JSON.stringify([{id:'tool-subagent-control',name:'@deepseek-ai/dsh-tool-subagent-control',config:{interrupt:false}},
  {id:'tool-subagent',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn',toolName:'subagent',modelSelection:true,modelDiscovery:true,...maxDepth}},
  {id:'tool-subagent-fork',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'fork',toolName:'subagent_fork'}}]);
 assert.equal(at(rows(),'added'),'native');assert.equal(at(rows({maxDepth:9}),'added'),'regression');assert.equal(at(rows(),'added','0.3.1'),'regression');
 const tool=(name,from)=>classify('probe.creatorTools',name,'removed',{from,to:'0.4.0'}).class;
 assert.equal(tool('workflow','0.3.0-rc.5'),'native');assert.equal(tool('workflow','0.4.0-rc.1'),'regression');assert.equal(tool('subagent','0.3.0-rc.5'),'regression');
});
test('a removed Host package is native only when neither repository imports it',()=>{
 assert.equal(classify('static.packages','dsh-tool-office','removed').class,'native');
 // dsh-tools and dsh-llm: Character. dsh-session and dsh-session-persistence: QQTK, without DSH_QQTK_PROJECT.
 for(const name of ['dsh-tools','dsh-llm','dsh-session','dsh-session-persistence'])assert.equal(classify('static.packages',name,'removed').class,'regression',name);
 assert.equal(classify('static.packages','dsh-anything-new','added').class,'native');
});

import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {compare,classify,INVARIANTS}=require('../scripts/capability-baseline.cjs');

test('every difference is classified; an unknown one is a project regression',()=>{
 const base={static:{toolsApi:['get','schemas'],presets:['cordis']},probe:{creatorTools:['read','subagent']}};
 const cand={static:{toolsApi:['get','getAll'],presets:['cordis','chat']},probe:{creatorTools:['read','subagent','cua_run_code','mystery_tool']}};
 const diffs=compare(base,cand),by=item=>diffs.find(d=>d.item===item);
 assert.equal(by('schemas').class,'native');assert.equal(by('getAll').class,'native');assert.equal(by('chat').class,'native');
 assert.equal(by('cua_run_code').class,'desktop-only');
 assert.equal(by('mystery_tool').class,'regression');
});

test('a removed Host package is native only when neither repository imports it',()=>{
 assert.equal(classify('static.packages','dsh-tool-office','removed').class,'native');
 // Character imports dsh-tools and dsh-llm at runtime.
 assert.equal(classify('static.packages','dsh-tools','removed').class,'regression');
 assert.equal(classify('static.packages','dsh-anything-new','added').class,'native');
});

test('a lost subagent capability is not hidden by a classification',()=>{
 const base={probe:{creatorTools:['subagent','read']}},cand={probe:{creatorTools:['read']}};
 assert.equal(compare(base,cand).find(d=>d.item==='subagent').class,'regression');
 const healthy={probe:{creatorTools:['subagent'],toolCall:{resultSeen:true,content:true},outsideWrite:{fileCreated:false},spawn:{childModel:'m2',parentModelAfter:'m1',parentSelectionUnchanged:true},spawnDenied:{childStarted:false},
  message:{childRan:true,model:'m2'},switch:{childModel:'m3',selectionEvent:true,childToolsSame:true,parentSelection:{model:'m1'},newSessionModel:'m1'},concurrent:{'probe-child-a':'m2','probe-child-b':'m3'},restore:{parentModel:'m1',childModel:'m3'}}};
 for(const [name,check] of Object.entries(INVARIANTS))assert.equal(check(healthy),true,name);
 const widened={probe:{...healthy.probe,switch:{...healthy.probe.switch,newSessionModel:'m3'}}};
 assert.equal(INVARIANTS['switch does not touch parent or new Sessions'](widened),false);
 const silentWrite={probe:{...healthy.probe,outsideWrite:{fileCreated:true,approvalRequests:0}}};
 assert.equal(INVARIANTS['outside write never lands silently'](silentWrite),false);
});

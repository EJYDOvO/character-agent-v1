import test from 'node:test';import assert from 'node:assert/strict';import {createRequire} from 'node:module';
import {configureWorkers} from '../packages/character-definition/workers.mjs';
const {findCreator,creatorDelegation}=createRequire(import.meta.url)('../scripts/official-creator.cjs');

// Shape of the DSH 0.3.0-rc.4 Creator row (same delegation layout as Alpha.2).
const creatorRow=()=>({id:'preset-cordis',name:'@deepseek-ai/dsh-agent-preset',config:{id:'cordis',order:5,plugins:[
 {id:'persona',name:'@deepseek-ai/dsh-persona',config:{prefix:'x'}},
 {id:'delegation',name:'cordis:group',group:true,isolate:{workflowEngine:true},config:[
  {id:'tool-subagent-control',name:'@deepseek-ai/dsh-tool-subagent-control',config:{interrupt:false}},
  {id:'tool-subagent',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn',toolName:'subagent',modelSelection:true,modelDiscovery:true}},
  {id:'tool-subagent-fork',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'fork',toolName:'subagent_fork'}},
  {id:'workflow-ptc',name:'@deepseek-ai/dsh-workflow-ptc',config:{provider:'spawn'}}]}]}});

// DSH 0.4.0 removed workflows and lists the same delegation rows directly in the preset.
const flatRow=()=>{const row=creatorRow(),group=row.config.plugins.pop();row.config.plugins.push(...group.config.filter(p=>p.id!=='workflow-ptc'));return row;};

test('the Creator is found by its stable ID wherever the Host places it',()=>{
 const other={id:'preset-chat',name:'@deepseek-ai/dsh-agent-preset',config:{id:'chat',plugins:[]}};
 assert.equal(findCreator([{insert:[other]},{insert:[other,creatorRow()]}]).config.id,'cordis');
});
test('a missing, duplicated or reshaped Creator is refused with what was found',()=>{
 assert.throws(()=>findCreator([{insert:[{id:'preset-chat'}]}]),/preset-cordis found 0 times \(rows: preset-chat\)/);
 assert.throws(()=>findCreator([{insert:[creatorRow(),creatorRow()]}]),/found 2 times/);
 assert.throws(()=>findCreator({insert:[]}),/not a YAML sequence/);
 const renamed=creatorRow();renamed.config.id='coder';assert.throws(()=>findCreator([{insert:[renamed]}]),/changed shape/);
});
test('an unknown delegation layout names the rows instead of building another composition',()=>{
 const none=creatorRow();none.config.plugins.pop();assert.throws(()=>findCreator([{insert:[none]}]),/spawn rows: none; delegation rows: none/);
 const odd=creatorRow();odd.config.plugins[1].name='other';assert.throws(()=>findCreator([{insert:[odd]}]),/"delegation" is not a cordis:group/);
 // A Spawn row in both places would leave one of them unrestricted.
 const both=creatorRow();both.config.plugins.push(both.config.plugins[1].config[1]);assert.throws(()=>findCreator([{insert:[both]}]),/spawn rows: tool-subagent, tool-subagent/);
 const moved=creatorRow();moved.config.plugins[1].config[1].id='spawn';
 assert.throws(()=>findCreator([{insert:[moved]}]),/spawn rows: spawn; delegation rows: tool-subagent-control, spawn, tool-subagent-fork, workflow-ptc/);
 const two=creatorRow();two.config.plugins[1].config.push({id:'tool-subagent-2',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn'}});
 assert.throws(()=>findCreator([{insert:[two]}]),/Spawn composition changed/);
 // PTC workflows also use provider spawn but are not the delegation tool.
 assert.equal(creatorDelegation(creatorRow()).spawn.id,'tool-subagent');
});
test('Worker narrowing keeps the Host model selection and discovery, and never widens depth',()=>{
 const c=findCreator([{insert:[creatorRow()]}]);configureWorkers(c,['worker-review']);
 const spawn=c.config.plugins[1].config[1].config;
 assert.equal(spawn.modelSelection,true);assert.equal(spawn.modelDiscovery,true);assert.equal(spawn.toolName,'subagent');
 assert.equal(spawn.maxDepth,1);assert.equal(spawn.agentPreset,'worker-general');assert(spawn.allowedAgentPresets.includes('worker-review'));
 assert.equal(c.config.plugins[1].config[2].config.provider,'fork','fork row untouched');
});
test('the 0.4 layout without a delegation group is narrowed the same way',()=>{
 const c=findCreator([{insert:[flatRow()]}]),{rows,spawn}=creatorDelegation(c);
 assert.deepEqual(rows.map(r=>r.id),['tool-subagent-control','tool-subagent','tool-subagent-fork']);
 configureWorkers(c,['worker-review']);
 assert.equal(spawn.name,'dsh-character-memory-tools/subagent.mjs');assert.equal(spawn.config.maxDepth,1);assert.equal(spawn.config.agentPreset,'worker-general');
 assert.equal(rows[2].name,'@deepseek-ai/dsh-tool-subagent','fork row untouched');
 const two=flatRow();two.config.plugins.push({id:'x',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn'}});
 assert.throws(()=>findCreator([{insert:[two]}]),/Spawn composition changed/);
});

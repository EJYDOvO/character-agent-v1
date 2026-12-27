import {workerRoles,professionalWorkerIds,selectedWorkerIds,workerPersona,executorId,executorPersona} from '../character-memory-tools/worker-policy.mjs';
export {professionalWorkerIds,selectedWorkerIds};
export function workerPreset(id='worker-general'){
 if(!Object.hasOwn(workerRoles,id))throw Error('Unknown Worker preset');
 return {id:'preset-'+id,name:'@deepseek-ai/dsh-agent-preset',config:{id,name:id,description:workerRoles[id].purpose,plugins:[
  {id:'persona',name:'@deepseek-ai/dsh-persona',config:{prefix:workerPersona(id)}},
  {id:'worker-tool-scope',name:'dsh-character-memory-tools/worker-scope.mjs'}
 ]}};
}
// The one Worker with files. It is not on the native whitelist: only work_delegate starts it, after binding it to a task.
// `fs` is isolated for this group, so the native file tools here use the task's file service and the Host keeps its own.
export function executorPreset(){
 return {id:'preset-'+executorId,name:'@deepseek-ai/dsh-agent-preset',config:{id:executorId,name:executorId,description:'只在交给它的文件里完成一件事。',plugins:[
  {id:'persona',name:'@deepseek-ai/dsh-persona',config:{prefix:executorPersona}},
  {id:'files',name:'cordis:group',group:true,isolate:{fs:true},config:[
   {id:'task-files',name:'dsh-character-work/fs.mjs'},
   {id:'tool-fs',name:'@deepseek-ai/dsh-tool-fs'},
   {id:'tool-fs-search',name:'@deepseek-ai/dsh-tool-fs-search',config:{sampleOverCapGlobResults:false}}
  ]},
  {id:'worker-tool-scope',name:'dsh-character-memory-tools/worker-scope.mjs',config:{allow:[]}}
 ]}};
}
export function configureWorkers(character,specialists=[],community=[]){
 const ids=selectedWorkerIds(specialists,community,{characterPresetId:character.config.id??'qq-character'});
 // DSH 0.3 keeps the row in a group "delegation", DSH 0.4 directly in the preset.
 const {plugins}=character.config,rows=[...(plugins.find(p=>p.id==='delegation')?.config??[]),...plugins];
 const spawn=rows.find(p=>p.id==='tool-subagent'&&p.config?.provider==='spawn');
 if(!spawn)throw Error('Official Creator Spawn composition changed; review required');
 spawn.name='dsh-character-memory-tools/subagent.mjs';
 spawn.config={...spawn.config,agentPreset:'worker-general',allowedAgentPresets:ids,maxDepth:1};
 return character;
}

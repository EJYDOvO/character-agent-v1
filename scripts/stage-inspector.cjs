// Fresh source-only fixture: no production config, credentials, Persona or database.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const root=path.resolve(__dirname,'..'),install=require('./installation.cjs').install;
const yaml=require('js-yaml');
class Expression{constructor(value){this.value=value;}}
const schema=yaml.DEFAULT_SCHEMA.extend([new yaml.Type('tag:yaml.org,2002:js',{kind:'scalar',construct:v=>new Expression(v),instanceOf:Expression,represent:v=>v.value})]);
(async()=>{
 const {workerPreset,configureWorkers,selectedWorkerIds}=await import('../packages/character-definition/workers.mjs');
 const home=require('./test-home.cjs').newHome('inspector'),dir=path.join(home,'profiles','inspector'),runId=randomUUID(),extras=process.argv.includes('--extras'),realModel=false,modules=process.argv.includes('--modules'),workerProbe=process.argv.includes('--workers');fs.mkdirSync(dir,{recursive:true});
 if(modules&&(extras||realModel))throw Error('--modules uses an independent ordinary Agent fixture');
 const local=p=>require('node:url').pathToFileURL(path.join(root,p)).href;
 const archive=require('./host-archive.cjs').openArchive();const version=JSON.parse(archive.read('dsh/package.json')).version;
 const creator=require('./official-creator.cjs').findCreator(yaml.load(archive.read('dsh/node_modules/@deepseek-ai/dsh-web-app/presets/cordis.patch.yml'),{schema}));archive.close();
 const character=yaml.load(yaml.dump(creator,{schema}),{schema});character.id='preset-qq-character';character.config.id='qq-character';configureWorkers(character);
 character.config.plugins.find(p=>p.id==='persona').config.prefix='Isolated Character fixture. Retain full assistant abilities.';
 if(workerProbe&&(realModel||modules))throw Error('--workers uses its own deterministic native Host fixture');
 const specialists=extras||workerProbe?['worker-review']:[],community=workerProbe?['worker-community',{id:'root-planner-worker',alias:'external-planner'}]:[];
 const workerIds=selectedWorkerIds(specialists,community);configureWorkers(character,specialists,community);
 character.config.plugins.find(p=>p.id==='delegation').config.find(p=>p.id==='tool-subagent').name=local('packages/character-memory-tools/subagent.mjs');
 // The Workers gate also proves the card style reminder reaches the Root request on a real Host; its braces prove interpolation stays off.
 const reminder=workerProbe?'Fixture reminder {{not_a_variable}}: 保持简短。':undefined;
 character.config.plugins.push({id:'memory-tools',name:local('packages/character-memory-tools/character.mjs'),config:{workerPresets:workerIds,communityWorkerPresets:community,...(reminder?{reminder}:{})}});
 const {communityWorkerIds}=await import('../packages/character-memory-tools/worker-policy.mjs');
 const external=communityWorkerIds(community),workers=workerIds.filter(id=>!external.includes(id)).map(workerPreset);
 for(const id of external){const reviewed=workerPreset();reviewed.id='preset-'+id;reviewed.config.id=id;reviewed.config.name='Reviewed community fixture';reviewed.config.plugins.find(p=>p.id==='persona').config.prefix=reviewed.config.plugins.find(p=>p.id==='persona').config.prefix.replaceAll('worker-general',id);workers.push(reviewed);}
 // Source-only fixture: load the Worker tool scope from source like the other Character modules.
 for(const worker of workers)for(const row of worker.config.plugins)if(row.name==='dsh-character-memory-tools/worker-scope.mjs')row.name=local('packages/character-memory-tools/worker-scope.mjs');
 const managerProbe=process.argv.includes('--manager');if(managerProbe&&!workerProbe)throw Error('--manager requires --workers');
 if(workerProbe&&!managerProbe)for(const worker of workers)worker.config.plugins.push({id:'native-worker-fixture',name:local('tests/worker-tool-fixture.mjs')},{id:'native-leaf-spawn',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn',agentPreset:'worker-general',allowedAgentPresets:['worker-general'],maxDepth:1}});
 const binding=home+'/binding.json';fs.writeFileSync(binding,JSON.stringify({appId:'mock-app',ownerId:'mock-owner',characterId:'fixture-character',projectId:'fixture-project'}));
 const inserted=[...workers,character,
  {id:'character-identity',name:local('packages/character-identity/index.mjs'),config:{presetId:'qq-character',bindingFile:binding,stateFile:home+'/coordination.sqlite',memoryMode:'character'}},
  {id:'memory-core',name:local('packages/character-memory-core/index.mjs'),config:{database:home+'/memory.sqlite',autoCapture:true,idleMs:50,consolidation:false}},
  ...(extras?[{id:'memory-inspector',name:local('packages/memory-inspector/index.mjs'),config:{writable:true}}]:[]),
  // A real external MCP server through the Host's own manager; Node runs it, not the Host executable.
  ...(workerProbe?[{id:'mcp-server-fixture',name:'@deepseek-ai/dsh-mcp-manager/server',config:{serverName:'fixture',transport:'stdio',command:process.execPath,args:[path.join(root,'tests/fixtures/mcp-stdio-server.mjs'),home+'/mcp-calls.jsonl']}}]:[]),
  ...(workerProbe?[{id:'long-tasks',name:local('packages/long-tasks/index.mjs'),config:{cwd:home}}]:[]),
  {id:'inspector-probe',name:local(workerProbe?'tests/workers-host.mjs':'tests/inspector-host.mjs'),config:{cwd:home,result:home+'/result.json',runId,extras,version,managerProbe,...(workerProbe?{mcpLog:home+'/mcp-calls.jsonl'}:{}),preview:process.argv.includes('--preview'),...(reminder?{reminder}:{})}}];
 if(modules)inserted.splice(0,inserted.length,{id:'module-contract',name:local('tests/module-lifecycle-host.mjs'),config:{cwd:home,result:home+'/result.json',runId,version}});
 const bundles=['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app'];
 if(extras){
  const extra=dir+'/node_modules/fixture-extras';fs.mkdirSync(extra,{recursive:true});fs.writeFileSync(extra+'/package.json',JSON.stringify({name:'fixture-extras',version:'1.0.0',dsh:{bundle:{patch:'./cordis.patch.yml'}}}));
  fs.writeFileSync(extra+'/cordis.patch.yml',yaml.dump([{insert:[{id:'optional-fixture',name:local('tests/module-lifecycle-host.mjs'),config:{role:'extras'}}]}]));bundles.push('fixture-extras');
 }
 const dependencies={};
 if(managerProbe){const manager=process.env.DSH_PRESET_MANAGER_PROJECT;if(!manager||!path.isAbsolute(manager)||JSON.parse(fs.readFileSync(manager+'/package.json')).name!=='dsh-preset-manager')throw Error('Set DSH_PRESET_MANAGER_PROJECT to the independent manager repository');
  fs.mkdirSync(dir+'/node_modules',{recursive:true});fs.symlinkSync(manager,dir+'/node_modules/dsh-preset-manager','junction');dependencies['dsh-preset-manager']='link:'+manager;bundles.push('dsh-preset-manager');
  const fixture=dir+'/node_modules/dsh-character-worker-fixture';fs.mkdirSync(fixture+'/skills/worker-probe',{recursive:true});fs.writeFileSync(fixture+'/package.json',JSON.stringify({name:'dsh-character-worker-fixture',version:'1.0.0',type:'module',main:'index.mjs',dsh:{}}));fs.writeFileSync(fixture+'/index.mjs',`export {inject,apply} from ${JSON.stringify(local('tests/worker-tool-fixture.mjs'))};`);fs.writeFileSync(fixture+'/skills/worker-probe/SKILL.md','---\nname: worker-probe\ndescription: Synthetic native Worker Skill.\n---\nReturn only actual fixture results.\n');dependencies['dsh-character-worker-fixture']='file:'+fixture;
 }
 fs.writeFileSync(dir+'/package.json',JSON.stringify({name:'inspector-fixture',private:true,dependencies,dsh:{profile:{bundles}}}));
 const rows=[{id:'session-title-llm',disabled:true},{id:'llm-pi-ai',disabled:true},{insert:inserted}];
 inserted.at(-1).config.provenance=require('./audit-evidence.cjs')();
 fs.writeFileSync(dir+'/cordis.patch.yml',yaml.dump(rows,{schema,noRefs:true}));
 fs.mkdirSync(root+'/test-data',{recursive:true});fs.writeFileSync(root+'/test-data/inspector-run.json',JSON.stringify({home,result:home+'/result.json',runId,extras}));console.log(JSON.stringify({home,runId,extras,qqOrMemoryCopied:false,realModel}));
})().catch(e=>{console.error(e);process.exitCode=1;});

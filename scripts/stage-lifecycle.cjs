// Isolated rc.2 lifecycle fixture: code copies only, no production preferences/data.
const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto'),{pathToFileURL}=require('node:url');
const project=path.resolve(__dirname,'..'),install=require('./installation.cjs').install,toolkit=require('./toolkit-path.cjs')();
for(const [name,version]of [['dsh-qqbot','0.5.2'],['qqbot-nodejs','1.0.5']])if(JSON.parse(fs.readFileSync(toolkit+'/node_modules/@tencent-connect/'+name+'/package.json')).version!==version)throw Error('Revalidate installed QQ package version');
for(const args of [[],['--sdk']])require('node:child_process').execFileSync(process.execPath,[toolkit+'/maintenance/build-qqbot-patch.cjs',...args,'--check'],{stdio:'pipe',windowsHide:true});
const provenance={...require('./audit-evidence.cjs')(),qqPatches:Object.fromEntries(['dsh-qqbot@0.5.2.patch','qqbot-nodejs@1.0.5.patch'].map(file=>[file,createHash('sha256').update(fs.readFileSync(toolkit+'/maintenance/patches/'+file)).digest('hex')]))};
const yaml=require('js-yaml'),dialect=require('./deployment-plan.cjs').entryYaml(yaml),archive=require('./host-archive.cjs').openArchive();
const version=JSON.parse(archive.read('dsh/package.json')).version;
if(version!==require('../docs/evidence/native-host-pin.json').version)throw Error('Revalidate lifecycle SDK fixture for this Host');
const toolkitVersion=JSON.parse(fs.readFileSync(toolkit+'/versions.json')).dsh;
if(toolkitVersion!==version)throw Error('QQTK candidate must target the same Host as Character: '+version);
const creator=require('./official-creator.cjs').findCreator(dialect.load(archive.read('dsh/node_modules/@deepseek-ai/dsh-web-app/presets/cordis.patch.yml')));archive.close();
fs.mkdirSync(project+'/test-data',{recursive:true});const home=require('./test-home.cjs').newHome('lifecycle'),dir=home+'/profiles/lifecycle',runId=randomUUID(),local=rel=>pathToFileURL(path.join(project,rel)).href;
fs.mkdirSync(dir,{recursive:true});fs.mkdirSync(home+'/tmp');
const pnpm=require('./toolchain.cjs').pnpm,managerSource=toolkit+'/plugin-sources/dsh-conversation-manager';
require('node:child_process').execFileSync(process.execPath,[pnpm,'pack','--pack-destination',home+'/tmp'],{cwd:managerSource,stdio:'pipe',windowsHide:true});
const managerPackage=home+'/tmp/'+JSON.parse(fs.readFileSync(managerSource+'/package.json')).name+'-'+JSON.parse(fs.readFileSync(managerSource+'/package.json')).version+'.tgz';
fs.writeFileSync(dir+'/package.json',JSON.stringify({private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}));
require('node:child_process').execFileSync(process.execPath,[pnpm,'add','--offline','--ignore-scripts','--config.auto-install-peers=false','--node-linker=hoisted','--store-dir',home+'/store','file:'+managerPackage],{cwd:dir,stdio:'pipe',windowsHide:true});
provenance.conversationPackageSha256=createHash('sha256').update(fs.readFileSync(managerPackage)).digest('hex');
const qq=home+'/qq-fixture';fs.cpSync(toolkit+'/node_modules/@tencent-connect/dsh-qqbot/dist',qq+'/dist',{recursive:true});fs.cpSync(toolkit+'/maintenance/qqbot-src/dist',qq+'/dist',{recursive:true});
fs.writeFileSync(qq+'/package.json',JSON.stringify({type:'module'}));
creator.id='preset-qq-character';creator.config.id='qq-character';creator.config.plugins.find(p=>p.id==='persona').config.prefix='Synthetic Character. No private Persona.';
const nativeSubagent=process.argv.includes('--native-subagent');
if(!nativeSubagent)require('./official-creator.cjs').delegationRows(creator).find(p=>p.id==='tool-subagent').name=local('packages/character-memory-tools/subagent.mjs');
fs.writeFileSync(home+'/binding.json',JSON.stringify({appId:'fixture-app',ownerId:'fixture-owner',characterId:'fixture-character',projectId:'fixture-project'}));
const owner=require('../packages/character-identity/owner-accounts.mjs').createOwner({appId:'fixture-app',ownerId:'fixture-owner'});
owner.accounts.push({platform:'mock-chat',adapter:'mock-direct',accountId:'test',conversation:{type:'direct',id:'room'},senderId:'peer',status:'active'});
fs.writeFileSync(home+'/owner-accounts.json',JSON.stringify(owner));
const rows=[{id:'session-title-llm',disabled:true},{id:'llm-pi-ai',disabled:true},{id:'agent-default-model',config:{provider:'task-fixture',model:'fixture'}},{insert:[creator,
 {id:'agent-io',name:pathToFileURL(toolkit+'/plugin-sources/dsh-agent-io/index.mjs').href},
 {id:'identity',name:local('packages/character-identity/index.mjs'),config:{presetId:'qq-character',ownerFile:home+'/owner-accounts.json',bindingFile:home+'/binding.json',stateFile:home+'/coordination.sqlite',memoryMode:'character'}},
 {id:'memory',name:local('packages/character-memory-core/index.mjs'),config:{database:home+'/memory.sqlite',autoCapture:false,consolidation:false}},
 {id:'long-tasks',name:local('tests/lifecycle-fixture.mjs'),config:{cwd:home,conversationModule:pathToFileURL(dir+'/node_modules/dsh-conversation-manager/index.mjs').href,conversationStateFile:home+'/conversations.json',allowTools:['task_fixture_read','task_fixture_slow'],activityReport:{firstSeconds:15,intervalSeconds:600},taskPlugins:[{id:'fixture-read',name:local('tests/task-fixture-tools.mjs')}]}},
 {id:'character-console',name:local('packages/character-console/index.mjs'),config:{directory:home}},
 {id:'probe',name:local('tests/lifecycle-host.mjs'),config:{cwd:home,result:home+'/result.json',runId,qqFixture:qq,version,provenance,nativeSubagent}}
]}];
fs.writeFileSync(dir+'/cordis.patch.yml',dialect.dump(rows,{noRefs:true}));
fs.writeFileSync(project+'/test-data/lifecycle-run.json',JSON.stringify({home,runId,result:home+'/result.json'}));console.log(JSON.stringify({home,runId,version,qqNetwork:false,productionDataCopied:false}));

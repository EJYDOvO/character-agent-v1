const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
function toolkit(dir){assert(dir&&path.isAbsolute(dir),'QQTK path must be absolute');const p=JSON.parse(fs.readFileSync(path.join(dir,'package.json')));assert.equal(p.name,'harness-qq-toolkit');return require(path.join(dir,'scripts/portable.cjs'));}
// Card keys of the portable config, as build-config keys (see card-source.cjs).
// Paths are relative to the portable config file.
function cardBuildConfig(c,dir){
 if(c.definition!==undefined)throw Error('Portable config "definition" is no longer supported: the definition.yaml format was replaced by Character Card V3; set "card"');
 // Build-config spellings here would silently drop the card or its rules.
 if(c.cardPath!==undefined)throw Error('Unknown portable config key "cardPath": use "card"');
 const unknownRules=Object.keys(c.rules??{}).filter(key=>!['system','reminder'].includes(key));
 if(unknownRules.length)throw Error(`Unknown portable rules key ${unknownRules.join(', ')}: expected "system" and "reminder"`);
 // The character is always named: no template card and no default id.
 if(c.card===undefined)throw Error('Portable config must name the character card: set "card" (the template is characters/template/card.yaml)');
 if(c.characterId===undefined)throw Error('Portable config must name the character: set "characterId"');
 const resolve=value=>value===undefined?undefined:path.resolve(dir,value);
 const rules={};if(c.rules?.system!==undefined)rules.systemFile=resolve(c.rules.system);if(c.rules?.reminder!==undefined)rules.reminderFile=resolve(c.rules.reminder);
 return {cardPath:resolve(c.card),rules,...(c.userName!==undefined?{userName:c.userName}:{}),characterId:c.characterId};
}
// What a private build/pack step printed that the person must see: card
// warnings always, and on failure the error's first line (not its stack).
function buildStepReport(script,result){
 const lines=String(result.stderr??'').split(/\r?\n/),warnings=lines.filter(line=>line.startsWith('角色卡警告：'));
 if(result.status===0)return {warnings,failure:null};
 const error=result.error?.message??lines.find(line=>line.trim()&&!warnings.includes(line)&&!/^\s+at /.test(line))?.replace(/^\w*Error: /,'');
 return {warnings,failure:`Private Character ${script} failed; no running Profile was modified${error?': '+error:' (exit '+result.status+')'}`};
}
// semanticRecall of a portable config: runtimeDir/modelDir are relative to the config file.
function portableSemantic(value,dir){if(!value||typeof value!=='object'||Array.isArray(value))return value;return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,['runtimeDir','modelDir'].includes(k)&&typeof v==='string'?path.resolve(dir,v):v]));}
// Computer use adds a long instruction and a tool to every Agent, so it stays off unless
// the config asks for it. Hiding the tool alone would leave the instruction in place.
function computerUseRows(c){
 if(c.computerUse!==undefined&&typeof c.computerUse?.enabled!=='boolean')throw Error('computerUse must be {enabled: boolean}');
 return c.computerUse?.enabled?[]:[{id:'ui-cua',config:{enabled:false}}];
}
// The Host gives its own Python (pypdf, python-docx, openpyxl) to the profile named
// "desktop" only; every other one would send the Office skill to whatever Python the Mac has.
function officeRows(resources,home){
 const source=path.join(resources,'runtime','primary-runtime');
 return !fs.existsSync(path.join(source,'runtime.json'))?[]:[{id:'workspace-dependencies',disabled:false,config:{source,root:path.join(home,'dsh-runtimes','dsh-primary-runtime')}},{id:'skill-office',config:{pythonEnvironment:'workspace-dependencies'}}];
}
// The character's own skills folder, relative to the config file.
function skillsFolder(c,dir){
 if(c.skillsDirectory===undefined)return {};
 const folder=typeof c.skillsDirectory==='string'&&c.skillsDirectory?path.resolve(dir,c.skillsDirectory):undefined;
 if(!folder||!fs.statSync(folder,{throwIfNoEntry:false})?.isDirectory())throw Error('skillsDirectory must name an existing folder'+(folder?': '+folder:''));
 return {skillsDirectory:folder};
}
// The portable manager is opt-in. Its first role is adopted through the same
// checks as an existing installation, before a Host can start on this Home.
function managerLayout(c,home){
 if(c.characterManager===undefined||c.characterManager?.enabled===false)return null;
 assert(c.characterManager?.enabled===true,'characterManager.enabled must be boolean');
 assert(process.platform==='darwin','Portable character switching requires the macOS service');
 assert(c.dataDirectory===undefined||c.dataDirectory==='data','Managed dataDirectory must be data');
 assert(typeof c.characterId==='string'&&/^[a-z0-9-]{1,48}$/.test(c.characterId)&&c.characterId!=='current','Invalid managed characterId');
 assert(c.rules?.system&&c.rules.reminder&&c.userName,'Managed profiles require rules.system, rules.reminder and userName');
 const root=path.join(home,'data');
 return {root,initial:path.join(root,'character-'+c.characterId),current:path.join(root,'character-current'),
  state:path.join(root,'maintenance'),account:path.join(root,'account')};
}
function adoptInitial(layout,card,c){
 const {initial,root,state}=layout;
 const args=['--root',root,'--id',c.characterId,'--dir',initial,'--card',card.cardPath,
  '--rules',card.rules.systemFile,'--reminder',card.rules.reminderFile,'--user-name',c.userName,
  '--hang-on-text',c.interaction?.hangOnText||'稍等一下。','--link'];
 cp.execFileSync(process.execPath,[path.join(__dirname,'adopt-character.cjs'),...args],{stdio:'pipe'});
 fs.mkdirSync(state,{recursive:true,mode:0o700});
 fs.writeFileSync(path.join(state,'features.json'),JSON.stringify({watchdog:{enabled:true,maxStartsPerHour:3}}),{flag:'wx',mode:0o600});
}
function prepare(file,home,qqtk){
 const q=toolkit(qqtk),c=q.config(file),rt=q.runtime(c);assert(!require('../qqtk/scripts/private-path.cjs').isInside(home,root),'Home must be outside Character source');if(c.characterManager?.enabled===true)assert(fs.existsSync(path.join(q.root,'maintenance/macos-supervisor.mjs')),'Update QQTK for managed profiles');
 const skills=skillsFolder(c,path.dirname(file)),computerUse=computerUseRows(c);
 q.freshHome(home);home=fs.realpathSync(home);const managed=managerLayout(c,home),rel=c.dataDirectory||'character',data=managed?.current||path.resolve(home,rel);assert(data.startsWith(path.resolve(home)+path.sep),'Character dataDirectory must be inside its separate DSH_HOME');
 const card=cardBuildConfig(c,path.dirname(file));assert(fs.existsSync(card.cardPath),'Character card is missing');
 // Optional roles: explicit public Persona file; extra admitted private accounts only with roles.
 const {roleSettings,roleConfig}=require('./role-settings.cjs'),roles=c.roles?.enabled===true?roleSettings({...c.roles,publicPersonaFile:c.roles.publicPersona&&path.resolve(path.dirname(file),c.roles.publicPersona)},{characterManager:!!managed}):undefined;
 const allow=c.qq.allow??[];assert(Array.isArray(allow)&&allow.every(id=>typeof id==='string'&&id&&!id.includes('<')&&id!=='*'&&id!==c.qq.ownerId),'qq.allow lists explicit other private accounts');
 assert(roles||!allow.length,'Admitting other accounts requires roles.enabled');
 const build={...(managed?{characterManager:{enabled:true}}:card),dataDirectory:data,...skills,...(c.voice!==undefined?{voice:c.voice}:{}),presetId:c.characterPresetId||(roles?'character':'qq-character'),...(roles?{roles}:{}),interaction:c.interaction||{enabled:false},...(c.semanticRecall!==undefined?{semanticRecall:portableSemantic(c.semanticRecall,path.dirname(file))}:{}),specialistWorkers:c.specialistWorkers||[],communityWorkerPresets:c.communityWorkerPresets||[]};
 const buildFile=home+'/build-config.private.json';fs.writeFileSync(buildFile,JSON.stringify(build,null,2),{mode:0o600});
 const env={...process.env,DSH_INSTALL_ROOT:home,DSH_HOME:home,DSH_CHARACTER_HOST_ROOT:rt.root,DSH_RESOURCES_DIR:rt.resources,DSH_QQTK_PROJECT:qqtk,DSH_CHARACTER_BUILD_CONFIG:buildFile};
 for(const script of ['build','pack']){const report=buildStepReport(script,cp.spawnSync(process.execPath,[root+'/scripts/'+script+'.cjs'],{cwd:root,env,stdio:'pipe',encoding:'utf8',windowsHide:true}));for(const warning of report.warnings)console.error(warning);if(report.failure)throw Error(report.failure);}
 const source=JSON.parse(fs.readFileSync(root+'/artifacts/package-source.json')),selected=new Set(['dsh-character-core','dsh-character-identity','dsh-character-memory-core','dsh-character-memory-tools','dsh-character-qq-adapter','dsh-character-console','dsh-character-work','dsh-character-attention','dsh-character-media','dsh-memory-semantic']);
 if(managed)selected.add('dsh-character-manager');
 if(c.extras||c.longTasks)selected.add('dsh-character-extras');if(c.longTasks)selected.add('dsh-character-long-tasks');if(c.interaction?.enabled)selected.add('dsh-interaction-policy');if(c.inspector?.enabled)selected.add('dsh-memory-inspector');
 const own=source.artifacts.filter(p=>selected.has(p.name)).map(p=>({...p,file:root+'/artifacts/packages/'+p.filename})),artifacts=[...q.pack(home+'/packages'),...own];
 const {rows,im}=q.baseRows(c,home);im.config.preset=build.presetId;const host=roles&&roleConfig(roles,data,managed?{accountDirectory:managed.account}:undefined);
 rows.push(...computerUse,...officeRows(rt.resources,home));
 // Finished voice replies: the gateway reads them from there.
 im.config.sendFile={restrictPaths:true,extraRoots:[path.join(home,'cache','voice')]};
 if(managed)rows.push({id:'character-manager',config:{root:managed.root,maintenanceDirectory:managed.state,
  featuresFile:managed.state+'/features.json',profileFile:path.join(home,'profiles',c.profileName||'portable','cordis.patch.yml')}});
 if(host){Object.assign(im.config,host.qq);im.config.access.c2cAllow=[c.qq.ownerId,...allow];}
 rows.push(im,{id:'qq-remote-ops',disabled:!c.remoteOps?.enabled,config:{root:null,stateDirectory:home+'/remote-ops',ownerId:c.qq.ownerId}},{id:'character-identity',config:{presetId:build.presetId,ownerFile:(managed?.account||data)+'/owner-accounts.json',bindingFile:data+'/binding.json',stateFile:data+'/coordination.sqlite',memoryMode:c.memoryMode||'off',...host?.characterIdentity}});
 if(host)rows.push({id:'identity-access',config:host.identityAccess});
 if(c.inspector?.enabled)rows.push({insert:[{id:'memory-inspector',name:'dsh-memory-inspector',config:{writable:c.inspector.writable===true}}]});
 if(c.longTasks)rows.push({id:'long-tasks',disabled:false,config:{cwd:home+'/workspace'}});
 const manifest=JSON.parse(fs.readFileSync(root+'/artifacts/build-manifest.json'));const initial=managed?.initial||data,account=managed?.account||data;
 fs.mkdirSync(initial,{recursive:true});if(roles)fs.mkdirSync(account,{recursive:true});
 // The Owner binding of Identity & Access comes from the same private config, never from QQ messages.
 if(roles)fs.writeFileSync(account+'/identity-owner.json',JSON.stringify({provider:'qq-official:qq-official-gateway:'+c.qq.appId,subject:c.qq.ownerId},null,2),{mode:0o600});
 fs.mkdirSync(account,{recursive:true});
 fs.writeFileSync(account+'/owner-accounts.json',JSON.stringify(require('../packages/character-identity/owner-accounts.mjs').createOwner(c.qq),null,2),{flag:'wx',mode:0o600});
 fs.writeFileSync(initial+'/binding.json',JSON.stringify({appId:c.qq.appId,ownerId:c.qq.ownerId,characterId:managed?c.characterId:manifest.characterId,projectId:c.projectId||'personal'},null,2),{mode:0o600});
 if(managed)adoptInitial(managed,card,c);
 return q.writeProfile({c,home,kind:'character',artifacts,rows,bundles:['dsh-character-core',...(selected.has('dsh-character-extras')?['dsh-character-extras']:[])],marker:{...(managed?{characterManager:true}:{}),dataDirectory:path.relative(home,managed?.root||data).replaceAll('\\','/'),characterVersion:JSON.parse(fs.readFileSync(root+'/package.json')).version}});
}
// QQTK refuses its own source and the running Home, but a clone selected by
// --qqtk or DSH_QQTK_PROJECT cannot know this repository: check both roots here.
function backup(home,out,q){const {isInside}=require('../qqtk/scripts/private-path.cjs');for(const source of [root,q.root])assert(!isInside(out,source),'Backup holds private data and must be outside the source repository');return q.backup(home,out);}
if(require.main===module){const args=process.argv.slice(2),flag=k=>{const i=args.indexOf('--'+k);return i<0?undefined:args[i+1];};(async()=>{const command=args[0],home=flag('home')&&path.resolve(flag('home')),q=toolkit(require('./toolkit-path.cjs')(flag('qqtk')));let result;if(command==='prepare')result=prepare(path.resolve(flag('config')),home,q.root);else if(command==='install')result=q.install(home,{offline:args.includes('--offline')});else if(command==='verify')result=q.verify(home);else if(command==='start')result=await q.start(home,{noOpen:!args.includes('--open')});else if(command==='backup')result=backup(home,path.resolve(flag('out')),q);else if(command==='restore')result=q.restore(home,path.resolve(flag('backup')));else throw Error('Commands: prepare, install, verify, start, backup, restore');console.log(JSON.stringify(result));})().catch(e=>{console.error(e.message);process.exitCode=1;});}
module.exports={computerUseRows,officeRows,skillsFolder,managerLayout,prepare,toolkit,cardBuildConfig,buildStepReport};

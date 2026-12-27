const fs=require('fs'),path=require('path'),crypto=require('crypto');
const root=path.resolve(__dirname,'..'),install=require('./installation.cjs').install;
const release=JSON.parse(fs.readFileSync(root+'/package.json','utf8')).version;
const yaml=require('js-yaml');
class Expression {constructor(value){this.value=value;}}
const expressionType=new yaml.Type('tag:yaml.org,2002:js',{kind:'scalar',construct:v=>new Expression(v),instanceOf:Expression,represent:v=>v.value});
const schema=yaml.DEFAULT_SCHEMA.extend([expressionType]);
const dump=v=>yaml.dump(v,{schema,noRefs:true,lineWidth:120});
const write=(rel,body)=>{fs.mkdirSync(path.dirname(root+'/'+rel),{recursive:true});fs.writeFileSync(root+'/'+rel,body);};
async function main(){
 const {loadCard}=await import('../packages/character-definition/card.mjs');
 const {workerPreset,executorPreset,configureWorkers,selectedWorkerIds}=await import('../packages/character-definition/workers.mjs');
 const {communityWorkerIds}=await import('../packages/character-memory-tools/worker-policy.mjs');
 const settings=require('./build-settings.cjs')();
 // With the character manager the Persona is read at runtime: nothing of a card is built in.
 const manager=settings.characterManager,current=manager&&manager.root+'/character-current';
 const card=manager?null:loadCard({...settings.card,parseYaml:require('./card-yaml.cjs').parseCardYaml});
 for(const warning of card?.warnings??[])console.warn('角色卡警告：'+warning);
 const cardRevisions=card&&require('./card-source.cjs').revisionsOf(card.inputs);
 const a=require('./host-archive.cjs').openArchive();
 const creatorText=a.read('dsh/node_modules/@deepseek-ai/dsh-web-app/presets/cordis.patch.yml');
 const version=JSON.parse(a.read('dsh/package.json')).version;
 const workerSupported=a.read('dsh/node_modules/@deepseek-ai/dsh-tool-subagent/lib/index.js').includes('allowedAgentPresets');a.close();
 const {findCreator}=require('./official-creator.cjs');
 const creator=findCreator(yaml.load(creatorText,{schema}));
 const character=findCreator(yaml.load(creatorText,{schema}));character.id='preset-qq-character';character.config.id=settings.presetId;character.config.name=card?`Character ${card.name} (V1 测试版)`:'Character (V1 测试版)';
 const personaRow=audience=>({id:'persona',name:'dsh-character-manager/runtime-persona.mjs',config:{audience,compiledFile:current+'/compiled.json',bindingFile:current+'/binding.json'}});
 if(manager)character.config.plugins[character.config.plugins.findIndex(x=>x.id==='persona')]=personaRow('owner');
 else{const persona=character.config.plugins.find(x=>x.id==='persona').config;persona.prefix=card.prefix;if(card.suffix)persona.suffix=card.suffix;else delete persona.suffix;}
 // The character sees its own skills folder only: shared (~/.agents/skills), project and
 // Creator skills are written for coding agents and would be listed in every session.
 const skills=character.config.plugins.find(x=>x.id==='skill-filesystem');
 if(!skills)throw Error('Official Creator has no skill-filesystem row to limit');
 skills.config={includeDefaultRoots:false,customSkillDirs:settings.skillsDirectory?[settings.skillsDirectory]:[]};
 // Native default: a new clock reading at most every 10 minutes. "In 2 minutes" was counted from an old one.
 const clock=character.config.plugins.find(x=>x.id==='time-context');
 if(!clock)throw Error('Official Creator has no time-context row to refresh');
 clock.config={...clock.config,refreshIntervalMs:30000};
 const workerIds=selectedWorkerIds(settings.specialistWorkers,settings.communityWorkerPresets,{characterPresetId:settings.presetId,rootPresetIds:[creator.config.id]});
 const externalIds=new Set(communityWorkerIds(settings.communityWorkerPresets,{characterPresetId:settings.presetId,rootPresetIds:[creator.config.id]}));
 character.config.plugins.push({id:'character-memory-tools',name:'dsh-character-memory-tools/character.mjs',config:{workerPresets:workerIds,communityWorkerPresets:settings.communityWorkerPresets,characterPresetId:settings.presetId,...(card?.reminder?{reminder:card.reminder}:{})}});
 character.config.plugins.push({id:'character-work-tools',name:'dsh-character-work/tools.mjs'},{id:'character-attention-tools',name:'dsh-character-attention/tools.mjs'},{id:'character-media-tools',name:'dsh-character-media/tools.mjs'},
  // The Creator Preset lacks the tools that the Office skill speaks of; they appear once that skill is loaded.
  {id:'tool-document',name:'@deepseek-ai/dsh-tool-document'});
 if(!workerSupported)throw Error('Installed DSH lacks independent native Worker presets');
 configureWorkers(character,settings.specialistWorkers,settings.communityWorkerPresets);
 // Optional roles: Owner keeps this exact composition (and Persona); contact/guest
 // are assembled independently from the explicit public Persona.
 let presets=[character];const roleHost=settings.roles?require('./role-settings.cjs').roleConfig(settings.roles,settings.dataDirectory,manager&&{accountDirectory:manager.root+'/account'}):undefined;
 if(settings.interaction){const {options}=await import('../packages/interaction-policy/policy.mjs');
  // With the manager the reminder and wait text come from compiled.json at use time.
  const config=manager?(({hangOnText,...live})=>live)(options({hangOnModelFile:settings.dataDirectory+'/hangon-model.json',...settings.interaction,compiledFile:current+'/compiled.json'})):options({hangOnModelFile:settings.dataDirectory+'/hangon-model.json',...settings.interaction,...(card.reminder?{styleReminder:card.reminder}:{})});
  character.config.plugins.push({id:'interaction-policy',name:'dsh-interaction-policy',isolate:{interactionPolicy:true},config});}
 if(settings.roles){const {rolePresets}=await import('../packages/character-definition/role-presets.mjs');presets=rolePresets({owner:character,...(manager?{publicPersonaRow:personaRow('public')}:{publicPersona:fs.readFileSync(settings.roles.publicPersonaFile,'utf8').replace(/^\uFEFF/,'').trim()}),legacyOwner:settings.roles.legacyOwnerPreset});}
 // The Host's own dictation (the rows of dsh-experimental-voice-input-bundle) without its cloud
 // recogniser: voices are written down on this computer or not at all. Nothing is downloaded
 // until the Owner asks for the model on the Web settings page.
 const speech=name=>'@deepseek-ai/dsh-'+name,speechRows=[
 {id:'speech-to-text',name:speech('experimental-speech-to-text'),config:{defaultProvider:'sensevoice-local',autoOrder:['sensevoice-local']}},
 {id:'speech-to-text-sensevoice',name:speech('experimental-speech-to-text-sensevoice'),disabled:new Expression("process.platform === 'win32' && process.arch === 'arm64'"),config:{dataRoot:new Expression("dshHomePath('speech-to-text', 'sensevoice')")}},
 {id:'api-speech-to-text',name:speech('experimental-api-speech-to-text')},{id:'ui-voice-input',name:speech('experimental-client-ui-voice-input')}];
 const host=[{id:'agent-io',name:'dsh-agent-io',config:{}},{id:'conversation-manager',name:'dsh-conversation-manager',config:{stateFile:settings.dataDirectory+'/conversations.json'}},...(roleHost?[{id:'identity-access',name:'dsh-identity-access',config:roleHost.identityAccess}]:[]),{id:'character-identity',name:'dsh-character-identity',config:{presetId:settings.presetId,bindingFile:settings.dataDirectory+'/binding.json',stateFile:settings.dataDirectory+'/coordination.sqlite',...roleHost?.characterIdentity}},
 {id:'character-memory-core',name:'dsh-character-memory-core',config:{database:settings.dataDirectory+'/memory.sqlite',autoCapture:true,...(manager?{sharedDatabase:manager.root+'/account/shared-memory.sqlite'}:{})}},
 require('./semantic-settings.cjs').semanticRow(settings.semanticRecall),
 {id:'qq-remote-ops',name:'dsh-remote-ops-local',config:{root:install.replaceAll('\\','/')}},
 {id:'im-qqbot',name:'dsh-character-qq-adapter',config:{preset:settings.presetId,access:{c2cMode:'allowlist',c2cAllow:[],groupMode:'disabled',groupAllow:[]},...roleHost?.qq}},
 {id:'character-console',name:'dsh-character-console',config:{directory:settings.dataDirectory,...(manager?{root:manager.root}:{}),rolePresets:roleHost?roleHost.characterIdentity.roles.presets:[]}},
 {id:'character-attention',name:'dsh-character-attention',config:{directory:settings.dataDirectory,...(manager?{compiledFile:current+'/compiled.json',contactTimes:manager.root+'/account/attention-contacts.json'}:{persona:{prefix:card.prefix,suffix:card.suffix??'',reminder:card.reminder??''}})}},
 {id:'character-media',name:'dsh-character-media',config:{cache:new Expression("dshHomePath('cache', 'media')"),voices:new Expression("dshHomePath('cache', 'voice')"),directory:settings.dataDirectory,...(settings.voice?{voice:settings.voice}:{})}},...speechRows,
 // The Host's speech service with this package's voice as the only one: no text goes to a cloud voice.
 {id:'text-to-speech',name:'@deepseek-ai/dsh-text-to-speech',config:{defaultProvider:'character-voice'}},
 // Folder grants never reach the installation, this source, the skills or the card.
 {id:'character-work',name:'dsh-character-work',config:{directory:settings.dataDirectory,protect:[install,root,settings.skillsDirectory,...(manager?[]:[settings.card.cardPath,settings.card.systemRulesPath,settings.card.reminderPath])].filter(Boolean)}},
 ...(manager?[{id:'character-manager',name:'dsh-character-manager',config:{root:manager.root,maintenanceDirectory:manager.root+'/maintenance',featuresFile:install.replaceAll('\\','/')+'/maintenance/features.json',profileFile:manager.root+'/profiles/desktop/cordis.patch.yml'}}]:[]),...workerIds.filter(id=>!externalIds.has(id)).map(workerPreset),executorPreset(),...presets];
 write('bundles/character-core/cordis.patch.yml',dump([{insert:host}]));
 // Extras is maintained independently from generated Core. Rebuilding a persona
 // must neither restore former defaults nor erase reviewed optional declarations.
 const extrasFile=root+'/bundles/character-extras/cordis.patch.yml';
 if(!fs.existsSync(extrasFile))write('bundles/character-extras/cordis.patch.yml','# Empty optional integration layer.\n[]\n');
 else if(!Array.isArray(yaml.load(fs.readFileSync(extrasFile,'utf8'),{schema})))throw Error('Extras patch must be a YAML sequence');
 for(const [folder,name]of [['character-identity','dsh-character-identity'],['character-memory-core','dsh-character-memory-core'],['character-memory-tools','dsh-character-memory-tools'],['character-qq-adapter','dsh-character-qq-adapter']])write('packages/'+folder+'/package.json',JSON.stringify({name,version:release,private:true,type:'module',main:'index.mjs',files:['*.mjs','LICENSE*'],engines:{node:'>=24',...(folder==='character-memory-tools'?{dsh:'>=0.3.0-rc.4'}:{})}},null,2)+'\n');
 for(const kind of ['core','extras'])write('bundles/character-'+kind+'/package.json',JSON.stringify({name:'dsh-character-'+kind,version:release,private:true,type:'module',dsh:{bundle:{patch:'./cordis.patch.yml'}}},null,2)+'\n');
 write('artifacts/build-manifest.json',JSON.stringify({version,workerSupported,workerPolicyVersion:4,workerPresets:workerIds,settings,buildSourceDigest:require('./build-inputs.cjs')(),characterId:manager?null:settings.characterId,card:card&&{spec:card.spec,revision:cardRevisions.revision,tokens:card.tokens,warnings:card.warnings},rulesRevision:cardRevisions?cardRevisions.rulesRevision:null,creatorSha256:crypto.createHash('sha256').update(creatorText).digest('hex'),creatorPluginIds:creator.config.plugins.map(p=>p.id),characterPluginIds:character.config.plugins.map(p=>p.id),rolePresets:presets.map(p=>p.config.id),...(manager?{characterManager:true}:{})},null,2));
 console.log(JSON.stringify({built:true,version,workerSupported,creatorPlugins:creator.config.plugins.length,characterPlugins:character.config.plugins.length}));
}
main().catch(e=>{console.error(e);process.exitCode=1});

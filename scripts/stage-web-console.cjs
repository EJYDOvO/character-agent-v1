// The character manager Home of stage-character-manager.cjs with the Owner page
// (console, manager, inspector) and long tasks on one Host. The watchdog state
// is written by hand: a requested switch is recorded, nothing carries it out.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),{pathToFileURL}=require('node:url');
const project=path.resolve(__dirname,'..'),local=p=>pathToFileURL(path.join(project,p)).href;
cp.execFileSync(process.execPath,[project+'/scripts/stage-character-manager.cjs'],{stdio:'pipe',windowsHide:true});
const probe=JSON.parse(fs.readFileSync(project+'/test-data/character-manager-run.json')),file=probe.home+'/profiles/inspector/cordis.patch.yml';
const dialect=require('./deployment-plan.cjs').entryYaml(require('js-yaml')),rows=dialect.load(fs.readFileSync(file,'utf8')),inserted=rows.find(r=>r.insert).insert;
if(!inserted.some(r=>r.id==='memory-inspector'))throw Error('Fixture row missing: memory-inspector');
inserted.push({id:'long-tasks',name:local('packages/long-tasks/index.mjs'),config:{cwd:probe.home}});
const entry=inserted.find(r=>r.id==='inspector-probe');entry.name=local('tests/web-console-host.mjs');
const maintenance=entry.config.data+'/maintenance';fs.mkdirSync(maintenance,{recursive:true});
fs.writeFileSync(maintenance+'/features.json',JSON.stringify({watchdog:{enabled:true}}));
fs.writeFileSync(file,dialect.dump(rows,{noRefs:true}));
fs.writeFileSync(project+'/test-data/web-console-run.json',JSON.stringify(probe));
console.log(JSON.stringify({home:probe.home,runId:probe.runId,qqNetwork:false,credentialsCopied:false}));

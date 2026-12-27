// Quick tests while working: only the source tests that a change can reach.
//   npm run test:quick                  files changed since origin/main, committed or not
//   npm run test:quick -- work memory   these modules, by package, script or test name
//   npm run test:quick -- --list        what would run, and nothing else
//   npm run test:stats                  every source test, with count and time per file
// It replaces no full run: a batch of work still ends with `npm run test:all`.
//
// What a test reaches is read from the sources: imports, requires and the
// repository paths they name. There is no list to maintain. A changed file that
// no test reaches runs all of them, so a gap costs time, never a missed test.
//
// The native gates a change calls for are decided here and nowhere else; the
// documents point to this file. What a gate consists of (runner, stage script,
// scenarios, shared helpers) is read from the sources as well. Which behaviour
// of the product it checks cannot be read from them: that is RULES. A changed
// file that neither a rule nor a gate knows is named for a decision by hand.
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),runner=require('./test-tmp.cjs');
const root=path.resolve(__dirname,'..');
const TESTS=/^tests\/(?:audit\/|joint\/)?[^/]+\.test\.mjs$/,CODE=/\.[cm]?js$/;
// Plain text. Not the texts a character is made of, and not the pinned Host (docs/evidence/*.json).
const DOCS=/^(?!characters\/)(?:.*\.md|.*LICENSE[^/]*|licenses\/.*|docs\/.*\.(?:png|jpe?g|svg)|(?:.*\/)?\.gitignore|(?:.*\/)?\.DS_Store)$/;

// Gates run one after another (AGENTS.md), on an isolated Home.
const GATES=Object.fromEntries(['lifecycle','workers','roles','schedule-restart','character-manager','semantic','inspector','web-console','interaction','communication'].map(g=>[g,'node scripts/run-gate.cjs '+g]));
Object.assign(GATES,{setup:'node scripts/run-setup.mjs','macos-switch':'node scripts/run-macos-switch.mjs','schedule-migration':'node scripts/run-gate.cjs schedule-migration'});
const ON_REQUEST=['schedule-migration']; // needs an older Host as well; only when its own files change
// The least for permission, identity, storage, Schedule and the character switch.
const CORE=['lifecycle','roles','character-manager','macos-switch'],EVERY=Object.keys(GATES).filter(g=>!ON_REQUEST.includes(g));
// Path prefix -> gates; the longest prefix decides.
const RULES={
 'packages/character-identity/':[...CORE,'schedule-restart','communication'],'packages/character-qq-adapter/':[...CORE,'communication'],
 'packages/character-memory-core/':[...CORE,'semantic','inspector'],'packages/character-memory-tools/':[...CORE,'workers'],'packages/memory-semantic/':['semantic'],'packages/memory-inspector/':['inspector','character-manager'],
 'packages/long-tasks/':[...CORE,'schedule-restart'],'packages/character-attention/':CORE,'packages/character-media/':['setup','communication'],
 'packages/character-work/':[...CORE,'workers'],'packages/character-definition/':[...CORE,'workers'],'packages/character-manager/':CORE,
 'packages/character-console/':['web-console'],'packages/interaction-policy/':['interaction','communication'],
 'qqtk/':[...CORE,'interaction','communication'],'qqtk/maintenance/':[...CORE,'setup'],
 'characters/':['character-manager','setup'],'bundles/':[...CORE,'workers','setup'],'package.json':[...CORE,'setup'],'package-lock.json':[...CORE,'setup'],'.npmrc':['setup'],
 // Installing, switching and going back.
 'scripts/switch-profile.cjs':[...CORE,'setup'],'scripts/installation.cjs':[...CORE,'setup'],'scripts/portable.cjs':['setup','macos-switch'],'scripts/macos-service.cjs':['setup','macos-switch'],'scripts/rollback':CORE,'scripts/migrate-memory.mjs':CORE,'scripts/prepare-':['setup','macos-switch'],'scripts/offline-checkpoint.ps1':CORE,'scripts/adopt-character.cjs':['character-manager','setup'],
 'scripts/worker-upgrade.cjs':['workers','setup'],'scripts/inspector-declaration.cjs':['inspector'],'scripts/provision-semantic.cjs':['semantic'],'tests/semantic-real-model.mjs':['semantic'],'tests/role-presets-host.mjs':['roles'],
 // What every gate stands on.
 'scripts/run-gate.cjs':[...EVERY,...ON_REQUEST],'scripts/run-native-gates':EVERY,'scripts/native-gates.cjs':EVERY,'scripts/host-runtime.cjs':EVERY,'scripts/verify-host.cjs':EVERY,'scripts/toolkit-path.cjs':EVERY,'docs/evidence/native-host-pin.json':EVERY,'docs/evidence/reviewed-hosts.json':EVERY,
 // Neither part of the product nor of a gate: the source tests are enough.
 '.github/':[],'.gitattributes':[],'evaluation/':[],'examples/':[],'docs/':[],'scripts/test-':[],'scripts/check-':[],'scripts/audit-':[],'scripts/smoke-evidence.mjs':[],'scripts/capability-baseline.cjs':[],'scripts/host-prompt.cjs':[],'scripts/validate.cjs':[],'tests/inspector-benchmark.mjs':[],'tests/memory-upgrade-compat.mjs':[],'tests/audit/':[],'tests/fixtures/semantic-eval/':[],
};
const ruleOf=file=>RULES[Object.keys(RULES).filter(p=>file.startsWith(p)).sort((a,b)=>b.length-a.length)[0]];
// The harness: scripts and test helpers. Only the gates of these follow from the sources.
// These name the files of the repository as data. A name in them is no test of that file.
const INDEX=new Set(['scripts/test-select.cjs','tests/test-select.test.mjs']);
const HARNESS=f=>/^(?:scripts|tests)\//.test(f)&&!TESTS.test(f);
/** The files a gate names itself: its section of run-gate.cjs, its own script or its launcher for Windows. */
function startOf(gate,read,known){
 const own=gate==='workers'?'inspector':gate,text=f=>known.has(f)?read(f):'',section=text('scripts/run-gate.cjs').split(/^(?= async )/m).find(part=>/^ async '?([\w-]+)'?\(/.exec(part)?.[1]===own)?.split(/^ \}/m)[0]??'';
 const files=[`scripts/run-${own}.mjs`,`scripts/run-${own}.ps1`,`scripts/stage-${own}.cjs`,`tests/${own}-host.mjs`,`tests/${gate}-host.mjs`].filter(f=>known.has(f));
 return {files,text:section+files.filter(f=>f.endsWith('.ps1')).map(text).join('\n')};
}

const git=(dir,...args)=>cp.execFileSync('git',args,{cwd:dir,encoding:'utf8',maxBuffer:1<<26}).split('\0').filter(Boolean);
const listed=()=>git(root,'ls-files','-z','-co','--exclude-standard').filter(f=>fs.existsSync(path.join(root,f)));
const posix=p=>p.split(path.sep).join('/');

/** For every test the files it can reach; `gates`: for every gate its part of the harness. `read` gives a file's text. */
function reach(files,read){
 const known=new Set(files),folders=new Map(),memo=new Map(),byName=new Map();
 for(const f of files){const name=path.posix.basename(f);byName.set(name,byName.has(name)?null:f);}
 for(const f of files)for(let d=path.posix.dirname(f);d!=='.';d=path.posix.dirname(d)){if(!folders.has(d))folders.set(d,[]);folders.get(d).push(f);}
 function refs(file){
  if(memo.has(file))return memo.get(file);
  const found=new Set();memo.set(file,found);if(!CODE.test(file))return found;
  if(INDEX.has(file)){for(const f of INDEX)if(known.has(f))found.add(f);return found;}
  return namedIn(read(file),file,found);
 }
 function namedIn(text,file,found){
  // The way every script finds QQTK, wherever it lies.
  if(file==='scripts/toolkit-path.cjs')for(const f of files)if(f.startsWith('qqtk/'))found.add(f);
  const names=[...text.matchAll(/(['"`])((?:(?!\1)[^\\\n$]){2,200})\1/g)].map(m=>m[2]);
  // join(root,'scripts','x.cjs'): the pieces belong together.
  for(const [,args] of text.matchAll(/\b(?:join|resolve)\(([^()\n]*)\)/g)){const parts=[...args.matchAll(/(['"])(.*?)\1/g)].map(m=>m[2]);if(parts.length>1)names.push(parts.join('/'));}
  // `${project}/tests/x.mjs`
  for(const [,name] of text.matchAll(/\$\{\w+\}\/((?:scripts|tests)\/[\w./-]+)/g))names.push(name);
  for(const [,name] of text.matchAll(/require\('([^'\n]+)'\)/g))names.push(name); // inside another string, too
  for(const name of names){
   if(/\s/.test(name))continue;
   // run('x.cjs'): a helper adds the folder. Only a name that one file has.
   if(!name.includes('/')&&path.extname(name)&&byName.get(name))found.add(byName.get(name));
   for(const base of [path.posix.dirname(file),'.']){
    const at=path.posix.normalize(path.posix.join(base,name)).replace(/\/$/,'');
    const hit=[at,at+'.mjs',at+'.cjs',at+'.js'].find(f=>known.has(f));
    if(hit)found.add(hit);
    // A folder counts when it is named by its path: the test builds or copies it.
    else if(at.includes('/')&&folders.has(at)&&!at.startsWith('tests'))folders.get(at).forEach(f=>found.add(f));
   }
  }
  return found;
 }
 const closure=(start,within=()=>true)=>{const seen=new Set(start),work=[...seen];while(work.length)for(const next of refs(work.pop()))if(!seen.has(next)&&within(next)){seen.add(next);work.push(next);}return seen;};
 const graph=new Map(files.filter(f=>TESTS.test(f)).map(test=>[test,closure([test])]));
 graph.gates=new Map(Object.keys(GATES).map(gate=>{const {files:own,text}=startOf(gate,read,known);return [gate,closure([...own,...[...namedIn(text,'scripts/run-gate.cjs',new Set())].filter(HARNESS)],HARNESS)];}));
 return graph;
}

/** @returns {{tests: string[], qqtk: boolean, all: string[], gates: string[], manual: string[]}}
 *   all: changed files no test and no gate reaches, so every test runs; manual: files nobody has decided the gates for */
function select(changed,graph,{widen=true}={}){
 const code=changed.filter(f=>!DOCS.test(f)),own=code.filter(f=>!f.startsWith('qqtk/')),hit=f=>[...graph].filter(([,seen])=>seen.has(f)).map(([test])=>test);
 const gates=new Set(),manual=[],inGate=new Set();
 for(const file of code){
  const rule=ruleOf(file),parts=[...graph.gates].filter(([,seen])=>seen.has(file)).map(([gate])=>gate);
  if(parts.length)inGate.add(file);
  for(const gate of [...rule??[],...parts])gates.add(gate);
  // A test and a helper of tests need no gate. Anything else without a rule may be part of the product.
  if(!rule&&!parts.length&&!TESTS.test(file)&&!(HARNESS(file)&&hit(file).length)){manual.push(file);if(!HARNESS(file))for(const gate of EVERY)gates.add(gate);}
 }
 const all=own.filter(f=>!inGate.has(f)&&!hit(f).length),tests=widen&&all.length?[...graph.keys()]:[...new Set(code.flatMap(hit))];
 return {tests:tests.sort(),qqtk:code.length>own.length,all,gates:Object.keys(GATES).filter(g=>gates.has(g)),manual};
}

function named(words,files){
 const code=files.filter(f=>CODE.test(f)),picked=words.map(word=>[word,code.filter(f=>{const [top,name='']=f.split('/');return top==='packages'?name.includes(word):(top==='scripts'||TESTS.test(f))&&path.posix.basename(f).includes(word);})]);
 const none=picked.filter(([,list])=>!list.length).map(([word])=>word);if(none.length)throw Error('No such module: '+none.join(', '));
 return [...new Set(picked.flatMap(([,list])=>list))];
}
/** Committed since `base`, staged, unstaged and new files. A renamed one counts under both names, a deleted one under its own. */
function changedFiles(base,dir=root){
 const from=cp.spawnSync('git',['merge-base',base,'HEAD'],{cwd:dir,encoding:'utf8'});if(from.status!==0)throw Error(`${base} is unknown here; name the modules instead, or pass --base=<commit>`);
 return [...new Set([...git(dir,'diff','-z','--name-only','--no-renames',from.stdout.trim()),...git(dir,'ls-files','-z','-o','--exclude-standard')])];
}

const node=(args,options={})=>cp.spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',windowsHide:true,...options}).status??1;
const npm=(...args)=>cp.spawnSync('npm',args,{cwd:root,stdio:'inherit',windowsHide:true,shell:process.platform==='win32'}).status??1;

/** One line per file and per module, slowest first. Files run one at a time: side by side they would slow each other down. */
function stats(files){
 const rows=[];let failed=0;
 for(const file of files){
  const started=performance.now(),run=runner.run(['--test-reporter=tap',file],{stdio:'pipe',encoding:'utf8',maxBuffer:1<<26});
  const count=name=>Number(run.stdout.match(new RegExp('^# '+name+' (\\d+)','m'))?.[1]??0);
  if(run.status!==0){failed++;console.error('FAILED '+file);}
  rows.push({file,tests:count('tests'),skipped:count('skipped'),seconds:(performance.now()-started)/1000});
 }
 for(const r of rows.sort((a,b)=>b.seconds-a.seconds))console.log(`${r.seconds.toFixed(2).padStart(7)} s ${String(r.tests).padStart(4)}  ${r.file}`);
 const sum=key=>rows.reduce((n,r)=>n+r[key],0);console.log(`${sum('seconds').toFixed(1)} s one after another, ${sum('tests')} tests (${sum('skipped')} skipped) in ${rows.length} files`);
 return failed?1:0;
}

function main(argv){
 const words=argv.filter(a=>!a.startsWith('--')),base=argv.find(a=>a.startsWith('--base='))?.slice(7)??'origin/main',files=listed().map(posix);
 if(argv.includes('--stats'))return stats(files.filter(f=>TESTS.test(f)&&!f.startsWith('tests/joint/')));
 const changed=words.length?named(words,files):changedFiles(base),{tests,qqtk,all,gates,manual}=select(changed,reach(files,f=>fs.readFileSync(path.join(root,f),'utf8')),{widen:!words.length});
 const joint=tests.filter(f=>f.startsWith('tests/joint/')),source=tests.filter(f=>!joint.includes(f));
 if(all.length)console.log((words.length?'No source test reaches these: ':'No test reaches these, so all run: ')+all.join(', '));
 console.log(`${changed.length} files -> ${source.length} test files${joint.length?', joint':''}${qqtk?', QQTK':''}`);
 if(argv.includes('--list'))console.log(tests.join('\n'));
 let code=0;
 if(!argv.includes('--list')){
  if(source.length)code||=runner.run(['--test-reporter=dot',...source]).status??1;
  // Both need the installed QQTK dependencies.
  if(qqtk)code||=npm('--prefix','qqtk','test');
  if(joint.length)code||=node(['scripts/test-joint.cjs']);
 }
 if(manual.length)console.log('No rule says which native gates these need; decide by hand and add a rule (scripts/test-select.cjs): '+manual.join(', '));
 if(gates.length)console.log('Native gates to run when this batch is done:\n'+gates.map(g=>'  '+g.padEnd(20)+GATES[g]).join('\n'));
 return code;
}
module.exports={reach,select,named,changedFiles,GATES,RULES,CORE};
if(require.main===module)try{process.exitCode=main(process.argv.slice(2));}catch(error){console.error(error.message);process.exitCode=1;}

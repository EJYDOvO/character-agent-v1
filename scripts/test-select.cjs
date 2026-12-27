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
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..');
const TESTS=/^tests\/(?:audit\/|joint\/)?[^/]+\.test\.mjs$/,CODE=/\.[cm]?js$/,DOCS=/(?:\.md|^LICENSE|^docs\/.*|\.gitignore|\.DS_Store)$/;
// Which native gates a change calls for; the paths are prefixes. Gates run one after another (AGENTS.md).
const GATES={
 lifecycle:['packages/long-tasks/','packages/character-identity/','packages/character-memory','packages/character-qq-adapter/','qqtk/'],
 workers:['packages/character-work/','packages/character-definition/','packages/character-memory-tools/worker'],
 roles:['packages/character-identity/','packages/character-qq-adapter/','qqtk/'],
 'schedule-restart':['packages/long-tasks/','packages/character-identity/'],
 'character-manager':['packages/character-manager/','packages/character-definition/','packages/character-work/','packages/character-identity/','packages/character-memory','packages/character-attention/'],
 semantic:['packages/memory-semantic/','packages/character-memory-core/'],inspector:['packages/memory-inspector/'],
 'web-console':['packages/character-console/'],interaction:['packages/interaction-policy/','qqtk/'],
};

const git=(...args)=>cp.execFileSync('git',args,{cwd:root,encoding:'utf8',maxBuffer:1<<26}).split('\0').filter(Boolean);
const listed=()=>git('ls-files','-z','-co','--exclude-standard').filter(f=>fs.existsSync(path.join(root,f)));
const posix=p=>p.split(path.sep).join('/');

// Used by the native gates alone; no source test can run them.
const NATIVE=/^(?:tests\/[^/]+(?:-host|-probe|-gate|-fixture|-scenarios|-model)\.mjs|scripts\/(?:run|stage)-[^/]+)$/;
const gatesOf=files=>Object.keys(GATES).filter(g=>[...GATES[g],`tests/${g}-host.mjs`,`scripts/run-${g}`,`scripts/stage-${g}`].some(p=>files.some(f=>f.startsWith(p))));

/** For every test the files it can reach. `read` gives a file's text. */
function reach(files,read){
 const known=new Set(files),folders=new Map(),memo=new Map(),byName=new Map();
 for(const f of files){const name=path.posix.basename(f);byName.set(name,byName.has(name)?null:f);}
 for(const f of files)for(let d=path.posix.dirname(f);d!=='.';d=path.posix.dirname(d)){if(!folders.has(d))folders.set(d,[]);folders.get(d).push(f);}
 function refs(file){
  if(memo.has(file))return memo.get(file);
  const found=new Set();memo.set(file,found);if(!CODE.test(file))return found;
  // The way every script finds QQTK, wherever it lies.
  if(file==='scripts/toolkit-path.cjs')for(const f of files)if(f.startsWith('qqtk/'))found.add(f);
  const text=read(file),names=[...text.matchAll(/(['"`])((?:(?!\1)[^\\\n$]){2,200})\1/g)].map(m=>m[2]);
  // join(root,'scripts','x.cjs'): the pieces belong together.
  for(const [,args] of text.matchAll(/\b(?:join|resolve)\(([^()\n]*)\)/g)){const parts=[...args.matchAll(/(['"])(.*?)\1/g)].map(m=>m[2]);if(parts.length>1)names.push(parts.join('/'));}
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
 return new Map(files.filter(f=>TESTS.test(f)).map(test=>{const seen=new Set([test]),work=[test];while(work.length)for(const next of refs(work.pop()))if(!seen.has(next)){seen.add(next);work.push(next);}return [test,seen];}));
}

/** @returns {{tests: string[], qqtk: boolean, all: string[], gates: string[]}} all: changed files no test reaches */
function select(changed,graph,{widen=true}={}){
 const code=changed.filter(f=>!DOCS.test(f)),own=code.filter(f=>!f.startsWith('qqtk/')),hit=f=>[...graph].filter(([,seen])=>seen.has(f)).map(([test])=>test);
 const all=own.filter(f=>!NATIVE.test(f)&&!hit(f).length),tests=widen&&all.length?[...graph.keys()]:[...new Set(code.flatMap(hit))];
 return {tests:tests.sort(),qqtk:code.length>own.length,all,gates:gatesOf(code)};
}

function named(words,files){
 const code=files.filter(f=>CODE.test(f)),picked=words.map(word=>[word,code.filter(f=>{const [top,name='']=f.split('/');return top==='packages'?name.includes(word):(top==='scripts'||TESTS.test(f))&&path.posix.basename(f).includes(word);})]);
 const none=picked.filter(([,list])=>!list.length).map(([word])=>word);if(none.length)throw Error('No such module: '+none.join(', '));
 return [...new Set(picked.flatMap(([,list])=>list))];
}
function changedFiles(base){
 const from=cp.spawnSync('git',['merge-base',base,'HEAD'],{cwd:root,encoding:'utf8'});if(from.status!==0)throw Error(`${base} is unknown here; name the modules instead, or pass --base=<commit>`);
 return [...new Set([...git('diff','-z','--name-only',from.stdout.trim()),...git('ls-files','-z','-o','--exclude-standard')])];
}

const node=(args,options={})=>cp.spawnSync(process.execPath,args,{cwd:root,stdio:'inherit',windowsHide:true,...options}).status??1;
const npm=(...args)=>cp.spawnSync('npm',args,{cwd:root,stdio:'inherit',windowsHide:true,shell:process.platform==='win32'}).status??1;

/** One line per file and per module, slowest first. Files run one at a time: side by side they would slow each other down. */
function stats(files){
 const rows=[];let failed=0;
 for(const file of files){
  const started=performance.now(),run=cp.spawnSync(process.execPath,['--test','--test-reporter=tap',file],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:1<<26});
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
 const changed=words.length?named(words,files):changedFiles(base),{tests,qqtk,all,gates}=select(changed,reach(files,f=>fs.readFileSync(path.join(root,f),'utf8')),{widen:!words.length});
 const joint=tests.filter(f=>f.startsWith('tests/joint/')),source=tests.filter(f=>!joint.includes(f));
 if(all.length)console.log((words.length?'No source test reaches these: ':'No test reaches these, so all run: ')+all.join(', '));
 console.log(`${changed.length} files -> ${source.length} test files${joint.length?', joint':''}${qqtk?', QQTK':''}`);
 if(argv.includes('--list'))console.log(tests.join('\n'));
 let code=0;
 if(!argv.includes('--list')){
  if(source.length)code||=node(['--test','--test-reporter=dot',...source]);
  // Both need the installed QQTK dependencies.
  if(qqtk)code||=npm('--prefix','qqtk','test');
  if(joint.length)code||=node(['scripts/test-joint.cjs']);
 }
 if(gates.length)console.log('Native gates to run when this batch is done: '+gates.join(', '));
 return code;
}
module.exports={reach,select,named,GATES};
if(require.main===module)try{process.exitCode=main(process.argv.slice(2));}catch(error){console.error(error.message);process.exitCode=1;}

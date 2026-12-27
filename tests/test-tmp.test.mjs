import test from 'node:test';import assert from 'node:assert/strict';import cp from 'node:child_process';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {fileURLToPath} from 'node:url';
const runner=fileURLToPath(new URL('../scripts/test-tmp.cjs',import.meta.url));
/** Runs one test file that leaves a folder and a file behind, in a temporary directory of its own. */
function run(t,body){
 const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'test-tmp-')));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const tmp=path.join(dir,'tmp'),seen=path.join(dir,'seen.txt'),file=path.join(dir,'leaves.test.mjs');fs.mkdirSync(tmp);fs.writeFileSync(path.join(tmp,'not-ours.txt'),'kept');
 fs.writeFileSync(file,`import test from 'node:test';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
test('leaves a folder',()=>{const left=fs.mkdtempSync(path.join(os.tmpdir(),'left-'));fs.writeFileSync(path.join(left,'x'),'x');fs.writeFileSync(${JSON.stringify(seen)},left);${body}});`);
 // NODE_TEST_CONTEXT: node --test inside a test would otherwise report to the outer run.
 const {NODE_TEST_CONTEXT:_,...env}=process.env,result=cp.spawnSync(process.execPath,[runner,file],{env:{...env,TMPDIR:tmp,TEMP:tmp,TMP:tmp},encoding:'utf8',windowsHide:true});
 return {status:result.status,output:result.stdout+result.stderr,left:fs.readFileSync(seen,'utf8'),tmp};
}
for(const [name,body,status] of [['passes','',0],['fails',"throw Error('no')",1]])test('a run that '+name+' leaves nothing in the temporary directory and keeps its verdict',t=>{
 const r=run(t,body);assert.equal(r.status,status,r.output);
 assert(r.left.startsWith(r.tmp+path.sep),'the tests worked below the temporary directory');assert(!fs.existsSync(r.left));
 assert.deepEqual(fs.readdirSync(r.tmp),['not-ours.txt'],'only what the run made is gone');
});
test('every command that starts source tests gives them a temporary directory of their own',()=>{
 const text=f=>fs.readFileSync(new URL('../'+f,import.meta.url),'utf8'),scripts=JSON.parse(text('package.json')).scripts;
 for(const [name,command] of Object.entries(scripts))assert(!command.includes('node --test'),name);
 for(const f of ['scripts/test-select.cjs','scripts/test-joint.cjs','scripts/validate.cjs'])assert(text(f).includes("require('./test-tmp.cjs')"),f);
});

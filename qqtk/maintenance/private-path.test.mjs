import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{isInside}=require('../scripts/private-path.cjs'),portable=require('../scripts/portable.cjs');
function layout(t){
 const base=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'qqtk-path-')));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const repo=path.join(base,'repo');fs.mkdirSync(path.join(repo,'sub'),{recursive:true});fs.mkdirSync(path.join(base,'repo-data'));
 return {base,repo,link(name,target){const file=path.join(base,name);fs.symlinkSync(target,file,'junction');return file;}};
}
test('a path is inside a directory by identity: links, nested links and missing levels do not hide it',t=>{
 const f=layout(t),direct=f.link('direct',f.repo),nested=f.link('nested',path.join(f.repo,'sub')),chain=f.link('chain',direct);
 for(const target of [f.repo,path.join(f.repo,'new'),path.join(f.repo,'a/b/c'),direct,path.join(direct,'new'),path.join(direct,'a/b/c'),path.join(nested,'new'),path.join(chain,'new'),path.join(f.repo,'sub/../new')])assert.equal(isInside(target,f.repo),true,target);
});
test('siblings, parents and links that leave the directory are outside',t=>{
 const f=layout(t),out=f.link('repo/out',path.join(f.base,'repo-data'));
 for(const target of [f.base,path.join(f.base,'repo-data'),path.join(f.base,'repo-new/x'),path.join(f.base,'other'),path.join(out,'x')])assert.equal(isInside(target,f.repo),false,target);
});
test('another letter case of the same directory is recognised where the file system ignores case',t=>{
 const f=layout(t),upper=path.join(f.base,'REPO');if(!fs.existsSync(upper))return t.skip('case-sensitive file system');
 assert.equal(isInside(path.join(upper,'new'),f.repo),true);
});
test('a dangling link is refused instead of guessed',{skip:process.platform==='win32'&&'needs a file symlink'},t=>{
 const f=layout(t);fs.symlinkSync(path.join(f.repo,'gone'),path.join(f.base,'dangling'));
 assert.throws(()=>isInside(path.join(f.base,'dangling/new'),f.repo),/Unresolvable link/);
});
test('freshHome refuses a linked path into this source and creates nothing',t=>{
 const f=layout(t),home=path.join(f.link('source',portable.root),'never-created-home');
 assert.throws(()=>portable.freshHome(home),/outside the source repository/);assert(!fs.existsSync(home));
 const good=path.join(f.base,'home');portable.freshHome(good);assert(fs.existsSync(path.join(good,'.portable-initializing')));
});
test('a backup never lands in this source or, through a link, in its own Home',t=>{
 const f=layout(t),home=path.join(f.base,'home');fs.mkdirSync(path.join(home,'sessions'),{recursive:true});fs.writeFileSync(path.join(home,'sessions/s.jsonl'),'{}\n');
 fs.writeFileSync(path.join(home,'portable-profile.json'),JSON.stringify({schemaVersion:1,kind:'qq',profileName:'portable',qqBinding:{appId:'a',ownerId:'o'}}));
 const source=f.link('source',portable.root),inner=f.link('inner',home);
 for(const out of [path.join(portable.root,'never-created-backup'),path.join(source,'never-created-backup')]){assert.throws(()=>portable.backup(home,out),/outside the source repository/);assert(!fs.existsSync(out));}
 assert.throws(()=>portable.backup(home,path.join(inner,'backup')),/inside the running data home/);assert(!fs.existsSync(path.join(home,'backup')));
 portable.backup(home,path.join(f.base,'backup'));assert(fs.existsSync(path.join(f.base,'backup/sessions/s.jsonl')));
});

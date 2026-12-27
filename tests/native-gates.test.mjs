// Native gate bookkeeping without a Host: verification fails closed and a gate
// that is missing, failed or never ran can never be summarized as passed.
import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {verifyHost,fileHash,treeHash}=require('../scripts/verify-host.cjs');
const {GATES,summarize}=require('../scripts/native-gates.cjs');

function fakeHost(version='0.2.3-alpha.2'){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'fake-host-')),res=path.join(root,'resources'),unpacked=path.join(res,'app.asar.unpacked','dsh');
 fs.mkdirSync(unpacked,{recursive:true});fs.writeFileSync(path.join(unpacked,'package.json'),JSON.stringify({version}));
 const header=Buffer.from(JSON.stringify({files:{dsh:{files:{'package.json':{unpacked:true,size:1}}}}})),prefix=Buffer.alloc(16);
 prefix.writeUInt32LE(8+header.length,4);prefix.writeUInt32LE(header.length,12);fs.writeFileSync(path.join(res,'app.asar'),Buffer.concat([prefix,header]));
 fs.writeFileSync(path.join(root,'Host.exe'),'synthetic executable');
 const pin={version:'0.2.3-alpha.2',executable:'Host.exe',signerIncludes:'Publisher',executableSha256:fileHash(path.join(root,'Host.exe')),appAsarSha256:fileHash(path.join(res,'app.asar')),appAsarUnpackedTreeSha256:treeHash(path.join(res,'app.asar.unpacked'))};
 return {root,pin,res,cleanup:()=>fs.rmSync(root,{recursive:true,force:true})};
}
const signed=()=>({status:'Valid',signer:'CN=Publisher'});

test('the pinned Host verifies; absent, relative or other-version Hosts fail closed',()=>{
 const h=fakeHost();try{
  assert.equal(verifyHost(h.root,h.pin,{signature:signed}).ok,true);
  assert.match(verifyHost(undefined,h.pin,{signature:signed}).reason,/not set/);
  assert.match(verifyHost('relative/host',h.pin,{signature:signed}).reason,/absolute/);
  assert.match(verifyHost(path.join(h.root,'missing'),h.pin,{signature:signed}).reason,/Missing Host file/);
 }finally{h.cleanup();}
 const other=fakeHost('0.2.3');try{assert.match(verifyHost(other.root,other.pin,{signature:signed}).reason,/not the pinned 0\.2\.3-alpha\.2/);}finally{other.cleanup();}
});

test('a modified executable, archive or unpacked file, or a bad signature, is refused',()=>{
 for(const tamper of [h=>fs.appendFileSync(path.join(h.root,'Host.exe'),'x'),h=>fs.appendFileSync(path.join(h.res,'app.asar'),'x'),h=>fs.writeFileSync(path.join(h.res,'app.asar.unpacked','extra.js'),'x')]){
  const h=fakeHost();try{tamper(h);const r=verifyHost(h.root,h.pin,{signature:signed});assert.equal(r.ok,false);assert.match(r.reason,/differs from the pinned Host/);}finally{h.cleanup();}
 }
 const h=fakeHost();try{
  assert.match(verifyHost(h.root,h.pin,{signature:()=>({status:'NotSigned',signer:''})}).reason,/signature/);
  assert.match(verifyHost(h.root,h.pin,{signature:()=>({status:'Valid',signer:'CN=Someone Else'})}).reason,/signature/);
  assert.equal(verifyHost(h.root,h.pin,{signature:()=>({status:'unsupported-platform',signer:null})}).ok,false,'no signature check is not a pass');
 }finally{h.cleanup();}
});

test('only every required gate passing on a verified Host is a pass',()=>{
 const all=GATES.map(g=>({id:g.id,exitCode:0,reported:true,seconds:1}));
 assert.equal(summarize({host:{ok:true},results:all}).verdict,'passed');
 const blocked=summarize({host:{ok:false,reason:'DSH_CHARACTER_HOST_ROOT is not set'},results:all});
 assert.equal(blocked.ok,false);assert.equal(blocked.verdict,'blocked');assert(blocked.gates.every(g=>g.status==='not-run'),'gates cannot pass without a verified Host');
 assert.equal(summarize({}).verdict,'blocked');
 const missing=summarize({host:{ok:true},results:all.slice(1)});assert.equal(missing.ok,false);assert.equal(missing.gates[0].status,'not-run');
 const failed=summarize({host:{ok:true},results:all.map((r,i)=>i===1?{...r,exitCode:1}:r)});assert.equal(failed.verdict,'failed');assert.equal(failed.gates[1].status,'failed');
 const silent=summarize({host:{ok:true},results:all.map((r,i)=>i===2?{...r,reported:false}:r)});assert.equal(silent.ok,false,'exit 0 without a reported result is not a pass');
 assert.equal(summarize({host:{ok:true},results:[...all,{id:'invented',exitCode:0,reported:true}]}).ok,false);
});

test('required gates cover Worker, Identity, Schedule, Long Tasks and the character manager with existing scripts',()=>{
 assert.deepEqual(GATES.map(g=>g.id),['lifecycle','workers','roles','schedule-restart','character-manager']);
 assert.equal(GATES.find(g=>g.id==='character-manager').script,'run-character-manager.ps1');
 for(const g of GATES)assert(fs.existsSync(new URL('../scripts/'+g.script,import.meta.url)),g.script);
 const pin=JSON.parse(fs.readFileSync(new URL('../docs/evidence/native-host-pin.json',import.meta.url),'utf8'));
 assert.equal(pin.version,'0.4.0-rc.1');const hashes=['executableSha256','appAsarSha256','appAsarUnpackedTreeSha256'];
 for(const k of hashes)assert.match(pin.platforms.darwin[k],/^[0-9a-f]{64}$/,'darwin '+k);
 // Windows is pinned on Windows only; until then it is explicitly pending and refused.
 if(hashes.every(k=>/^[0-9a-f]{64}$/.test(pin[k]??'')))assert.equal(pin.pending,undefined);
 else{assert(hashes.every(k=>pin[k]===null)&&/write-pin/.test(pin.pending),'Windows pin is either complete or explicitly pending');
  const h=fakeHost('0.4.0-rc.1');try{const r=verifyHost(h.root,pin,{signature:()=>({status:'Valid',signer:pin.signerIncludes})});assert.equal(r.ok,false);assert.match(r.reason,/No reviewed win32 pin for Host 0\.4\.0-rc\.1: Windows 0\.4\.0-rc\.1/);}finally{h.cleanup();}}
});
test('a signature check that errors is a refusal, not a crash or a pass',()=>{
 const h=fakeHost();try{const r=verifyHost(h.root,h.pin,{signature:()=>({status:'error',signer:null,error:'module not loaded'})});assert.equal(r.ok,false);assert.match(r.reason,/signature/);}finally{h.cleanup();}
});

// macOS: an app bundle has its own layout, pin entry and codesign identity.
function fakeMacHost(version='0.2.3-alpha.2'){
 const app=path.join(fs.mkdtempSync(path.join(os.tmpdir(),'fake-mac-host-')),'DeepSeek Harness.app'),contents=path.join(app,'Contents'),res=path.join(contents,'Resources'),unpacked=path.join(res,'app.asar.unpacked','dsh');
 fs.mkdirSync(unpacked,{recursive:true});fs.mkdirSync(path.join(contents,'MacOS'));fs.writeFileSync(path.join(unpacked,'package.json'),JSON.stringify({version}));
 const header=Buffer.from(JSON.stringify({files:{dsh:{files:{'package.json':{unpacked:true,size:1}}}}})),prefix=Buffer.alloc(16);
 prefix.writeUInt32LE(8+header.length,4);prefix.writeUInt32LE(header.length,12);fs.writeFileSync(path.join(res,'app.asar'),Buffer.concat([prefix,header]));
 fs.writeFileSync(path.join(contents,'MacOS','DeepSeek Harness'),'synthetic mac executable');
 const pin={version:'0.2.3-alpha.2',executable:'Host.exe',signerIncludes:'Windows Publisher',executableSha256:'0',appAsarSha256:'0',appAsarUnpackedTreeSha256:'0',
  platforms:{darwin:{executable:'MacOS/DeepSeek Harness',signerIncludes:'Mac Publisher',teamIdentifier:'TEAM123',executableSha256:fileHash(path.join(contents,'MacOS','DeepSeek Harness')),appAsarSha256:fileHash(path.join(res,'app.asar')),appAsarUnpackedTreeSha256:treeHash(path.join(res,'app.asar.unpacked'))}}};
 return {app,contents,res,pin,cleanup:()=>fs.rmSync(path.dirname(app),{recursive:true,force:true})};
}
const macSigned=()=>({status:'Valid',signer:'Developer ID Application: Mac Publisher (TEAM123)',teamIdentifier:'TEAM123'});

test('hostLayout: a macOS app bundle or its Contents uses Contents/MacOS and Contents/Resources; other folders keep the Windows layout',()=>{
 const {hostLayout}=require('../scripts/host-runtime.cjs'),h=fakeMacHost();try{
  for(const root of [h.app,h.contents]){const l=hostLayout(root,{platform:'darwin',env:{}});
   assert.equal(l.bundle,true);assert.equal(l.root,h.contents);assert.equal(l.exe,path.join(h.contents,'MacOS','DeepSeek Harness'));assert.equal(l.asar,path.join(h.res,'app.asar'));
   assert.equal(l.cli,path.join(h.res,'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'));}
  const flat=hostLayout(h.res,{platform:'darwin',env:{}});assert.equal(flat.bundle,false);assert.equal(flat.exe,path.join(h.res,'DeepSeek Harness.exe'));
  assert.equal(hostLayout(h.app,{platform:'win32',env:{}}).bundle,false,'Windows never reads an app bundle');
  // The override belongs to the Host the environment selects, never to an explicitly named one.
  assert.equal(hostLayout(h.app,{platform:'darwin',env:{DSH_RESOURCES_DIR:'/elsewhere'}}).asar,path.join(h.res,'app.asar'));
  assert.equal(hostLayout(undefined,{platform:'darwin',env:{DSH_CHARACTER_HOST_ROOT:h.app,DSH_RESOURCES_DIR:'/elsewhere'}}).asar,path.resolve('/elsewhere/app.asar'));
 }finally{h.cleanup();}
});

test('a macOS Host verifies against its own pin and Team ID; tampering, another team or a missing pin are refused',()=>{
 const h=fakeMacHost();try{
  const ok=verifyHost(h.app,h.pin,{platform:'darwin',signature:macSigned});assert.equal(ok.ok,true,ok.reason);assert.equal(ok.pin.platform,'darwin');
  assert.equal(verifyHost(h.contents,h.pin,{platform:'darwin',signature:macSigned}).ok,true,'Contents is the same Host');
  assert.match(verifyHost(h.app,h.pin,{platform:'darwin',signature:()=>({...macSigned(),teamIdentifier:'OTHER'})}).reason,/signature/);
  assert.match(verifyHost(h.app,h.pin,{platform:'darwin',signature:()=>({status:'Invalid',signer:null})}).reason,/signature/);
  assert.match(verifyHost(h.app,{...h.pin,platforms:undefined},{platform:'darwin',signature:macSigned}).reason,/No pinned Host for platform darwin/);
  fs.appendFileSync(path.join(h.contents,'MacOS','DeepSeek Harness'),'x');
  assert.match(verifyHost(h.app,h.pin,{platform:'darwin',signature:macSigned}).reason,/differs from the pinned Host/);
 }finally{h.cleanup();}
});

test('codesign output is parsed for the leaf Authority and Team ID only',()=>{
 const {parseCodesign}=require('../scripts/verify-host.cjs');
 const text='Executable=/x\nIdentifier=com.deepseek.dsh\nAuthority=Developer ID Application: Example Co (ABC123)\nAuthority=Developer ID Certification Authority\nAuthority=Apple Root CA\nTeamIdentifier=ABC123\n';
 assert.deepEqual(parseCodesign(text),{status:'Valid',signer:'Developer ID Application: Example Co (ABC123)',teamIdentifier:'ABC123'});
 assert.equal(parseCodesign('code object is not signed at all').status,'Invalid');
});

test('a resources override that names other files is refused, and two explicit Hosts never read as one',()=>{
 const {resourcesConflict}=require('../scripts/host-runtime.cjs'),a=fakeMacHost(),b=fakeMacHost('0.3.0-rc.4'),old=process.env.DSH_RESOURCES_DIR,oldRoot=process.env.DSH_CHARACTER_HOST_ROOT;
 process.env.DSH_CHARACTER_HOST_ROOT=a.app;const {openArchive}=require('../scripts/host-archive.cjs');
 if(oldRoot===undefined)delete process.env.DSH_CHARACTER_HOST_ROOT;else process.env.DSH_CHARACTER_HOST_ROOT=oldRoot;
 const version=root=>{const x=openArchive(root);try{return JSON.parse(x.read('dsh/package.json')).version;}finally{x.close();}};
 try{
  const env={DSH_RESOURCES_DIR:b.res};
  assert.match(verifyHost(a.app,a.pin,{platform:'darwin',signature:macSigned,env}).reason,/DSH_RESOURCES_DIR/);
  assert.equal(verifyHost(a.app,a.pin,{platform:'darwin',signature:macSigned,env:{DSH_RESOURCES_DIR:a.res}}).ok,true,'its own folder is no conflict');
  assert.equal(resourcesConflict(a.app,{env:{},platform:'darwin'}),undefined);
  process.env.DSH_RESOURCES_DIR=b.res;
  if(process.platform==='darwin')assert.deepEqual([version(a.app),version(b.app)],['0.2.3-alpha.2','0.3.0-rc.4']);
 }finally{if(old===undefined)delete process.env.DSH_RESOURCES_DIR;else process.env.DSH_RESOURCES_DIR=old;a.cleanup();b.cleanup();}
});
test('a comparison accepts only reviewed versions with their own hashes and the pinned publisher',{skip:process.platform!=='darwin'&&'reads an app bundle through the platform layout'},()=>{
 const {verifyReviewedHost}=require('../scripts/verify-host.cjs'),h=fakeMacHost();try{
  const {executableSha256,appAsarSha256,appAsarUnpackedTreeSha256}=h.pin.platforms.darwin,entry={version:h.pin.version,platform:'darwin',executableSha256,appAsarSha256,appAsarUnpackedTreeSha256};
  const run=(reviewed,signature=macSigned)=>verifyReviewedHost(h.app,{basePin:{...h.pin,version:'9.9.9'},reviewed,signature,env:{}});
  assert.equal(run([entry]).ok,true,run([entry]).reason);
  assert.match(run([]).reason,/no reviewed hashes/);
  assert.match(run([{...entry,appAsarSha256:'0'.repeat(64)}]).reason,/appAsarSha256 differs/);
  assert.match(run([entry],()=>({status:'Valid',signer:'Developer ID Application: Someone Else (OTHER)',teamIdentifier:'OTHER'})).reason,/signature/);
 }finally{h.cleanup();}
});
test('every hashed platform of the current pin is also a reviewed Host',()=>{
 const pin=JSON.parse(fs.readFileSync(new URL('../docs/evidence/native-host-pin.json',import.meta.url))),{hosts}=JSON.parse(fs.readFileSync(new URL('../docs/evidence/reviewed-hosts.json',import.meta.url)));
 for(const [platform,own] of [['win32',pin],['darwin',pin.platforms.darwin]]){if(!own.appAsarSha256)continue;
  assert.equal(hosts.find(h=>h.version===pin.version&&h.platform===platform)?.appAsarSha256,own.appAsarSha256,platform);}
 assert.equal(new Set(hosts.map(h=>h.platform+h.version)).size,hosts.length);
});

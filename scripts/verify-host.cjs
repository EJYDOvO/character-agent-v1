// Verify that DSH_CHARACTER_HOST_ROOT is exactly the pinned official test Host
// before any native gate runs. Read-only: hashes files, never starts the Host.
// A missing, different or unsigned Host is a failure, never a skipped pass.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),cp=require('node:child_process'),{hostLayout,resourcesConflict}=require('./host-runtime.cjs');
const PIN=path.join(__dirname,'..','docs','evidence','native-host-pin.json');
// Every Host version whose files were reviewed; comparisons between two Hosts use it.
const REVIEWED=path.join(__dirname,'..','docs','evidence','reviewed-hosts.json');
const HASHES=['executableSha256','appAsarSha256','appAsarUnpackedTreeSha256'];

function fileHash(file){const hash=crypto.createHash('sha256'),fd=fs.openSync(file,'r'),buf=Buffer.alloc(1<<20);
 try{let n;while((n=fs.readSync(fd,buf,0,buf.length,null))>0)hash.update(buf.subarray(0,n));}finally{fs.closeSync(fd);}return hash.digest('hex');}
// Ordered relative paths and contents: a renamed, added or changed file differs.
function treeHash(dir){const hash=crypto.createHash('sha256');
 (function walk(d){for(const name of fs.readdirSync(d).sort()){const f=path.join(d,name),st=fs.lstatSync(f);
  if(st.isSymbolicLink())throw Error('Unexpected link in Host tree: '+path.relative(dir,f));
  const rel=path.relative(dir,f).replaceAll('\\','/');
  if(st.isDirectory()){hash.update('D '+rel+'\n');walk(f);}else{hash.update('F '+rel+' '+fileHash(f)+'\n');}}})(dir);
 return hash.digest('hex');}
function readVersion(root){
 const prev=process.env.DSH_CHARACTER_HOST_ROOT;process.env.DSH_CHARACTER_HOST_ROOT=root;
 try{delete require.cache[require.resolve('./host-archive.cjs')];const a=require('./host-archive.cjs').openArchive(root);try{return JSON.parse(a.read('dsh/package.json')).version;}finally{a.close();}}
 finally{if(prev===undefined)delete process.env.DSH_CHARACTER_HOST_ROOT;else process.env.DSH_CHARACTER_HOST_ROOT=prev;delete require.cache[require.resolve('./host-archive.cjs')];}
}
function authenticode(exe){
 if(process.platform!=='win32')return {status:'unsupported-platform',signer:null};
 const script="$s=Get-AuthenticodeSignature -LiteralPath $env:VERIFY_HOST_EXE;[pscustomobject]@{status=[string]$s.Status;signer=[string]$s.SignerCertificate.Subject}|ConvertTo-Json -Compress";
 // Windows PowerShell 5.1 started from PowerShell 7 inherits PSModulePath and
 // then cannot load its own Security module; give it its default module path.
 const {PSModulePath,PSMODULEPATH,...env}=process.env;
 try{return JSON.parse(cp.execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',env:{...env,VERIFY_HOST_EXE:exe},windowsHide:true,stdio:['ignore','pipe','pipe']}));}
 catch(error){return {status:'error',signer:null,error:String(error.stderr||error.message).slice(0,300)};}
}
// macOS: the whole bundle must pass `codesign --verify --deep --strict`, and its
// leaf certificate and Team ID must be the pinned publisher's.
function codesign(exe){
 const app=path.dirname(path.dirname(path.dirname(exe)));// <app>/Contents/MacOS/<exe>
 try{cp.execFileSync('codesign',['--verify','--deep','--strict',app],{stdio:['ignore','pipe','pipe']});}
 catch(error){return {status:'Invalid',signer:null,error:String(error.stderr||error.message).slice(0,300)};}
 // codesign -d writes its report to stderr and exits 0.
 const shown=cp.spawnSync('codesign',['-dvv',app],{encoding:'utf8'});
 if(shown.status!==0)return {status:'error',signer:null,error:String(shown.stderr||shown.error).slice(0,300)};
 return parseCodesign(shown.stdout+shown.stderr);
}
function parseCodesign(text){
 const signer=/^Authority=(.+)$/m.exec(text)?.[1]??null,teamIdentifier=/^TeamIdentifier=(.+)$/m.exec(text)?.[1]??null;
 return {status:signer?'Valid':'Invalid',signer,teamIdentifier};
}
const SIGNATURE={win32:authenticode,darwin:codesign};
// Windows uses the top-level pin; another platform uses pin.platforms[platform]
// on top of it (same version, its own files, hashes and publisher identity).
function pinFor(pin,platform){
 if(platform==='win32')return pin;
 const own=pin.platforms?.[platform];return own?{...pin,pending:undefined,...own,platforms:undefined}:null;
}
function verifyHost(root,basePin=JSON.parse(fs.readFileSync(PIN,'utf8')),{signature,platform=process.platform,env=process.env}={}){
 const checks=[];let kind=platform==='darwin'?'darwin':'win32';
 const fail=reason=>({ok:false,reason,checks,pin:{version:basePin.version,platform:kind}});
 if(!root)return fail('DSH_CHARACTER_HOST_ROOT is not set');
 if(!path.isAbsolute(root))return fail('DSH_CHARACTER_HOST_ROOT must be absolute');
 // A macOS app bundle is checked against the darwin pin with codesign; any
 // other Host folder against the Windows pin with Authenticode.
 const conflict=resourcesConflict(root,{env,platform});if(conflict)return fail(conflict);
 const layout=hostLayout(root,{platform,env:{}});root=layout.root;kind=layout.bundle?'darwin':'win32';
 const pin=pinFor(basePin,kind);if(!pin)return fail('No pinned Host for platform '+kind);
 signature??=SIGNATURE[kind]??(()=>({status:'unsupported-platform',signer:null}));
 // A platform whose Host files were never hashed on that platform is pending:
 // refused with its own reason, never compared against a placeholder.
 if(HASHES.some(k=>!/^[0-9a-f]{64}$/.test(pin[k]??'')))return fail('No reviewed '+kind+' pin for Host '+pin.version+(pin.pending?': '+pin.pending:''));
 const exe=path.join(root,pin.executable),asar=layout.asar,unpacked=layout.unpacked;
 for(const f of [exe,asar,unpacked])if(!fs.existsSync(f))return fail('Missing Host file: '+path.relative(root,f));
 let version;try{version=readVersion(root);}catch(e){return fail('Unreadable Host archive: '+e.message);}
 checks.push({check:'version',expected:pin.version,actual:version});if(version!==pin.version)return fail('Host version '+version+' is not the pinned '+pin.version);
 for(const [check,actual] of [['executableSha256',fileHash(exe)],['appAsarSha256',fileHash(asar)],['appAsarUnpackedTreeSha256',treeHash(unpacked)]]){
  checks.push({check,expected:pin[check],actual});if(actual!==pin[check])return fail(check+' differs from the pinned Host');}
 const sig=signature(exe);checks.push({check:kind==='darwin'?'codesign':'authenticode',expected:{status:'Valid',signerIncludes:pin.signerIncludes,...(pin.teamIdentifier?{teamIdentifier:pin.teamIdentifier}:{})},actual:sig});
 if(sig.status!=='Valid'||!String(sig.signer).includes(pin.signerIncludes)||(pin.teamIdentifier&&sig.teamIdentifier!==pin.teamIdentifier))return fail('Host executable signature is not the pinned publisher');
 return {ok:true,checks,pin:{version:pin.version,platform:kind}};
}
// A Host of any reviewed version: the current publisher identity with the hashes
// recorded for the version its own archive reports.
function verifyReviewedHost(root,{basePin=JSON.parse(fs.readFileSync(PIN,'utf8')),reviewed=JSON.parse(fs.readFileSync(REVIEWED,'utf8')).hosts,...options}={}){
 const platform=options.platform??process.platform,layout=hostLayout(root,{platform,env:{}}),kind=layout.bundle?'darwin':'win32';
 let version;try{version=readVersion(layout.root);}catch(e){return {ok:false,reason:'Unreadable Host archive: '+e.message,checks:[]};}
 const entry=reviewed.find(h=>h.version===version&&h.platform===kind);
 if(!entry)return {ok:false,reason:'Host '+version+' ('+kind+') has no reviewed hashes in reviewed-hosts.json',checks:[]};
 const hashes=Object.fromEntries(HASHES.map(k=>[k,entry[k]]));
 const pin=kind==='win32'?{...basePin,version,pending:undefined,...hashes}:{...basePin,version,platforms:{[kind]:{...basePin.platforms?.[kind],...hashes}}};
 return verifyHost(root,pin,options);
}
module.exports={verifyHost,verifyReviewedHost,REVIEWED,fileHash,treeHash,parseCodesign,pinFor,PIN,SIGNATURE};
if(require.main===module){
 const root=process.env.DSH_CHARACTER_HOST_ROOT||process.env.DSH_INSTALL_ROOT,write=process.argv.includes('--write-pin');
 if(write){// Maintainer step for a NEW reviewed Host; never run in CI.
  const pin=JSON.parse(fs.readFileSync(PIN,'utf8')),layout=hostLayout(root,{env:{}}),version=readVersion(layout.root);
  const hashes={executableSha256:fileHash(layout.exe),appAsarSha256:fileHash(layout.asar),appAsarUnpackedTreeSha256:treeHash(layout.unpacked)};
  if(version!==pin.version&&pin.platforms&&process.platform!=='win32')throw Error('Pin version '+pin.version+' differs from this Host '+version+'; update the Windows pin first');
  if(process.platform==='win32'){Object.assign(pin,{version},hashes);delete pin.pending;}
  else{pin.platforms??={};pin.platforms[process.platform]={...pin.platforms[process.platform],executable:layout.executable,...hashes};}
  fs.writeFileSync(PIN,JSON.stringify(pin,null,2)+'\n');
  const list=JSON.parse(fs.readFileSync(REVIEWED,'utf8')),platform=layout.bundle?'darwin':'win32';
  list.hosts=[...list.hosts.filter(h=>h.version!==version||h.platform!==platform),{version,platform,...hashes}];fs.writeFileSync(REVIEWED,JSON.stringify(list,null,2)+'\n');
  console.log(JSON.stringify(pin,null,2));process.exit(0);}
 const result=verifyHost(root);console.log(JSON.stringify(result,null,2));process.exit(result.ok?0:1);
}

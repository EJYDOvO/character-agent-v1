// macOS service for a portable Character Home: a per-user launchd agent that
// starts at login, restarts after a Host crash and keeps the Mac awake while it
// runs. The Host is the official DSH runtime recorded in the Home; this script
// runs under that runtime's own Node (ELECTRON_RUN_AS_NODE), not a system Node.
//
//   node scripts/macos-service.cjs install   --home <HOME> --qqtk <QQTK> [--label <id>]
//   node scripts/macos-service.cjs status    --home <HOME> [--label <id>]
//   node scripts/macos-service.cjs stop|start|restart [--label <id>]
//   node scripts/macos-service.cjs uninstall [--label <id>]
//   node scripts/macos-service.cjs unlock    --home <HOME>   (after a crash, see below)
//
// A stop (launchctl, logout, uninstall) reaches the Host through portable start,
// which releases the operation lock after the Host exited. Managed profiles
// share an inherited kernel lock with the Host and recover interrupted switches.
// For legacy portable profiles only, if this process was
// killed outright the lock stays; the service then refuses to start (exit 0, no
// restart loop) until `unlock` has confirmed no Host still uses the Home.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),cp=require('node:child_process'),assert=require('node:assert/strict');
const project=path.resolve(__dirname,'..'),DEFAULT_LABEL='local.dsh-character';
const args=process.argv.slice(2),command=args[0],flag=k=>{const i=args.indexOf('--'+k);return i<0?undefined:args[i+1];};
const label=flag('label')||DEFAULT_LABEL;
assert(/^[A-Za-z0-9.-]+$/.test(label),'Label: letters, digits, dots and hyphens only');
const plistFile=path.join(os.homedir(),'Library','LaunchAgents',label+'.plist'),domain='gui/'+process.getuid(),target=domain+'/'+label;
const xml=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const launchctl=(...a)=>cp.spawnSync('launchctl',a,{encoding:'utf8'});
const loaded=()=>launchctl('print',target).status===0;
const lockFile=home=>path.join(home,'portable-operation.lock');
function readHome(value){
 assert(value,'--home is required');const home=fs.realpathSync(path.resolve(value));
 const m=JSON.parse(fs.readFileSync(path.join(home,'portable-profile.json'),'utf8'));
 assert(m.runtime?.exe&&fs.existsSync(m.runtime.exe),'The Home names no existing DSH runtime');
 return {home,m};
}
// Host processes whose working directory is this Home (portable start runs the Host with cwd=home).
function hostsUsing(home){
 const pids=cp.spawnSync('pgrep',['-f','dsh-desktop-host/lib/cli.js'],{encoding:'utf8'}).stdout.split(/\s+/).filter(Boolean);
 return pids.filter(pid=>{const out=cp.spawnSync('lsof',['-a','-p',pid,'-d','cwd','-Fn'],{encoding:'utf8'}).stdout;
  return out.split('\n').some(l=>l.startsWith('n')&&path.resolve(l.slice(1))===home);});
}

function install(){
 assert.equal(process.platform,'darwin','macOS only');
 const {home,m}=readHome(flag('home')),qqtk=fs.realpathSync(path.resolve(flag('qqtk')||process.env.DSH_QQTK_PROJECT||path.join(project,'../harness-qq-toolkit')));
 assert(fs.existsSync(path.join(qqtk,'scripts/portable.cjs')),'--qqtk must be the QQTK clone');
 if(m.characterManager)assert(fs.existsSync(path.join(qqtk,'maintenance/macos-supervisor.mjs')),'Update QQTK for managed profiles');
 assert(fs.existsSync(path.join(home,'.env')),'Create '+path.join(home,'.env')+' with the credential variables first');
 const verify=cp.spawnSync(process.execPath,[path.join(project,'scripts/portable.cjs'),'verify','--qqtk',qqtk,'--home',home],{encoding:'utf8'});
 assert.equal(verify.status,0,'portable verify failed; fix the Home before installing the service:\n'+(verify.stderr||verify.stdout).trim());
 const logs=path.join(home,'logs');fs.mkdirSync(logs,{recursive:true,mode:0o700});
 const program=[m.runtime.exe,__filename,'run','--home',home,'--qqtk',qqtk];
 const env={ELECTRON_RUN_AS_NODE:'1',HOME:os.homedir(),PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'en_US.UTF-8'};
 const plist=`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
 <key>Label</key><string>${xml(label)}</string>
 <key>ProgramArguments</key><array>${program.map(a=>`<string>${xml(a)}</string>`).join('')}</array>
 <key>WorkingDirectory</key><string>${xml(home)}</string>
 <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k,v])=>`<key>${xml(k)}</key><string>${xml(v)}</string>`).join('')}</dict>
 <key>RunAtLoad</key><true/>
 <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
 <key>ThrottleInterval</key><integer>30</integer>
 <key>ExitTimeOut</key><integer>60</integer>
 <key>ProcessType</key><string>Interactive</string>
 <key>StandardOutPath</key><string>${xml(path.join(logs,'service.out.log'))}</string>
 <key>StandardErrorPath</key><string>${xml(path.join(logs,'service.err.log'))}</string>
</dict>
</plist>
`;
 if(loaded())launchctl('bootout',target);
 fs.mkdirSync(path.dirname(plistFile),{recursive:true});fs.writeFileSync(plistFile,plist,{mode:0o600});
 const r=launchctl('bootstrap',domain,plistFile);assert.equal(r.status,0,'launchctl bootstrap failed: '+(r.stderr||r.stdout).trim());
 return {installed:plistFile,label,home,logs};
}

// The launchd job itself: keep the Mac awake, refuse a stale lock, run portable start.
async function run(){
 const {home,m}=readHome(flag('home')),qqtk=path.resolve(flag('qqtk'));
 const stamp=()=>new Date().toISOString();
 if(fs.existsSync(lockFile(home))){
  console.error(`${stamp()} Operation lock ${lockFile(home)} exists: another operation is running, or a previous run was killed.`);
  console.error(`${stamp()} Not starting. Check with: node ${__filename} unlock --home ${home}`);
  process.exit(0);// a successful exit is not restarted by launchd
 }
 // -i idle sleep, -m disk sleep, -s system sleep on AC power; ends with this process.
 cp.spawn('/usr/bin/caffeinate',['-ims','-w',String(process.pid)],{stdio:'ignore',detached:true}).unref();
 console.log(`${stamp()} Starting the Host for ${home}`);
 if(m.characterManager)assert(fs.existsSync(path.join(qqtk,'maintenance/macos-supervisor.mjs')),'Update QQTK for managed profiles');
 const {start}=require(path.join(qqtk,'scripts/portable.cjs'));
 try{const result=await start(home,{noOpen:true});console.log(`${stamp()} ${JSON.stringify(result)}`);process.exit(0);}
 catch(error){console.error(`${stamp()} ${error?.message||error}`);process.exit(1);}// non-zero: launchd restarts after ThrottleInterval
}

function status(){
 const out={label,plist:fs.existsSync(plistFile)?plistFile:null,loaded:loaded()};
 if(out.loaded){const p=launchctl('print',target).stdout;
  out.state=/^\s*state = (.+)$/m.exec(p)?.[1];out.pid=Number(/^\s*pid = (\d+)$/m.exec(p)?.[1])||null;out.lastExit=/^\s*last exit code = (.+)$/m.exec(p)?.[1]??null;out.runs=Number(/^\s*runs = (\d+)$/m.exec(p)?.[1])||0;}
 if(flag('home')){const {home,m}=readHome(flag('home'));out.home=home;
  if(m.characterManager){
   const file=path.join(home,'data','maintenance','watchdog-state.json');
   if(fs.existsSync(file)){
    const state=JSON.parse(fs.readFileSync(file,'utf8')),age=Date.now()-Date.parse(state.checkedAt);
    const stale=!Number.isFinite(age)||age<0||age>5000||out.pid!==state.pid;
    out.watchdog={status:state.status,stale,hostPid:state.host?.pid,ready:!stale&&state.host?.ready===true,idle:!stale&&state.host?.idle===true};
   }
  }
  out.lock=fs.existsSync(lockFile(home));out.hosts=hostsUsing(home).map(Number);out.logs=path.join(home,'logs');}
 return out;
}
function unlock(){
 const {home}=readHome(flag('home'));
 if(!fs.existsSync(lockFile(home)))return {home,lock:false};
 assert(!loaded()||!status().pid,'The service is running; stop it first');
 const hosts=hostsUsing(home);assert.equal(hosts.length,0,'A Host still uses this Home (pid '+hosts.join(', ')+'); stop it first');
 fs.unlinkSync(lockFile(home));return {home,lock:false,removed:true};
}

(async()=>{
 let result;
 if(command==='install')result=install();
 else if(command==='run')return run();
 else if(command==='status')result=status();
 else if(command==='start'){assert(loaded(),'Not installed');const r=launchctl('kickstart',target);assert.equal(r.status,0,r.stderr);result=status();}
 else if(command==='restart'){assert(loaded(),'Not installed');const r=launchctl('kickstart','-k',target);assert.equal(r.status,0,r.stderr);result=status();}
 else if(command==='stop'){assert(loaded(),'Not installed');const r=launchctl('kill','SIGTERM',target);assert.equal(r.status,0,r.stderr);result={stopping:label,note:'a stopped job stays stopped until start, restart or the next login'};}
 else if(command==='uninstall'){if(loaded())launchctl('bootout',target);if(fs.existsSync(plistFile))fs.unlinkSync(plistFile);result={uninstalled:label};}
 else if(command==='unlock')result=unlock();
 else{console.error('Commands: install, status, start, stop, restart, uninstall, unlock');process.exit(2);}
 console.log(JSON.stringify(result,null,2));
})().catch(e=>{console.error(e.message);process.exitCode=1;});

// Stand-in for launchctl in scripts/run-setup.mjs: runs the program of the real
// plist as a plain child process and registers nothing with launchd.
import fs from 'node:fs';
import {execFileSync, spawn} from 'node:child_process';
const file = process.env.FAKE_LAUNCHD_STATE, [command, ...args] = process.argv.slice(2);
const state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const save = value => value ? fs.writeFileSync(file, JSON.stringify(value)) : fs.rmSync(file, {force: true});
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
function launch(plist) {
  const job = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], {encoding: 'utf8'}));
  const [program, ...rest] = job.ProgramArguments;
  const child = spawn(program, rest, {cwd: job.WorkingDirectory, env: job.EnvironmentVariables, detached: true,
    stdio: ['ignore', fs.openSync(job.StandardOutPath, 'a'), fs.openSync(job.StandardErrorPath, 'a')]});
  child.unref();
  save({plist, pid: child.pid, runs: (state?.runs ?? 0) + 1});
}
if (command === 'bootstrap') launch(args[1]);
else if (!state) process.exit(113);// launchctl's "could not find service"
else if (command === 'print') console.log(alive(state.pid) ? `\tstate = running\n\tpid = ${state.pid}\n\truns = ${state.runs}` : `\tstate = not running\n\truns = ${state.runs}`);
else if (command === 'kickstart') { if (!alive(state.pid)) launch(state.plist); }
else if (command === 'kill') process.kill(state.pid, args[0]);
else if (command === 'bootout') { if (alive(state.pid)) process.kill(state.pid, 'SIGTERM'); save(null); }
else process.exit(2);

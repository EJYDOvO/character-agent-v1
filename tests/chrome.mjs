// A headless Chrome over its own DevTools protocol, for native page checks.
// Fresh profile inside the test Home; every address except loopback is blocked.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const PLACES = {darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
  win32: ['ProgramFiles', 'ProgramFiles(x86)'].flatMap(k => process.env[k] ? [path.join(process.env[k], 'Google/Chrome/Application/chrome.exe')] : []),
  linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']};

export async function openChrome(home) {
  const exe = [process.env.DSH_TEST_BROWSER, ...(PLACES[process.platform] ?? [])].find(file => file && fs.existsSync(file));
  if (!exe) throw Error('No Chrome found; set DSH_TEST_BROWSER to its executable');
  const profile = path.join(home, 'chrome'), {ELECTRON_RUN_AS_NODE: _, ...env} = process.env;
  const portFile = path.join(profile, 'DevToolsActivePort'); fs.rmSync(portFile, {force: true}); // left by an earlier run on this profile
  const child = spawn(exe, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-sync', '--disable-extensions', '--use-mock-keychain', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'], {env, stdio: 'ignore'});
  try { return await connect(portFile, child); } catch (error) { child.kill('SIGKILL'); throw error; }
}
async function connect(portFile, child) {
  for (let i = 0; i < 200 && !fs.existsSync(portFile); i++) await sleep(100);
  const [port] = fs.readFileSync(portFile, 'utf8').split('\n');
  const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map(), problems = []; let id = 0;
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.id) { const {resolve, reject} = waiting.get(message.id); waiting.delete(message.id); if (message.error) reject(Error(message.error.message)); else resolve(message.result); }
    if (message.method === 'Runtime.exceptionThrown') problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push(message.params.entry.text + ' ' + (message.params.entry.url ?? ''));
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { waiting.set(++id, {resolve, reject}); socket.send(JSON.stringify({id, method, params})); });
  for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(domain + '.enable');
  const run = async expression => {
    const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const text = () => run('document.body.innerText');
  async function until(want, ms = 15000) {
    const end = Date.now() + ms; let seen = '';
    while (Date.now() < end) { try { seen = await text(); if (want instanceof RegExp ? want.test(seen) : seen.includes(want)) return seen; } catch { /* navigating */ } await sleep(50); }
    throw Error(`The page never showed ${want}; it shows:\n${seen.slice(0, 1500)}`);
  }
  return {
    problems, run, text, until, send,
    go: url => send('Page.navigate', {url}),
    // A real mouse click at the element's place, so covered or hidden buttons fail.
    async click(label) {
      const at = await run(`(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(label)});if(!b)return null;b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;return document.elementFromPoint(x,y)===b&&!b.disabled?{x,y}:null;})()`);
      if (!at) throw Error('No clickable button: ' + label);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', {type, ...at, button: 'left', clickCount: 1});
    },
    async shot(file, {width = 1100, height = 900, dark = false} = {}) {
      await send('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 1, mobile: width < 600});
      await send('Emulation.setEmulatedMedia', {features: [{name: 'prefers-color-scheme', value: dark ? 'dark' : 'light'}]});
      await sleep(150); const overflow = await run('document.documentElement.scrollWidth>document.documentElement.clientWidth');
      fs.writeFileSync(file, Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); return {overflow};
    },
    async close() { try { await Promise.race([send('Browser.close'), sleep(2000)]); } catch { /* closing */ } socket.close(); child.kill('SIGKILL'); },
  };
}

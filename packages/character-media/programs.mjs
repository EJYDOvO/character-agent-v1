// The programs this package uses besides the Host: ffmpeg, ffprobe and yt-dlp of
// the user, and the Python that comes with DSH. They run through the Host's
// subprocess service, which keeps keys out of their environment and ends the
// whole tree when a call is stopped.
import fs from 'node:fs';
import path from 'node:path';

// A service started by launchd does not have the folders of the user's shell.
const FOLDERS = process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : process.platform === 'win32' ? [] : ['/usr/local/bin', '/usr/bin'];
const searched = () => [...(process.env.PATH ?? '').split(path.delimiter), ...FOLDERS].filter(dir => path.isAbsolute(dir));

/** The absolute path of a program, or undefined. */
export function findProgram(name, folders = searched()) {
  const file = process.platform === 'win32' ? name + '.exe' : name;
  return folders.map(dir => path.join(dir, file)).find(full => { try { fs.accessSync(full, fs.constants.X_OK); return fs.statSync(full).isFile(); } catch { return false; } });
}

/** The Python with pypdf that DSH ships; nothing is written beside it. */
export function bundledPython(exe = process.execPath, named = process.env.DSH_PRIMARY_RUNTIME) {
  const at = path.dirname(exe), python = process.platform === 'win32' ? 'python/python.exe' : 'python/bin/python3';
  return [named, path.join(at, '../Resources/runtime/primary-runtime'), path.join(at, 'resources/runtime/primary-runtime')].filter(Boolean).map(dir => path.join(dir, 'dependencies', python)).find(full => fs.existsSync(full));
}

/** `stderr` holds the end of what the program said. */
export class ProgramError extends Error {}

/**
 * @param {{spawn: Function}} subprocess the Host's service
 * @returns {(argv: string[], options?: {cwd?: string, signal?: AbortSignal, timeoutMs?: number, maxBytes?: number}) => Promise<Buffer>} what the program wrote
 */
export function programs(subprocess) {
  return async (argv, {cwd = path.dirname(argv[0]), signal, timeoutMs = 60000, maxBytes = 8 << 20} = {}) => {
    const name = path.basename(argv[0]), limit = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    limit.throwIfAborted();
    const child = subprocess.spawn({argv, cwd, graceMs: 1000, signal: limit, env: {PATH: searched().join(path.delimiter)}, stdio: {stdin: 'ignore', stdout: 'pipe', stderr: {maxBytes: 8192}}});
    const chunks = []; let size = 0, large = false;
    child.stdout.on('error', () => {});
    child.stdout.on('data', chunk => { size += chunk.length; if (size > maxBytes) { large = true; chunks.length = 0; child.terminate(); } else if (!large) chunks.push(chunk); });
    const ended = new Promise(resolve => child.stdout.once('close', resolve)), {exitCode} = await child.done;
    await ended;
    limit.throwIfAborted();
    if (large) throw new ProgramError(name + ' wrote too much');
    if (exitCode !== 0) throw Object.assign(new ProgramError(name + ' failed'), {stderr: child.collected.stderr?.readFrom(0).text.trim() ?? ''});
    return Buffer.concat(chunks);
  };
}

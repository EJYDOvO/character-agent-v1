// The Owner's account file, changed on this computer only. Stop the Host for
// init and bind; retire and notify take effect in a running Host at once.
//   node scripts/owner-accounts.mjs init   --file <abs> --binding <binding.json>
//   node scripts/owner-accounts.mjs bind   --file <abs> --platform P --adapter A --account ID --conversation ID --sender ID
//   node scripts/owner-accounts.mjs retire --file <abs> --platform P --adapter A --account ID
//   node scripts/owner-accounts.mjs notify --file <abs> --platform P --adapter A --account ID
//   node scripts/owner-accounts.mjs rollback-check --file <abs> --binding <binding.json> --state <coordination.sqlite>
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {createOwner, parseOwner, sameAccount} from '../packages/character-identity/owner-accounts.mjs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export function change(value, command, name, {conversation, sender} = {}) {
  const next = structuredClone(value), same = next.accounts.filter(a => sameAccount(a, name));
  if (command === 'bind') {
    const known = same.find(a => a.conversation.id === conversation && a.senderId === sender);
    if (known) {
      if (known.status !== 'active') Object.assign(known, {status: 'active', bindingId: randomUUID()});
    }
    else next.accounts.push({...name, conversation: {type: 'direct', id: conversation}, senderId: sender, status: 'active'});
  } else {
    const active = same.find(a => a.status === 'active');
    if (!active) throw Error('No such active account');
    if (command === 'retire') active.status = 'retired';
    else if (command === 'notify') next.notify = {...name};
    else throw Error('Unknown command');
  }
  parseOwner(next);
  return next;
}

/** What the version without an Owner file would leave behind. */
export function rollbackCheck(owner, binding, stateFile) {
  const db = new DatabaseSync(stateFile, {readOnly: true});
  try {
    const count = sql => db.prepare(sql).get(owner.conversationId).n;
    return {sameIdentity: createOwner(binding).conversationId === owner.conversationId,
      otherReminderSessions: count('SELECT COUNT(*) AS n FROM qq_bindings WHERE conversation<>?'),
      otherPendingDeliveries: count("SELECT COUNT(*) AS n FROM outbox WHERE conversation<>? AND status IN ('pending','sending')")};
  } finally { db.close(); }
}

function write(file, value, {create = false} = {}) {
  const body = JSON.stringify(value, null, 2) + '\n';
  if (create) return fs.writeFileSync(file, body, {flag: 'wx', mode: 0o600});
  const temp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(temp, body, {flag: 'wx', mode: 0o600, flush: true}); fs.renameSync(temp, file); } finally { fs.rmSync(temp, {force: true}); }
}

function main(argv) {
  const keys = ['file', 'binding', 'state', 'platform', 'adapter', 'account', 'conversation', 'sender'];
  const {values: v, positionals: [command]} = parseArgs({args: argv, allowPositionals: true, options: Object.fromEntries(keys.map(k => [k, {type: 'string'}]))});
  if (!v.file || !path.isAbsolute(v.file)) throw Error('--file must be an absolute path');
  if (command === 'init') { const value = createOwner(read(v.binding)); parseOwner(value); write(v.file, value, {create: true}); }
  else if (command === 'rollback-check') {
    const report = rollbackCheck(parseOwner(read(v.file)), read(v.binding), v.state);
    console.log(JSON.stringify(report));
    if (!report.sameIdentity || report.otherReminderSessions || report.otherPendingDeliveries) process.exitCode = 2;
    return;
  } else write(v.file, change(read(v.file), command, {platform: v.platform, adapter: v.adapter, accountId: v.account}, v));
  console.log('Owner account file updated');
}
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}

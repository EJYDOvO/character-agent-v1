// The Owner's stable internal identity and the platform accounts bound to it.
// Both sources are local files the Owner controls. Nothing a platform delivers
// (message, sender, platformData) can add, change or choose a binding:
//   - binding.json alone: one QQ account; the internal ids are computed from it.
//   - an Owner file as well: the ids are written down once, with the values the
//     first QQ account gave, and stay when accounts change.
// A retired account can no longer talk or be written to; reminders set there
// are still the Owner's.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const QQ = Object.freeze({platform: 'qq-official', adapter: 'qq-official-gateway'});
export const isQQ = account => account?.platform === QQ.platform && account.adapter === QQ.adapter;

const NAME = ['platform', 'adapter', 'accountId'];
export const sameAccount = (a, b) => NAME.every(key => typeof a?.[key] === 'string' && a[key] === b?.[key]);

const sha = text => createHash('sha256').update(text).digest('hex');
const field = value => typeof value === 'string' && value.length > 0 && value.length <= 256 && value !== '*' && !/[\s\u0000-\u001f<>]/.test(value);
const only = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));

/** Durable key of an account's private conversation. The QQ formula is historical: never change it. */
export function conversationKey({platform, adapter, accountId, conversation}) {
  return isQQ({platform, adapter}) ? 'qq-' + sha(`${accountId}:c2c:${conversation.id}`)
    : 'account-' + sha(JSON.stringify([platform, adapter, accountId, conversation.type, conversation.id]));
}

const qqAccount = ({appId, ownerId}) => ({...QQ, accountId: appId, conversation: {type: 'direct', id: ownerId}, senderId: ownerId, status: 'active'});

/** Owner file content for an installation with one QQ account: its ids are the ones already stored. */
export function createOwner({appId, ownerId} = {}) {
  if (!appId || !ownerId) throw Error('Owner binding required');
  const account = qqAccount({appId, ownerId}), conversationId = conversationKey(account);
  return {schemaVersion: 1, ownerId: 'owner-' + conversationId.slice(3, 27), conversationId, accounts: [account], notify: {...QQ, accountId: appId}};
}

const frozen = account => Object.freeze({...account, conversation: Object.freeze({...account.conversation}), key: conversationKey(account)});
const complete = (value, accounts) => Object.freeze({
  ownerId: value.ownerId, conversationId: value.conversationId, accounts: Object.freeze(accounts),
  notify: accounts.find(a => a.status === 'active' && sameAccount(a, value.notify)),
});

/** Checks an Owner file completely; anything unexpected refuses the whole file. */
export function parseOwner(value) {
  const bad = what => { throw Error('Invalid Owner account file: ' + what); };
  if (!only(value, ['schemaVersion', 'ownerId', 'conversationId', 'accounts', 'notify']) || value.schemaVersion !== 1) bad('format');
  if (!/^owner-[a-f0-9]{24}$/.test(value.ownerId) || !/^(?:qq|account)-[a-f0-9]{64}$/.test(value.conversationId)) bad('internal id');
  if (!Array.isArray(value.accounts) || !value.accounts.length || value.accounts.length > 32) bad('accounts');
  const accounts = value.accounts.map(account => {
    if (!only(account, [...NAME, 'conversation', 'senderId', 'status', 'bindingId']) || !only(account.conversation, ['type', 'id'])) bad('account fields');
    if (![...NAME.map(key => account[key]), account.conversation.id, account.senderId].every(field)) bad('account identifiers');
    if (account.conversation.type !== 'direct') bad('only private conversations can be bound');
    if (account.bindingId !== undefined && !field(account.bindingId)) bad('binding generation');
    if (!['active', 'retired'].includes(account.status)) bad('account status');
    if ((account.platform === QQ.platform) !== (account.adapter === QQ.adapter) || isQQ(account) && account.senderId !== account.conversation.id) bad('QQ account');
    return frozen(account);
  });
  if (new Set(accounts.map(a => a.key)).size !== accounts.length) bad('account listed twice');
  const active = accounts.filter(a => a.status === 'active');
  if (active.some((a, i) => active.findIndex(b => sameAccount(a, b)) !== i)) bad('two Owners for one account');
  if (active.filter(isQQ).length > 1) bad('more than one active QQ account');
  if (!only(value.notify, NAME) || !active.some(a => sameAccount(a, value.notify))) bad('notify must name an active account');
  return complete(value, accounts);
}

export const readOwnerFile = file => parseOwner(JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));

export function loadOwner(binding, ownerFile) {
  if (ownerFile === undefined) {
    const value = createOwner(binding);
    return complete(value, value.accounts.map(frozen));
  }
  const owner = readOwnerFile(ownerFile);
  // A QQ account the Owner file does not know means two different installations.
  if (binding.appId !== undefined || binding.ownerId !== undefined) {
    if (!binding.appId || !binding.ownerId || !owner.accounts.some(a => a.key === conversationKey(qqAccount(binding)))) throw Error('binding.json names a QQ account that the Owner account file does not list');
  }
  return owner;
}

/**
 * The bindings as they are now. The file is read at every use: a retired account
 * loses its rights at once, an added one counts from the next start, and an
 * unreadable file binds nothing.
 */
export function liveOwner(owner, ownerFile) {
  const now = () => {
    if (ownerFile === undefined) return owner;
    try {
      const current = readOwnerFile(ownerFile);
      return current.ownerId === owner.ownerId && current.conversationId === owner.conversationId ? current : undefined;
    } catch { return undefined; }
  };
  return Object.freeze({
    active: account => account?.status === 'active' && now()?.accounts.some(a => a.key === account.key && a.senderId === account.senderId && a.bindingId === account.bindingId && a.status === 'active') === true,
    /** Conversations whose reminders are the Owner's, retired accounts included. */
    keys: () => { const current = new Set(now()?.accounts.map(a => a.key)); return owner.accounts.filter(a => current.has(a.key)).map(a => a.key); },
    /** Where tasks, maintenance and the character's own messages go. */
    notify: () => {
      const selected = now()?.notify;
      return owner.accounts.find(a => a.status === 'active' && a.key === selected?.key &&
        a.senderId === selected.senderId && a.bindingId === selected.bindingId);
    },
  });
}

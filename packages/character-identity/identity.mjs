import {QQ, loadOwner, sameAccount} from './owner-accounts.mjs';
// Issues the unforgeable handles of the Owner's Sessions. Every bound account
// gets the same principal, character and project (the same Memory and tasks);
// the Session and the account it talks through stay separate.
export class Identity {
  #contexts = new WeakSet();
  #sessions = new Map();
  #accounts;
  #scope;
  constructor({appId, ownerId, characterId = 'character-a', projectId = 'personal'}, owner = loadOwner({appId, ownerId})) {
    this.#accounts = owner.accounts.filter(a => a.status === 'active');
    // Key order is part of the stored scope fingerprint.
    this.#scope = Object.freeze({principalId: owner.ownerId, characterId, conversationId: owner.conversationId, projectId});
  }
  /** The QQ form: in scope c2c the peer is the sender. */
  bind({appId, scope, senderId, peerId, sessionId}) {
    return this.bindAccount({...QQ, accountId: appId, conversation: {type: scope === 'c2c' ? 'direct' : 'other', id: peerId}, senderId, sessionId});
  }
  bindAccount({platform, adapter, accountId, conversation, senderId, sessionId}) {
    const account = this.#accounts.find(a => sameAccount(a, {platform, adapter, accountId}));
    if (!account || conversation?.type !== 'direct' || conversation.id !== account.conversation.id || senderId !== account.senderId
      || typeof sessionId !== 'string' || !sessionId) throw Error('Owner private context required');
    const known = this.#sessions.get(sessionId);
    if (known) {
      if (known.key !== account.key) throw Error('Session belongs to another Owner account');
      return known.ctx;
    }
    const ctx = Object.freeze({...this.#scope, sessionId, role: 'character'});
    this.#contexts.add(ctx);
    this.#sessions.set(sessionId, {ctx, key: account.key});
    return ctx;
  }
  forSession(id) {
    const known = this.#sessions.get(id);
    if (!known) throw Error('Session is not bound to a trusted Owner account');
    return known.ctx;
  }
  accountKey(id) { return this.#sessions.get(id)?.key; }
  conversationScope() { return this.#scope; }
  revoke(id) { const known = this.#sessions.get(id); if (known) this.#contexts.delete(known.ctx); this.#sessions.delete(id); }
  clear() { for (const id of [...this.#sessions.keys()]) this.revoke(id); }
  authorize(ctx, action) {
    if (!this.#contexts.has(ctx) || this.#sessions.get(ctx.sessionId)?.ctx !== ctx || !['read', 'write', 'send'].includes(action) || ctx.role !== 'character') throw Error('Unauthorized context');
    return ctx;
  }
}

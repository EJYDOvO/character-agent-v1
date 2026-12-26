// Joins the stored grants to the native approval and sandbox. The native
// Approval service is the only one that decides; the native sandbox is the only
// one that enforces. This class keeps the current Owner Session's list of extra
// writable folders equal to the grants in force.

import {realFolder} from './paths.mjs';

const refuse = () => { throw Error('Invalid request'); };

export class WorkService {
  /**
   * @param {{grants: Grants, identity: {forSession: Function, isCurrentAgent: Function}, approval: {request: Function},
   *   register: (session: object, folder: string) => () => void}} parts
   */
  constructor(parts) { Object.assign(this, parts); this.held = new Map(); }

  async request(agent, args, {callId, signal} = {}) {
    this.#owner(agent);
    const plan = this.grants.plan(args), open = new Set(this.grants.writable());
    if (plan.folders.every(folder => open.has(folder))) { this.sync(agent); return {status: 'already_granted', folders: plan.folders}; }
    const until = new Date(this.grants.now() + plan.hours * 3600000).toLocaleString('zh-CN');
    const reason = `允许角色写入下面的文件夹（包括里面的全部内容），到 ${until} 为止：\n${plan.folders.join('\n')}\n用途：${plan.purpose}`;
    const outcome = await this.approval.request({agent, toolName: 'work_grant', ...(callId === undefined ? {} : {callId}), reason, ...(signal ? {signal} : {})});
    if (outcome !== 'allowed-once') return {status: outcome, folders: plan.folders};
    // The Owner's answer takes time: the Session and the folders must still be the ones asked about.
    this.#owner(agent);
    const again = this.grants.plan(args);
    if (JSON.stringify(again.folders) !== JSON.stringify(plan.folders)) throw Error('A folder changed while waiting for approval; nothing was granted');
    const grant = this.grants.add(args);
    this.sync(agent);
    return {status: 'granted', folders: plan.folders, expiresAt: grant.expiresAt};
  }

  release(agent, {folder} = {}) {
    this.#owner(agent);
    let real = folder;
    if (folder !== undefined) try { real = realFolder(folder); } catch { /* a folder that is gone is released by the path it was granted under */ }
    const released = this.grants.release(real);
    this.#syncAll();
    return {released};
  }

  /** Makes the Session's native write list match the grants. Called before every tool call and model step, so an ended grant ends by itself. */
  sync(agent) {
    let current = false;
    try { current = this.identity.isCurrentAgent(agent) === true; } catch { /* not the Owner's Session */ }
    const wanted = new Set(current ? this.grants.writable() : []), held = this.held.get(agent) ?? new Map();
    for (const [folder, dispose] of held) if (!wanted.has(folder)) { held.delete(folder); dispose(); }
    for (const folder of wanted) if (!held.has(folder)) held.set(folder, this.register(agent.session, folder));
    if (held.size) this.held.set(agent, held); else this.held.delete(agent);
  }

  forget(agent) { for (const dispose of this.held.get(agent)?.values() ?? []) dispose(); this.held.delete(agent); }

  /** The Owner page's operations. */
  dispatch(request) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request, keys = Object.keys(args).sort().join();
    if (operation === 'revoke' && keys === 'id,revision' && typeof args.id === 'string' && Number.isInteger(args.revision)) {
      this.grants.revoke(args.id, args.revision);
      this.#syncAll();
    } else if (operation !== 'list' || keys) refuse();
    return {unreadable: this.grants.broken, grants: this.grants.active().map(g => ({id: g.id, revision: g.revision, purpose: g.purpose, folders: g.roots.map(r => r.path), approvedAt: g.approvedAt, expiresAt: g.expiresAt}))};
  }

  #owner(agent) { this.identity.forSession(agent.session.header.id); }
  #syncAll() { for (const agent of [...this.held.keys()]) this.sync(agent); }
}

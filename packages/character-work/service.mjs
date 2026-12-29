// Joins the stored grants to the native approval and sandbox. The native
// Approval service is the only one that decides; the native sandbox is the only
// one that enforces. This class keeps the current Owner Session's list of extra
// writable folders equal to the grants in force.

import fs from 'node:fs';
import path from 'node:path';
import {futurePath, realFolder} from './paths.mjs';
import {review, settle} from './review.mjs';

// status: whether it ran to its end; goalVerification: whether anyone found that it did what was asked.
const brief = t => ({id: t.id, title: t.title, status: t.status, goalVerification: t.verification?.outcome ?? (t.status === 'finished' ? 'unverified' : null), output: t.output, startedAt: t.startedAt, endedAt: t.endedAt, ...(t.verification ? {verification: t.verification} : {})});
// phase: what a run that is not over does now (starting, running, settling).
const described = (tasks, t) => ({...brief(t), ...(tasks.phase(t.id) ? {phase: tasks.phase(t.id)} : {})});
const SETTLE_RETRY_MS = 30000, SHOWN_MS = 24 * 3600000, SHOWN = 5;
const decided = v => (!v ? '还没有结论' : v.outcome === 'unverified' ? '用户撤回了结论' : (v.by === 'owner' ? '用户说' : '你核对为') + (v.outcome === 'passed' ? '通过' : '不通过'));
const refuse = () => { throw Error('Invalid request'); };

export class WorkService {
  /**
   * @param {{grants: Grants, identity: {forSession: Function, isCurrentAgent: Function}, approval: {request: Function},
   *   register: (session: object, folder: string) => () => void, tasks: WorkTasks, workspaceOf: (session: object) => string,
   *   memory: () => object | undefined, background: () => object | undefined}} parts  the last two are optional plugins, looked up when used
   */
  constructor(parts) { Object.assign(this, parts); this.held = new Map(); this.asking = new Set(); this.reviewing = Promise.resolve(); this.settleAt = 0; }

  async request(agent, args, {callId, signal} = {}) {
    this.#owner(agent);
    const plan = this.grants.plan(args), granted = this.grants.until(plan.folders);
    // Shown to the second, so it is granted to the second.
    const end = new Date(Math.floor((this.grants.now() + plan.hours * 3600000) / 1000) * 1000), expiresAt = end.toISOString();
    if (granted && (args.hours === undefined || granted >= expiresAt)) { this.sync(agent); return {status: 'already_granted', folders: plan.folders, expiresAt: granted}; }
    if (plan.folders.some(folder => this.asking.has(folder))) return {status: 'already_asked', folders: plan.folders, note: 'Owner 还没有回答上一次申请。等他回答，不要重复申请。'};
    for (const folder of plan.folders) this.asking.add(folder);
    try { return await this.#ask(agent, args, plan, end.toLocaleString('zh-CN', {dateStyle: 'full', timeStyle: 'medium'}), expiresAt, {callId, signal}); } finally { for (const folder of plan.folders) this.asking.delete(folder); }
  }
  async #ask(agent, args, plan, until, expiresAt, {callId, signal}) {
    const reason = `允许角色写入下面的文件夹（包括里面的全部内容），到 ${until} 为止：\n${plan.folders.join('\n')}\n用途：${plan.purpose}`;
    const outcome = await this.approval.request({agent, toolName: 'work_grant', ...(callId === undefined ? {} : {callId}), reason, ...(signal ? {signal} : {})});
    if (outcome !== 'allowed-once') return {status: outcome, folders: plan.folders, note: (outcome === 'rejected' ? 'Owner 拒绝了，' : '没有得到 Owner 的回答，') + '所以没有授权。停下来告诉用户，不要改用其他办法写入；用户再次要求时才重新申请。'};
    // The Owner's answer takes time: the Session and the folders must still be the ones asked about.
    this.#owner(agent);
    const again = this.grants.plan(args);
    if (JSON.stringify(again.folders) !== JSON.stringify(plan.folders)) throw Error('A folder changed while waiting for approval; nothing was granted');
    const grant = this.grants.add(args, expiresAt);
    this.sync(agent);
    return {status: 'granted', folders: plan.folders, expiresAt: grant.expiresAt};
  }

  /**
   * Refuses a file tool that asks for full access to write where a folder grant would do, and says so.
   * The native denial tells the model to ask for a wider mode; that opens the whole computer for one file.
   * Places that cannot be granted stay with the native approval.
   */
  escalationDenied(agent, {name, arguments: args}) {
    if (!['write', 'edit'].includes(name) || args?.sandbox_permissions !== 'danger-full-access' || typeof args.file_path !== 'string') return undefined;
    try { if (this.identity.isCurrentAgent(agent) !== true) return undefined; } catch { return undefined; }
    let folder = futurePath(path.resolve(this.workspaceOf(agent.session), args.file_path));
    if (!folder) return undefined;
    do folder = path.dirname(folder); while (!fs.existsSync(folder));
    try { this.grants.plan({purpose: name, folders: [folder]}); } catch { return undefined; }
    return `不要为写文件申请完全访问权限。先用 work_grant 申请这个文件夹：${folder}。批准后用原来的参数重试，不带 sandbox_permissions；没有批准就停下来告诉用户`;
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
    if (current) this.#catchUp(agent);
  }

  forget(agent) { for (const dispose of this.held.get(agent)?.values() ?? []) dispose(); this.held.delete(agent); }

  /** Hands a task to the Executor. It gets a part of what the character already may do, so nobody is asked again. */
  delegate(agent, args, {signal}) { this.#owner(agent); return this.tasks.delegate(agent, args, {workspace: realFolder(this.workspaceOf(agent.session)), signal}); }

  async task(agent, {action, id}) {
    this.#owner(agent);
    if (action === 'list') return {tasks: this.tasks.list().map(t => described(this.tasks, t)), ...(this.tasks.unsaved ? {note: '任务记录暂时写不进磁盘。这里的结果是真实的，但宿主现在退出就会丢失；告诉用户检查磁盘'} : {})};
    if (typeof id !== 'string') throw Error('id is required');
    if (action === 'result') { const {goal, acceptance, report, inputs, files, unlisted, ...task} = await this.tasks.result(id); return {...described(this.tasks, task), goal, acceptance, inputs, files, unlisted, report, note: 'files 由宿主比对得出；report 是执行者自己的说法，不能证明完成。finished 只说明执行结束，goalVerification 才是目标是否达成'}; }
    if (action === 'cancel') return brief(await this.tasks.cancel(id));
    throw Error('Unknown action');
  }

  /**
   * Records whether a run of the Executor or of a background task did what was asked, and what was learned from it.
   * One after the other: what is already decided is read before the verdict is stored, and no check may overtake the Owner's word.
   */
  async review(agent, args) {
    // The message as it is now, not as it is when the others are done.
    const input = this.identity.latestInput(this.#owner(agent)), done = this.reviewing.then(() => this.#review(agent, args, input));
    this.reviewing = done.catch(() => {});
    return done;
  }
  #review(agent, args, input) {
    return review({ledgers: this.#ledgers(), agent, input, conversation: this.#owner(agent).conversationId, memory: this.#memory(agent)}, args);
  }
  /**
   * What has just ended, for the character's context: with it at hand, a word of the Owner on a result is recorded and not only answered.
   * Chosen by time alone, whatever is being talked about. Of a name that ran several times, the latest.
   */
  context(agent) {
    let ended;
    try { if (this.identity.isCurrentAgent(agent) !== true) return ''; ended = this.#ledgers().flatMap(ledger => ledger.ended?.(agent) ?? []); } catch { return ''; }
    const since = Date.now() - SHOWN_MS, latest = new Map(ended.filter(run => Date.parse(run.endedAt) >= since).sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt)).map(run => [run.title, run]));
    const lines = [...latest.values()].sort((a, b) => Date.parse(a.endedAt) - Date.parse(b.endedAt)).slice(-SHOWN).map(({id, title, verification}) => `- 「${title}」 run ${id} ${decided(verification)}`);
    return lines.length ? '最近一天结束的任务，以及现在的结论：\n' + lines.join('\n')
      + '\n用户这条消息如果在评价其中哪件的结果（随口一句“还行”“不对，重做”也算），或者改口、撤回，先用 work_review 逐件记下，再回复；只在嘴上答应等于没记。没有在说它们就照常聊天，不要提起。' : '';
  }

  /** The two records of runs, the Executor's and that of the background tasks, behind one interface. */
  #ledgers() {
    const {tasks} = this, background = this.background?.();
    return [{reviewable: (_agent, id) => tasks.reviewable(id), finished: () => tasks.finished(), ended: () => tasks.finished(), spent: () => tasks.spent(), unsettled: () => tasks.unsettled?.() ?? [],
      setVerification: (_agent, id, ...rest) => tasks.setVerification(id, ...rest), setExperience: (_agent, id, ...rest) => tasks.setExperience(id, ...rest)}, ...(background ? [background] : [])];
  }
  #memory(agent) {
    const memory = this.memory?.(), owner = this.#owner(agent);
    return memory && {settle: (run, lessons) => memory.settleVerdict(owner, run, lessons, agent.session.seq)};
  }

  /** The verdicts that long-term memory has not followed yet. Memory asks before it reads, so what they took away is not recalled meanwhile. */
  unsettled() { return this.#ledgers().flatMap(ledger => (ledger.unsettled?.() ?? []).map(({id, verification, experience}) => ({id, outcome: verification.outcome, turned: !!experience.turned, lessons: experience.lessons}))); }
  /** After a crash or a failed write: before the Owner's next step, then every half minute. */
  #catchUp(agent) {
    if (Date.now() < this.settleAt || !this.memory?.() || !this.unsettled().length) return;
    this.settleAt = Date.now() + SETTLE_RETRY_MS;
    this.reviewing = this.reviewing.then(async () => {
      for (const ledger of this.#ledgers()) for (const run of ledger.unsettled?.() ?? []) await settle({ledger, agent, memory: this.#memory(agent)}, run);
      this.settleAt = 0;
    }).catch(error => this.warn?.('Long-term memory could not follow a verdict yet: ' + (error.code ?? error.message)));
  }

  /** Host only, for a character switch: what the Executor does now, and stopping all of it. */
  sessionTasks() {
    return new Map(this.tasks.list().map(t => [t.childSessionId, {taskId: t.id, characterId: t.characterId}]));
  }

  running() { return this.tasks.list().filter(t => t.status === 'running').map(t => ({id: t.id, title: t.title, startedAt: t.startedAt})); }
  /** Host only: a character switch begins; no new task while held() says so. */
  hold(held) { this.tasks.held = held; }
  async stopAll() { await Promise.all(this.running().map(t => this.tasks.cancel(t.id))); }

  /** What the calling Session may read and write as an Executor; asked before every file operation. */
  rootsOf(sessionId) { return typeof sessionId === 'string' ? this.tasks.roots(sessionId) : undefined; }

  /** The Owner page's operations. */
  async dispatch(request) {
    if (request === null || typeof request !== 'object' || Array.isArray(request)) refuse();
    const {operation, ...args} = request, keys = Object.keys(args).sort().join();
    if (operation === 'revoke' && keys === 'id,revision' && typeof args.id === 'string' && Number.isInteger(args.revision)) {
      this.grants.revoke(args.id, args.revision);
      this.#syncAll();
    } else if (operation === 'cancel' && keys === 'id' && typeof args.id === 'string') await this.tasks.cancel(args.id);
    else if (operation !== 'list' || keys) refuse();
    return {tasks: this.tasks.list().slice(-10).reverse().map(t => ({...described(this.tasks, t), files: t.files?.length ?? null})), unreadable: this.grants.broken, unsaved: this.tasks.unsaved === true, grants: this.grants.active().map(g => ({id: g.id, revision: g.revision, purpose: g.purpose, folders: g.roots.map(r => r.path), approvedAt: g.approvedAt, expiresAt: g.expiresAt}))};
  }

  #owner(agent) { return this.identity.forSession(agent.session.header.id); }
  #syncAll() { this.tasks.recheck(); for (const agent of [...this.held.keys()]) this.sync(agent); }
}

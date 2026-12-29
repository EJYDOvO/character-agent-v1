import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {apply} from '../packages/character-identity/index.mjs';
import {openOwnerChannel} from '../packages/character-identity/channel.mjs';
import {createOwner, loadOwner, parseOwner, QQ} from '../packages/character-identity/owner-accounts.mjs';
import {change, rollbackCheck} from '../scripts/owner-accounts.mjs';
import {createAgentIO} from '../qqtk/plugin-sources/dsh-agent-io/io.mjs';
import {createConversations} from '../qqtk/plugin-sources/dsh-agent-io/conversation.mjs';

const PRESET = 'qq-character', BINDING = {appId: 'app', ownerId: 'qq-owner', projectId: 'personal'};
const CHAT = {platform: 'mock-chat', adapter: 'mock-chat-bot', accountId: 'bot-1'};
const both = () => change(createOwner(BINDING), 'bind', CHAT, {conversation: 'chat-room', sender: 'chat-owner'});
const tick = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const message = (id, conversation, sender, text = '你好') => ({conversation: {type: 'direct', id: conversation}, sender: {id: sender}, message: {id, text}});
// Node runs after hooks in registration order. On Windows unlinking an open
// SQLite file fails and would skip later hooks, leaving the pump timer alive.
const shutdown = new WeakMap();
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'owner-accounts-')), hosts = [];
  shutdown.set(t, hosts);
  t.after(async () => {
    const results = await Promise.allSettled(hosts.map(close => close()));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    fs.rmSync(dir, {recursive: true, force: true, maxRetries: 5});
  });
  return dir;
}

function host(t, dir, {characterId = 'a', ownerFile = true} = {}) {
  const own = path.join(dir, characterId), file = path.join(dir, 'owner-accounts.json');
  fs.mkdirSync(own, {recursive: true});
  fs.writeFileSync(path.join(own, 'binding.json'), JSON.stringify({...BINDING, characterId}));
  if (ownerFile && !fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(both()));
  const agents = new Map(), events = new Map(), cleanup = [], io = createAgentIO(), sent = {qq: [], chat: []}, evidence = [];
  const services = {agents, agentPresets: {composedPreset: () => PRESET}};
  const ctx = {get: name => services[name], provide: (name, value) => { services[name] = value; }, on: (name, fn) => events.set(name, fn), effect: fn => cleanup.push(fn())};
  services.agentIO = {sendMessage: io.sendMessage, diagnostics: io.diagnostics,
    openConversation: createConversations(io, {createInput: m => ({role: 'user', ...m}), interactionPolicy: () => undefined})};
  function makeAgent(id) {
    const agent = {id, status: 'idle', received: [], session: {header: {id}, seq: 1}, followup(m) { this.received.push(m); }};
    agent.ctx = {get: name => (name === 'tools' ? {guard() {}} : services[name]), on() {}};
    agents.set(id, agent);
    return agent;
  }
  services.conversationManager = {openAdapter(_namespace, options) {
    const sessions = new Map(), m = {
      sessionKey: options.adapter.key, records: () => sessions.values(), currentSessionId: key => sessions.get(key)?.sessionId,
      ownershipState: key => ({sessionId: sessions.get(key)?.sessionId, generation: 1}), isCurrentSession: r => sessions.get(r?.sessionKey) === r,
      getSessionRecord: (scope, peer) => sessions.get(m.sessionKey(scope, peer)),
      async composePreset(id) { return {agentPreset: id, setup() {}}; },
      async getOrCreate(scope, peerId, senderId, replyTarget) {
        const key = m.sessionKey(scope, peerId), old = sessions.get(key);
        if (old) { old.replyTarget = replyTarget; return old; }
        const {agentPreset} = await m.composePreset(options.preset), sessionId = characterId + '|' + key;
        const record = {sessionKey: key, sessionId, scope, peerId, senderId, replyTarget, agentPreset, agent: makeAgent(sessionId)};
        sessions.set(key, record);
        return record;
      },
      async disposeAll() { sessions.clear(); }};
    return m;
  }};
  apply(ctx, {presetId: PRESET, bindingFile: path.join(own, 'binding.json'), stateFile: path.join(own, 'state.sqlite'), ...(ownerFile ? {ownerFile: file} : {})});
  const identity = services.characterIdentity;
  identity.onIngress((handle, e) => evidence.push([handle.sessionId, e.text]));

  // QQ through the same Agent I/O, with the lines the Gateway uses.
  const manager = services.conversationManager.openAdapter('qqbot:app', {preset: PRESET, adapter: {key: (scope, peer) => `qqbot:app:${scope}:${peer}`}});
  const conversation = services.agentIO.openConversation({...QQ, accountId: 'app', manager, scopes: {direct: 'c2c'}, admits: (scope, peer) => scope === 'c2c' && peer === 'qq-owner', onInput: (r, _m, _p, input) => manager.admitInput?.(r, input)});
  const inbound = conversation.openInbound(input => conversation.handoff(input, {replyTarget: {scope: 'c2c', targetId: input.conversation.id, msgId: input.message.id}, content: input.message.text}));
  conversation.registerAdapter({split: text => [text], async send(_route, text) { sent.qq.push(text); return {receipt: 'q'}; }});
  const config = {appId: 'app', preset: PRESET, access: {c2cMode: 'allowlist', c2cAllow: ['qq-owner'], groupMode: 'disabled'}};
  identity.attach({...QQ, accountId: 'app', manager, config, notifications: conversation.openNotifications()});
  const chat = ownerFile ? openOwnerChannel(ctx, {...CHAT, split: text => [text], async send(_target, text) { sent.chat.push(text); return {receipt: 'c'}; }}) : undefined;

  let closing;
  const close = () => closing ??= (async () => { for (const fn of cleanup.reverse()) await fn?.(); await io.close(); })();
  shutdown.get(t).push(close);
  const remind = async (agent, id) => {
    const text = `[SCHEDULE REMINDER]\nschedule_id_json: ${JSON.stringify(id)}\noccurrence_at: 2026-10-17T00:00:00Z\nreminder_prompt_json: ${JSON.stringify(id)}`;
    events.get('session/event')(agent.session, {type: 'user/message', data: {source: {kind: 'schedule'}, content: [{type: 'text', text}]}});
    await tick();
  };
  return {events, ctx, services, identity, memory: services.memoryIdentity, sent, evidence, file, state: path.join(own, 'state.sqlite'), chat, close, remind, makeAgent,
    qq: (...args) => inbound.receive(message(...args)), qqRecord: () => manager.getSessionRecord('c2c', 'qq-owner'), chatRecord: () => chat.manager.getSessionRecord('direct', 'chat-room')};
}
async function online(t, dir, options) {
  const h = host(t, dir, options);
  assert.equal((await h.qq('m1', 'qq-owner', 'qq-owner', '来自 QQ')).status, 'accepted');
  if (h.chat) assert.equal((await h.chat.receive(message('m1', 'chat-room', 'chat-owner', '来自第二平台'))).status, 'accepted');
  return h;
}

test('the internal ids stay when the QQ account is replaced; damaged files bind nothing', () => {
  const first = loadOwner(BINDING), NEXT = {...QQ, accountId: 'new-app'};
  let value = both();
  assert.throws(() => change(value, 'retire', {...QQ, accountId: 'app'}), /notify/);
  value = change(change(value, 'notify', CHAT), 'retire', {...QQ, accountId: 'app'});
  value = change(value, 'bind', NEXT, {conversation: 'new-owner', sender: 'new-owner'});
  const moved = parseOwner(value);
  assert.equal(moved.ownerId, first.ownerId);
  assert.equal(moved.conversationId, first.conversationId);
  for (const broken of [{...value, extra: 1}, {...value, accounts: []}, {...value, ownerId: 'owner-x'}]) assert.throws(() => parseOwner(broken), /Invalid Owner/);
  assert.throws(() => change(both(), 'bind', CHAT, {conversation: 'other', sender: 'other'}), /two Owners/);
});

test('both platforms online: one Owner scope, separate Sessions, another character apart', async t => {
  const dir = folder(t), h = await online(t, dir), a = h.identity.forSession(h.qqRecord().sessionId), b = h.identity.forSession(h.chatRecord().sessionId);
  assert.notEqual(a.sessionId, b.sessionId);
  const scope = handle => { const s = h.memory.authorize(handle, 'read'); return [s.principalId, s.namespaceId, s.projectId, s.conversationId]; };
  assert.deepEqual(scope(a), scope(b), 'the same Memory and tasks');
  assert.deepEqual(h.evidence, [[a.sessionId, '来自 QQ'], [b.sessionId, '来自第二平台']]);
  const other = await online(t, dir, {characterId: 'b'}), c = other.memory.authorize(other.identity.forSession(other.qqRecord().sessionId), 'read');
  assert.equal(c.principalId, a.principalId);
  assert.equal(c.namespaceId, 'b');
  assert.throws(() => other.memory.authorize(a, 'read'), /Unauthorized/);
});

test('strangers and unregistered channels get nothing', async t => {
  const h = host(t, folder(t));
  for (const [conversation, sender] of [['stranger', 'stranger'], ['chat-room', 'stranger'], ['qq-owner', 'qq-owner']]) {
    assert.equal((await h.chat.receive(message(sender + conversation, conversation, sender))).status, 'rejected');
  }
  assert.equal(h.chatRecord(), undefined);
  assert.deepEqual(h.evidence, []);
  const spec = {...CHAT, accountId: 'bot-2', split: x => [x], send: async () => ({})};
  assert.throws(() => openOwnerChannel(h.ctx, spec), /not registered/);
  assert.throws(() => h.identity.attach({...CHAT, manager: h.chat.manager}), /Duplicate/);
  const [command] = h.identity.commands(CHAT), call = id => ({sender: {id}, conversation: {type: 'direct', id: 'chat-room'}});
  assert.deepEqual([command.authorize(call('chat-owner')), command.authorize(call('qq-owner'))], [true, false]);
});

test('a reminder returns to its platform, a task goes to the notification account, each once across a restart', async t => {
  const dir = folder(t);
  let h = await online(t, dir);
  const task = {eventId: 'long-task:1', kind: 'task_completed', text: '任务完成'};
  await h.remind(h.chatRecord().agent, 'chat-reminder');
  await h.remind(h.qqRecord().agent, 'qq-reminder');
  for (let i = 0; i < 2; i++) assert.equal((await h.identity.notifyConversation(h.identity.conversationScope(), task)).status, 'sent');
  assert.equal(h.sent.chat.length, 1);
  assert.match(h.sent.chat[0], /chat-reminder/);
  assert.equal(h.sent.qq.length, 2);
  await h.close();
  h = await online(t, dir);
  await h.remind(h.chatRecord().agent, 'chat-reminder');
  await h.identity.notifyConversation(h.identity.conversationScope(), task);
  assert.deepEqual(h.sent, {qq: [], chat: []});
});

test('retiring an account ends its rights in the running Host; the other platform is untouched', async t => {
  const h = await online(t, folder(t)), qq = h.identity.forSession(h.qqRecord().sessionId), chat = h.identity.forSession(h.chatRecord().sessionId), agent = h.chatRecord().agent;
  fs.writeFileSync(h.file, JSON.stringify(change(both(), 'retire', CHAT)));
  assert.throws(() => h.memory.authorize(chat, 'read'));
  assert.equal(h.identity.isCurrentAgent(agent), false);
  assert.equal((await h.chat.receive(message('m2', 'chat-room', 'chat-owner'))).status, 'rejected');
  assert.equal((await h.chat.send(h.chatRecord(), {text: '不该发出'}, {id: 'late'})).status, 'not-sent');
  await h.remind(agent, 'orphan');
  assert.deepEqual([h.sent.chat.length, h.sent.qq.length], [0, 1], 'its reminder reaches the notification account');
  assert(h.memory.authorize(qq, 'read'));
  await h.chat.close();
  assert(h.memory.authorize(qq, 'read'), 'closing one channel keeps the other');
  fs.writeFileSync(h.file, '{');
  assert.throws(() => h.memory.authorize(qq, 'read'), 'an unreadable file binds nothing');
});

test('existing data opens with an Owner file and again without it', async t => {
  const dir = folder(t);
  let h = await online(t, dir, {ownerFile: false});
  const before = h.identity.conversationScope(), session = h.qqRecord().sessionId;
  await h.close();
  h = await online(t, dir);
  assert.deepEqual(h.identity.conversationScope(), before);
  assert.equal(h.qqRecord().sessionId, session);
  const chatSession = h.chatRecord().sessionId;
  await h.close();
  assert.deepEqual(rollbackCheck(parseOwner(both()), BINDING, h.state), {sameIdentity: true, otherReminderSessions: 1, otherPendingDeliveries: 0});
  h = await online(t, dir, {ownerFile: false});
  assert.deepEqual(h.identity.conversationScope(), before);
  assert.equal(h.identity.canDeliverReminder(h.makeAgent(chatSession)), false, 'the older form does not guess');
});

test('retire and rebind between two checks cannot revive a stale session handle', async t => {
  const h = await online(t, folder(t)), old = h.identity.forSession(h.chatRecord().sessionId);
  const retired = change(both(), 'retire', CHAT);
  fs.writeFileSync(h.file, JSON.stringify(retired));
  fs.writeFileSync(h.file, JSON.stringify(change(retired, 'bind', CHAT, {conversation: 'chat-room', sender: 'chat-owner'})));
  assert.throws(() => h.memory.authorize(old, 'write'));
  assert.equal(h.identity.isCurrentAgent(h.chatRecord().agent), false);
});

test('late disposal of a different agent with the same id preserves current input and ownership', async t => {
  const h = await online(t, folder(t)), current = h.identity.forSession(h.chatRecord().sessionId);
  h.events.get('agent/disposed')({agent: {id: current.sessionId}});
  assert.equal(h.identity.latestInput(current).text, '来自第二平台');
});

test('an explicit QQ notification never follows the default task destination', async t => {
  const h = await online(t, folder(t));
  fs.writeFileSync(h.file, JSON.stringify(change(both(), 'notify', CHAT)));
  await h.identity.notifySystem({eventId: 'qqtk:job:1', kind: 'maintenance_result', text: 'QQ only', target: {scope: 'c2c', targetId: 'qq-owner'}});
  assert.deepEqual(h.sent, {chat: [], qq: ['QQ only']});
});

test('commands require a direct conversation even with matching sender and peer', async t => {
  const h = await online(t, folder(t));
  assert.equal(h.identity.commands(CHAT)[0].authorize({sender: {id: 'chat-owner'}, conversation: {type: 'group', id: 'chat-room'}}), false);
});

test('a legacy SQLite memory and task scope survive enrollment, role isolation and QQ rollback', async t => {
  const {MemoryStore} = await import('../packages/character-memory-core/store.mjs');
  const dir = folder(t), file = path.join(dir, 'old.sqlite');
  const scope = h => h.identity.conversationScope();
  const store = h => new MemoryStore(file, (handle, action) => h.memory.authorize(handle, action));
  const old = await online(t, dir, {ownerFile: false}), task = JSON.parse(JSON.stringify(scope(old)));
  const qq = old.identity.forSession(old.qqRecord().sessionId);
  const db = store(old);
  try {
    db.remember(qq, {kind: 'semantic', statement: '用户喜欢松子和榛子'}, {sessionId: qq.sessionId, eventSeq: 1, origin: 'direct_user'});
  } finally { db.close(); }
  await old.close();
  for (const [ownerFile, characterId, visible] of [[true, 'a', true], [true, 'b', false], [false, 'a', true]]) {
    const h = await online(t, dir, {ownerFile, characterId});
    const handle = h.identity.forSession((ownerFile ? h.chatRecord() : h.qqRecord()).sessionId);
    const memory = store(h);
    try {
      assert.equal(memory.recall(handle, '松子').length, Number(visible));
      if (visible) assert.deepEqual(h.identity.validateConversation(task), task);
      else assert.throws(() => h.identity.validateConversation(task));
      assert.throws(() => memory.recall(qq, '松子'));
    } finally { memory.close(); await h.close(); }
  }
});

test('new default destination cannot silently fall back to the old account before restart', async t => {
  const h = await online(t, folder(t));
  const third = {...CHAT, accountId: 'bot-3'};
  const file = change(both(), 'bind', third, {conversation: 'new', sender: 'alice'});
  fs.writeFileSync(h.file, JSON.stringify(change(file, 'notify', third)));
  await assert.rejects(h.identity.notifyConversation(h.identity.conversationScope(),
    {eventId: 'long-task:3', kind: 'task_completed', text: 'private'}));
  assert.deepEqual(h.sent, {chat: [], qq: []});
});

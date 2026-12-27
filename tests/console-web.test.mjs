import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createServer} from 'node:http';
import {ownerHttp} from '../packages/character-identity/owner-http.mjs';
import {consoleHttp} from '../packages/character-console/http.mjs';
import {start} from '../packages/character-console/web/app.js';
import {fakeDocument} from './fake-dom.mjs';

const EVIL = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
const web = name => fs.readFileSync(new URL('../packages/character-console/web/' + name, import.meta.url), 'utf8');

async function serve(t, service) {
  let origin; const state = {role: 'owner', closed: false};
  const server = createServer(consoleHttp({ownerHttp, service, origin: () => origin, isClosed: () => state.closed,
    connection: {admit: req => req.headers.cookie === 'fixture' ? {peer: {principal: {kind: state.role}}} : {rejection: 401}}}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); t.after(() => { server.closeAllConnections(); server.close(); });
  origin = `http://127.0.0.1:${server.address().port}`;
  return {state, get: (path, headers = {cookie: 'fixture'}) => fetch(origin + path, {headers}),
    post: (body, headers = {}) => fetch(origin + '/character/api', {method: 'POST', headers: {cookie: 'fixture', origin, 'content-type': 'application/json', ...headers}, body: JSON.stringify(body)})};
}

test('the page is served to the signed-in Owner only, with no inline code', async t => {
  const f = await serve(t, {});
  for (const [path, type] of [['/character', 'text/html'], ['/character/', 'text/html'], ['/character/app.js', 'text/javascript'], ['/character/main.js', 'text/javascript'], ['/character/style.css', 'text/css']]) {
    const r = await f.get(path); assert.equal(r.status, 200, path); assert(r.headers.get('content-type').startsWith(type));
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'; script-src 'self'/); await r.text();
    assert.equal((await f.get(path, {})).status, 401);
    f.state.role = 'guest'; assert.equal((await f.get(path)).status, 403); f.state.role = 'owner';
  }
  for (const path of ['/character/index.mjs', '/character/../index.mjs', '/character/%2e%2e/index.mjs', '/character/web/app.js']) assert.equal((await f.get(path)).status, 404, path);
  assert(!/<script(?![^>]*\ssrc=)|\sstyle=|\son[a-z]+=|https?:/i.test(web('index.html')));
  assert(!/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|localStorage|sessionStorage/.test(web('app.js') + web('main.js')));
});

test('the page API only reads status and usage, and hides internal errors', async t => {
  const seen = []; const f = await serve(t, {status: async () => ({observedAt: 'x'}), async usage(range) { seen.push(range); if (range.from === '2026-01-01') throw Error('/private/home/x.sqlite'); return {rows: []}; }});
  assert.deepEqual(await (await f.post({operation: 'status'})).json(), {observedAt: 'x'});
  assert.deepEqual(await (await f.post({operation: 'usage', from: '2026-12-20', to: '2026-12-26'})).json(), {rows: []});
  assert.deepEqual(seen, [{from: '2026-12-20', to: '2026-12-26'}]);
  for (const body of [{}, null, [], {operation: 'switch'}, {operation: 'constructor'}, {operation: 'status', id: 1}, {operation: 'usage', from: 'yesterday'}, {operation: 'usage', path: '/x'}, {operation: 'usage', day: '2026-12-26'}]) assert.equal((await f.post(body)).status, 400, JSON.stringify(body));
  const failed = await f.post({operation: 'usage', from: '2026-01-01'}); assert.equal(failed.status, 400); assert(!(await failed.text()).includes('private'));
  assert.equal((await f.post({operation: 'status'}, {origin: 'https://foreign.invalid'})).status, 403);
  assert.equal((await f.post({operation: 'status', pad: 'x'.repeat(5000)})).status, 413);
});

const STATUS = {observedAt: '2026-12-26T04:00:00Z', host: {state: 'ok', pid: 7, startedAt: '2026-12-26T01:00:00Z'}, qq: {state: 'ok', attached: true, connection: 'ready', changedAt: null}, character: {state: 'ok', id: 'ayla'},
  tasks: {state: 'ok', total: 1, running: 1, items: [{id: 't1', title: EVIL, revision: 1, state: 'running', schedule: 'active', nextAt: '2026-12-27T00:00:00Z', lastRun: {id: 'r', status: 'completed', occurrenceAt: '2026-12-26T00:00:00Z', startedAt: null, endedAt: null}, attention: 1}]},
  deliveries: {state: 'ok', items: [{id: 'e', kind: 'task_activity', status: 'unknown', at: '2026-12-26T00:00:00Z'}], missed: []},
  usage: {state: 'ok', date: '2026-12-26', today: {calls: 3, unreported: 1, input: 1200, output: 30, cacheRead: 5, cacheWrite: 0}, sessions: 4, pending: 0, unreadable: 0}};
const row = (over = {}) => ({date: '2026-12-26', characterId: 'ayla', sessionId: 's', taskId: null, kind: 'chat', background: false, delegated: false, provider: 'p', model: 'm', calls: 3, unreported: 1, input: 1200, output: 30, cacheRead: 5, cacheWrite: 0, ...over});
const IDLE = {tasks: [], reminders: [], pendingOutbox: 0, revision: 'r0', waiting: null};
const APIS = {
  '/character/api': {status: () => STATUS, usage: () => ({timeZone: 'UTC', totals: STATUS.usage.today, rows: [row(), row({characterId: null, kind: 'other', input: 7}), row({kind: 'background', purpose: 'memory-extraction', input: 41}), row({kind: 'background', purpose: 'memory-consolidation', input: 2}), row({kind: 'background', purpose: 'constructor', input: 9})]})},
  '/memory-inspector/api': {contexts: () => ({writable: false, state: 'ready', contexts: [{id: 'c1', agent: 'character', mode: 'character', scope: ['a', 'b', 'c']}]}),
    browse: ({filter}) => ({items: [{id: 'm1', kind: 'semantic', status: 'active', statement: EVIL + filter.layer, updated_at: '2026-12-26T00:00:00Z'}], total: 45, offset: filter.offset}),
    detail: () => ({valid: true, memory: {id: 'm1', kind: 'semantic', status: 'active', statement: EVIL, confidence: 0.9, updated_at: '2026-12-26T00:00:00Z'}, evidence: [{id: 'x', body: EVIL, at: '2026-12-26T00:00:00Z', status: 'active'}], revisions: []})},
  '/character-manager/api': {list: () => ({characters: [{id: 'ayla', name: EVIL, current: true, archived: false, warningCount: 0, publicPending: true, publicApproved: false}, {id: 'bryn', name: 'Bryn', current: false, archived: false, warningCount: 0}, {id: 'old', name: 'old', archived: true}],
    switch: {pending: null, inProgress: false, result: null}, profileWarnings: []}), switch: () => ({status: 'requested'}), switchPreflight: () => IDLE, switchCancel: () => ({ok: true})},
};
async function page(over = {}) {
  const document = fakeDocument(['nav', 'main', 'notice', 'updated', 'refresh']), calls = [], timers = [];
  const fetch = async (path, {method, body, headers}) => {
    assert.equal(method, 'POST'); assert.equal(headers['content-type'], 'application/json');
    const {operation, ...args} = JSON.parse(body); calls.push({path, operation, ...args});
    const apis = {...APIS, ...over}, api = apis[path];
    if (over.offline) throw TypeError('fetch failed');
    if (!api) return {ok: false, status: 404, headers: new Headers({'content-type': 'text/plain'}), json: async () => { throw Error(); }};
    if (typeof api === 'number') return {ok: false, status: api, headers: new Headers({'content-type': 'application/json'}), json: async () => ({error: EVIL})};
    return {ok: true, status: 200, headers: new Headers({'content-type': 'application/json'}), json: async () => api[operation](args)};
  };
  const app = start({document, fetch, setInterval: (fn, ms) => { timers.push({fn, ms}); return timers.length; }, clearInterval: () => { timers.length = 0; }});
  await app.ready;
  const main = document.getElementById('main'), nav = async name => { await document.button(name).fire('click'); await app.idle(); };
  return {app, document, main, nav, calls, timers, text: () => main.textContent, notice: () => document.getElementById('notice').textContent,
    click: async name => { const b = document.button(name); assert(b, 'button ' + name); await b.fire('click'); await app.idle(); }};
}

test('overview shows every part, and a missing part does not hide the others', async () => {
  const p = await page();
  for (const text of ['已连接', 'ayla', '1,200', '1 次没有报告用量', '结果未知', '未归属', 'ayla · 后台 · 记忆整理643', 'ayla · 后台 · 其他39']) assert(p.text().includes(text), text);
  assert.deepEqual(p.calls.find(c => c.operation === 'usage'), {path: '/character/api', operation: 'usage', from: '2026-12-20', to: '2026-12-26'});
  const off = {state: 'unavailable', reason: 'not_loaded'};
  const q = await page({'/character/api': {...APIS['/character/api'], status: () => ({...STATUS, tasks: off, usage: {state: 'unavailable', reason: 'failed'}, qq: {state: 'unavailable', reason: 'timeout'}})}});
  for (const text of ['未启用', '读取失败', '读取超时', 'ayla']) assert(q.text().includes(text), text);
});

test('tasks, memory and characters show text only, never markup', async () => {
  const p = await page();
  await p.nav('任务'); assert(p.text().includes(EVIL)); assert(p.text().includes('运行中')); assert(p.text().includes('通知异常 1'));
  await p.nav('记忆'); assert(p.text().includes(EVIL + 'l2')); assert(p.text().includes('45'));
  await p.click('下一页'); assert.equal(p.calls.at(-1).filter.offset, 20);
  await p.click('L1 经历'); assert.deepEqual([p.calls.at(-1).filter.layer, p.calls.at(-1).filter.offset], ['l1', 0]);
  await p.click('L2 长期'); await p.click('查看来源'); assert.deepEqual([p.calls.at(-1).operation, p.calls.at(-1).id], ['detail', 'm1']);
  assert(p.text().includes('来源'));
  await p.nav('角色'); assert(p.text().includes(EVIL)); assert(!p.text().includes('old'), 'archived characters are left out');
  const tags = p.document.tags(); assert(!tags.has('img') && !tags.has('script'));
});

test('shared facts: listed for everyone, changed only where the memory page may write, after a confirmation', async () => {
  const fact = {id: 'shared:1', text: EVIL + 'fact', category: 'basic', sourceCharacterId: 'boris', sourceMemoryId: 'x', sharedAt: '2026-12-26T00:00:00Z'}, base = APIS['/memory-inspector/api'];
  const item = (id, over = {}) => ({id, kind: 'semantic', status: 'active', statement: 'text ' + id, valid: true, purpose: 'general', revision: 3, updated_at: '2026-12-26T00:00:00Z', ...over});
  const api = writable => ({...base, contexts: () => ({...base.contexts(), writable, sharing: true}), shared: () => ({items: [fact]}), share: () => ({}), unshare: () => ({}), browse: () => ({items: [item('m1'), item('x'), item('r', {purpose: 'relationship'}), item('old', {valid: false}), item('long', {statement: 'x'.repeat(301)})], total: 5, offset: 0})});
  let p = await page({'/memory-inspector/api': api(false)}); await p.nav('记忆'); assert(p.text().includes('已共享')); assert(!p.document.button('共享给所有角色'));
  await p.click('共享'); for (const text of [EVIL + 'fact', '基本情况', '来自 boris']) assert(p.text().includes(text), text); assert(!p.document.button('撤回')); assert(!p.document.tags().has('img'));
  p = await page({'/memory-inspector/api': api(true)}); await p.nav('记忆'); assert.equal(p.text().split('共享给所有角色').length, 2, 'only the one valid, short, general memory');
  await p.click('共享给所有角色'); assert(!p.calls.some(c => c.operation === 'share')); const pick = p.document.button('长期偏好'); await Promise.all([pick.fire('click'), pick.fire('click')]); await p.app.idle();
  assert.deepEqual(p.calls.filter(c => c.operation === 'share'), [{path: '/memory-inspector/api', operation: 'share', context: 'c1', id: 'm1', revision: 3, category: 'preference'}]);
  await p.click('共享给所有角色'); p.document.body.all(n => n.attributes['aria-label'] === '有效期')[0].value = '7'; await p.click('基本情况'); const week = Date.parse(p.calls.filter(c => c.operation === 'share').at(-1).until) - Date.now(); assert(week > 6.9 * 86400000 && week <= 7 * 86400000);
  await p.click('共享'); await p.click('撤回'); await p.click('取消'); assert(!p.calls.some(c => c.operation === 'unshare')); await p.click('撤回'); await p.click('确定撤回');
  assert.deepEqual(p.calls.filter(c => c.operation === 'unshare'), [{path: '/memory-inspector/api', operation: 'unshare', context: 'c1', id: 'shared:1'}]);
  p = await page(); await p.nav('记忆'); assert(!p.document.button('共享')); assert(!p.calls.some(c => c.operation === 'shared'));
});

test('switching needs a confirmation that names the character, and is sent once', async () => {
  const p = await page(); await p.nav('角色');
  await p.click('切换到 Bryn'); assert(!p.calls.some(c => c.operation === 'switch'));
  assert(p.text().includes('提醒和后台任务')); await p.click('取消'); assert(!p.document.button('确定切换'));
  await p.click('切换到 Bryn'); const confirm = p.document.button('确定切换'); await Promise.all([confirm.fire('click'), confirm.fire('click')]); await p.app.idle();
  assert.deepEqual(p.calls.filter(c => c.operation === 'switch'), [{path: '/character-manager/api', operation: 'switch', id: 'bryn', revision: 'r0'}]);
  assert.match(p.text(), /正在切换/); assert.equal(p.timers.length, 0, 'the page stops asking a Host that restarts');
});

test('running work is shown before a switch: wait for it or stop it; a waiting switch can be given up', async () => {
  const manager = (over, list = {}) => ({'/character-manager/api': {...APIS['/character-manager/api'], ...over, list: () => { const value = APIS['/character-manager/api'].list(); return {...value, switch: {...value.switch, ...list}}; }}});
  const seen = {tasks: [{kind: 'background', id: 'r', title: EVIL, startedAt: null}, {kind: 'executor', id: 't', title: '整理', startedAt: null}], reminders: [{id: 'a', title: null, nextAt: '2026-12-29T00:00:00Z'}, {id: 'b', title: null, nextAt: '2026-12-28T00:00:00Z'}], pendingOutbox: 2, revision: 'r7', waiting: null};
  for (const [label, policy] of [['等它们完成再切换', 'wait'], ['停止它们并切换', 'cancel']]) {
    const p = await page(manager({switchPreflight: () => seen, switch: () => ({status: policy === 'wait' ? 'waiting' : 'requested'})})); await p.nav('角色'); await p.click('切换到 Bryn');
    for (const text of ['还有 2 项任务在运行', EVIL + '（后台任务）', '整理（执行者）', '2 条提醒', '还有 2 条消息没有发出']) assert(p.text().includes(text), text);
    assert(!p.document.button('确定切换'), 'no way around the choice'); await p.click(label);
    assert.deepEqual(p.calls.filter(c => c.operation === 'switch').map(c => [c.revision, c.policy]), [['r7', policy]]); assert.equal(p.text().includes('正在切换到'), policy === 'cancel');
  }
  const p = await page(manager({}, {waiting: {target: 'bryn', requestedAt: 0, expiresAt: Date.parse('2026-12-28T00:00:00Z'), problem: 'watchdog 没有在运行'}})); await p.nav('角色');
  assert(p.text().includes('任务完成后会切换到「bryn」') && p.text().includes('watchdog 没有在运行')); await p.click('不切换了'); assert.equal(p.calls.filter(c => c.operation === 'switchCancel').length, 1);
});

test('reminders that came up late are listed with their time and what became of them', async () => {
  const late = [['sent', '已补发'], ['pending', '等待补发'], ['unknown', '结果未知']], p = await page({'/character/api': {...APIS['/character/api'], status: () => ({...STATUS, deliveries: {state: 'ok', items: [], missed: late.map(([status], i) => ({id: 'm' + i, status, at: 'x', dueAt: '2026-12-25T00:00:00Z'}))}})}});
  assert(p.text().includes('错过的提醒')); for (const [, text] of late) assert(p.text().includes(text), text);
  assert(!(await page()).text().includes('错过的提醒'));
});

test('missing plugins, a lost login and a stopped Host are explained', async () => {
  let p = await page({'/memory-inspector/api': undefined, '/character-manager/api': undefined});
  await p.nav('记忆'); assert.match(p.text(), /没有启用/); await p.nav('角色'); assert.match(p.text(), /ayla/); assert.match(p.text(), /没有启用/);
  p = await page({'/memory-inspector/api': 404}); await p.nav('记忆'); assert.match(p.text(), /没有启用/); assert.equal(p.notice(), '');
  p = await page({'/character/api': 401}); assert.match(p.notice(), /登录/);
  p = await page({'/memory-inspector/api': 400}); await p.nav('记忆'); assert(!p.document.tags().has('img')); assert(p.notice().includes(EVIL));
  p = await page({offline: true}); assert.match(p.notice(), /status/);
  p = await page({'/memory-inspector/api': {contexts: () => ({writable: false, state: 'no_active_context', contexts: []})}}); await p.nav('记忆'); assert.match(p.text(), /先.*说一句话/);
});

test('a slow answer for a view the Owner has left is dropped', async () => {
  let release; const slow = new Promise(resolve => { release = resolve; });
  const p = await page({'/memory-inspector/api': {...APIS['/memory-inspector/api'], browse: () => slow}});
  const leaving = p.document.button('记忆').fire('click'); await new Promise(r => setTimeout(r, 5));
  await p.document.button('任务').fire('click');
  release({items: [], total: 0, offset: 0}); await leaving; await p.app.idle();
  assert(p.text().includes('下次'), 'still the task view');
});

test('only a visible overview or task view refreshes by itself', async () => {
  const p = await page(); assert.deepEqual(p.timers.map(t => t.ms), [30000]);
  const asked = () => p.calls.filter(c => c.operation === 'status').length;
  let n = asked(); await p.timers[0].fn(); await p.app.idle(); assert.equal(asked(), n + 1);
  p.document.hidden = true; n = asked(); await p.timers[0].fn(); await p.app.idle(); assert.equal(asked(), n); p.document.hidden = false;
  await p.nav('记忆'); n = p.calls.length; await p.timers[0].fn(); await p.app.idle(); assert.equal(p.calls.length, n);
});

test('the task view lists the folders the character may write and withdraws one after a second click', async () => {
  let grants = [{id: 'g1', revision: 3, purpose: EVIL, folders: ['/Users/x/Documents/会议'], approvedAt: '2026-12-26T00:00:00Z', expiresAt: '2026-12-27T00:00:00Z'}], unreadable = false;
  let tasks = [{id: 't1', title: '整理' + EVIL, status: 'running', output: '/Users/x/out', startedAt: '2026-12-27T00:00:00Z', endedAt: null, files: null}, {id: 't2', title: '导出', status: 'finished', output: '/Users/x/out2', startedAt: '2026-12-27T00:00:00Z', endedAt: '2026-12-27T00:05:00Z', files: 3, verification: {outcome: 'failed'}}];
  const api = {list: () => ({unreadable, grants, tasks}), revoke: () => { grants = []; return {unreadable, grants, tasks}; }, cancel: () => { tasks = []; return {unreadable, grants, tasks}; }};
  const p = await page({'/character-work/api': api}); await p.nav('任务');
  for (const text of [EVIL, '/Users/x/Documents/会议', '到期', '读取文件不受这里限制']) assert(p.text().includes(text), text);
  await p.click('收回'); assert(!p.calls.some(c => c.operation === 'revoke'));
  const before = p.calls.length; await p.timers[0].fn(); await p.app.idle(); assert.equal(p.calls.length, before, 'the open question is not refreshed away');
  await p.click('取消'); await p.timers[0].fn(); await p.app.idle(); assert(p.calls.length > before);
  await p.click('收回'); await p.click('确定收回');
  assert.deepEqual(p.calls.filter(c => c.operation === 'revoke'), [{path: '/character-work/api', operation: 'revoke', id: 'g1', revision: 3}]); assert(p.text().includes('会先请你批准'));
  for (const text of ['交给执行者的事', '整理' + EVIL, '进行中', '改动 3 个文件 · 核对未通过']) assert(p.text().includes(text), text);
  assert.equal(p.text().split('停止').length - 1, 1, 'only the running one can be stopped');
  await p.click('停止'); assert(!p.calls.some(c => c.operation === 'cancel')); await p.click('确定停止'); assert.deepEqual(p.calls.filter(c => c.operation === 'cancel'), [{path: '/character-work/api', operation: 'cancel', id: 't1'}]); assert(!p.text().includes('交给执行者的事'));
  tasks = [{id: 't3', title: '导出', status: 'running', phase: 'settling', output: '/x', startedAt: '2026-12-27T00:00:00Z', endedAt: null, files: null}]; await p.nav('任务'); assert(p.text().includes('正在整理结果') && !p.text().includes('写不进磁盘'));
  const unsaved = await page({'/character-work/api': {list: () => ({unreadable, unsaved: true, grants, tasks})}}); await unsaved.nav('任务'); assert(unsaved.text().includes('写不进磁盘'));
  unreadable = true; await p.nav('任务'); assert(p.text().includes('读不出来'));
  const without = await page(); await without.nav('任务'); assert(!without.text().includes('可写文件夹')); assert.equal(without.notice(), '');
});

test('the task view shows what the character wants to ask about and what it sent, and cancels after a second click', async () => {
  const settings = {mode: 'natural', topics: 'think', quietFrom: '23:00', quietTo: '08:00', dailyLimit: 2, minIntervalHours: 4}, activities = [{at: '2026-12-20T07:00:00Z', result: 'none', topic: null}, {at: '2026-12-21T07:00:00Z', result: 'topic', topic: EVIL}];
  const intent = (id, over) => ({id, revision: 2, own: false, query: null, found: [], topic: '话题' + id, note: '', text: null, sentAt: null, status: 'pending', dueAt: '2026-12-27T07:00:00Z', expiresAt: '2026-12-28T07:00:00Z', attempts: 0, lastReason: null, checkedAt: null, ...over});
  let intents = [intent('late', {dueAt: '2026-12-29T07:00:00Z', topic: EVIL, own: true, query: '植物园' + EVIL, found: [{title: '标题' + EVIL, url: 'https://example.org/a'}]}), intent('soon', {attempts: 1, lastReason: 'quiet_hours', checkedAt: '2026-12-27T07:00:00Z'}), ...Array.from({length: 12}, (_, i) => intent('old' + i, {status: 'sent', lastReason: i ? 'ok' : 'unknown', text: '问候' + i + EVIL, sentAt: '2026-12-20T07:00:00Z', checkedAt: '2026-12-20T07:00:00Z'}))], unreadable = false;
  const api = {list: () => ({unreadable, settings, intents, activities}), cancel: () => { intents = []; return {unreadable, settings, intents, activities: []}; }};
  const p = await page({'/character-attention/api': api}); await p.nav('任务');
  const text = p.text(); for (const want of [EVIL, '自然：每天最多 2 次', '在休息时段', '已经问过你', '话题old11', '问候11' + EVIL, '它自己想到的', '搜索过：植物园' + EVIL, '标题' + EVIL + ' https://example.org/a', '没有合适的', '想到一个话题，' + EVIL]) assert(text.includes(want), want);
  assert(text.indexOf('话题soon') < text.lastIndexOf(EVIL), 'the nearest first'); assert(!text.includes('话题old1 ') && !text.includes('话题old0'), 'only the last ten that ended');
  await p.click('不用关心'); assert(!p.calls.some(c => c.operation === 'cancel')); await p.click('确定不用');
  assert.deepEqual(p.calls.filter(c => c.operation === 'cancel'), [{path: '/character-attention/api', operation: 'cancel', id: 'soon', revision: 2}]); assert(p.text().includes('还没有。聊到以后的安排时'));
  unreadable = true; await p.nav('任务'); assert(p.text().includes('读不出来')); const without = await page(); await without.nav('任务'); assert(!without.text().includes('想关心的事'));
});

test('how often the character may write is saved from the task view, with its own numbers only when chosen', async () => {
  const settings = {mode: 'natural', topics: 'think', quietFrom: '23:00', quietTo: '08:00', dailyLimit: 2, minIntervalHours: 4};
  const paused = await page({'/character-attention/api': {list: () => ({unreadable: false, settings: {...settings, mode: 'silent', until: '2026-12-29T00:00:00Z', then: 'low'}, intents: [], activities: []})}}); await paused.nav('任务'); assert.match(paused.text(), /为止，之后恢复成“低频/);
  const p = await page({'/character-attention/api': {list: () => ({unreadable: false, settings, intents: [], activities: []}), settings: request => { if (request.quietFrom === '01:00') throw Error('Invalid request'); return {}; }}}); await p.nav('任务');
  const control = label => p.document.body.all(n => n.attributes['aria-label'] === label)[0], form = () => p.document.body.all(n => n.tagName === 'form')[0], saved = () => p.calls.filter(c => c.operation === 'settings').at(-1);
  assert.deepEqual(['休息开始', '休息结束', '每天最多几次', '至少间隔几小时'].map(l => control(l).value), ['23:00', '08:00', '2', '4']);
  assert(p.text().includes('可能另外计费')); control('自己找话题').value = 'think'; control('主动联系').value = 'low'; await form().fire('submit'); assert.deepEqual(saved(), {path: '/character-attention/api', operation: 'settings', mode: 'low', topics: 'think', quietFrom: '23:00', quietTo: '08:00'}); assert.match(p.notice(), /已保存/);
  control('自己找话题').value = 'search'; control('主动联系').value = 'custom'; await control('主动联系').fire('change'); control('每天最多几次').value = '3'; await form().fire('submit');
  assert.deepEqual(saved(), {path: '/character-attention/api', operation: 'settings', mode: 'custom', topics: 'search', quietFrom: '23:00', quietTo: '08:00', dailyLimit: 3, minIntervalHours: 4});
});

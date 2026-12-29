// The Owner's management page. It keeps no data: every view is read again from
// the Host. All content goes in as text nodes; markup is never built from it.
const CONSOLE = '/character/api', MEMORY = '/memory-inspector/api', MANAGER = '/character-manager/api', WORK = '/character-work/api', ATTENTION = '/character-attention/api';
const REFRESH_MS = 30000, PAGE = 20, USAGE_DAYS = 7;

const UNAVAILABLE = {not_loaded: '未启用', failed: '读取失败', timeout: '读取超时'};
const CONNECTION = {ready: '已连接', connecting: '正在连接', disconnected: '已断开，等待重连', detached: '未接入', unknown: '状态未知'};
const DELIVERY = {unknown: '结果未知', partial: '只发出一部分', 'not-sent': '没有发出', pending: '长时间没有发出'};
const EVENTS = {scheduled_reminder: '提醒', task_activity: '任务进度', task_completed: '任务结果', proactive_message: '主动联系'};
const TASK = {running: '运行中', active: '等待下次', paused: '已暂停', ended: '已结束', cancelled: '已取消', failed: '创建失败', creating: '正在创建', schedule_mismatch: '计划不一致'};
const RUN = {running: '运行中', completed: '已完成', failed: '失败', interrupted: '已中断', needs_review: '需要检查', cancelled: '已取消', unrecorded: '没有记录'};
const INTENT = {pending: '等待', sending: '正在发', sent: '已经问过你', not_sent: 'QQ 没有接受', fired: '当时会联系你', dropped: '已放弃', cancelled: '已取消', expired: '已过期'};
const PHASE = {starting: '正在启动', running: '进行中', settling: '正在整理结果'};
const HANDED = {running: '进行中', finished: '已结束', failed: '失败', cancelled: '已停止', interrupted: '已中断'};
const RUNS = {background: '后台任务', executor: '执行者'};
const CHECKED = {passed: '核对通过', failed: '核对未通过', unverified: '结论已撤回'}, ACCEPTED = {passed: '你已验收通过', failed: '你判定未通过', unverified: '你撤回了结论'};
const MODE = {silent: '静默：不主动联系', low: '低频：每天最多 1 次', natural: '自然：每天最多 2 次', active: '活跃：每天最多 4 次', custom: '自定义'};
const TOPICS = {off: '不找，只问记下的事', think: '偶尔想一个，不联网', search: '偶尔想一个，可以搜索公开网页'}, LOOKED = {topic: '想到一个话题', none: '没有合适的', failed: '没有成功'};
const WHY = {silent: '现在是静默', topics_off: '已设为不自己找话题', busy: '它正在忙', model_later: '它想晚点再问', model_failed: '模型没有给出答案，稍后再试', not_delivered: '当时发不出去，稍后再试', platform_refused: 'QQ 最近没有接受主动消息，停一天', quiet_hours: '在休息时段', recent_conversation: '刚聊过', unanswered: '前几次还没有回应', daily_limit: '当天次数已满', min_interval: '离上次太近'};
const USE = {executor: '执行者', chat: '聊天', task: '长期任务', visitor: '其他账号', other: '未归属'};
const PURPOSE = {'voice-preference': '语音偏好', 'memory-extraction': '记忆整理', 'memory-consolidation': '记忆整理', 'attention-contact': '主动联系', 'attention-topic': '自己找话题', 'interaction-hang-on': '提示和插话判断', 'interaction-judge': '提示和插话判断'};
const LAYERS = [['l1', 'L1 经历'], ['l2', 'L2 长期'], ['l3', 'L3 核心']];
const CATEGORY = {basic: '基本情况', preference: '长期偏好', work: '工作资料'}, PERIOD = {0: '长期有效', 1: '1 天', 7: '7 天', 30: '30 天'};
const MEMORY_WORDS = {interaction: '互动经历', task_result: '任务结果', semantic: '语义事实', episodic: '经历记忆', procedural: '操作方法', active: '有效', confirmed: '已确认', supported: '有证据支持', uncertain: '待确认',
  retired: '已失效', invalidated: '证据已失效', forgotten: '已遗忘', superseded: '已被取代', expired: '已过期', merged: '已合并', character: '角色模式', assistant: '助手模式', off: '通用模式'};
const word = (words, value) => (Object.hasOwn(words, value) ? words[value] : String(value ?? ''));
const time = value => (value ? new Date(value).toLocaleString('zh-CN') : '');
const number = value => value.toLocaleString('en-US');
const daysBefore = (date, days) => new Date(Date.parse(date) - days * 86400000).toISOString().slice(0, 10);

class Disabled extends Error {}

export function start({document, fetch, setInterval, clearInterval}) {
  const at = id => document.getElementById(id), main = at('main');
  const el = (tag, props = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key === 'onclick' || key === 'onsubmit' || key === 'onchange') node.addEventListener(key.slice(2), value);
      else if (value !== undefined && value !== false) node.setAttribute(key, value === true ? '' : value);
    }
    node.append(...children.flat(9).filter(child => child !== null && child !== undefined && child !== false).map(child => (typeof child === 'object' ? child : document.createTextNode(child))));
    return node;
  };
  const muted = (...text) => el('span', {class: 'muted'}, ...text), button = (label, onclick, props = {}) => el('button', {type: 'button', onclick, ...props}, label);
  const table = (heads, rows) => el('div', {class: 'scroll'}, el('table', {}, el('thead', {}, el('tr', {}, heads.map(h => el('th', {scope: 'col'}, h)))), el('tbody', {}, rows.map(cells => el('tr', {}, cells.map(c => el('td', {}, c)))))));

  // `view` changes with every navigation; an answer for an older one is dropped.
  let current = 'overview', view = 0, timer, asking = false, busy = new Set(); // asking: an open question is not refreshed away
  const memory = {context: '', layer: 'l2', query: '', offset: 0};
  const notice = text => at('notice').replaceChildren(...(text ? [document.createTextNode(text)] : []));

  async function call(path, operation, args = {}) {
    let response;
    try { response = await fetch(path, {method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify({operation, ...args})}); } catch {
      throw Error('连不上 Host，它可能已经停止或正在重启。在终端运行 dsh-character.cjs status 查看；重启后需要用新的登录链接打开。');
    }
    if (response.status === 401) throw Error('登录已失效。请用登录链接重新打开 DSH 网页，再回到这里。');
    if ([404, 405].includes(response.status) || !response.headers.get('content-type')?.startsWith('application/json')) throw new Disabled('not enabled');
    const body = await response.json();
    if (!response.ok) throw Error(String(body.error ?? '请求没有成功'));
    return body;
  }

  function part(value, show) { return value.state === 'ok' ? show(value) : [el('strong', {class: value.reason === 'not_loaded' ? 'muted' : 'bad'}, word(UNAVAILABLE, value.reason))]; }
  const card = (title, body) => el('section', {class: 'card'}, muted(title), body);

  async function overview() {
    const status = await call(CONSOLE, 'status');
    // Usage has its own request: old Sessions can make it slow or incomplete.
    const usage = status.usage.state === 'ok' ? await call(CONSOLE, 'usage', {from: daysBefore(status.usage.date, USAGE_DAYS - 1), to: status.usage.date}) : null;
    return [
      el('div', {class: 'cards'},
        card('Host', part(status.host, v => [el('strong', {}, '运行中'), muted('启动于 ' + time(v.startedAt))])),
        card('QQ', part(status.qq, v => [el('strong', {class: v.connection === 'ready' ? undefined : 'warn'}, word(CONNECTION, v.connection)), v.changedAt && muted(time(v.changedAt))])),
        card('当前角色', part(status.character, v => [el('strong', {}, v.id)])),
        card('任务', part(status.tasks, v => [el('strong', {}, `${v.running} 个运行中`), muted(`共 ${v.total} 个`)])),
        card('今天的用量', part(status.usage, v => [el('strong', {}, number(v.today.input + v.today.output + v.today.cacheRead + v.today.cacheWrite) + ' token'), muted(`${number(v.today.calls)} 次模型调用`)]))),
      el('h2', {}, '异常投递'),
      part(status.deliveries, v => (v.items.length
        ? v.items.map(item => el('div', {class: 'item'}, el('div', {class: 'row'}, el('span', {class: 'tag'}, word(EVENTS, item.kind)), el('span', {class: 'warn'}, word(DELIVERY, item.status)), muted(time(item.at)))))
        : [muted('没有。')])),
      status.deliveries.state === 'ok' && status.deliveries.missed.length > 0 && [el('h2', {}, '错过的提醒'), el('p', {class: 'muted'}, '到点时电脑没开，或者正在用别的角色。每条只补发一次。'),
        status.deliveries.missed.map(item => el('div', {class: 'item'}, el('div', {class: 'row'}, el('span', {}, `原定 ${time(item.dueAt)}`), el('span', {class: 'tag'}, item.status === 'sent' ? '已补发' : ['pending', 'sending'].includes(item.status) ? '等待补发' : word(DELIVERY, item.status)))))],
      el('h2', {}, `最近 ${USAGE_DAYS} 天用量`), usage ? usageView(usage) : muted('暂时读不到。'),
    ];
  }

  function usageView({rows, totals, pending, unreadable, backgroundMissing}) {
    const heads = first => [first, '调用', '输入', '输出', '缓存读', '缓存写'], keys = ['calls', 'input', 'output', 'cacheRead', 'cacheWrite'];
    const grouped = name => {
      const groups = new Map();
      for (const row of rows) { const key = name(row), sum = groups.get(key) ?? keys.map(() => 0); groups.set(key, sum.map((value, i) => value + row[keys[i]])); }
      return [...groups].map(([key, sum]) => [key, ...sum.map(number)]);
    };
    if (!rows.length && !pending) return [muted('还没有模型调用。')];
    return [
      table(heads('日期'), grouped(row => row.date).sort((a, b) => (a[0] < b[0] ? 1 : -1))),
      table(heads('归属'), grouped(row => [row.characterId, row.kind === 'background' ? `后台 · ${Object.hasOwn(PURPOSE, row.purpose) ? PURPOSE[row.purpose] : '其他'}` : word(USE, row.kind)].filter(Boolean).join(' · '))),
      totals.unreported > 0 && el('p', {class: 'warn'}, `${number(totals.unreported)} 次没有报告用量，实际消耗比表里多。`),
      pending > 0 && el('p', {class: 'warn'}, `还有 ${number(pending)} 个旧会话没有算进来，刷新会继续读取。`),
      unreadable > 0 && el('p', {class: 'warn'}, `${number(unreadable)} 个会话读不出来，没有计入。`),
      backgroundMissing && el('p', {class: 'warn'}, '后台用量暂时读不到，合计里没有它。'),
      el('p', {class: 'muted'}, '“后台”是聊天之外的模型调用，只记次数和 token，保留一年；启用这项记录之前的用量没有数据。'),
    ];
  }

  async function tasks() { return [await taskList(), await attention(), await work()]; }

  // What the character wants to ask about later, what it did, and how often it may.
  async function attention() {
    let list;
    try { list = await call(ATTENTION, 'list'); } catch (error) { if (error instanceof Disabled) return null; throw error; }
    const live = i => i.status === 'pending' || i.status === 'sending', waiting = list.intents.filter(live).sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1));
    const ended = list.intents.filter(i => !live(i)).slice(-10).reverse();
    return [el('h2', {}, '想关心的事'), !list.unreadable && contactSettings(list.settings),
      list.unreadable && el('p', {class: 'bad'}, '这份记录读不出来，现在不做判断。'),
      !list.unreadable && !list.intents.length && el('p', {}, '还没有。聊到以后的安排时，角色会记在这里。'),
      [...waiting, ...ended].map(intent => {
        const box = el('div', {}), open = intent.status === 'pending';
        return el('article', {class: 'item'}, el('div', {class: 'row'}, el('h3', {}, intent.topic), el('span', {class: 'tag'}, word(INTENT, intent.status))),
          el('div', {class: 'row'}, muted(`${time(intent.dueAt)} 起，${time(intent.expiresAt)} 前有效`), open && button('不用关心', () => askThen(box, '取消后角色不再关心这件事。', [['确定不用', 'cancel', {id: intent.id, revision: intent.revision}]], {path: ATTENTION, view: 'tasks'}))),
          intent.own && el('span', {class: 'tag'}, '它自己想到的'), intent.note && el('p', {class: 'text'}, intent.note), intent.query && el('p', {class: 'muted'}, `搜索过：${intent.query}`), intent.found.map(f => el('p', {class: 'muted'}, `${f.title} ${f.url}`)),
          intent.text && el('p', {class: 'text'}, `${time(intent.sentAt)}：${intent.text}${intent.lastReason === 'unknown' ? '（回执不明，可能没有收到）' : ''}`),
          intent.checkedAt && open && muted(`${time(intent.checkedAt)} 看过：${word(WHY, intent.lastReason)}`), box);
      }),
      !list.unreadable && list.activities.length > 0 && [el('h3', {}, '自己找话题的记录'), list.activities.slice(-5).reverse().map(a => el('p', {class: 'muted'}, `${time(a.at)}：${word(LOOKED, a.result)}${a.topic ? `，${a.topic}` : ''}`))]];
  }

  // Shown and saved together; the numbers count only with `custom`.
  function contactSettings(now) {
    const field = (label, input) => el('label', {}, muted(label), ' ', input), clock = (label, value) => el('input', {type: 'time', 'aria-label': label, value, required: true});
    const amount = (label, value, min, max) => el('input', {type: 'number', 'aria-label': label, value: String(value), min: String(min), max: String(max), step: '1', required: true});
    const from = clock('休息开始', now.quietFrom), to = clock('休息结束', now.quietTo), daily = amount('每天最多几次', now.dailyLimit || 2, 1, 20), hours = amount('至少间隔几小时', now.minIntervalHours, 0, 72);
    const own = el('span', {class: 'row', hidden: now.mode !== 'custom'}, field('每天最多', daily), field('至少隔几小时', hours));
    const topics = el('select', {'aria-label': '自己找话题'}, Object.entries(TOPICS).map(([value, label]) => el('option', {value, selected: value === now.topics}, label)));
    const mode = el('select', {'aria-label': '主动联系', onchange: () => { own.hidden = mode.value !== 'custom'; }}, Object.entries(MODE).map(([value, label]) => el('option', {value, selected: value === now.mode}, label)));
    const save = async event => {
      event.preventDefault();
      try {
        await call(ATTENTION, 'settings', {mode: mode.value, topics: topics.value, quietFrom: from.value, quietTo: to.value, ...(mode.value === 'custom' ? {dailyLimit: Number(daily.value), minIntervalHours: Number(hours.value)} : {})});
        asking = false; await open('tasks'); notice('已保存。');
      } catch (error) { notice(error.message); }
    };
    return el('form', {class: 'item', onsubmit: save, onchange: () => { asking = true; }}, el('div', {class: 'row'}, field('主动联系', mode), own), now.until && el('p', {class: 'muted'}, `到 ${time(now.until)} 为止，之后恢复成“${word(MODE, now.then)}”。现在保存会改成长期设置。`), el('div', {class: 'row'}, field('自己找话题', topics)), el('div', {class: 'row'}, field('休息', from), field('到', to), el('button', {type: 'submit'}, '保存')),
      el('p', {class: 'muted'}, '到时角色还会再判断一次该不该问，不一定会发。两次没有回应就停到你下次说话。提醒和任务通知不受这里影响。'),
      el('p', {class: 'muted'}, '找话题大约一天一次，会用一点模型用量。搜索词会发给 DSH 设置的搜索服务，可能另外计费。'));
  }

  // Folders the Owner lets the character write. Withdrawing is the only change made here.
  async function work() {
    let list;
    try { list = await call(WORK, 'list'); } catch (error) { if (error instanceof Disabled) return null; throw error; }
    const handed = list.tasks.length > 0 && [el('h2', {}, '交给执行者的事'), list.unsaved && el('p', {class: 'bad'}, '任务记录暂时写不进磁盘，会自动重试。下面显示的是真实结果，但现在重启会丢失。'), list.tasks.map(task => {
      const box = el('div', {});
      return el('article', {class: 'item'}, el('div', {class: 'row'}, el('h3', {}, task.title), el('span', {class: 'tag'}, word(task.phase ? PHASE : HANDED, task.phase ?? task.status))), el('p', {class: 'text'}, task.output),
        el('div', {class: 'row'}, muted(task.endedAt ? `${time(task.endedAt)} 结束${task.files === null ? '，没有产物清单' : `，改动 ${task.files} 个文件`}${task.verification ? ' · ' + word(task.verification.by === 'owner' ? ACCEPTED : CHECKED, task.verification.outcome) : task.status === 'finished' ? ' · 还没有核对' : ''}` : `${time(task.startedAt)} 开始`),
          task.status === 'running' && button('停止', () => askThen(box, '停止后，已经写好的文件会留下。', [['确定停止', 'cancel', {id: task.id}]], {path: WORK, view: 'tasks'}))), box);
    })];
    return [handed, el('h2', {}, '可写文件夹'),
      list.unreadable && el('p', {class: 'bad'}, '授权记录读不出来，现在没有任何文件夹可写。'),
      !list.unreadable && !list.grants.length && el('p', {}, '没有。角色需要写工作目录以外的文件夹时，会先请你批准。'),
      list.grants.map(grant => {
        const box = el('div', {});
        return el('article', {class: 'item'}, el('p', {class: 'text'}, grant.purpose), grant.folders.map(folder => el('p', {class: 'text'}, folder)),
          el('div', {class: 'row'}, muted(`${time(grant.expiresAt)} 到期`), button('收回', () => askThen(box, '收回后角色不能再写这些文件夹。已经在运行的命令不受影响。', [['确定收回', 'revoke', {id: grant.id, revision: grant.revision}]], {path: WORK, view: 'tasks'}))), box);
      }),
      list.grants.length > 0 && el('p', {class: 'muted'}, '授权只管写入。角色有终端，读取文件不受这里限制。')];
  }

  async function taskList() {
    const {tasks: value} = await call(CONSOLE, 'status');
    if (value.state !== 'ok') return el('p', {}, value.reason === 'not_loaded' ? '长期任务没有启用。' : `任务${word(UNAVAILABLE, value.reason)}，稍后刷新重试。`);
    if (!value.items.length) return el('p', {}, '还没有长期任务。在聊天里让角色创建。');
    return value.items.map(task => el('article', {class: 'item'},
      el('div', {class: 'row'}, el('h3', {}, task.title), el('span', {class: 'tag'}, word(TASK, task.state)), task.attention > 0 && el('span', {class: 'warn'}, `通知异常 ${task.attention}`)),
      el('p', {class: 'muted'}, task.nextAt ? '下次：' + time(task.nextAt) : '没有下次执行'),
      task.lastRun && el('p', {class: 'muted'}, `最近一次：${word(RUN, task.lastRun.status)} · ${time(task.lastRun.endedAt ?? task.lastRun.startedAt ?? task.lastRun.occurrenceAt)}${task.lastRun.verification ? ' · ' + word(CHECKED, task.lastRun.verification) : ''}`)));
  }

  async function memories() {
    let list;
    try { list = await call(MEMORY, 'contexts'); } catch (error) { if (error instanceof Disabled) return el('p', {}, '记忆查看没有启用。它由私有配置里的 inspector.enabled 控制，默认只读。'); throw error; }
    const {contexts, writable, sharing} = list;
    if (!sharing && memory.layer === 'shared') memory.layer = 'l2';
    if (!contexts.length) return el('p', {}, '现在没有可以查看的会话。先在 QQ 里和角色说一句话，再刷新。');
    if (!contexts.some(c => c.id === memory.context)) { memory.context = contexts[0].id; memory.offset = 0; }
    const change = values => () => { Object.assign(memory, {offset: 0}, values); return open('memory'); };
    const shared = sharing ? (await call(MEMORY, 'shared', {context: memory.context})).items : [];
    const filter = {layer: memory.layer, query: memory.query, offset: memory.offset, limit: PAGE};
    const found = memory.layer === 'shared' ? {items: [], total: shared.length} : await call(MEMORY, 'browse', {context: memory.context, filter}), last = memory.offset + PAGE >= found.total;
    const query = el('input', {type: 'search', 'aria-label': '搜索记忆', placeholder: '搜索正文', maxlength: '200', value: memory.query});
    return [
      el('div', {class: 'row item'},
        contexts.length > 1 && el('select', {'aria-label': '会话', onchange: event => change({context: event.target.value})()}, contexts.map(c => el('option', {value: c.id, selected: c.id === memory.context}, `${c.agent} · ${word(MEMORY_WORDS, c.mode)}`))),
        [...LAYERS, ...(sharing ? [['shared', '共享']] : [])].map(([id, label]) => button(label, change({layer: id}), {'aria-pressed': String(id === memory.layer)})),
        memory.layer !== 'shared' && el('form', {class: 'row', onsubmit: event => { event.preventDefault(); return change({query: query.value})(); }}, query, el('button', {type: 'submit'}, '搜索'))),
      memory.layer === 'shared' ? sharedItems(shared, writable) : found.items.map(item => memoryItem(item, {shared, share: writable && sharing})),
      memory.layer !== 'shared' && !found.items.length && el('p', {}, '没有匹配的记录。'),
      memory.layer !== 'shared' && el('div', {class: 'row item'}, button('上一页', change({offset: Math.max(0, memory.offset - PAGE)}), {disabled: memory.offset === 0}), button('下一页', change({offset: memory.offset + PAGE}), {disabled: last}),
        muted(`共 ${number(found.total)} 条，第 ${Math.floor(memory.offset / PAGE) + 1} 页`)),
      el('p', {class: 'muted'}, `${sharing && writable ? '这里可以共享和撤回。' : '这里只能查看。'}纠正或遗忘请在 DSH 设置的“记忆管理”里操作。`),
    ];
  }

  // Two clicks for a change; the page then shows the state the Host reports.
  function askThen(box, question, choices, {path = MEMORY, view = 'memory', extra} = {}) {
    let sent = false;
    asking = true;
    box.replaceChildren(el('div', {class: 'confirm', role: 'group', 'aria-label': question}, el('p', {}, question), extra, el('div', {class: 'row'},
      choices.map(([label, operation, args]) => button(label, () => {
        if (sent) return undefined;
        sent = true;
        return guarded(async () => { try { await call(path, operation, {...(path === MEMORY ? {context: memory.context} : {}), ...(typeof args === 'function' ? args() : args)}); } catch (error) { sent = false; throw error; } await open(view); });
      })), button('取消', () => { asking = false; box.replaceChildren(); }))));
  }
  function sharedItems(items, writable) {
    if (!items.length) return el('p', {}, '还没有共享资料。在 QQ 里说“所有角色都记住：……”并在审批里确认，或在“L2 长期”里选一条共享。');
    return items.map(item => { const box = el('div', {}); return el('article', {class: 'item'}, el('p', {class: 'text'}, item.text),
      el('div', {class: 'row'}, muted([word(CATEGORY, item.category), '来自 ' + item.sourceCharacterId, time(item.sharedAt), item.expiresAt ? `到 ${time(item.expiresAt)} 为止` : '长期'].join(' · ')), writable && button('撤回', () => askThen(box, '撤回后所有角色都看不到这条。来源角色自己的记忆会保留。', [['确定撤回', 'unshare', {id: item.id}]]))), box); });
  }

  function memoryItem(item, {shared = [], share = false} = {}) {
    const text = item.statement ?? item.body, more = el('div', {});
    const words = [word(MEMORY_WORDS, item.kind), word(MEMORY_WORDS, item.status), time(item.updated_at ?? item.at)].filter(Boolean).join(' · ');
    const sources = () => guarded(async stale => {
      const detail = await call(MEMORY, 'detail', {context: memory.context, id: item.id});
      if (stale()) return;
      more.replaceChildren(el('p', {class: 'muted'}, `来源（${detail.evidence.length} 条）`), ...detail.evidence.map(e => el('p', {class: 'text'}, e.body || '正文已隐藏', ' ', muted(time(e.at)))));
    });
    const isShared = shared.some(fact => fact.sourceMemoryId === item.id), box = el('div', {});
    const canShare = share && !isShared && memory.layer === 'l2' && item.valid && ['general', 'user'].includes(item.purpose) && item.statement.length <= 300 && shared.length < 50;
    const period = el('select', {'aria-label': '有效期'}, Object.entries(PERIOD).map(([days, label]) => el('option', {value: days, selected: days === '0'}, label)));
    const until = () => (Number(period.value) ? {until: new Date(Date.now() + Number(period.value) * 86400000).toISOString()} : {});
    return el('article', {class: 'item'}, el('p', {class: 'text'}, text || '正文已隐藏'), el('div', {class: 'row'}, muted(words), isShared && el('span', {class: 'tag'}, '已共享'), item.conflict_with && el('span', {class: 'tag'}, '说法不一'), memory.layer !== 'l1' && button('查看来源', sources),
      canShare && button('共享给所有角色', () => askThen(box, '让所有角色都知道这一条？选择有效期，再选类别：', Object.entries(CATEGORY).map(([category, label]) => [label, 'share', () => ({id: item.id, revision: item.revision, category, ...until()})]), {extra: el('div', {class: 'row'}, period)}))), box, more);
  }

  async function characters() {
    let list;
    try { list = await call(MANAGER, 'list'); } catch (error) {
      if (!(error instanceof Disabled)) throw error;
      const {character} = await call(CONSOLE, 'status');
      return el('p', {}, character.state === 'ok' ? `当前角色：${character.id}。` : '', '多角色管理没有启用，这个安装只有一个角色。');
    }
    const box = el('div', {}), {pending, result, waiting} = list.switch;
    // What runs now is shown first; the answer carries the revision of what was shown.
    const ask = target => guarded(async stale => {
      const seen = await call(MANAGER, 'switchPreflight'), busy = seen.tasks.length > 0;
      if (stale()) return;
      const next = seen.reminders.map(r => r.nextAt).sort()[0];
      box.replaceChildren(el('section', {class: 'item confirm', role: 'group', 'aria-label': '确认切换'},
        el('p', {}, `切换到「${target.name}」？QQ 会断开约 30 秒，桌面窗口会关闭后重新打开。`),
        busy && [el('p', {class: 'warn'}, `还有 ${seen.tasks.length} 项任务在运行：`), seen.tasks.map(t => el('p', {class: 'text'}, `${t.title}（${word(RUNS, t.kind)}）`))],
        el('p', {class: 'muted'}, `切走期间，当前角色的提醒和后台任务不会执行。${seen.reminders.length ? `到点的提醒会在切回来时补发一次，并标明已错过。现在有 ${seen.reminders.length} 条提醒，最近一条在 ${time(next)}。` : ''}`),
        seen.pendingOutbox > 0 && el('p', {class: 'warn'}, `还有 ${seen.pendingOutbox} 条消息没有发出，切回来时才会继续发。`),
        el('div', {class: 'row'}, busy ? [button('等它们完成再切换', () => confirm(target, seen, 'wait')), button('停止它们并切换', () => confirm(target, seen, 'cancel'))] : button('确定切换', () => confirm(target, seen)), button('取消', () => box.replaceChildren()))));
    });
    let sent = false;
    const confirm = (target, seen, policy) => {
      if (sent) return undefined;
      sent = true;
      return guarded(async () => {
        let done;
        try { done = await call(MANAGER, 'switch', {id: target.id, revision: seen.revision, ...(policy ? {policy} : {})}); } catch (error) { sent = false; throw error; }
        if (done.status === 'waiting') return open('characters');
        clearInterval(timer); view++;
        main.replaceChildren(el('section', {class: 'item'}, el('h3', {}, `正在切换到「${target.name}」`), el('p', {}, 'Host 会重启，这个页面随后会失效。请稍后从桌面应用或新的登录链接重新打开。')));
      });
    };
    return [
      box,
      pending && el('p', {class: 'warn'}, '有一次切换正在进行，请等它完成。'),
      waiting && el('section', {class: 'item'}, el('p', {}, `任务完成后会切换到「${waiting.target}」，最多等到 ${time(waiting.expiresAt)}。`), waiting.problem && el('p', {class: 'warn'}, `暂时没能切换：${waiting.problem}`),
        el('div', {class: 'row'}, button('不切换了', () => guarded(async () => { await call(MANAGER, 'switchCancel'); return open('characters'); })))),
      result && el('p', {class: result.ok ? 'muted' : 'warn'}, `最近一次切换${result.target ? `到「${result.target}」` : ''}：${result.ok ? '成功' : `失败${result.reason ? `（${result.reason}）` : ''}`}${result.at ? ' · ' + time(result.at) : ''}`),
      list.profileWarnings.map(text => el('p', {class: 'warn'}, text)),
      list.characters.filter(c => !c.archived).map(c => el('article', {class: 'item'},
        el('div', {class: 'row'}, el('h3', {}, c.name), muted(c.id), c.current && el('span', {class: 'tag'}, '当前'), c.publicPending && el('span', {class: 'warn'}, '公开版待确认'), c.warningCount > 0 && muted(`${c.warningCount} 条提示`)),
        c.error && el('p', {class: 'bad'}, c.error),
        !c.current && !c.error && el('div', {class: 'row'}, button(`切换到 ${c.name}`, () => ask(c), {disabled: !!pending})))),
      el('p', {class: 'muted'}, '导入、编辑和确认公开版请在 DSH 设置的“角色管理”里操作。'),
    ];
  }

  const VIEWS = {overview: ['概览', overview], tasks: ['任务', tasks], memory: ['记忆', memories], characters: ['角色', characters]};

  function guarded(run) {
    const mine = view, stale = () => mine !== view, work = (async () => {
      try { await run(stale); if (!stale()) notice(''); } catch (error) { if (!stale()) notice(error instanceof Disabled ? '这项功能没有启用。' : error.message); }
    })();
    busy.add(work); work.finally(() => busy.delete(work));
    return work;
  }
  function open(name, {quiet = false} = {}) {
    if (!quiet) { view++; current = name; asking = false; }
    at('nav').replaceChildren(...Object.entries(VIEWS).map(([id, [label]]) => button(label, () => { main.replaceChildren(muted('正在读取…')); return open(id); }, {'aria-current': id === current ? 'page' : undefined})));
    return guarded(async stale => {
      const content = await VIEWS[current][1]();
      if (stale()) return;
      main.replaceChildren(...[content].flat(9).filter(Boolean));
      at('updated').replaceChildren(document.createTextNode('更新于 ' + new Date().toLocaleTimeString('zh-CN')));
    });
  }

  at('refresh').addEventListener('click', () => open(current));
  timer = setInterval(() => { if (!document.hidden && ['overview', 'tasks'].includes(current) && !busy.size && !asking) return open(current, {quiet: true}); return undefined; }, REFRESH_MS);
  return {ready: open('overview'), async idle() { while (busy.size) await Promise.all(busy); }};
}

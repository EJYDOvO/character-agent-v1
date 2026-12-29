// Token usage of every stored Session, derived from the events DSH already
// keeps. The per-Session sum is a native Session projection: DSH folds each
// event exactly once, checkpoints the state and resumes it after a restart, so
// no usage database exists here. Who a Session belongs to is not in its log;
// that is looked up when the numbers are read.
export const USAGE_KEY = 'characterUsage';
/** The Preset of the Executor (character-work). */
export const EXECUTOR = 'worker-executor';

const HOUR = 3600000;
export const COUNTERS = ['calls', 'unreported', 'input', 'output', 'cacheRead', 'cacheWrite'];
const FIELDS = [...COUNTERS, 'reasoning', 'reasoningCalls'];
const zero = () => FIELDS.map(() => 0);
const count = value => Number.isSafeInteger(value) && value >= 0;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// The last usage sample of one model attempt, as DSH's own token meter reads it.
function reported({type, data}) {
  const usage = (type === 'assistant/message' ? data.usage : undefined)
    ?? data.stream?.findLast(record => record.type === 'chunk' && record.chunk.type === 'usage')?.chunk.usage;
  return usageAmounts(usage);
}

// Reasoning is included in output. Keep its coverage separate from its value.
export function usageAmounts(usage) {
  const valid = count(usage?.inputTokens) && count(usage.outputTokens) && count(usage.cacheReadTokens ?? 0) && count(usage.cacheWriteTokens ?? 0);
  if (!valid) return [1, 1, 0, 0, 0, 0, 0, 0];
  const known = count(usage.reasoningTokens) && usage.reasoningTokens <= usage.outputTokens;
  return [1, 0, usage.inputTokens, usage.outputTokens, usage.cacheReadTokens ?? 0, usage.cacheWriteTokens ?? 0, known ? usage.reasoningTokens : 0, Number(known)];
}
function add(rows, key, amounts, sign = 1) {
  const next = (rows[key] ?? zero()).map((value, i) => value + sign * amounts[i]), copy = {...rows, [key]: next};
  if (next.every(value => value === 0)) delete copy[key];
  return copy;
}

/**
 * state: skip = events inherited from a fork, already counted in their source;
 * model = the route of the latest request; last = the newest counted attempt
 * (a second settlement of the same request replaces it, a retry adds);
 * rows = `[UTC hour, provider, model]` -> the counters in FIELDS.
 */
export const usageProjection = {
  key: USAGE_KEY,
  stateVersion: 2,
  stateSchema: {parse(value) {
    const bad = () => { throw Error('Invalid usage state'); };
    if (!plain(value) || !count(value.skip) || !plain(value.rows)) bad();
    if (value.model !== null && !(plain(value.model) && typeof value.model.provider === 'string' && typeof value.model.model === 'string')) bad();
    const amounts = list => Array.isArray(list) && list.length === FIELDS.length && list.every(count);
    if (value.last !== null && !(plain(value.last) && count(value.last.turn) && count(value.last.step) && typeof value.last.key === 'string' && amounts(value.last.amounts))) bad();
    for (const [key, list] of Object.entries(value.rows)) {
      const [hour, provider, model, ...rest] = JSON.parse(key);
      if (!Number.isSafeInteger(hour) || typeof provider !== 'string' || typeof model !== 'string' || rest.length || !amounts(list)) bad();
    }
    return value;
  }},
  init: (_header, inherited) => ({skip: Number(inherited ?? 0), model: null, last: null, rows: {}}),
  apply(state, event) {
    const {type, data} = event;
    if (type === 'request/context') {
      return state.model?.provider === data.provider && state.model.model === data.model ? state : {...state, model: {provider: data.provider, model: data.model}};
    }
    if (event.seq < state.skip) return state;
    const same = state.last !== null && state.last.turn === data?.turn && state.last.step === data?.step;
    if (type === 'llm/retry-started') return same ? {...state, last: null} : state;
    if (type !== 'assistant/message' && type !== 'assistant/attempt') return state;
    const key = JSON.stringify([Math.floor(event.time / HOUR), state.model?.provider ?? '', state.model?.model ?? '']), amounts = reported(event);
    const rows = same ? add(state.rows, state.last.key, state.last.amounts, -1) : state.rows;
    return {...state, rows: add(rows, key, amounts), last: {turn: data.turn, step: data.step, key, amounts}};
  },
};

/**
 * Where one Session's usage belongs. A subagent counts for the root Session it
 * works for. Only a binding record or the task ledger proves an owner: neither
 * a Preset nor a title does, so everything else keeps characterId null.
 */
export function attribute(header, {headers, owners, tasks, rolePresets, works}) {
  const delegated = h => h?.origin === 'subagent' || h?.delegationDepth > 0;
  let root = header;
  const seen = new Set();
  while (root && !seen.has(root.id)) {
    const work = works?.get(root.id);
    if (work) return {sessionId: root.id, ...work, kind: 'executor', background: true, delegated: true, worker: EXECUTOR};
    if (!delegated(root)) break;
    seen.add(root.id);
    root = headers.get(root.parentSession) ?? {id: root.parentSession ?? root.id, missing: true};
  }
  const base = {sessionId: root.id, characterId: null, taskId: null, kind: 'other', background: false, delegated: delegated(header), worker: delegated(header) ? header.agentPreset ?? 'unknown' : null};
  // A rewound or side conversation continues the one it was forked from.
  for (let at = root, steps = 0; at && steps < 128; at = headers.get(at.parentSession), steps++) {
    const task = tasks.get(at.id);
    if (task) return {...base, characterId: task.characterId, taskId: task.taskId, kind: 'task', background: true};
    if (owners.has(at.id)) return {...base, characterId: owners.get(at.id), kind: 'chat'};
  }
  return rolePresets.has(root.agentPreset) ? {...base, kind: 'visitor'} : base;
}

/** One flat row per Session, hour and model. */
export const usageRows = entries => entries.flatMap(({state, where}) => Object.entries(state.rows).map(([key, amounts]) => {
  const [hour, provider, model] = JSON.parse(key);
  return {hour, ...where, provider, model, ...Object.fromEntries((amounts[7] ? FIELDS : COUNTERS).map((name, i) => [name, amounts[i]]))};
}));

export const KEYS = ['date', 'characterId', 'sessionId', 'taskId', 'kind', 'background', 'delegated', 'worker', 'purpose', 'provider', 'model'];
/** The local day of a UTC hour, as YYYY-MM-DD. */
export function dayOf(timeZone) {
  const format = new Intl.DateTimeFormat('en-CA', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'});
  return hour => format.format(hour * HOUR);
}

/** Daily rows and their total; `from` and `to` are inclusive local days. */
export function summarize(rows, {timeZone, from, to} = {}) {
  const day = dayOf(timeZone), groups = new Map(), totals = Object.fromEntries(COUNTERS.map(name => [name, 0]));
  for (const row of rows) {
    const date = day(row.hour);
    if ((from && date < from) || (to && date > to)) continue;
    const key = Object.fromEntries(KEYS.map(name => [name, name === 'date' ? date : row[name] ?? null])), id = JSON.stringify(Object.values(key));
    if (!groups.has(id)) groups.set(id, {...key, ...Object.fromEntries(COUNTERS.map(name => [name, 0]))});
    for (const name of row.reasoningCalls ? FIELDS : COUNTERS) {
      for (const sum of [groups.get(id), totals]) sum[name] = (sum[name] ?? 0) + row[name];
    }
  }
  return {totals, rows: [...groups.values()].sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0)};
}

/**
 * Reads the state of every Session: live ones from memory, stored ones from
 * DSH's checkpoint. A Session older than this plugin has no checkpoint; its log
 * is read once, at most `coldReads` per call, and `pending` says how many are
 * still missing from the numbers.
 */
export function usageReader({stateOf, sessions, persistence, sessionData, attribution, coldReads = 50}) {
  const read = new Map(); // id -> {revision, state}; state null = unreadable log
  let inFlight;
  async function cold(id, revision) {
    let state = null;
    try {
      const data = await sessionData.open(id, {mode: 'read'});
      try { state = data.getStates([USAGE_KEY])?.states[USAGE_KEY] ?? null; } finally { await data.close(); }
    } catch { /* counted as unreadable */ }
    read.set(id, {revision, state});
    return state;
  }
  async function pass() {
    const live = new Map(sessions.list().map(session => [session.header.id, session])), stored = await persistence.list();
    const headers = new Map([...stored.map(s => s.header), ...[...live.values()].map(s => s.header)].map(h => [h.id, h]));
    for (const id of read.keys()) if (!headers.has(id)) read.delete(id);
    const states = new Map();
    let budget = coldReads, pending = 0, unreadable = 0;
    for (const [id, session] of live) try { states.set(id, stateOf(session)); } catch { unreadable++; }
    for (const {header, revision} of stored) {
      const id = header.id;
      if (live.has(id)) continue;
      let state = sessionData.getStatesFromCache(header, [USAGE_KEY], {acceptLowerFormatVersion: true})?.states[USAGE_KEY];
      if (!state) {
        const known = read.get(id);
        if (known && known.revision === revision) state = known.state;
        else if (budget > 0) { budget--; state = await cold(id, revision); }
        else { pending++; continue; }
      }
      if (state) states.set(id, state); else unreadable++;
    }
    const known = {headers, ...attribution()};
    return {rows: usageRows([...states].map(([id, state]) => ({state, where: attribute(headers.get(id), known)}))), sessions: headers.size, pending, unreadable};
  }
  return {read: () => inFlight ??= pass().finally(() => { inFlight = undefined; })};
}

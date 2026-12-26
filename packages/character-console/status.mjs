// One read of everything the Owner wants to see. Each part stands alone: a
// service that is missing, fails or hangs marks its own part unavailable. The
// reasons are fixed words, because error texts can hold local paths.
import {dayOf, summarize} from './usage.mjs';

const MISSING = Symbol('service not loaded');

export function statusReader({now = Date.now, startedAt, timeZone, identity, longTasks, usage, waitMs = 10000}) {
  const parts = {
    host: () => ({pid: process.pid, startedAt: new Date(startedAt).toISOString()}),
    qq: () => (identity() ?? missing()).gateway(),
    character: () => ({id: (identity() ?? missing()).conversationScope().characterId}),
    async tasks() {
      const items = (await (longTasks() ?? missing()).overview()).map(brief);
      return {total: items.length, running: items.filter(task => task.state === 'running').length, items};
    },
    deliveries: () => ({items: (identity() ?? missing()).deliveryAttention(), missed: identity().missedReminders()}),
    async usage() {
      const {rows, ...coverage} = await usage(), date = dayOf(timeZone)(now() / 3600000);
      return {date, today: summarize(rows, {timeZone, from: date, to: date}).totals, ...coverage};
    },
  };
  async function part(read) {
    let timer;
    const late = new Promise(resolve => { timer = setTimeout(resolve, waitMs, {state: 'unavailable', reason: 'timeout'}); });
    const value = Promise.resolve().then(read).then(data => ({state: 'ok', ...data}),
      error => ({state: 'unavailable', reason: error === MISSING ? 'not_loaded' : 'failed'}));
    try { return await Promise.race([value, late]); } finally { clearTimeout(timer); }
  }
  return async () => {
    const observedAt = new Date(now()).toISOString();
    const values = await Promise.all(Object.values(parts).map(part));
    return {observedAt, ...Object.fromEntries(Object.keys(parts).map((name, i) => [name, values[i]]))};
  };
}
function missing() { throw MISSING; }

// Titles, states and times only; instructions and results stay in the task tools.
function brief(task) {
  const last = task.runs.at(-1);
  return {
    id: task.id, title: task.title, revision: task.revision, state: task.executionState,
    schedule: task.schedule?.status ?? null, nextAt: task.schedule?.status === 'active' ? task.schedule.scheduledAt ?? null : null,
    lastRun: last ? {id: last.id, status: last.status, occurrenceAt: last.occurrenceAt, startedAt: last.startedAt ?? null, endedAt: last.endedAt ?? null, ...(last.verification ? {verification: last.verification.outcome} : {})} : null,
    attention: task.deliveryAttention.length,
  };
}

// The one place that puts the character into local time. DSH's clock names no
// weekday, and this project's tools return UTC, so "Friday evening" and "one at
// night" were left to the model's arithmetic.
const OWN_TOOLS = /^(?:character|long_task|work)_/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const PARTS = {year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset'};
const zone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Today and the seven days after it. Listed to be looked up: told only today, the model still counted the days itself, and wrongly. */
export function calendar(now, timeZone = zone()) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', {timeZone}).format(now).split('-').map(Number);
  // Noon UTC of a calendar day names that day whatever the clocks do; the zone only decides which day today is.
  const day = offset => new Intl.DateTimeFormat('zh-CN', {timeZone: 'UTC', dateStyle: 'full'}).format(Date.UTC(y, m - 1, d + offset, 12));
  return `今天是${day(0)}（${timeZone}）。接下来：${[1, 2, 3, 4, 5, 6, 7].map(day).join('、')}。`;
}

/** The same moment with the local offset: still a time that every tool accepts. */
function local(value, format) {
  if (typeof value !== 'string' || !UTC.test(value) || Number.isNaN(Date.parse(value))) return value;
  const p = Object.fromEntries(format.formatToParts(Date.parse(value)).map(part => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}${p.timeZoneName.slice(3) || '+00:00'}`;
}

/** The content of a JSON result with its UTC times in local time; the same array when there are none. */
export function localResults(content, timeZone = zone()) {
  const format = new Intl.DateTimeFormat('en-US', {...PARTS, timeZone});
  let changed = false;
  const next = content.map(block => {
    if (block.type !== 'text') return block;
    let value; try { value = JSON.parse(block.text); } catch { return block; }
    let found = false;
    const text = JSON.stringify(value, (_key, v) => { const result = local(v, format); found ||= result !== v; return result; });
    changed ||= found;
    return found ? {...block, text} : block;
  });
  return changed ? next : content;
}

export function registerLocalTime(ctx) {
  ctx.effect(() => ctx.systemPrompt.context({name: 'character:today', order: 75, interpolate: false, text: () => calendar(Date.now())}));
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (!OWN_TOOLS.test(exec.name) || decision.kind !== 'accept' || Object.hasOwn(decision, 'value')) return decision;
    const before = decision.content ?? result.content, content = localResults(before);
    return content === before ? decision : {...decision, content};
  });
}

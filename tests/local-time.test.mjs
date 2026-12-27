import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {calendar, localResults, registerLocalTime} from '../packages/character-memory-tools/local-time.mjs';

const at = Date.parse('2026-12-27T16:21:53.000Z'); // 00:21 on Monday the 28th in Shanghai
const text = value => [{type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value)}];

test('today and the next seven days are those of the clock on the wall, with their weekdays', () => {
  assert.equal(calendar(at, 'Asia/Shanghai'), '今天是2026年12月28日星期一（Asia/Shanghai）。接下来：2026年12月29日星期二、2026年12月30日星期三、2026年12月31日星期四、2027年1月1日星期五、2027年1月2日星期六、2027年1月3日星期日、2027年1月4日星期一。');
  assert.match(calendar(at, 'UTC'), /^今天是2026年12月27日星期日（UTC）。/);
  // A day of 25 hours, late in the evening: no day is named twice or left out.
  assert.match(calendar(Date.parse('2026-10-24T22:30:00Z'), 'Europe/Berlin'), /^今天是2026年10月25日星期日.*接下来：2026年10月26日星期一、2026年10月27日星期二/);
});

test('UTC times in a result become the same moment in local time; nothing else changes', () => {
  const value = {id: 'a', revision: 2, at: '2026-12-27T17:00:00.000Z', list: [{dueAt: '2026-12-31T15:59:59Z', none: null}], text: '他说 2026-12-27T17:00:00.000Z 见', day: '2026-12-27', local: '2026-12-28T01:00:00+08:00', bad: '2026-99-99T99:99:99Z'};
  const [{text: out}] = localResults(text(value), 'Asia/Shanghai');
  assert.deepEqual(JSON.parse(out), {...value, at: '2026-12-28T01:00:00+08:00', list: [{dueAt: '2026-12-31T23:59:59+08:00', none: null}]});
  assert.equal(JSON.parse(localResults(text({at: '2026-07-01T12:00:00Z'}), 'America/St_Johns')[0].text).at, '2026-07-01T09:30:00-02:30');
  assert.equal(JSON.parse(localResults(text({at: '2026-07-01T12:00:00Z'}), 'UTC')[0].text).at, '2026-07-01T12:00:00+00:00');
  for (const same of [text('Error: 2026-12-27T17:00:00.000Z'), text({id: 'x'}), [{type: 'image', data: '2026-12-27T17:00:00.000Z'}]]) assert.equal(localResults(same, 'Asia/Shanghai'), same);
});

function plugin() {
  const contexts = [], listeners = {};
  registerLocalTime({effect: register => register(), on: (name, listener) => { listeners[name] = listener; }, systemPrompt: {context: entry => contexts.push(entry)}});
  return {contexts, after: (name, result, decision = {kind: 'accept'}) => listeners['tools/post-execute']({name}, result, async () => decision)};
}

test('one context line tells the dates, and changes only with the day', t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const {contexts} = plugin(); assert.equal(contexts.length, 1); assert.equal(contexts[0].interpolate, false);
  const {timeZone} = new Intl.DateTimeFormat().resolvedOptions(), first = contexts[0].text();
  assert.equal(first, calendar(Date.now(), timeZone)); t.mock.timers.tick(48 * 3600000); assert.notEqual(contexts[0].text(), first);
});

test('only the results of this project\'s own tools are changed, after everyone else decided', async () => {
  const {after} = plugin(), result = {content: text({at: '2026-12-27T17:00:00.000Z'})}, local = JSON.parse(localResults(result.content)[0].text).at;
  for (const name of ['character_attention', 'character_share', 'long_task_create', 'work_grant']) assert.equal(JSON.parse((await after(name, result)).content[0].text).at, local, name);
  for (const name of ['read', 'bash', 'web_fetch', 'schedule_create', 'my_character_tool']) assert.deepEqual(await after(name, result), {kind: 'accept'}, name);
  const contexts = [{role: 'user'}], replaced = await after('work_task', {content: text('old')}, {kind: 'accept', content: result.content, additionalContexts: contexts});
  assert.equal(JSON.parse(replaced.content[0].text).at, local); assert.equal(replaced.additionalContexts, contexts);
  const plain = {kind: 'accept'}; assert.equal(await after('work_task', {content: text({ok: true})}, plain), plain);
  for (const decision of [{kind: 'block', reason: 'no'}, {kind: 'accept', value: {at: 'x'}}]) assert.equal(await after('work_task', result, decision), decision);
});

test('the zone is that of the computer', () => {
  const run = TZ => spawnSync(process.execPath, ['--input-type=module', '-e', `import {localResults} from ${JSON.stringify(new URL('../packages/character-memory-tools/local-time.mjs', import.meta.url).href)};console.log(JSON.parse(localResults([{type:'text',text:'{"at":"2026-12-27T17:00:00Z"}'}])[0].text).at)`], {env: {...process.env, TZ}, encoding: 'utf8'}).stdout.trim();
  assert.equal(run('Asia/Shanghai'), '2026-12-28T01:00:00+08:00'); assert.equal(run('Europe/Berlin'), '2026-12-27T18:00:00+01:00');
});

test('the Character plugin registers it', () => {
  assert.match(fs.readFileSync(new URL('../packages/character-memory-tools/character.mjs', import.meta.url), 'utf8'), /registerLocalTime\(ctx\)/);
});

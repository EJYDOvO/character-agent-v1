// Asks the configured model (paid, nothing private) how well it reads voice wishes. Run it by hand
// when wishes.mjs or the model changes:  node scripts/check-voice-wishes.mjs --home <home> [--tuning]
// Good enough: at least 27 of the 30 changes are read right, and at most 1 of the 30 others is taken for one.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {sentences, tuning} from '../tests/fixtures/voice-wishes.mjs';
import {wishIn, wishPrompt, wishQuestion} from '../packages/character-media/wishes.mjs';
const {codec} = createRequire(import.meta.url)('../qqtk/scripts/portable.cjs');

const home = path.resolve(process.argv[process.argv.indexOf('--home') + 1]), profiles = path.join(home, 'profiles');
process.loadEnvFile(path.join(home, '.env'));
const rows = codec().load(fs.readFileSync(path.join(profiles, fs.readdirSync(profiles)[0], 'cordis.patch.yml'), 'utf8')), {providers} = rows.find(row => row.id === 'llm-pi-ai').config, [{api, baseURL, apiKeyEnv, models}] = Object.values(providers);
if (api !== 'openai-completions') throw Error('Only for a model behind /chat/completions');
let used = 0;
async function ask({text, now = 'follow', previous}) {
  const response = await fetch(baseURL.replace(/\/+$/, '') + '/chat/completions', {method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000), headers: {authorization: 'Bearer ' + process.env[apiKeyEnv], 'content-type': 'application/json'},
    body: JSON.stringify({model: models[0].id, max_tokens: 16, messages: [{role: 'system', content: wishPrompt(now)}, {role: 'user', content: wishQuestion({text, previous})}]})});
  if (!response.ok) throw Error('The model answered ' + response.status);
  const {choices, usage} = await response.json(); used += usage?.total_tokens ?? 0; return choices[0].message.content ?? '';
}
const list = (process.argv.includes('--tuning') ? tuning : sentences).map(([text, wanted, rest]) => ({text, wanted, ...rest})), wait = [...list], times = [];
await Promise.all(Array.from({length: 4}, async () => { for (let item; (item = wait.shift());) { const from = Date.now(); try { item.answer = await ask(item); item.got = wishIn(item.answer) ?? 'none'; times.push(Date.now() - from); } catch (error) { item.got = 'failed: ' + error.message; } } }));
for (const {text, wanted, got, answer} of list) if (got !== wanted) console.log(`${wanted} -> ${got}${answer && got === 'none' && answer.trim() !== 'none' ? ` (${JSON.stringify(answer)})` : ''}: ${text}`);
const changes = list.filter(i => i.wanted !== 'none'), others = list.filter(i => i.wanted === 'none'), right = changes.filter(i => i.got === i.wanted).length, wrong = others.filter(i => i.got !== 'none').length;
times.sort((a, b) => a - b);
console.log(JSON.stringify({changes: `${right}/${changes.length}`, takenForOne: `${wrong}/${others.length}`, tokens: used, ms: {middle: times[times.length >> 1], longest: times.at(-1)}}));
if (right < changes.length * 0.9 || wrong > 1) process.exitCode = 1;

// One question to the model: no tools, no Session, no history of its own. Its
// use is counted as background usage under the `source` of the message.
import {randomUUID} from 'node:crypto';

const TIMEOUT_MS = 60000, MAX_TOKENS = 2048;
export const localTime = (ms, timeZone) => new Intl.DateTimeFormat('zh-CN', {timeZone, month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).format(ms);

export async function ask({llm, route}, {system, lines, source, signal}) {
  const message = {id: randomUUID(), role: 'user', source: {kind: source}, content: [{type: 'text', text: lines.filter(line => typeof line === 'string').join('\n')}]};
  let output = '', finish;
  for await (const chunk of llm.stream({...route(), system, messages: [message], maxTokens: MAX_TOKENS, signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)])})) {
    if (chunk.type === 'text-delta') output += chunk.text;
    else if (chunk.type === 'tool-call-delta') throw Error('The answer asked for a tool');
    else if (chunk.type === 'finish') finish = chunk.reason;
  }
  if (finish?.kind !== 'stop') throw Error('The answer is incomplete');
  return output;
}

/** The one JSON object of an answer. */
export function objectIn(output) {
  const found = /\{[\s\S]*\}/.exec(output);
  if (!found) throw Error('No JSON object in the answer');
  return JSON.parse(found[0]);
}

export const recentTalk = (lines, timeZone) => (lines.length ? ['最近的聊天：', ...lines.map(l => `[${localTime(l.at, timeZone)}] ${l.who === 'user' ? '用户' : '你'}：${l.text}`)] : ['没有最近的聊天。']);

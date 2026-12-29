import test from 'node:test';
import assert from 'node:assert/strict';
import {Interaction} from '../packages/interaction-policy/policy.mjs';
import {VoiceReplies, aloud, sayable} from '../packages/character-media/replies.mjs';
import {MODES, wishIn, wishPrompt} from '../packages/character-media/wishes.mjs';
import {sentences} from './fixtures/voice-wishes.mjs';

const agent = {id: 'a', status: 'running', cancel() {}, followup() {}, steer() {}};
function replies({mode = 'follow', ready = true, answer = 'none', current = true, random = () => 1} = {}) {
  const logs = [], asked = [], said = [], speaking = {now: mode, ready: () => ready, mode: () => speaking.now, setMode: m => { speaking.now = m; }, record: async words => { said.push(words); return {message: {voice: words}, done() { said.push('removed'); }}; }};
  const voice = new VoiceReplies({speaking, isCurrent: () => current, random, log: text => logs.push(text)});
  const ask = async (system, question) => { asked.push({system, question}); const next = Array.isArray(answer) ? answer.shift() : answer; if (next instanceof Error) throw next; return next; };
  return {speaking, logs, asked, said, heard: (text, spoken = false) => voice.heard({agent, text, voice: spoken, ask})};
}
const settled = () => new Promise(resolve => setImmediate(resolve));

test('what is said: the words without what the character does, and only what makes sense to hear', () => {
  assert.equal(aloud('*歪了歪头* 好的，**马上**去😀\n*笑*'), '好的，马上去'); assert.equal(aloud('你*一定*要来'), '你一定要来', 'a stressed word is part of the sentence');
  for (const text of ['好的，马上去', '第一次一共花了 3.5 万\n3.5 万不算多', '# 号是井号键', '我 - 你']) assert.equal(sayable(text), text !== '# 号是井号键', text);
  for (const text of ['看 https://a.b/c', '- 买菜\n- 做饭', '1. 买菜\n2. 做饭', '1、买菜', '运行 `ls`', '[这里](a.md)', '| a | b |', '> 引用', '*点头*', '😀', '…', '长'.repeat(201)]) assert.equal(sayable(text), false, text);
  assert.equal(sayable('长'.repeat(61), 60), false);
});
test('which answers may be spoken, by setting', () => {
  const plan = (mode, spoken, random) => replies({mode, random: () => random}).heard('在吗', spoken), short = '在的', longer = '在'.repeat(100);
  for (const mode of ['off', 'asked']) for (const spoken of [true, false]) assert.equal(plan(mode, spoken, 0), undefined, mode);
  assert.equal(plan('follow', false, 0), undefined); assert(plan('follow', true, 1).fits(longer));
  assert.equal(plan('random', false, 0.9), undefined); const sometimes = plan('random', false, 0); assert(sometimes.fits(short)); assert(!sometimes.fits(longer), 'unasked, only a short one'); assert(plan('random', true, 0.9).fits(longer));
  assert(plan('always', false, 1).fits(longer));
  assert.equal(replies({ready: false}).heard('在吗', true), undefined, 'no voice here');
  const other = replies({current: false, answer: 'off'}); assert.equal(other.heard('别发语音', true), undefined); assert.equal(other.asked.length, 0, 'only the Owner decides');
});
test('a wish about voice changes the setting, whatever the character says, and counts for the same answer', async () => {
  const r = replies({answer: 'off'}), plan = r.heard('以后别发语音了', true); assert.equal(await plan.record('*点头* 好'), undefined, 'he spoke, but asked for text'); assert.equal(r.speaking.now, 'off'); assert.deepEqual(r.said, []);
  const kept = replies(), spoken = kept.heard('你好', true); assert.deepEqual((await spoken.record('*点头* 你好')).message, {voice: '你好'}); assert.equal(kept.speaking.now, 'follow');
  const back = replies({answer: 'always', mode: 'off'}); back.heard('以后都用语音'); await settled(); assert.equal(back.speaking.now, 'always'); assert.equal(back.logs.length, 1); back.heard('对，都用语音'); await settled(); assert.equal(back.logs.length, 1, 'nothing to change');
  const second = replies(); second.heard('你刚才那条语音吓我一跳'); second.heard('还是别发了'); await settled(); await settled(); assert.match(second.asked[1].question, /上一条消息：你刚才那条语音吓我一跳/); assert.match(second.asked[1].system, /现在的习惯是 follow/);
  const silent = replies(); silent.heard('  '); await settled(); assert.equal(silent.asked.length, 0);
});
test('an answer that is not one of the settings changes nothing; a failed question is asked once more', async () => {
  for (const [answer, mode] of [['off', 'off'], [' Off.\n', 'off'], ['`random`', 'random'], ['none', undefined], ['', undefined], ['turn it off', undefined], ['off random', undefined], ['关闭', undefined]]) assert.equal(wishIn(answer), mode, answer);
  const once = replies({answer: [Error('busy'), 'off']}); once.heard('别发语音了'); await settled(); await settled(); assert.equal(once.speaking.now, 'off');
  const never = replies({answer: [Error('busy'), Error('busy'), 'off']}); never.heard('别发语音了'); await settled(); await settled(); assert.equal(never.speaking.now, 'follow'); assert.match(never.logs[0], /could not be read/); assert(!never.logs[0].includes('别发'), 'no words of the user in the log');
  for (const mode of MODES) assert(wishPrompt('off').includes(mode + '：')); assert(sentences.every(([, wanted]) => wanted === 'none' || MODES.includes(wanted)));
});

/** One turn of the reply policy with a transport that records what goes out. */
function turn({plan, fail, config} = {}) {
  let time = 0, id = 0, revision = 0; const timers = new Map(), sent = [], heard = [], clock = {now: () => time, set(fn, ms) { timers.set(++id, {fn, at: time + ms}); return id; }, clear: i => timers.delete(i)};
  const policy = new Interaction(agent, {hangOnMs: 8000, throttleMs: 10, ...config}, clock, undefined, undefined, message => { heard.push(message); return plan; });
  policy.bind({key: agent, requireIngress: true, sendText: async (message, meta) => { sent.push(message); if (fail && typeof message !== 'string') throw Object.assign(Error('x'), {delivery: fail}); meta.onSent?.(); }});
  const event = (type, data = {}) => policy.event({type, data}), advance = async ms => { time += ms; for (const [k, t] of [...timers]) if (t.at <= time) { timers.delete(k); t.fn(); } await policy.idle(); };
  policy.admitInput({id: 'm', source: {kind: 'user'}}, {text: '在吗', voice: true}); event('turn/start', {turn: 1}); event('user/message', {turn: 1, message: {id: 'm', source: {kind: 'user'}, content: []}}); policy.frame({type: 'start', attemptId: 1, revision: ++revision});
  return {policy, sent, heard, advance, event, chunk: text => policy.frame({type: 'chunk', attemptId: 1, revision: ++revision, chunk: {type: 'text-delta', text}}), end: (text, ...calls) => event('assistant/message', {turn: 1, message: {content: [{type: 'text', text}, ...calls]}})};
}
const speaker = (made = {}) => { const log = []; return {log, fits: text => sayable(text), record: async text => { log.push(text); return made && {message: {voice: text}, done: () => log.push('removed')}; }}; };

test('an answer is held back and goes out as one voice, without the text', async () => {
  const plan = speaker(), t = turn({plan}); assert.deepEqual(t.heard.map(({text, voice}) => [text, voice]), [['在吗', true]]);
  t.chunk('在的，'); await t.advance(20); t.chunk('怎么了？'); await t.advance(20); assert.deepEqual(t.sent, []); t.end('在的，怎么了？'); await t.policy.idle();
  assert.deepEqual(t.sent, [{voice: '在的，怎么了？'}]); assert.deepEqual(plan.log, ['在的，怎么了？', 'removed']);
});
test('no sound, or a voice that certainly did not go out: the text follows; one that may have arrived is not repeated', async () => {
  const none = turn({plan: speaker(null)}); none.end('在的'); await none.policy.idle(); assert.deepEqual(none.sent, ['在的']);
  const broken = turn({plan: {fits: () => true, record: async () => { throw Error('x'); }}}); broken.end('在的'); await broken.policy.idle(); assert.deepEqual(broken.sent, ['在的']);
  for (const [fail, sent] of [['not-sent', [{voice: '在的'}, '在的']], ['unknown', [{voice: '在的'}]], ['partial', [{voice: '在的'}]]]) { const plan = speaker(), t = turn({plan, fail}); t.end('在的'); await t.policy.idle(); assert.deepEqual(t.sent, sent, fail); assert.equal(plan.log.at(-1), 'removed'); }
});
test('what is too long or written streams as text; words before a tool stay text, the answer is spoken', async () => {
  const long = '这是一段很长的说明，讲清楚来龙去脉。\n\n'.repeat(60), t = turn({plan: speaker()}); for (let i = 0; i < long.length; i += 100) { t.chunk(long.slice(i, i + 100)); await t.advance(20); }
  assert(t.sent.length, 'it does not wait for the end'); t.end(long); await t.policy.idle(); assert(t.sent.every(m => typeof m === 'string')); assert.equal(t.sent.join(''), long);
  const tool = turn({plan: speaker()}); tool.end('我查一下', {type: 'tool-call'}); tool.event('tool/call', {turn: 1, callId: 'c'}); tool.event('tool/result', {turn: 1, message: {source: {callId: 'c'}}}); tool.end('明天有雨'); await tool.policy.idle(); assert.deepEqual(tool.sent, ['我查一下', {voice: '明天有雨'}]);
  const plain = turn(); plain.end('在的'); await plain.policy.idle(); assert.deepEqual(plain.sent, ['在的'], 'without a voice nothing changes');
});
test('a reply is either one voice or text from the start, also where bubbles are short', async () => {
  const config = {chatMaxChars: 20, bubbleTargetChars: 100}, text = '先说一下事情的来龙去脉。\n\n'.repeat(12), stream = async t => { for (let i = 0; i < text.length; i += 20) { t.chunk(text.slice(i, i + 20)); await t.advance(20); } };
  const held = turn({plan: speaker(), config}); await stream(held); assert.deepEqual(held.sent, []); held.end(text); await held.policy.idle(); assert.deepEqual(held.sent, [{voice: text}]);
  // It becomes speakable only after a part was shown, as when what the character does is closed with an asterisk.
  let ended = false; const late = turn({plan: {...speaker(), fits: () => ended}, config}); await stream(late); assert(late.sent.length); ended = true; late.end(text); await late.policy.idle(); assert.equal(late.sent.join(''), text);
});
test('stopped while the voice is made: nothing goes out and no file stays', async () => {
  let go; const log = [], t = turn({plan: {fits: () => true, record: () => new Promise(resolve => { go = () => resolve({message: {voice: 'x'}, done: () => log.push('removed')}); })}});
  t.end('在的'); await settled(); t.policy.stopOutput(); go(); await settled(); await settled(); assert.deepEqual(t.sent, []); assert.deepEqual(log, ['removed']);
});

test('a typed reply respects the new limit and uses a single draw even after classifying a change', async () => {
  for (const [answer, draw, length, expected] of [['follow',0,2,false],['random',0.8,2,false],['random',0,61,false],['random',0,60,true]]) {
    let rolls=0;
    const r=replies({mode:'always',answer,random:()=>{rolls++;return draw;}});
    const plan=r.heard('以后跟我一样'), text='好'.repeat(length);
    const made=await plan.record(text);
    assert.equal(!!made,expected); assert.equal(plan.fits(text),expected);
    assert.equal(rolls,answer==='random'?1:0); made?.done();
  }
});

test('stale agents cannot retry, change preferences, speak or supply context for the next session', async () => {
  for (const failed of [true,false]) {
    let active=agent, calls=0; const questions=[], gate=Promise.withResolvers(), {speaking,said}=replies({mode:'always'});
    const service=new VoiceReplies({speaking,isCurrent:a=>active===a});
    const plan=service.heard({agent,voice:true,text:'旧会话',ask:()=>{calls++;return gate.promise;}});
    await settled(); active={...agent};
    service.heard({agent:active,voice:false,text:'新会话',ask:async (_,q)=>{questions.push(q);return 'none';}});
    await settled(); assert.equal(questions.length,1);assert.doesNotMatch(questions[0],/旧会话/);
    if(failed)gate.reject(Error('stale'));else gate.resolve('off');
    assert.equal(await plan.record('旧回答'),undefined);await settled();
    assert.deepEqual([calls,speaking.now,said],[1,'always',[]]);
  }
});

test('stop releases a pending reply promptly and a changed preference cancels queued audio',async () => {
  const {speaking}=replies({mode:'always'}), service=new VoiceReplies({speaking,isCurrent:()=>true});
  const heard=ask=>service.heard({agent,text:'改一下',voice:false,ask});
  const made=await heard(async()=>'none').record('在的');
  const gate=Promise.withResolvers(), control=new AbortController();
  const pending=heard(()=>gate.promise).record('好的',control.signal);
  control.abort();await settled();
  assert.equal(await Promise.race([pending,'pending']),undefined);
  gate.resolve('follow');await settled();assert.equal(made.signal.aborted,true);made.done();
});

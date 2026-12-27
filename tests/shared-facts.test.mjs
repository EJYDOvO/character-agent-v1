// Facts the Owner lets every character know. Each character keeps its own
// memory database; only what the Owner shared is in the common one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LayeredMemory} from '../packages/character-memory-core/layered.mjs';
import {SharedFacts} from '../packages/character-memory-core/shared.mjs';
import {processJobs} from '../packages/character-memory-core/extraction.mjs';
import {shareEvidence, sharePermission} from '../packages/character-identity/confirmation.mjs';

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-facts-')), file = path.join(dir, 'account/shared-memory.sqlite'), open = [];
  t.after(() => { for (const x of [...open]) try { x.close(); } catch { /* closed by the test */ } fs.rmSync(dir, {recursive: true, force: true}); });
  // One process per character, as a switch leaves it: the other database is not open.
  const character = (name, {principal = 'owner', ...options} = {}) => {
    const c = {sessionId: 's-' + name}, shared = 'shared' in options ? options.shared : new SharedFacts(file);
    const store = new LayeredMemory(path.join(dir, name + '.sqlite'), (h, a) => { if (h !== c || !['read', 'write'].includes(a)) throw Error('Unauthorized'); return {principalId: principal, namespaceId: name, projectId: 'p', agentId: 'a', memoryMode: 'character'}; }, {shared, ...options});
    let n = Date.now() % 1e6;
    const say = text => { const e = {sessionId: c.sessionId, eventSeq: ++n, messageId: name + n, text, origin: 'direct_user'}; store.noteInput(c, e); return e; };
    const tell = (text, extra = {}) => { const e = say(text); return store.remember(c, {kind: 'semantic', statement: text, ...extra}, {...e, text: undefined, quote: text}); };
    const share = (row, category = 'basic') => store.share(c, row.id, {category, source: say('所有角色都记住')});
    const it = {c, store, say, tell, share, seen: async query => (await store.recallAsync(c, query)).filter(r => r.shared), close() { store.close(); open.splice(open.indexOf(it), 1); }};
    open.push(it); return it;
  };
  return {file, character};
}
const raw = file => fs.readdirSync(path.dirname(file)).map(f => fs.readFileSync(path.join(path.dirname(file), f)).toString('latin1')).join('');

test('a shared fact reaches the other character as told, not lived, and nothing else does', async t => {
  const w = world(t), a = w.character('ayla'); a.tell('MARK-PRIVATE 我昨天和朋友吵架了'); const row = a.tell('我对花生过敏');
  const fact = a.share(row); assert.deepEqual([fact.category, fact.sourceCharacterId, fact.sourceMemoryId, fact.sourceRevision], ['basic', 'ayla', row.id, 1]);
  assert.equal(a.share(row).id, fact.id, 'sharing twice keeps one entry');
  assert.deepEqual((await a.store.recallAsync(a.c, '花生')).map(r => r.id), [fact.id], 'its own character sees it once'); a.say('花生'); assert.equal(a.store.context(a.c).split('我对花生过敏').length, 2); a.close();
  const b = w.character('boris'); b.say('晚上吃什么');
  const text = b.store.context(b.c); assert.match(text, /我对花生过敏/); assert.match(text, /不是你亲历/); assert.match(text, /ayla/);
  assert.deepEqual((await b.seen('花生')).map(r => [r.id, r.statement, r.from]), [[fact.id, '我对花生过敏', 'ayla']]);
  assert(!(text + JSON.stringify(await b.store.recallAsync(b.c, 'MARK-PRIVATE 朋友'))).includes('MARK-PRIVATE')); assert(!raw(w.file).includes('MARK-PRIVATE'));
  assert.deepEqual(b.store.recall(b.c, '花生'), [], 'background extraction sees the character\'s own memories only');
  assert.throws(() => b.store.get(b.c, row.id), /unavailable/); assert.throws(() => b.store.forget(b.c, fact.id, 1), /unavailable/);
});

test('withdrawing works from any character and is gone for good', async t => {
  const w = world(t), a = w.character('ayla'), row = a.tell('我对花生过敏'), fact = a.share(row); a.close();
  let b = w.character('boris'); assert.equal(b.store.unshare(b.c, fact.id).revoked, true); assert.throws(() => b.store.unshare(b.c, fact.id), /unavailable/i);
  assert.equal(b.store.context(b.c), ''); assert.deepEqual(await b.seen('花生'), []); b.close();
  assert(!raw(w.file).includes('花生') && !raw(w.file).includes(Buffer.from('花生').toString('latin1')), 'the text itself is erased');
  const a2 = w.character('ayla'); assert.deepEqual(await a2.seen('花生'), []); assert.equal(a2.store.get(a2.c, row.id).statement, '我对花生过敏', 'its own memory stays until it is forgotten');
  a2.share(row); a2.close(); b = w.character('boris'); assert.equal((await b.seen('花生')).length, 1, 'the Owner may share it again');
});

test('a shared copy never outlives its source: forget, correct, expiry, merge', async t => {
  const w = world(t);
  for (const [name, change] of Object.entries({
    forget: (s, c, r) => s.forget(c, r.id, r.revision),
    correct: (s, c, r, say) => { const e = say('我对花生不过敏'); s.correct(c, r.id, '我对花生不过敏', r.revision, {...e, text: undefined, quote: e.text}); },
  })) {
    const a = w.character(name), r = a.tell('我对花生过敏'); a.share(r); change(a.store, a.c, r, a.say); a.close();
    const b = w.character('boris'); assert.deepEqual(await b.seen('花生'), [], name); assert.equal(b.store.context(b.c), ''); b.close();
  }
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const a = w.character('expiry'), r = a.tell('我这周在上海出差', {expiresAt: new Date(Date.now() + 60_000).toISOString()}); a.share(r); a.close();
  const b = w.character('boris'); assert.equal((await b.seen('上海')).length, 1); t.mock.timers.tick(60_001); assert.deepEqual(await b.seen('上海'), [], 'expires while its character is not running'); b.close(); t.mock.timers.reset();
  const m = w.character('merge'), one = m.tell('我平时喜欢在早上八点喝一杯热咖啡再开始工作哦'), two = m.tell('我平时喜欢在早上八点喝一杯热咖啡再开始工作哦。'); m.share(two);
  m.store.merge(m.c, one.id, two.id, one.revision, two.revision); assert.deepEqual((await m.seen('咖啡')).map(x => x.statement), [two.statement], 'a merge keeps it shared, in the words that were allowed');
  const kept = m.store.get(m.c, one.id); m.store.forget(m.c, one.id, kept.revision); assert.deepEqual(await m.seen('咖啡'), []);
});

test('a failed change keeps the shared copy, and an interrupted one is settled on return', async t => {
  const w = world(t), a = w.character('ayla'), r = a.tell('我对花生过敏'); a.share(r);
  assert.throws(() => a.store.forget(a.c, r.id, 9), /Revision/); assert.equal((await a.seen('花生')).length, 1);
  a.store.confirm(a.c, r.id, r.revision, {...a.say('确认'), quote: 'x'}); assert.equal((await a.seen('花生')).length, 1, 'confirming does not change the fact');
  a.store.db.prepare("UPDATE memories SET status='forgotten',statement='' WHERE id=?").run(r.id); // written, but never told to the shared file
  assert.equal(a.store.context(a.c), ''); a.close(); const b = w.character('boris'); assert.deepEqual(await b.seen('花生'), []);
});

test('only plain facts of the same Owner can be shared, within limits', async t => {
  const w = world(t), a = w.character('ayla'), r = a.tell('我对花生过敏'), source = a.say('所有角色都记住');
  assert.throws(() => a.store.share(a.c, r.id, {category: 'secret', source}), /category/i); assert.throws(() => a.store.share({...a.c}, r.id, {category: 'basic', source}), /Unauthorized/);
  assert.throws(() => a.store.share(a.c, r.id, {category: 'basic', source: {...source, origin: 'inference'}}), /Owner/);
  assert.throws(() => a.store.share(a.c, a.tell('长'.repeat(301)).id, {category: 'basic', source}), /300/);
  const e1 = a.say('我们第一次一起修好了那台旧服务器'), e2 = a.say('我们又一起修好了新的那台服务器'); for (const e of [e1, e2]) a.store.enqueue(a.c, e);
  const input = a.store.consolidationInput(a.c), refs = input.events.filter(e => /一起修好/.test(e.text)).map(e => ({id: e.id, quote: e.text}));
  assert.equal(a.store.applyConsolidation(a.c, input, {memories: [{purpose: 'relationship', kind: 'episodic', statement: '我们经常一起修服务器。', evidence: refs}]}).saved, 1);
  const bond = a.store.browse(a.c, {query: '经常一起'}).items[0]; assert.equal(bond.purpose, 'relationship'); assert.throws(() => a.store.share(a.c, bond.id, {category: 'basic', source}), /relationship/);
  for (let i = 0; i < 50; i++) a.share(a.tell(`编号 ${i} 的长期偏好说明`), 'preference');
  assert.throws(() => a.share(r), /50/); a.say('编号 37'); assert(a.store.context(a.c).length < 6000);
  assert.equal((await a.seen('编号 37'))[0].statement, '编号 37 的长期偏好说明'); a.close();
  const other = w.character('ayla2', {principal: 'someone-else'}); assert.deepEqual(await other.seen('编号'), []); assert.equal(other.store.context(other.c), '');
});

test('without a shared file nothing changes', async t => {
  const w = world(t), a = w.character('ayla', {shared: undefined}), r = a.tell('我对花生过敏');
  assert.equal(a.store.sharing, false); assert.throws(() => a.share(r), /not enabled/); assert.deepEqual(await a.seen('花生'), []);
});

test('a message is the exact request only when it is one plain request with exactly this fact; otherwise the question shows it as well', () => {
  const memory = {id: 'm', statement: '我对花生过敏。'}, input = text => ({origin: 'direct_user', receivedAt: 1000, sessionId: 's', eventSeq: 1, messageId: 'q', text});
  const ok = (text, fact = memory) => shareEvidence(input(text), fact, 2000), unclear = {code: 'SHARE_UNCLEAR'};
  for (const text of ['所有角色都记住：我对花生过敏', '所有角色都记住，我对花生过敏！', '我对花生过敏，让其他角色也知道', '共享给别的角色：我对花生过敏。', '请告诉所有角色：我对花生过敏']) assert.equal(ok(text).messageId, 'q', text);
  for (const [why, text] of Object.entries({
    another: '所有角色都记住：我喜欢蓝色。我对花生过敏，这件事仅限你知道。', together: '所有角色都记住：我喜欢蓝色，我对花生过敏', partly: '我对花生过敏，我喜欢蓝色，后面这个让所有角色都知道',
    named: '把这个告诉所有角色', longer: '所有角色都记住：我对花生过敏是装的', twice: '所有角色都记住：我对花生过敏，我对花生过敏',
    not: '不要让所有角色都知道我对花生过敏', notAfter: '我对花生过敏，别告诉其他角色', rather: '所有角色都记住：我对花生过敏，算了还是别了', none: '我对花生过敏',
    question: '所有角色都记住：我对花生过敏？', asked: '所有角色都记住我对花生过敏了吗', known: '我对花生过敏，所有角色都知道',
    quoted: '“所有角色都记住：我对花生过敏”', told: '小明说：所有角色都记住：我对花生过敏', condition: '如果我住院，所有角色都记住：我对花生过敏', someone: '让 Boris 知道我对花生过敏', around: '所有角色都：我对花生过敏：记住'})) assert.throws(() => ok(text), unclear, why);
  assert.throws(() => ok('所有角色都记住：我喜欢蓝色', {statement: '我周五去复诊'}), unclear); assert.throws(() => ok('所有角色都记住：', {statement: '。'}), unclear);
  assert.throws(() => shareEvidence({...input('所有角色都记住：我对花生过敏'), origin: 'inference'}, memory, 2000), unclear); assert.throws(() => shareEvidence(undefined, memory, 2000), unclear);
  assert.throws(() => shareEvidence(input('所有角色都记住：我对花生过敏'), memory, 700000), unclear); assert.throws(() => shareEvidence(input('所有角色都记住：我对花生过敏'), memory, 500), unclear);
});

test('no wording in the chat shares anything: the Owner sees text, audience and end, and only a plain yes counts', async () => {
  const memory = {id: 'm', revision: 2, statement: '我对花生过敏', expires_at: null}, end = '2030-01-01T00:00:00.000Z', asked = [];
  const ask = value => async text => { asked.push(text); return value; }, input = text => ({origin: 'direct_user', receivedAt: Date.now(), sessionId: 's', eventSeq: 1, messageId: 'q', text});
  // Limits, conditions, exceptions, denials, several facts, and the plainest request there is.
  for (const statement of ['我在杭州限时共享一天', '本周我在上海', '我出差到周五截止', '永久记住我喜欢蓝色', '我住院时才能说我对花生过敏', '除了 Boris 都可以知道我喜欢蓝色', '我不想让人知道我周五去复诊', '我喜欢蓝色我周五去复诊', '我喜欢蓝色']) {
    asked.length = 0; await assert.rejects(sharePermission(input('所有角色都记住：' + statement), {...memory, statement}, ask('rejected')), /Owner 拒绝了/, statement); assert.equal(asked.length, 1, statement); assert(asked[0].includes(statement) && asked[0].includes('你的全部角色') && asked[0].includes('长期有效') && asked[0].includes('不会自动生效'), statement);
    assert(!asked[0].includes('你刚才说的是'), 'the request is nothing but this text');
  }
  for (const value of ['cancelled', 'unavailable', undefined]) await assert.rejects(sharePermission(input('x'), memory, ask(value)), e => /没有得到 Owner 的回答/.test(e.message) && !e.message.includes('拒绝'), `${value}: no answer is not a refusal`);
  asked.length = 0; const given = await sharePermission(input('这周之内让大家知道我对花生过敏'), memory, ask('allowed-once'), {until: end, category: 'basic'});
  assert.deepEqual([given.origin, given.channel, given.quote, given.grant], ['direct_user', 'native-approval', asked[0], {memoryId: 'm', revision: 2, statement: '我对花生过敏', category: 'basic', until: end}]);
  assert(asked[0].includes(new Date(end).toLocaleString('zh-CN', {dateStyle: 'full', timeStyle: 'medium'})) && /星期/.test(asked[0]) && !asked[0].includes('长期有效')); assert(asked[0].includes('“这周之内让大家知道我对花生过敏”'), 'other words of the Owner are shown beside the proposal');
  await assert.rejects(sharePermission(input('所有角色都记住：我对花生过敏'), memory), /\/character\//, 'without an approval there is still the page');
});

test('the end is a field that takes effect: the earlier one of the permission and the memory; earlier at any time, later only with a new yes', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.parse('2030-01-01T00:00:00Z')});
  const w = world(t), a = w.character('ayla'), hours = n => new Date(Date.now() + n * 3600000).toISOString(), ends = () => a.store.sharedFacts(a.c).map(f => f.expiresAt);
  const allow = (row, until, over = {}) => { const {memory, until: end} = a.store.shareable(a.c, row.id, {category: 'basic', until}); return {revision: memory.revision, category: 'basic', until, source: {...a.say('好'), channel: 'native-approval', grant: {memoryId: row.id, revision: memory.revision, statement: memory.statement, category: 'basic', until: end, ...over}}}; };
  const row = a.tell('我在杭州'), week = a.tell('我本周值班', {expiresAt: hours(5)});
  for (const until of ['tomorrow', '2030-01-05', '2030-01-05T10:00', hours(-1), '', 5]) assert.throws(() => a.store.shareable(a.c, row.id, {category: 'basic', until}), /until must be/, String(until));
  assert.equal(a.store.share(a.c, row.id, allow(row, '2030-01-02T08:00:00+08:00')).expiresAt, hours(24)); assert.equal(a.store.share(a.c, week.id, allow(week, hours(48))).expiresAt, hours(5), 'not longer than its source'); assert.equal(a.store.share(a.c, week.id, allow(week, 'forever')).expiresAt, hours(5));
  // Nothing but what the Owner saw: another text, revision, category or end.
  for (const over of [{memoryId: week.id}, {revision: 9}, {statement: '我在上海'}, {category: 'work'}, {until: null}]) assert.throws(() => a.store.share(a.c, row.id, allow(row, hours(12), over)), /not what the Owner agreed/, JSON.stringify(over));
  const known = until => !!a.store.shareable(a.c, row.id, {category: 'basic', until}).known; assert.deepEqual([known(hours(12)), known(hours(24)), known(hours(25)), known('forever')], [true, true, false, false], 'only an earlier end needs no question');
  assert.equal(a.store.shortenShared(a.c, row.id, {category: 'basic', until: hours(12)}).expiresAt, hours(12)); assert.throws(() => a.store.shortenShared(a.c, row.id, {category: 'basic', until: 'forever'}), /Nothing to shorten/); assert.deepEqual(ends().sort(), [hours(5), hours(12)]);
  // Confirmed, restored, merged into a lasting one or said again: the end stays.
  const now = () => a.store.get(a.c, row.id); a.store.confirm(a.c, row.id, 1, {...a.say('确认'), quote: 'x'}); a.store.restoreRevision(a.c, row.id, 1, now().revision, {...a.say('恢复'), quote: 'x'}); a.tell('我在杭州'); assert.deepEqual(ends().sort(), [hours(5), hours(12)]);
  a.close(); const b = w.character('boris'); assert.equal(b.store.sharedFacts(b.c).length, 2); t.mock.timers.tick(12 * 3600000); assert.deepEqual(b.store.sharedFacts(b.c), [], 'it ends under another character as well'); b.close();
  const back = w.character('ayla'); assert.deepEqual(back.store.sharedFacts(back.c), []); assert.equal(back.store.get(back.c, row.id).statement, '我在杭州', 'its own memory stays');
});

test('an earlier end that comes back counts, a later one needs a new yes; what has ended leaves no text behind', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const w = world(t), a = w.character('ayla'), later = n => new Date(Date.now() + n * 60000).toISOString(), facts = () => a.store.sharedFacts(a.c).map(f => [f.text, f.expiresAt]);
  const change = (id, set, ...values) => { a.store.db.prepare(`UPDATE memories SET ${set},revision=revision+1 WHERE id=?`).run(...values, id); a.store.snapshot(id); return a.store.get(a.c, id); };
  const back = (row, to) => a.store.restoreRevision(a.c, row.id, to, a.store.get(a.c, row.id).revision, {...a.say('恢复'), quote: 'x'});
  const end = later(5), one = a.tell('我周五要去医院复诊', {expiresAt: end}); a.share(change(one.id, 'expires_at=?', null)); assert.deepEqual(facts(), [['我周五要去医院复诊', null]]);
  back(one, 1); assert.deepEqual(facts(), [['我周五要去医院复诊', end]], 'an earlier end counts');
  t.mock.timers.tick(5 * 60000); assert.deepEqual(facts(), []); assert(!raw(w.file).includes('复诊') && !raw(w.file).includes(Buffer.from('复诊').toString('latin1')), 'erased when it ends');
  const two = a.tell('我在读研究生', {expiresAt: later(5)}); a.share(two); a.share(change(two.id, 'expires_at=?', null)); assert.deepEqual(facts(), [['我在读研究生', null]], 'allowed again, now without an end');
});

test('permission is for one revision of one fact', t => {
  const w = world(t), a = w.character('ayla'), r = a.tell('我对花生过敏'), source = a.say('所有角色都记住：我对花生过敏');
  const now = a.store.confirm(a.c, r.id, r.revision, {...a.say('确认'), quote: 'x'});
  assert.throws(() => a.store.share(a.c, r.id, {category: 'basic', source, revision: r.revision}), /Revision conflict/); assert.deepEqual(a.store.sharedFacts(a.c), []);
  assert.throws(() => a.store.shareable(a.c, r.id, {category: 'basic', revision: r.revision}), /Revision conflict/);
  assert.equal(a.store.share(a.c, r.id, {category: 'basic', source, revision: now.revision}).sourceRevision, now.revision);
});

const LONG = '我每周都会在早上八点坐地铁到公司，下午六点离开办公室去买蔬菜和水果，晚上回家后会花半小时整理明天要用的会议材料';
test('a merge never shows more, to more characters or for longer than what was shared', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const w = world(t), hours = n => new Date(Date.now() + n * 3600000).toISOString(), other = LONG + '复诊'; let n = 0;
  // [kept text, its expiry, shared until], [removed …], what every character sees afterwards. `false`: private.
  const cases = {
    'private kept, more words': [[other, null, false], [LONG, null, null], []],
    'private kept, same words': [[LONG + '。', null, false], [LONG, null, null], [[LONG, null]]],
    'private kept, lasting; shared for a while': [[LONG + '。', null, false], [LONG, 1, 1], [[LONG, 1]]],
    'private kept, ends first': [[LONG + '。', 1, false], [LONG, 5, 5], [[LONG, 1]]],
    'shared kept, private removed': [[LONG, 2, 2], [other, null, false], [[LONG, 2]]],
    'both shared, the kept one ends first': [[LONG, 1, 1], [LONG + '。', null, null], [[LONG, 1]]],
    'both shared, the removed one ends first': [[LONG, null, null], [LONG + '。', 1, 1], [[LONG, null]]],
  };
  for (const [name, [kept, gone, seen]] of Object.entries(cases)) for (const background of [false, true]) {
    const a = w.character('m' + ++n), [one, two] = [kept, gone].map(([text, end, shared]) => { const r = a.tell(text, end === null ? {} : {expiresAt: hours(end)}); if (shared !== false) a.share(r); return r; }), expected = seen.map(([text, end]) => [text, end === null ? null : hours(end)]);
    if (background) {
      const e = a.say('今天的会议材料整理完了吗'), id = a.store.enqueue(a.c, e), job = a.store.db.prepare('SELECT * FROM extraction_jobs WHERE id=?').get(id);
      const [result] = await processJobs(a.store, {forSession: () => a.c}, [job], async ({existing}) => { assert(existing.length >= 2); return JSON.stringify({memories: [], merges: [{keep: one.id, remove: two.id}]}); }); assert.equal(result.merged, 1, name);
    } else a.store.merge(a.c, one.id, two.id, one.revision, two.revision);
    const facts = x => x.store.sharedFacts(x.c).map(f => [f.text, f.expiresAt]); assert.deepEqual(facts(a), expected, name); a.close();
    const b = w.character('boris'); assert.deepEqual(facts(b), expected, name + ', seen by the other character');
    b.say('会议材料'); const all = b.store.context(b.c) + JSON.stringify(await b.store.recallAsync(b.c, '会议材料')); assert(!all.includes('复诊'), name);
    for (const f of b.store.sharedFacts(b.c)) b.store.unshare(b.c, f.id); b.close();
    const back = w.character('m' + n); assert.deepEqual(facts(back), [], name + ': withdrawn stays withdrawn after the return'); back.close();
  }
  assert(!raw(w.file).includes('复诊') && !raw(w.file).includes(Buffer.from('复诊').toString('latin1')), 'private words never reached the common file');
});

test('after a merge the copy still ends with its source, and never lasts longer than allowed', async t => {
  t.mock.timers.enable({apis: ['Date'], now: Date.now()});
  const w = world(t), merged = (name, end) => { const a = w.character(name), one = a.tell(LONG + '。'), two = a.tell(LONG, end ? {expiresAt: new Date(Date.now() + end).toISOString()} : {}); a.share(two); a.store.merge(a.c, one.id, two.id, one.revision, two.revision); return {...a, row: a.store.get(a.c, one.id)}; };
  const seen = () => { const b = w.character('boris'), list = b.store.sharedFacts(b.c).length; b.close(); return list; };
  let a = merged('forget'); assert.equal(seen(), 1); a.store.forget(a.c, a.row.id, a.row.revision); assert.equal(seen(), 0);
  a = merged('correct'); const e = a.say('我改成骑车上班了'); a.store.correct(a.c, a.row.id, '我改成骑车上班了', a.row.revision, {...e, text: undefined, quote: e.text}); assert.equal(seen(), 0);
  a = merged('until', 60000); assert.equal(seen(), 1); t.mock.timers.tick(60001); assert.equal(seen(), 0); assert.deepEqual(a.store.sharedFacts(a.c), [], 'the memory lasts, the permission does not');
  assert.equal(a.share(a.row).expiresAt, null, 'a new permission is for the memory as it is now'); assert.equal(seen(), 1);
  // Going back to an older revision may bring back a later end; what was shared keeps the one it was allowed with.
  const r = a.store.get(a.c, a.row.id), end = new Date(Date.now() + 3600000).toISOString(); a.store.unshare(a.c, a.store.sharedFacts(a.c)[0].id);
  a.store.db.prepare('UPDATE memories SET expires_at=?,revision=revision+1 WHERE id=?').run(end, r.id); a.store.snapshot(r.id); a.share({...r, revision: r.revision + 1});
  a.store.restoreRevision(a.c, r.id, r.revision, r.revision + 1, {...a.say('恢复'), quote: 'x'}); assert.equal(a.store.get(a.c, r.id).expires_at, null); assert.equal(a.store.sharedFacts(a.c)[0].expiresAt, end);
});

test('a character keeps no copy of its own of what it was only told', t => {
  const w = world(t), a = w.character('ayla'); a.share(a.tell('我对花生过敏')); a.close(); const b = w.character('boris');
  const note = (text, statement) => { const e = b.say(text); return b.store.remember(b.c, {kind: 'semantic', statement}, b.store.toolSource(b.c, e.eventSeq + 1)); };
  assert.throws(() => note('晚上吃什么', '用户对花生过敏。'), /共享资料/); assert.deepEqual(b.store.recall(b.c, '花生'), []);
  assert.equal(note('晚上想喝粥', '用户晚上想喝粥。').status, 'uncertain'); assert.equal(note('提醒你，我对花生过敏', '用户对花生过敏。').status, 'uncertain', 'the Owner said it here as well');
});

test('fifty marked memories: nothing private crosses to another character, and what was withdrawn or forgotten is never recalled', async t => {
  const w = world(t), a = w.character('ayla'), kinds = ['semantic', 'episodic', 'procedural'], topics = ['花生', '猫咪', '咖啡', '爬山', '钢琴', '搬家', '牙医', '护照', '围棋', '露营'];
  const mark = i => `MARK${String(i).padStart(2, '0')}END`, all = Array.from({length: 50}, (_, i) => i);
  // Ten plain facts that get shared, thirty private ones of every kind, ten about the relationship itself.
  const rows = all.slice(0, 40).map(i => a.tell(`${mark(i)} 关于${topics[i % 10]}的第 ${i} 件事`, {kind: i < 10 ? 'semantic' : kinds[i % 3]}));
  for (const i of all.slice(40)) {
    for (const when of ['上次', '这次']) a.store.enqueue(a.c, a.say(`${mark(i)} 我们${when}一起聊${topics[i % 10]}很开心`));
    const input = a.store.consolidationInput(a.c), evidence = input.events.filter(e => e.text.includes(mark(i))).map(e => ({id: e.id, quote: e.text}));
    assert.equal(a.store.applyConsolidation(a.c, input, {memories: [{purpose: 'relationship', kind: 'episodic', statement: `${mark(i)} 我们常一起聊${topics[i % 10]}。`, evidence}]}).saved, 1, mark(i));
  }
  const facts = rows.slice(0, 10).map(row => a.share(row)); a.close();
  // Everything a character can be told or ask for, plus the pages and the files behind it.
  const seenBy = async x => { let text = ''; for (const query of ['', ...topics, ...all.map(mark)]) { x.say(query || '你好'); text += x.store.context(x.c) + JSON.stringify([await x.store.recallAsync(x.c, query), x.store.recall(x.c, query)]); } return text + JSON.stringify([x.store.browse(x.c, {}), x.store.inspectorStats(x.c)]); };
  const found = text => all.filter(i => text.includes(mark(i))), ten = all.slice(0, 10);
  const answered = async x => { const list = []; for (const i of all) if ((await x.store.recallAsync(x.c, mark(i))).some(r => r.statement.includes(mark(i)))) list.push(i); return list; };
  let b = w.character('boris'); assert.deepEqual(await answered(b), ten, 'exactly what was shared');
  assert.deepEqual(found(raw(w.file)), ten, 'the common file holds the shared ones only');
  for (const i of [0, 1, 2, 3, 4]) b.store.unshare(b.c, facts[i].id); b.close();
  let back = w.character('ayla'); for (const i of [5, 6, 7]) back.store.forget(back.c, rows[i].id, back.store.get(back.c, rows[i].id).revision); back.close();
  b = w.character('clara'); assert.deepEqual(found(await seenBy({...b, say: text => b.say(text.replace(/MARK\d\dEND/, '那件事'))})), [8, 9], 'a character that never heard of them'); assert.deepEqual(found(raw(w.file)), [8, 9]); b.close();
  back = w.character('ayla'); assert.deepEqual(await answered(back), all.filter(i => ![5, 6, 7].includes(i)), 'its own memories stay, except the forgotten ones');
});

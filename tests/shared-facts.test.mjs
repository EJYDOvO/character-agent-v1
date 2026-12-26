// Facts the Owner lets every character know. Each character keeps its own
// memory database; only what the Owner shared is in the common one.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {LayeredMemory} from '../packages/character-memory-core/layered.mjs';
import {SharedFacts} from '../packages/character-memory-core/shared.mjs';
import {shareEvidence} from '../packages/character-identity/confirmation.mjs';

function world(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-facts-')), file = path.join(dir, 'account/shared-memory.sqlite'), open = [];
  t.after(() => { for (const x of open) try { x.close(); } catch { /* closed by the test */ } fs.rmSync(dir, {recursive: true, force: true}); });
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
  m.store.merge(m.c, one.id, two.id, one.revision, two.revision); assert.deepEqual((await m.seen('咖啡')).map(x => x.statement), [one.statement], 'a merge keeps it shared'); 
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

test('the Owner has to say it: phrases that share, and phrases that do not', () => {
  const memory = {id: 'm', statement: '我对花生过敏'}, input = text => ({origin: 'direct_user', receivedAt: 1000, sessionId: 's', eventSeq: 1, messageId: 'q', text});
  const ok = (text, supported = true) => shareEvidence(input(text), memory, {supported}, 2000);
  for (const text of ['所有角色都记住，我对花生过敏', '我对花生过敏，让其他角色也知道', '把这个告诉所有角色', '记一下我对花生过敏，每个角色都要记得。', '共享给别的角色：我对花生过敏', '别忘了让所有角色都知道我对花生过敏'])
    assert.equal(ok(text).messageId, 'q', text);
  for (const text of ['我对花生过敏', '不要让所有角色都知道', '别告诉其他角色', '其他角色都知道吗？', '所有角色都记住了吗', '其他角色不用知道', '不想让别的角色知道', '所有角色都不要记住这个'])
    assert.throws(() => ok(text), /所有角色都记住：我对花生过敏/, text);
  assert.throws(() => ok('把这个告诉所有角色', false), /所有角色都记住：/, 'it must be about this memory');
  assert.equal(ok('所有角色都记住：我对花生过敏', false).messageId, 'q'); 
  assert.throws(() => shareEvidence({...input('所有角色都记住：我对花生过敏'), origin: 'inference'}, memory, {supported: true}, 2000), /Owner/);
  assert.throws(() => shareEvidence(input('所有角色都记住：我对花生过敏'), memory, {supported: true}, 700000), /Owner/);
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

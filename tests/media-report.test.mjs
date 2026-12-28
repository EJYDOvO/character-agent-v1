import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Reports, compose, locate, materialOf, readings} from '../packages/character-media/report.mjs';
import {Materials} from '../packages/character-media/materials.mjs';

const workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'report-'))), at = name => path.join(workspace, name);
/** A Session's log with the given calls: [tool, argument, answer, failed?]. */
function session(...calls) {
  const names = {read_material: 'source', web_fetch: 'url', read: 'file_path'}, events = calls.flatMap(([name, source, text, isError = false], i) => [
    {type: 'tool/call', data: {turn: 1, callId: 'c' + i, name, arguments: JSON.stringify({[names[name] ?? 'x']: source})}},
    {type: 'tool/result', data: {turn: 1, message: {source: {kind: 'tool', callId: 'c' + i}, content: [{type: 'text', text}], isError}}}]);
  return {seq: events.length, eventAt: seq => events[seq]};
}
// What read_material really answers, from stand-ins for the programs.
for (const name of ['a.pdf', 'talk.mp3']) fs.writeFileSync(at(name), name === 'a.pdf' ? '%PDF-' : 'x');
const texts = ['收入增长百分之十二，成本持平', '', '第三页说明\n风险来自汇率', '第四页的附录内容'];
const python = async argv => { const [first, last] = argv.slice(-3).map(Number); return Buffer.from(JSON.stringify({total: 4, pages: texts.map((text, i) => ({page: i + 1, text})).slice(first - 1, last)})); };
let heard = 0; const materials = new Materials({run: python, python: 'p', videos: {inspect: async () => ({duration: 300, audio: true, video: false, subtitles: []}), sound: async () => Buffer.alloc(0)}, hearing: {ready: () => true, pieces: async () => { if (++heard % 3 === 2) throw Error('no'); return [{start: 30, text: '下周三之前交初稿'}]; }}});
const pdfAnswer = args => materials.read({source: 'a.pdf', ...args}, {workspace}), talkAnswer = () => materials.read({source: 'talk.mp3'}, {workspace});
const point = (material, quote, text = '一条结论') => ({text, sources: [{material, quote}]});

test('the page or time of a quote comes from what was read, whatever stands between the words', async () => {
  const log = session(['read_material', 'a.pdf', await pdfAnswer()], ['read_material', at('talk.mp3'), await talkAnswer()], ['web_fetch', 'https://a.example/x', '正文：汇率影响利润率'], ['bash', 'x', '收入增长百分之九十九']);
  const {blocks} = compose({title: '季度 报告', materials: [at('a.pdf'), 'talk.mp3', 'https://a.example/x'], points: [{...point(1, '收入增长 百分之十二'), section: '财务'}, {...point(1, '说明，风险来自汇率'), section: '财务'}, {text: '合并', section: '安排', sources: [{material: 2, quote: '下周三之前交初稿'}, {material: 3, quote: '汇率影响利润率'}]}]}, readings(log, workspace), workspace);
  assert.deepEqual(blocks.map(b => b.kind), ['title', 'note', 'heading', 'point', 'source', 'point', 'source', 'heading', 'point', 'source', 'heading', 'item', 'item', 'item']);
  assert.deepEqual(blocks.filter(b => b.kind === 'source').map(b => b.text), ['来源：[1] 第 1 页“收入增长 百分之十二”', '来源：[1] 第 3 页“说明，风险来自汇率”', '来源：[2] 00:30“下周三之前交初稿”；[3]“汇率影响利润率”']);
  const items = blocks.filter(b => b.kind === 'item').map(b => b.text); assert.match(items[0], /^\[1\] a\.pdf。缺：第 2 页没有文字/); assert.match(items[1], /02:00–04:00 没有转写出来/); assert.equal(items[2], '[3] https://a.example/x');
});
test('a point without its words, or a material nobody opened, stops the report and names every problem', async () => {
  const all = readings(session(['read_material', 'a.pdf', await pdfAnswer()], ['bash', 'x', '收入增长百分之九十九']), workspace), make = (points, more = []) => compose({title: 't', materials: ['a.pdf', ...more], points}, all, workspace);
  assert.throws(() => make([point(1, '收入增长百分之九十九'), point(1, '增长'), point(5, '收入增长百分之十二'), point(2, '随便一句什么话')], ['b.pdf']), error => ['材料 2 还没有读过', '第 1 条：读到的材料 1 里没有', '第 2 条：“增长”太短', '第 3 条：没有材料 5'].every(text => error.message.includes(text)));
  assert.throws(() => make([point(1, '材料 a.pdf PDF 共 4 页')]), /没有“/, 'the head of an answer is not the material'); assert.throws(() => make([]), /points/); assert.throws(() => make([{text: 'x', sources: []}]), /sources/); assert.throws(() => make([{text: ' ', sources: []}]), /text/);
});
test('a quote that differs a little is answered with the words that stand there', async () => {
  const all = readings(session(['read_material', 'a.pdf', await pdfAnswer()]), workspace), make = quote => compose({title: 't', materials: ['a.pdf'], points: [point(1, quote)]}, all, workspace);
  assert.throws(() => make('收入增长百分之十三，成本持平'), /没有“收入增长百分之十三，成本持平”，最接近的原文是“收入增长百分之十二，成本持平”/);
  assert.throws(() => make('第三业说明，风险来自汇率'), /最接近的原文是“第三页说明 风险来自汇率”/, 'line breaks are left out');
  assert.throws(() => make('完全是另外一件事情'), error => !error.message.includes('最接近'));
});
test('a damaged material is named with its reason; one that is tried again and read is not', async () => {
  const good = ['read_material', 'a.pdf', await pdfAnswer()], bad = ['read_material', 'b.pdf', 'Error: 这个 PDF 打不开，文件损坏或不完整', true];
  const {blocks, materials: known} = compose({title: 't', materials: ['a.pdf', 'b.pdf'], points: [point(1, '收入增长百分之十二')]}, readings(session(good, bad), workspace), workspace);
  assert.deepEqual(known[1].missing, ['这个 PDF 打不开，文件损坏或不完整']); assert(blocks.at(-1).text.includes('文件损坏')); assert.match(blocks[1].text, /有 2 份材料/);
  assert.throws(() => compose({title: 't', materials: ['b.pdf'], points: [point(1, '文件损坏或不完整')]}, readings(session(bad), workspace), workspace), /没有“/, 'an error message is not the material');
  assert(!materialOf('b.pdf', readings(session(bad, ['read_material', 'b.pdf', await pdfAnswer({from: '3'})]), workspace), workspace).missing.some(m => m.includes('打不开')));
});
test('what was not read is counted over all readings', async () => {
  const known = async (...ranges) => materialOf('a.pdf', readings(session(...await Promise.all(ranges.map(async ([from, to]) => ['read_material', 'a.pdf', await pdfAnswer({from, to})]))), workspace), workspace).missing;
  assert.deepEqual(await known(['1', '1'], ['4', '4']), ['没有读第 2–3 页']); assert.deepEqual(await known(['3', '4']), ['没有读第 1–2 页']); assert.deepEqual(await known(['3', '3'], ['4', '4'], ['1', '1'], ['1', '2']), ['第 2 页没有文字，可能是扫描件或图片']);
  const other = materialOf('c.txt', readings(session(['read_material', 'c.txt', '这个工具只读 PDF、录音和视频。']), workspace), workspace); assert.deepEqual([other.read, other.missing], [false, ['没有读到文字']]);
  assert.deepEqual(locate('前半后半部分', [{at: 'a', text: '前半'}, {at: 'b', text: '后半部分'}]), {at: 'a'}); assert.deepEqual(locate('后半部分内容', [{at: 'a', text: '前半'}, {at: 'b', text: '后半部分内容'}]), {at: 'b'});
});
test('without the Python of DSH the report is a Markdown file; an earlier one stays', async () => {
  const log = session(['read_material', 'a.pdf', await pdfAnswer()], ['read_material', 'gone.pdf', 'Error: 文件不存在：gone.pdf', true]), args = {title: '../第一季度: 报告', materials: ['a.pdf'], points: [point(1, '收入增长百分之十二', '收入 *增长*')]}, reports = new Reports({run: null});
  const answer = await reports.write(log, args, {workspace}); assert.match(answer, /1 条结论都在材料里找到了原文/); assert.match(answer, /没有列入报告的材料：.*gone\.pdf/); assert.match(answer, /材料 1（a\.pdf）缺：第 2 页/);
  await reports.write(log, args, {workspace}); const files = fs.readdirSync(at('reports')).sort(); assert.equal(files.length, 2); assert(files.every(f => /第一季度 {1,2}报告( 2)?\.md$/.test(f)), String(files));
  const text = fs.readFileSync(path.join(at('reports'), files.find(f => !f.endsWith(' 2.md'))), 'utf8'); assert(text.includes('收入 \\*增长\\*') && text.includes('第 1 页“收入增长百分之十二”'));
  const broken = new Reports({python: 'p', run: async argv => { fs.writeFileSync(argv.at(-2), 'half'); throw Error('mismatch'); }}); assert.match(await broken.write(log, {...args, title: '坏\u0007了', points: [point(1, '收入增长百分之十二', '有\u0001控制字符')]}, {workspace}), /坏 了\.md/); assert.deepEqual(fs.readdirSync(at('reports')).filter(f => f.startsWith('坏')), ['坏 了.md']); fs.rmSync(path.join(at('reports'), '坏 了.md'));
  await assert.rejects(reports.write(log, {...args, points: [point(1, '材料里没有的句子')]}, {workspace}), /报告没有写/); assert.equal(fs.readdirSync(at('reports')).length, 2);
});

// A report whose every point rests on words that were really read. The model
// writes the points and copies the words; this file finds them in what the
// Session's tools returned, adds page or time, and says what was not read. A
// point whose words are not there stops the report before anything is written.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {versionOf} from './materials.mjs';
import {readPdf} from './pdf.mjs';
import {lettersIn, locate, nearest, runsOf, solid} from './quotes.mjs';
import {clock, secondsOf} from './timeline.mjs';

const SOURCES = {read_material: 'source', web_fetch: 'url', read: 'file_path'}, LIMITS = {materials: 20, points: 60, sources: 5, text: 1000, quote: 200, title: 60}, SHORTEST = 6;
const isLink = text => /^https?:\/\//i.test(text);
/** The same material, however it was written. */
const keyOf = (source, workspace) => isLink(source) ? (URL.canParse(source) ? new URL(source).href : source) : path.resolve(workspace, source);

/** What the reading tools of this Session returned, oldest first. */
export function readings(session, workspace) {
  const calls = new Map(), out = [];
  for (let seq = 0; seq < session.seq; seq++) {
    const {type, data, time} = session.eventAt(seq) ?? {};
    if (type === 'tool/call' && Object.hasOwn(SOURCES, data.name)) { try { const source = JSON.parse(data.arguments)[SOURCES[data.name]]; if (typeof source === 'string' && source.trim()) calls.set(data.callId, {tool: data.name, key: keyOf(source.trim(), workspace), turn: data.turn, time}); } catch { /* the call itself failed then */ } }
    if (type !== 'tool/result') continue;
    const call = calls.get(data.message?.source?.callId); if (!call) continue;
    const text = data.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    out.push({...call, failed: data.message.isError === true, text, version: data.meta?.version});
  }
  return out;
}
/** Marks the readings of files that have changed since; a file that is gone stays as it was read. */
async function present(all) {
  const files = new Map();
  for (const {key} of all) if (!isLink(key) && !files.has(key)) files.set(key, await versionOf(key));
  // A native read notes no version: then the time of the change tells, unless it lies in the future.
  return all.map(r => { const now = files.get(r.key); return {...r, stale: !!now && (r.version ? r.version !== now.version : now.changed > r.time && now.changed <= Date.now())}; });
}

const field = (text, name) => new RegExp(`^${name}：(.*)$`, 'm').exec(text)?.[1];
/** web_fetch answers in Markdown: the marks around words, and what escapes a real sign, are not the page's. A sign between two numbers or alone stays. */
const unmarked = text => text.replace(/\\([\\`*_[\]#+=~>.|-])|[*_`]+/g, (all, sign, at) => {
  const sides = [text[at - 1] ?? ' ', text[at + all.length] ?? ' '];
  return sign ?? (sides.every(s => /[\p{sc=Latin}\p{N}]/u.test(s)) || sides.every(s => /\s/.test(s)) ? all : '');
});
/**
 * One reading: its parts in order, each with the stretch `[from, to)` of the material it holds, in pages, lines
 * or seconds; which stretch was read, of what whole, and what the answer says is missing. What the tool
 * writes around the material is left out.
 */
export function parts({tool, text}) {
  if (tool === 'web_fetch') {
    const [body, rest] = text.replace(/^Fetched [^\n]*\n\n[^\n]*\n\n/, '').split(/\n\n\(Content truncated\.[^\n]*\)$/);
    return {parts: [{from: 0, to: 1, text: unmarked(body)}], range: [0, 1], lost: rest === undefined ? undefined : '网页太长，只有前面一部分'};
  }
  if (tool === 'read') {
    const body = /^<path>[^\n]*<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/.exec(text)?.[1]; if (body === undefined) return {parts: [{from: 0, to: 1, text}], range: [0, 1]};
    const lines = body.split('\n').flatMap(line => { const m = /^(\d+): ([\s\S]*)$/.exec(line); if (!m) return []; const whole = m[2].replace(/\.\.\. \(line truncated to \d+ chars\)$/, ''); return [{at: `第 ${m[1]} 行`, from: +m[1], to: +m[1] + (whole === m[2] ? 1 : 0.5), text: whole}]; });
    const total = /\((?:End of file - total|Showing lines \d+-\d+ of) (\d+)[^\n]*\)$/.exec(body)?.[1];
    return {parts: lines, unit: '行', range: lines.length ? [lines[0].from, lines.at(-1).from + 1] : undefined, whole: total && +total ? [1, +total + 1] : undefined};
  }
  const [head, ...rest] = text.split('\n\n'), read = field(head, '读了') ?? '', lost = field(head, '没读到'), name = field(head, '材料') ?? '', found = [];
  const page = /第 (\d+)–(\d+) 页/.exec(read), time = /^([\d:]+)–([\d:]+)/.exec(read), marks = page ? /^\[(第 (\d+) 页)\]()$/ : /^\[((\d+(?::\d\d){1,2}))\] (.*)$/;
  const range = page ? [+page[1], +page[2] + 1] : time ? [secondsOf(time[1]), secondsOf(time[2])] : undefined;
  if (range) for (const line of rest.join('\n\n').replace(/\n\[画面 [\d:]+\] [\s\S]*$/, '').split('\n')) { const mark = marks.exec(line); if (mark) found.push({at: mark[1], from: page ? +mark[2] : secondsOf(mark[2]), text: mark[3]}); else if (found.length) found.at(-1).text += '\n' + line; }
  // A page of which only the beginning was read, and sound that nobody could write down, end a stretch.
  const cut = new Set(/第 ([\d、]+) 页太长/.exec(lost ?? '')?.[1].split('、').map(Number)), holes = [...(lost ?? '').matchAll(/([\d:]+)–([\d:]+) 没有转写出来/g)].map(m => secondsOf(m[1]));
  found.forEach((part, i) => {
    if (page) { part.to = part.from + (cut.has(part.from) ? 0.5 : 1); return; }
    part.to = Math.min(found[i + 1]?.from ?? range[1], ...holes.filter(at => at >= part.from));
    if (!i && !holes.some(at => at < part.from)) part.from = range[0];
  });
  const long = /长 ([\d:]+)/.exec(name)?.[1];
  return {parts: found, name: name.replace(/（[^（）]*）$/, ''), lost, range, unit: page ? '页' : undefined, whole: page ? [1, +/共 (\d+) 页/.exec(name)?.[1] + 1] : time && long ? [0, secondsOf(long)] : undefined};
}
/** `[from, to)` without what the ranges cover. */
function gaps([from, to], ranges) {
  const open = []; let at = from;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) { if (start > at) open.push([at, Math.min(start, to)]); at = Math.max(at, end); if (at >= to) break; }
  if (at < to) open.push([at, to]); return open.filter(([a, b]) => b > a);
}
const span = ([from, to], unit) => unit ? (to - 1 === from ? `第 ${from} ${unit}` : `第 ${from}–${to - 1} ${unit}`) : `${clock(from)}–${clock(to)}`;

/** Whether two readings can be of the same content: by the version noted then; without one, by what both of them hold. */
function agree(a, b) {
  if (a.version && b.version) return a.version === b.version;
  const [here, there] = [a, b].map(r => { const texts = new Map(); for (const {at, text} of r.parts) texts.set(at, (texts.get(at) ?? '') + text); return texts; });
  // One of them may have stopped in the middle of a part.
  return [...here].every(([at, text]) => !there.has(at) || text.startsWith(there.get(at)) || there.get(at).startsWith(text));
}
/** The readings of one tool as one text: the newest one of a stretch counts, an older one adds what lies outside, unless the material has changed since. */
function together(readings) {
  const kept = [], covered = [], found = [], missing = [];
  for (const r of readings.toReversed()) {
    // Nothing was read then: why counts until a later one reads something.
    if (!r.range) { if (r.lost && !kept.length) missing.push(r.lost); continue; }
    if (!kept.every(k => agree(k, r))) continue;
    kept.push(r); if (r.lost && gaps(r.range, covered).length) missing.push(r.lost);
    // Words cannot be cut by time: a part that reaches into a newer reading may say there what is no longer said.
    const halves = [], same = !!r.version && r.version === kept[0].version;
    for (const p of r.parts) { const whole = [p.from, Math.max(p.to, p.from + 0.01)], open = gaps(whole, covered); if (!open.length) continue; if (same || open.length === 1 && String(open[0]) === String(whole)) found.push(p); else halves.push(whole); }
    covered.push(...gaps(r.range, halves));
  }
  const last = kept.find(r => r.whole), left = last ? gaps(last.whole, covered) : [];
  if (left.length) missing.push('没有读' + left.map(g => span(g, last.unit)).join('、'));
  return {runs: runsOf(found.sort((a, b) => a.from - b.from)), missing};
}

/** What is known of one material: its texts, how much was read, what is missing; `changed` when the file is no longer what was read. */
export function materialOf(source, all, workspace) {
  const key = keyOf(source, workspace), mine = all.filter(r => r.key === key), read = mine.filter(r => !r.failed && !r.stale).map(r => ({...r, ...parts(r)}));
  const label = read.findLast(r => r.name)?.name ?? (isLink(source) ? source : path.basename(source));
  if (!mine.length) return {label, tried: false};
  if (mine.at(-1).stale) return {label, tried: true, changed: true, runs: [], missing: []};
  const texts = Object.values(Object.groupBy(read, r => r.tool)).map(together), runs = texts.flatMap(t => t.runs), missing = texts.flatMap(t => t.missing);
  if (!read.length) missing.push(mine.at(-1).text.replace(/^(?:Error: )+/, '').split('\n')[0].slice(0, 200));
  if (!runs.length && !missing.length) missing.push('没有读到文字');
  return {label, tried: true, link: isLink(source) ? source : undefined, read: runs.length > 0, runs, missing};
}

const checked = (value, name, limit) => { const text = typeof value === 'string' ? value.replace(/[\s\p{Cc}]+/gu, ' ').trim() : ''; if (!text || text.length > limit) throw Error(`${name} 要有内容，最多 ${limit} 字`); return text; };
const amount = (list, name, limit) => { if (!Array.isArray(list) || !list.length || list.length > limit) throw Error(`${name} 要有 1–${limit} 项`); return list; };

/** @returns {{blocks: {kind: string, text: string}[], materials: object[], points: number}} the checked report, or an Error that names every problem */
export function compose({title, materials, points}, all, workspace) {
  title = checked(title, 'title', LIMITS.title); const wrong = [], used = new Set();
  const known = amount(materials, 'materials', LIMITS.materials).map((m, i) => { const material = materialOf(checked(m, 'materials', 2000), all, workspace); if (!material.tried) wrong.push(`材料 ${i + 1} 还没有读过。先读它；读不了也要试一次，失败的原因会写进报告`); else if (material.changed) wrong.push(`材料 ${i + 1} 在读过之后改过。重新读一遍，按现在的内容引用`); return material; });
  const blocks = []; let section;
  amount(points, 'points', LIMITS.points).forEach((point, i) => {
    const text = checked(point?.text, `第 ${i + 1} 条的 text`, LIMITS.text), from = [];
    for (const {material: number, quote} of amount(point.sources, `第 ${i + 1} 条的 sources`, LIMITS.sources)) {
      const material = known[number - 1], words = checked(quote, `第 ${i + 1} 条的 quote`, LIMITS.quote);
      if (!material) { wrong.push(`第 ${i + 1} 条：没有材料 ${number}`); continue; }
      if (!material.tried || material.changed) continue;
      if (lettersIn(words) < SHORTEST) { wrong.push(`第 ${i + 1} 条：“${words}”太短，至少 ${SHORTEST} 个字`); continue; }
      const place = locate(words, material.runs), near = place ? undefined : nearest(words, material.runs, {shortest: SHORTEST, limit: LIMITS.quote});
      if (place) { used.add(number); from.push(`[${number}]${place.at ? ' ' + place.at : ''}“${words}”`); }
      else wrong.push(`第 ${i + 1} 条：读到的材料 ${number} 里没有“${words}”` + (near ? `，最接近的原文是“${near}”` : ''));
    }
    if (point.section !== undefined && point.section !== section) { section = checked(point.section, 'section', LIMITS.title); blocks.push({kind: 'heading', text: section}); }
    blocks.push({kind: 'point', text}, {kind: 'source', text: '来源：' + from.join('；')});
  });
  if (wrong.length) throw Error('报告没有写。' + wrong.join('；') + '。quote 要照抄工具返回的原文，连同标点、正负号和完整的数字；材料里没有的结论不要写');
  const incomplete = known.filter(m => m.missing.length);
  return {points: points.length, materials: known, blocks: [{kind: 'title', text: title},
    ...(incomplete.length ? [{kind: 'note', text: `有 ${incomplete.length} 份材料没有读到或没有读全，见文末“材料”。`}] : []), ...blocks, {kind: 'heading', text: '材料'},
    ...known.map((m, i) => ({kind: 'item', text: `[${i + 1}] ${m.label}${m.link && m.link !== m.label ? ' ' + m.link : ''}${m.missing.length ? '。缺：' + m.missing.join('；') : ''}${m.read && !used.has(i + 1) ? '。没有引用' : ''}`}))].map(b => ({...b, text: b.text.replace(/\p{Cc}/gu, ' ')}))};
}

const markdown = blocks => blocks.map(({kind, text}) => ({title: '# ', heading: '## ', point: '', source: '> ', note: '> ', item: '- '})[kind] + text.replace(/([\\`*_<>#|])/g, '\\$1')).join('\n\n') + '\n';
// Reads the file again: what it holds is what was meant.
const DOCX = `
import json, sys
import docx
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
data, target, font = json.load(open(sys.argv[1], encoding='utf-8')), sys.argv[2], sys.argv[3]
d = docx.Document()
for name in ('Normal', 'Title', 'Heading 1', 'List Bullet'):
    style = d.styles[name]; style.font.name = font; style.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), font)
    for theme in ('w:asciiTheme', 'w:hAnsiTheme', 'w:eastAsiaTheme', 'w:cstheme'): style.element.rPr.rFonts.attrib.pop(qn(theme), None)
d.styles['Normal'].font.size = Pt(11)
for block in data:
    kind, text = block['kind'], block['text']
    p = d.add_paragraph(style={'title': 'Title', 'heading': 'Heading 1', 'item': 'List Bullet'}.get(kind))
    run = p.add_run(text)
    if kind == 'point': p.paragraph_format.space_after = Pt(2); p.paragraph_format.keep_with_next = True
    if kind in ('source', 'note'): run.font.size = Pt(9); run.font.color.rgb = RGBColor(0x59, 0x59, 0x59); p.paragraph_format.space_after = Pt(10)
d.core_properties.title = data[0]['text']; d.core_properties.author = ''
d.save(target)
if [p.text for p in docx.Document(target).paragraphs] != [b['text'] for b in data]: sys.exit('mismatch')
`;

export class Reports {
  /** @param {{run: Function, python?: string, office?: () => any, log?: (text: string) => void}} options office: the Host's `officeKit`, or nothing */
  constructor({run, python, office = () => undefined, log = () => {}}) { Object.assign(this, {run, python, office, log}); }

  /** @returns {Promise<string>} the files and what is missing, for the character */
  async write(session, args, {workspace, signal}) {
    const all = await present(readings(session, workspace)), report = compose(args, all, workspace), files = await this.#files(report.blocks, workspace, signal);
    const listed = new Set(args.materials.map(m => keyOf(m.trim(), workspace))), turn = all.at(-1)?.turn, others = [...new Set(all.filter(r => r.failed && r.turn === turn && r.tool === 'read_material' && !listed.has(r.key)).map(r => r.key))];
    return [`报告已写好，重新打开核对过：${files[0]}`, ...files.slice(1).map(f => `可以编辑的版本：${f}`), `${report.points} 条结论都在材料里找到了原文。这只说明引用是真的，结论对不对由你负责。`,
      ...report.materials.flatMap((m, i) => m.missing.length ? [`材料 ${i + 1}（${m.label}）缺：${m.missing.join('；')}`] : []), ...(others.length ? [`这一轮还有读取失败、没有列入报告的材料：${others.join('、')}`] : []),
      '用 qqbot_send_file 发给用户，再用一两句话说主要结论，缺了哪些材料要说明。'].join('\n');
  }

  async #files(blocks, workspace, signal) {
    const folder = path.join(workspace, 'reports'), name = blocks[0].text.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').replace(/^\.+/, '').trim() || '报告'; fs.mkdirSync(folder, {recursive: true});
    const free = n => ['.pdf', '.docx', '.md'].every(end => !fs.existsSync(path.join(folder, name + n + end))); let n = ''; for (let i = 2; !free(n); i++) n = ' ' + i;
    const base = path.join(folder, name + n);
    const plain = () => { fs.writeFileSync(base + '.md', markdown(blocks)); return [base + '.md']; };
    if (!this.python) return plain();
    const draft = path.join(folder, `.${randomUUID()}.json`);
    try { fs.writeFileSync(draft, JSON.stringify(blocks)); await this.run([this.python, '-I', '-B', '-c', DOCX, draft, base + '.docx', process.platform === 'win32' ? 'Microsoft YaHei' : 'PingFang SC'], {signal}); }
    catch (error) { fs.rmSync(base + '.docx', {force: true}); signal?.throwIfAborted(); this.log('Report without Word: ' + (error.stderr || error.message)); return plain(); }
    finally { fs.rmSync(draft, {force: true}); }
    try {
      const bytes = fs.readFileSync(base + '.docx'), version = randomUUID(), kit = this.office(); if (!kit) throw Error('no converter');
      fs.writeFileSync(base + '.pdf', (await kit.convert({extension: 'docx', priority: 'foreground', source: {key: 'character-report:' + version, version, bytes: bytes.length, read: async () => ({bytes, version})}}, signal)).pdf);
      const {pages} = await readPdf(base + '.pdf', {run: this.run, python: this.python, limit: 1e6, signal}), shown = solid(pages.map(p => p.text ?? '').join('\n'));
      if (!blocks.every(b => shown.includes(solid(b.text)))) throw Error('the PDF does not show every line');
      return [base + '.pdf', base + '.docx'];
    } catch (error) { fs.rmSync(base + '.pdf', {force: true}); signal?.throwIfAborted(); this.log('Report without PDF: ' + error.message); return [base + '.docx']; }
  }
}

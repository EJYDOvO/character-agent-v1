// A report whose every point rests on words that were really read. The model
// writes the points and copies the words; this file finds them in what the
// Session's tools returned, adds page or time, and says what was not read. A
// point whose words are not there stops the report before anything is written.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readPdf} from './pdf.mjs';
import {clock, secondsOf} from './timeline.mjs';

const SOURCES = {read_material: 'source', web_fetch: 'url', read: 'file_path'}, LIMITS = {materials: 20, points: 60, sources: 5, text: 1000, quote: 200, title: 60}, SHORTEST = 6;
const bare = text => text.normalize('NFKC').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
const isLink = text => /^https?:\/\//i.test(text);
/** The same material, however it was written. */
const keyOf = (source, workspace) => isLink(source) ? (URL.canParse(source) ? new URL(source).href : source) : path.resolve(workspace, source);

/** What the reading tools of this Session returned, oldest first. */
export function readings(session, workspace) {
  const calls = new Map(), out = [];
  for (let seq = 0; seq < session.seq; seq++) {
    const {type, data} = session.eventAt(seq) ?? {};
    if (type === 'tool/call' && Object.hasOwn(SOURCES, data.name)) { try { const source = JSON.parse(data.arguments)[SOURCES[data.name]]; if (typeof source === 'string' && source.trim()) calls.set(data.callId, {tool: data.name, key: keyOf(source.trim(), workspace), turn: data.turn}); } catch { /* the call itself failed then */ } }
    if (type !== 'tool/result') continue;
    const call = calls.get(data.message?.source?.callId); if (!call) continue;
    const text = data.message.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    out.push({...call, failed: data.message.isError === true, text});
  }
  return out;
}

const field = (text, name) => new RegExp(`^${name}：(.*)$`, 'm').exec(text)?.[1];
/** One reading of read_material: its parts by page or time, how far it went and what it says is missing. */
export function parts({tool, text}) {
  if (tool !== 'read_material') return {parts: [{text}]};
  const [head, ...rest] = text.split('\n\n'), body = rest.join('\n\n'), found = [];
  const marks = /^第 \d+–/.test(field(head, '读了') ?? '') ? /^\[(第 \d+ 页)\]()$/ : /^\[(\d+(?::\d\d){1,2})\] (.*)$/;
  for (const line of body.split('\n')) { const mark = marks.exec(line); if (mark) found.push({at: mark[1], text: mark[2]}); else if (found.length) found.at(-1).text += '\n' + line; }
  const page = /第 (\d+)–(\d+) 页/.exec(field(head, '读了') ?? ''), time = /^([\d:]+)–([\d:]+)/.exec(field(head, '读了') ?? ''), name = field(head, '材料') ?? '';
  return {parts: found, name: name.replace(/（[^（）]*）$/, ''), lost: field(head, '没读到'),
    range: page ? [+page[1], +page[2] + 1] : time ? [secondsOf(time[1]), secondsOf(time[2])] : undefined,
    whole: page ? [1, +/共 (\d+) 页/.exec(name)?.[1] + 1] : time && /长 ([\d:]+)/.test(name) ? [0, secondsOf(/长 ([\d:]+)/.exec(name)[1])] : undefined, pages: !!page};
}
/** `[from, to)` without what the ranges cover. */
function gaps([from, to], ranges) {
  const open = []; let at = from;
  for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) { if (start > at) open.push([at, Math.min(start, to)]); at = Math.max(at, end); if (at >= to) break; }
  if (at < to) open.push([at, to]); return open.filter(([a, b]) => b > a);
}
const span = ([from, to], pages) => pages ? (to - 1 === from ? `第 ${from} 页` : `第 ${from}–${to - 1} 页`) : `${clock(from)}–${clock(to)}`;

/** What is known of one material: its texts, how much was read, what is missing. */
export function materialOf(source, all, workspace) {
  const key = keyOf(source, workspace), mine = all.filter(r => r.key === key), read = mine.filter(r => !r.failed).map(parts);
  const label = read.findLast(r => r.name)?.name ?? (isLink(source) ? source : path.basename(source));
  if (!mine.length) return {label, tried: false};
  const missing = [], covered = [];
  // The newest reading of a stretch counts; an older one adds only what lies outside.
  for (const r of read.toReversed()) { const fresh = !r.range || gaps(r.range, covered).length; if (r.lost && fresh) missing.push(r.lost); if (r.range) covered.push(r.range); }
  const last = read.findLast(r => r.whole), left = last ? gaps(last.whole, covered) : [];
  if (left.length) missing.push('没有读' + left.map(g => span(g, last.pages)).join('、'));
  const words = read.flatMap(r => r.parts);
  if (!read.length) missing.push(mine.at(-1).text.replace(/^(?:Error: )+/, '').split('\n')[0].slice(0, 200));
  if (!words.length && !missing.length) missing.push('没有读到文字');
  return {label, tried: true, link: isLink(source) ? source : undefined, read: words.length > 0, parts: words, missing};
}
/** Where the words stand: {at} or undefined. Words may run on into the next part. */
export function locate(quote, list) {
  const wanted = bare(quote);
  for (let i = 0; i < list.length; i++) {
    const own = bare(list[i].text), next = list[i + 1] ? bare(list[i + 1].text) : '', found = (own + next).indexOf(wanted);
    if (found >= 0 && found < own.length) return {at: list[i].at};
  }
  return undefined;
}

/** The words of the material that share the longest stretch with a quote that is not there, or undefined. */
export function nearest(quote, list) {
  const wanted = [...bare(quote)], raw = [...list.map(p => p.text).join('\n')], from = [], signs = [];
  raw.forEach((sign, i) => { for (const s of bare(sign)) { signs.push(s); from.push(i); } });
  let best = 0, start = 0, before = new Uint16Array(wanted.length + 1);
  signs.forEach((sign, i) => {
    const row = new Uint16Array(wanted.length + 1);
    for (let j = 1; j <= wanted.length; j++) if (wanted[j - 1] === sign && (row[j] = before[j - 1] + 1) > best) { best = row[j]; start = i + 1 - j; }
    before = row;
  });
  if (best < SHORTEST) return undefined;
  const [first, last] = [Math.max(0, start), Math.min(signs.length, start + wanted.length) - 1];
  return raw.slice(from[first], from[last] + 1).join('').replace(/\s+/g, ' ').slice(0, LIMITS.quote);
}

const checked = (value, name, limit) => { const text = typeof value === 'string' ? value.replace(/[\s\p{Cc}]+/gu, ' ').trim() : ''; if (!text || text.length > limit) throw Error(`${name} 要有内容，最多 ${limit} 字`); return text; };
const amount = (list, name, limit) => { if (!Array.isArray(list) || !list.length || list.length > limit) throw Error(`${name} 要有 1–${limit} 项`); return list; };

/** @returns {{blocks: {kind: string, text: string}[], materials: object[], points: number}} the checked report, or an Error that names every problem */
export function compose({title, materials, points}, all, workspace) {
  title = checked(title, 'title', LIMITS.title); const wrong = [], used = new Set();
  const known = amount(materials, 'materials', LIMITS.materials).map((m, i) => { const material = materialOf(checked(m, 'materials', 2000), all, workspace); if (!material.tried) wrong.push(`材料 ${i + 1} 还没有读过。先读它；读不了也要试一次，失败的原因会写进报告`); return material; });
  const blocks = []; let section;
  amount(points, 'points', LIMITS.points).forEach((point, i) => {
    const text = checked(point?.text, `第 ${i + 1} 条的 text`, LIMITS.text), from = [];
    for (const {material: number, quote} of amount(point.sources, `第 ${i + 1} 条的 sources`, LIMITS.sources)) {
      const material = known[number - 1], words = checked(quote, `第 ${i + 1} 条的 quote`, LIMITS.quote);
      if (!material) { wrong.push(`第 ${i + 1} 条：没有材料 ${number}`); continue; }
      const place = bare(words).length < SHORTEST ? undefined : material.read ? locate(words, material.parts) : undefined;
      if (place) { used.add(number); from.push(`[${number}]${place.at ? ' ' + place.at : ''}“${words}”`); }
      else if (material.tried && bare(words).length < SHORTEST) wrong.push(`第 ${i + 1} 条：“${words}”太短，至少 ${SHORTEST} 个字`);
      else if (material.tried) { const near = nearest(words, material.parts); wrong.push(`第 ${i + 1} 条：读到的材料 ${number} 里没有“${words}”` + (near ? `，最接近的原文是“${near}”` : '')); }
    }
    if (point.section !== undefined && point.section !== section) { section = checked(point.section, 'section', LIMITS.title); blocks.push({kind: 'heading', text: section}); }
    blocks.push({kind: 'point', text}, {kind: 'source', text: '来源：' + from.join('；')});
  });
  if (wrong.length) throw Error('报告没有写。' + wrong.join('；') + '。quote 要照抄工具返回的原文；材料里没有的结论不要写');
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
    const all = readings(session, workspace), report = compose(args, all, workspace), files = await this.#files(report.blocks, workspace, signal);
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
      const {pages} = await readPdf(base + '.pdf', {run: this.run, python: this.python, limit: 1e6, signal}), shown = bare(pages.map(p => p.text ?? '').join(''));
      if (!blocks.every(b => shown.includes(bare(b.text)))) throw Error('the PDF does not show every line');
      return [base + '.pdf', base + '.docx'];
    } catch (error) { fs.rmSync(base + '.pdf', {force: true}); signal?.throwIfAborted(); this.log('Report without PDF: ' + error.message); return [base + '.docx']; }
  }
}

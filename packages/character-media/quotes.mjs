// Finding copied words in what was read. Only the look of the text may differ:
// line breaks, and signs of another width or shape. Every sign that is there
// counts, and a quote may not begin or end inside a number or a word.
import {plain} from './pdf.mjs';

/** Written without spaces: a space or line break beside one of these says nothing. */
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u3001-\u303F，：；！？（）]/u;
const TWINS = {'“': '"', '”': '"', '‘': "'", '’': "'", '−': '-', '‐': '-', '‑': '-'};
/**
 * What cannot be cut without saying something else: a number with its sign, all its digits and its unit; a word of letters.
 * PDFs put spaces inside a number. Only a point or comma before a space ends one: "in 2024. 2025 was".
 */
const PIECE = /(?:(?:[-–+±<>≤≥≈~负\p{Sc}] ?){0,3}\p{N}|\p{sc=Latin})[\p{sc=Latin}\p{N}]*(?:(?![.,:/] ) ?[-–~.,:/百千万亿点]+ ?\p{N}+)*(?: ?[%‰°℃℉]|[百千万亿])*|负?[零〇一二两三四五六七八九十百千万亿点]+/gu;
const LETTER = /[\p{L}\p{N}]/u, DIGIT = /\p{Nd}/u;
const tidy = text => plain(text).normalize('NFC');

/** The signs of a text as they are compared, and where each one stands in it. */
function fold(raw) {
  const seen = [], from = []; let gap = false, signs = '';
  for (const {0: sign, index} of raw.matchAll(/./gsu)) {
    if (/[\s\p{Cc}]/u.test(sign)) gap = true;
    else if (!/\p{Cf}/u.test(sign)) { seen.push({sign, index, gap}); gap = false; }
  }
  const add = (text, index) => { signs += text; for (let i = 0; i < text.length; i++) from.push(index); };
  seen.forEach(({sign, index, gap}, i) => {
    const before = seen[i - 1]?.sign ?? '', after = seen[i + 1]?.sign ?? '';
    if (gap && before && !UNSPACED.test(before) && !UNSPACED.test(sign)) add(' ', index);
    // 12，150 are two numbers, 12,150 is one.
    const wide = sign >= '！' && sign <= '～' && !(sign === '，' && DIGIT.test(before) && DIGIT.test(after));
    add(TWINS[sign] ?? (wide ? String.fromCharCode(sign.charCodeAt(0) - 0xFEE0) : sign), index);
  });
  return {signs, from};
}
/** The signs alone, for a text that was laid out anew. */
export const solid = text => fold(tidy(text)).signs.replaceAll(' ', '');
/** How many letters and digits a quote has. */
export const lettersIn = text => [...text].filter(sign => LETTER.test(sign)).length;

/** Texts to search: parts that follow one another without a gap make one. @param {{from: number, to: number, at?: string, text: string}[]} parts in order */
export function runsOf(parts) {
  const groups = [];
  for (const part of parts) { if (groups.length && groups.at(-1).at(-1).to === part.from) groups.at(-1).push(part); else groups.push([part]); }
  return groups.map(group => {
    let raw = ''; const marks = group.map(({at, text}) => { const start = raw.length; raw += tidy(text) + '\n'; return {at, start}; });
    const {signs, from} = fold(raw), inside = new Set();
    for (const {0: piece, index} of signs.matchAll(PIECE)) for (let i = 1; i < piece.length; i++) inside.add(index + i);
    return {raw, signs, from, inside, marks};
  });
}

/** Where a quote begins: {at}, or undefined when those words are not there. */
export function locate(quote, runs) {
  const wanted = fold(tidy(quote)).signs; if (!wanted) return undefined;
  for (const {signs, from, inside, marks} of runs) for (let i = signs.indexOf(wanted); i >= 0; i = signs.indexOf(wanted, i + 1))
    if (!inside.has(i) && !inside.has(i + wanted.length)) return {at: marks.findLast(m => m.start <= from[i]).at};
  return undefined;
}

/** The words that share the longest stretch with a quote that is not there, ready to be quoted; or undefined. */
export function nearest(quote, runs, {shortest, limit}) {
  const loose = signs => [...signs].flatMap((sign, at) => LETTER.test(sign) ? [{sign: sign.toLowerCase(), at}] : []), wanted = loose(fold(tidy(quote)).signs);
  let best = 0, found;
  for (const run of runs) {
    const own = loose(run.signs.replace(/[\uD800-\uDFFF]/g, ' ')); let before = new Uint16Array(wanted.length + 1);
    own.forEach(({sign}, i) => {
      const row = new Uint16Array(wanted.length + 1);
      for (let j = 1; j <= wanted.length; j++) if (wanted[j - 1].sign === sign && (row[j] = before[j - 1] + 1) > best) { best = row[j]; found = {run, first: own[Math.max(0, i + 1 - j)].at, last: own[Math.min(own.length, i + 1 - j + wanted.length) - 1].at}; }
      before = row;
    });
  }
  if (best < shortest) return undefined;
  const {run: {raw, from, inside}} = found; let {first, last: end} = found; end++;
  while (inside.has(first)) first--; while (inside.has(end)) end++;
  for (;; end--) { const text = raw.slice(from[first], from[end]).replace(/\s+/g, ' ').trim(); if (text.length <= limit && !inside.has(end)) return text; }
}

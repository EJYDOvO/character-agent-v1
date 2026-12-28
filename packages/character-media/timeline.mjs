// Times and subtitles.

/** '90', '1:30' and '1:02:03' in seconds. */
export function secondsOf(value) {
  const text = String(value).trim(), parts = text.split(':');
  if (!/^\d{1,6}(?::\d{1,2}){0,2}(?:\.\d+)?$/.test(text)) throw Error('时间写成秒数、分:秒或时:分:秒，例如 "12:30"');
  return parts.reduce((sum, part) => sum * 60 + Number(part), 0);
}
/** 12:30, or 1:02:03 from an hour on. */
export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds)), two = n => String(n).padStart(2, '0');
  return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + two(Math.floor(s / 60) % 60) + ':' + two(s % 60);
}

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ', lrm: '', rlm: ''};
const secondsIn = ([h, m, s]) => Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s.replace(',', '.')), STILL = 0.1;
/**
 * Cues of a WebVTT or SubRip file. Recognised subtitles show a line again while the next one appears: it counts once
 * as long as it stays on the screen. The same words later on were said again.
 */
export function readSubtitles(text) {
  const cues = [], until = new Map();
  for (const block of text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n').split(/\n[ \t]*\n/)) {
    const lines = block.split('\n'), at = lines.findIndex(line => line.includes('-->'));
    const times = at < 0 ? [] : [...lines[at].matchAll(/(?:(\d+):)?(\d{1,2}):(\d{2}[.,]\d{3})/g)].map(m => secondsIn(m.slice(1)));
    if (times.length < 2) continue;
    const [start, end] = times, fresh = [], shown = [];
    for (const line of lines.slice(at + 1)) {
      const clean = line.replace(/<[^>]*>|\{\\[^}]*\}/g, '').replace(/&(#39|\w+);/g, (all, name) => ENTITIES[name] ?? all).trim();
      if (!clean) continue; shown.push(clean); if (!(start - until.get(clean) <= STILL)) fresh.push(clean);
    }
    for (const line of shown) until.set(line, Math.max(end, until.get(line) ?? 0));
    if (fresh.length) cues.push({start: Math.floor(start), text: fresh.join(' ')});
  }
  return cues;
}

/** Cues joined to paragraphs of about half a minute, so that times cost little. */
export function paragraphs(cues, span = 30) {
  const out = [];
  for (const {start, text} of cues) { const open = out.at(-1); if (open && start - open.start < span) open.text += ' ' + text; else out.push({start, text}); }
  return out;
}

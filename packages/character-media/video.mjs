// Recordings and videos: what is in them, their subtitles, their sound in pieces
// and single pictures. Links go through yt-dlp, files through ffmpeg.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {findProgram} from './programs.mjs';
import {clock, readSubtitles} from './timeline.mjs';

const TEXT_TRACKS = new Set(['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text']), PIECE = 120, KEEP_MS = 24 * 3600e3;
const need = name => { const found = findProgram(name); if (!found) throw Error(`这台电脑没有安装 ${name}，读不了录音和视频`); return found; };
/** Chinese, then the language of the video, then English, then whatever there is. */
export function bestLanguage(offered, own) {
  const names = offered.filter(name => !['live_chat', 'danmaku', 'rechat'].includes(name)), start = prefix => names.find(name => prefix && name.toLowerCase().split('-')[0] === prefix.toLowerCase().split('-')[0]);
  return start('zh') ?? start(own) ?? start('en') ?? names[0];
}

export class Videos {
  /** @param {{run: Function, cache: string, find?: (name: string) => string}} options cache: folder for downloads, emptied after a day */
  constructor({run, cache, find = need}) { Object.assign(this, {run, cache, find}); }

  /** What a page of a video site offers; undefined when it is no such page. */
  async page(url, {signal}) {
    const dir = await this.#folder(url), kept = path.join(dir, 'info.json');
    let info = await fs.readFile(kept, 'utf8').then(JSON.parse, () => undefined);
    if (!info) {
      let raw; try { raw = await this.#get(url, ['--skip-download', '-J'], {signal, timeoutMs: 90000, maxBytes: 48 << 20}); }
      catch (error) { if (/Unsupported URL|No suitable extractor/i.test(error.stderr ?? '')) return undefined; throw failed('打不开这个视频页面', error); }
      const {title, duration, uploader, webpage_url, language, subtitles = {}, automatic_captions = {}, is_live, _type} = JSON.parse(raw);
      if (_type === 'playlist') throw Error('这是一个列表，不是单个视频；请给出其中一个视频的网址');
      if (is_live) throw Error('这是正在进行的直播，没有可以读的完整内容');
      info = {title, duration, uploader, url: webpage_url ?? url, language, subtitles: Object.keys(subtitles ?? {}), automatic: Object.keys(automatic_captions ?? {})};
      await fs.writeFile(kept, JSON.stringify(info));
    }
    return {...info, dir};
  }

  /** @returns {Promise<{cues: {start: number, text: string}[], source: string} | undefined>} the subtitles the site has */
  async pageSubtitles(page, {signal}) {
    for (const [offered, flag, source] of [[page.subtitles, '--write-subs', '视频自带的字幕'], [page.automatic, '--write-auto-subs', '网站自动生成的字幕，可能有错字']]) {
      const language = bestLanguage(offered, page.language); if (!language) continue;
      try {
        await this.#get(page.url, ['--skip-download', flag, '--sub-langs', language, '--sub-format', 'vtt/srt/best', '--convert-subs', 'vtt', '-o', path.join(page.dir, 'subtitles.%(ext)s')], {signal});
        const file = (await fs.readdir(page.dir)).find(name => name.startsWith('subtitles.') && name.endsWith('.vtt')), cues = file ? readSubtitles(await fs.readFile(path.join(page.dir, file), 'utf8')) : [];
        if (cues.length) return {cues, source};
      } catch (error) { signal?.throwIfAborted(); if (!error.stderr) throw error; }
    }
  }

  /** The sound of a page as a file, fetched once. */
  async pageAudio(page, {signal}) {
    const has = async () => (await fs.readdir(page.dir)).find(name => /^audio\.(?!.*(?:part|ytdl)$)/.test(name));
    if (!await has()) try { await this.#get(page.url, ['-f', 'ba/b', '-S', '+size,+br', '--max-filesize', '1G', '-o', path.join(page.dir, 'audio.%(ext)s')], {signal, timeoutMs: 600000}); } catch (error) { signal?.throwIfAborted(); throw failed('声音下载失败', error); }
    const name = await has(); if (!name) throw Error('声音下载失败：文件太大或网站没有给出');
    return path.join(page.dir, name);
  }

  /** @returns {Promise<{duration: number, audio: boolean, video: boolean, subtitles: {index: number, language?: string}[]}>} */
  async inspect(file, {signal}) {
    let raw; try { raw = await this.run([this.find('ffprobe'), '-v', 'error', '-show_entries', 'format=duration:stream=index,codec_type,codec_name:stream_tags=language:stream_disposition=attached_pic', '-of', 'json', '-i', 'file:' + file], {signal}); }
    catch (error) { signal?.throwIfAborted(); throw failed('这个录音或视频打不开，文件损坏或不完整', error, false); }
    const {format = {}, streams = []} = JSON.parse(raw), duration = Number(format.duration);
    const audio = streams.some(s => s.codec_type === 'audio'), video = streams.some(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
    if (!(duration > 0) || !audio && !video) throw Error('这个录音或视频打不开，文件损坏或不完整');
    return {duration, audio, video, subtitles: streams.filter(s => s.codec_type === 'subtitle' && TEXT_TRACKS.has(s.codec_name)).map(s => ({index: s.index, language: s.tags?.language}))};
  }

  async fileSubtitles(file, tracks, {signal}) {
    const best = bestLanguage(tracks.map(t => t.language === 'chi' || t.language === 'zho' ? 'zh' : t.language === 'eng' ? 'en' : t.language ?? '')), chosen = tracks.find(t => ({chi: 'zh', zho: 'zh', eng: 'en'}[t.language] ?? t.language ?? '') === best) ?? tracks[0];
    return readSubtitles((await this.run([this.find('ffmpeg'), '-v', 'error', '-i', 'file:' + file, '-map', '0:' + chosen.index, '-f', 'webvtt', '-'], {signal, timeoutMs: 120000})).toString('utf8'));
  }

  /** Two minutes of sound from `start` on, in the recogniser's form. */
  async sound(file, start, end, {signal}) {
    return this.run([this.find('ffmpeg'), '-v', 'error', '-ss', String(start), '-t', String(Math.min(PIECE, end - start)), '-i', 'file:' + file, '-map', '0:a:0', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', '-'], {signal, timeoutMs: 120000});
  }

  /** One picture near `at`. @returns {Promise<string>} the file, in `folder` */
  async picture({file, page}, at, folder, {signal}) {
    const out = path.join(folder, `${createHash('sha256').update(file ?? page.url).digest('hex').slice(0, 8)}-${clock(at).replaceAll(':', '-')}.jpg`);
    await fs.mkdir(folder, {recursive: true});
    if (page) {
      file = path.join(page.dir, `scene-${Math.floor(at)}.mp4`);
      await this.#get(page.url, ['-f', 'bv*[height<=720]/b[height<=720]/bv*/b', '--download-sections', `*${at}-${at + 1}`, '--force-keyframes-at-cuts', '--remux-video', 'mp4', '--force-overwrites', '-o', file], {signal, timeoutMs: 180000});
    }
    await this.run([this.find('ffmpeg'), '-v', 'error', '-y', ...(page ? [] : ['-ss', String(at)]), '-i', 'file:' + file, '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", 'file:' + out], {signal});
    if (page) await fs.rm(file, {force: true});
    await fs.access(out);
    return out;
  }

  // No user configuration, no cookies, no general downloader: that one opens any address.
  #get(url, options, limits) {
    return this.run([this.find('yt-dlp'), '--ignore-config', '--no-playlist', '--no-warnings', '--no-progress', '--ies', 'default,-generic', '--ffmpeg-location', path.dirname(this.find('ffmpeg')), ...options, '--', url], {timeoutMs: 120000, ...limits, cwd: this.cache});
  }
  async #folder(key) {
    const dir = path.join(this.cache, createHash('sha256').update(key).digest('hex').slice(0, 24));
    await fs.mkdir(dir, {recursive: true, mode: 0o700});
    return dir;
  }
  /** Removes downloads of an earlier day. */
  async tidy(now = Date.now()) {
    for (const name of await fs.readdir(this.cache).catch(() => [])) {
      const at = path.join(this.cache, name), {mtimeMs} = await fs.stat(at).catch(() => ({mtimeMs: now}));
      if (/^[0-9a-f]{24}$/.test(name) && now - mtimeMs > KEEP_MS) await fs.rm(at, {recursive: true, force: true});
    }
  }
}

/** The reason a program gives, in one line. */
function failed(what, error, detail = true) {
  if (!('stderr' in error)) return error;
  const line = error.stderr.split('\n').findLast(l => /error/i.test(l)) ?? '';
  return Error(what + (detail && line ? '：' + line.replace(/^ERROR:\s*/, '').slice(0, 300) : ''));
}

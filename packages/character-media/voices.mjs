// Where the character's voice comes from: the voices of macOS, or a speech server
// of the user on this computer that speaks OpenAI's /v1/audio/speech. Each is a
// provider of the Host's speech service, so another engine needs no change elsewhere.
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {readWave, resample, writeWave} from './wave.mjs';

/** The one provider this package registers; a cloud one of the Host is never used for replies. */
export const PROVIDER = 'character-voice';
const SPEECH_RATE = 24000, MAX_BYTES = 32 << 20;
const info = (name, voices) => ({id: PROVIDER, name, location: 'host-local', audio: {encoding: 'pcm-s16le', sampleRate: SPEECH_RATE}, maxCharacters: 1000, voices});
/** The samples as the Host's service passes them on: no header. */
const pcm = wav => writeWave(resample(readWave(wav), SPEECH_RATE), SPEECH_RATE).subarray(44);

/** The Chinese voices in what `say -v ?` prints, Mandarin of the mainland first. */
export function macVoices(listing, wanted) {
  const found = [...new Map(listing.split('\n').flatMap(line => { const m = /^(\S.*?)\s+(zh_[A-Z]{2})\s+#/.exec(line); return m ? [[m[1], m[2]]] : []; })).entries()];
  const rank = ([name, region]) => (wanted && (name === wanted || name.startsWith(wanted + ' (')) ? 0 : region === 'zh_CN' ? name.startsWith('Tingting') ? 1 : 2 : 3);
  return found.map((entry, at) => ({entry, at, rank: rank(entry)})).sort((a, b) => a.rank - b.rank || a.at - b.at).map(({entry}) => entry[0]);
}

/** @param {{run: Function, cache: string, voice?: string, say?: string}} options */
export async function macProvider({run, cache, voice, say = '/usr/bin/say'}) {
  const voices = macVoices((await run([say, '-v', '?'])).toString(), voice);
  if (!voices.length) throw Error('This Mac has no Chinese voice');
  return {info: info('macOS', voices), async *synthesize({text, voice}, signal) {
    const base = path.join(cache, 'say-' + randomUUID());
    try {
      // The text goes through a file: other users of the Mac can read a command line.
      await fs.writeFile(base + '.txt', text, {mode: 0o600});
      await run([say, '-v', voice, '-f', base + '.txt', '-o', base + '.wav', '--file-format=WAVE', '--data-format=LEI16@' + SPEECH_RATE], {signal});
      yield pcm(await fs.readFile(base + '.wav'));
    } finally { await Promise.all(['.txt', '.wav'].map(end => fs.rm(base + end, {force: true}))); }
  }};
}

/** @param {{url: string, model?: string, voice?: string}} server url: up to /v1, on this computer only */
export function serverProvider({url, model = 'tts-1', voice = 'default'}, request = fetch) {
  const base = URL.canParse(url) ? new URL(url) : undefined;
  if (!base || base.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname) || base.username || base.search || base.hash) throw Error('voice.server.url must be an http address on this computer');
  const target = new URL(base.href.replace(/\/+$/, '') + '/audio/speech');
  return {info: info('Local speech server', [voice]), async *synthesize({text, voice}, signal) {
    const response = await request(target, {method: 'POST', redirect: 'error', signal, headers: {'content-type': 'application/json'}, body: JSON.stringify({model, voice, input: text, response_format: 'wav'})});
    if (!response.ok) throw Error('The speech server answered ' + response.status);
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; if (size > MAX_BYTES) throw Error('The speech server sent too much'); chunks.push(chunk); }
    yield pcm(Buffer.concat(chunks));
  }};
}

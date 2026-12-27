// WAV in the one form the Host's recognisers take: 16 kHz, one channel, PCM16,
// a 44-byte header. QQ and ffmpeg give other rates and headers.
export const RATE = 16000;

/** Mono samples (-1..1) of a PCM or 32-bit float WAV. */
export function readWave(bytes) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), tag = at => data.toString('latin1', at, at + 4);
  if (data.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw Error('Not a WAV recording');
  let format, body;
  for (let at = 12; at + 8 <= data.length && !body;) {
    const size = data.readUInt32LE(at + 4), start = at + 8;
    if (tag(at) === 'fmt ' && size >= 16 && start + 16 <= data.length) {
      const kind = data.readUInt16LE(start);
      // 0xFFFE: the real kind follows in the extension.
      format = {kind: kind === 0xFFFE && size >= 26 ? data.readUInt16LE(start + 24) : kind, channels: data.readUInt16LE(start + 2), rate: data.readUInt32LE(start + 4), bits: data.readUInt16LE(start + 14)};
    }
    // A program that writes to a pipe does not know the length: the rest of the file counts.
    if (tag(at) === 'data') body = data.subarray(start, Math.min(data.length, start + size));
    at = start + size + size % 2;
  }
  if (!format || !body) throw Error('Not a complete WAV recording');
  const {kind, channels, rate, bits} = format, width = bits / 8;
  const read = kind === 3 && bits === 32 ? at => body.readFloatLE(at) : kind !== 1 ? null
    : {8: at => (body[at] - 128) / 128, 16: at => body.readInt16LE(at) / 32768, 24: at => body.readIntLE(at, 3) / 8388608, 32: at => body.readInt32LE(at) / 2147483648}[bits];
  if (!read || !channels || channels > 8 || rate < 4000 || rate > 384000) throw Error('Unsupported WAV recording');
  const samples = new Float32Array(Math.floor(body.length / width / channels));
  for (let i = 0; i < samples.length; i++) { let sum = 0; for (let c = 0; c < channels; c++) sum += read((i * channels + c) * width); samples[i] = sum / channels; }
  return {rate, samples};
}

/** The same sound at another rate: the mean over each step on the way down, a line between samples on the way up. */
export function resample({rate, samples}, to = RATE) {
  if (rate === to) return samples;
  const step = rate / to, out = new Float32Array(Math.floor(samples.length / step));
  for (let i = 0; i < out.length; i++) {
    const from = i * step, first = Math.floor(from);
    if (step <= 1) { const next = Math.min(first + 1, samples.length - 1); out[i] = samples[first] + (samples[next] - samples[first]) * (from - first); continue; }
    let sum = 0, weight = 0;
    for (let n = first; n < Math.min(samples.length, from + step); n++) { const part = Math.min(n + 1, from + step) - Math.max(n, from); sum += samples[n] * part; weight += part; }
    out[i] = weight ? sum / weight : 0;
  }
  return out;
}

/** PCM16 mono with the plain 44-byte header. */
export function writeWave(samples, rate = RATE) {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0, 'latin1'); out.writeUInt32LE(out.length - 8, 4); out.write('WAVEfmt ', 8, 'latin1');
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34);
  out.write('data', 36, 'latin1'); out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), 44 + i * 2);
  return out;
}

/** Where to cut before `limit`: after the quietest tenth of a second in the last third, so that no word is halved. */
function quietCut(samples, from, limit) {
  const frame = RATE / 10; let best = limit, least = Infinity;
  for (let end = limit; end - frame >= from + (limit - from) * 2 / 3; end -= frame) { let sum = 0; for (let i = end - frame; i < end; i++) sum += samples[i] ** 2; if (sum < least) { least = sum; best = end; } }
  return best;
}

/** @returns {{start: number, audio: Buffer}[]} pieces of at most `seconds`, each a recording of its own */
export function speechPieces(bytes, seconds = 120) {
  const samples = resample(readWave(bytes)), size = seconds * RATE, out = [];
  for (let at = 0; at < samples.length;) { const end = at + size >= samples.length ? samples.length : quietCut(samples, at, at + size); out.push({start: at / RATE, audio: writeWave(samples.subarray(at, end))}); at = end; }
  return out;
}

// Host plugin: what the character can hear and read beyond text files.
// `voiceTranscriber` is what the QQ gateway asks about a voice message;
// `characterMedia` serves the character's own tools (tools.mjs).
import fs from 'node:fs';
import path from 'node:path';
import {Hearing} from './hearing.mjs';
import {Materials} from './materials.mjs';
import {bundledPython, programs} from './programs.mjs';
import {Videos} from './video.mjs';

export const name = 'character-media';
export const inject = ['subprocess', 'sandboxPolicy'];

/** @param {{cache: string}} config cache: folder for downloads; no user data, emptied after a day */
export function apply(ctx, {cache} = {}) {
  if (typeof cache !== 'string' || !path.isAbsolute(cache)) throw Error('Invalid character media option: cache');
  fs.mkdirSync(cache, {recursive: true, mode: 0o700});
  const hearing = new Hearing({speech: () => ctx.get('speechToText')}), run = programs(ctx.subprocess), videos = new Videos({run, cache});
  void videos.tidy();
  ctx.provide('voiceTranscriber', hearing);
  ctx.provide('characterMedia', {
    hearing, materials: new Materials({run, videos, hearing, python: bundledPython()}),
    workspaceOf: session => ctx.sandboxPolicy.resolve({session}).workspaceRoot,
  });
}

// Host plugin: what the character can hear and read beyond text files.
// `voiceTranscriber` is what the QQ gateway asks about a voice message;
// `voiceReplies` is what the reply policy asks about sending an answer as a voice;
// `characterMedia` serves the character's own tools (tools.mjs).
// The voice of the character is registered with the Host's speech service.
import fs from 'node:fs';
import path from 'node:path';
import {Hearing} from './hearing.mjs';
import {Materials} from './materials.mjs';
import {bundledPython, programs} from './programs.mjs';
import {VoiceReplies} from './replies.mjs';
import {Reports} from './report.mjs';
import {Screen} from './screen.mjs';
import {Speaking} from './speaking.mjs';
import {Videos} from './video.mjs';
import {macProvider, serverProvider} from './voices.mjs';

export const name = 'character-media';
export const inject = ['subprocess', 'sandboxPolicy', 'approval'];

/**
 * @param {{cache: string, voices: string, directory: string, voice?: {replies?: string, name?: string, server?: {url: string, model?: string, voice?: string}}}} config
 *   cache: folder for downloads, no user data, emptied after a day; voices: folder of a voice reply until it is sent, which the gateway may read; directory: data of the running character
 */
export function apply(ctx, {cache, voices, directory, voice = {}} = {}) {
  for (const [key, value] of Object.entries({cache, voices, directory})) if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error('Invalid character media option: ' + key);
  for (const folder of [cache, voices]) fs.mkdirSync(folder, {recursive: true, mode: 0o700});
  const hearing = new Hearing({speech: () => ctx.get('speechToText')}), run = programs(ctx.subprocess), videos = new Videos({run, cache}), python = bundledPython();
  void videos.tidy();
  // What a crash left behind.
  for (const left of fs.readdirSync(voices)) if (/\.(wav|txt)$/.test(left)) fs.rmSync(path.join(voices, left), {force: true});
  const log = text => ctx.logger?.warn(text), server = voice.server && serverProvider(voice.server);
  const speaking = new Speaking({speech: () => ctx.get('textToSpeech'), deliver: (agent, message, options) => ctx.get('characterIdentity').reply(agent, message, options), folder: voices, file: path.join(directory, 'voice-replies.json'), mode: voice.replies, log});
  ctx.inject(['textToSpeech'], async inner => {
    const provider = server ?? (process.platform === 'darwin' ? await macProvider({run, cache: voices, voice: voice.name}).catch(error => { log('No voice for replies: ' + error.message); }) : undefined);
    if (provider) inner.effect(() => inner.textToSpeech.register(provider));
  });
  ctx.provide('voiceTranscriber', hearing);
  ctx.provide('voiceReplies', new VoiceReplies({speaking, isCurrent: agent => ctx.get('characterIdentity')?.isCurrentAgent(agent) === true, log}));
  ctx.provide('characterMedia', {
    screen: process.platform === 'darwin' ? new Screen({run, approval: ctx.approval, isCurrent: agent => ctx.get('characterIdentity')?.isCurrentAgent(agent) === true}) : undefined,
    hearing, speaking, materials: new Materials({run, videos, hearing, python}), reports: new Reports({run, python, office: () => ctx.get('officeKit'), log}),
    workspaceOf: session => ctx.sandboxPolicy.resolve({session}).workspaceRoot,
  });
}

// Loaded by scripts/run-setup.mjs into the Home that `setup` installed. It opens
// one Agent per Preset and reports the instructions, tools and skills it is given.
// No turn runs: the Owner Preset refuses input outside its bound QQ conversation.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {toolNames} from './host-tools.mjs';
import {pdf} from './fixtures/media.mjs';
import {writeWave} from '../packages/character-media/wave.mjs';

// What the model would call for a document. Straight to each tool: the Owner Preset
// refuses the Host's tool pipeline outside its bound QQ conversation.
async function documents(ctx, agent, cwd) {
  const call = (name, args) => ctx.tools.get(name, agent).execute(args, {agent, signal: AbortSignal.timeout(90000), callId: 'probe-' + randomUUID()});
  fs.writeFileSync(path.join(cwd, 'paper.pdf'), pdf(['Revenue grew 12 percent', '']));
  const {text: read} = await call('read_material', {source: 'paper.pdf'});
  // What the pipeline reports once the Office skill is loaded.
  ctx.emit('tools/result', {agent, name: 'skill', arguments: {name: 'office'}, callId: 'probe', signal: AbortSignal.timeout(1000)}, {isError: false, content: [], value: {}});
  const toolsAfterSkill = toolNames(ctx, agent).sort(), {python} = await call('load_workspace_dependencies', {});
  execFileSync(python, ['-c', "import docx,sys;d=docx.Document();d.add_heading('Report');d.add_paragraph('Every claim has a source');d.save(sys.argv[1])", path.join(cwd, 'report.docx')]);
  const converted = await call('document_convert', {input: path.join(cwd, 'report.docx'), format: 'pdf'});
  // The report of a job with three materials: one is damaged, one is a recording that nothing here can write down yet.
  fs.writeFileSync(path.join(cwd, 'broken.pdf'), pdf(['x']).subarray(0, 60)); fs.writeFileSync(path.join(cwd, 'talk.wav'), writeWave(new Float32Array(32000)));
  const log = [], note = async source => { let text, meta, isError = false; try { const value = await call('read_material', {source}); text = value.text; meta = ctx.tools.get('read_material', agent).output.presentationMeta({source}, value); if (!meta.version) throw Error('no version noted for ' + source); } catch (error) { text = 'Error: ' + error.message; isError = true; } const callId = 'r' + log.length; log.push({type: 'tool/call', data: {turn: 1, callId, name: 'read_material', arguments: JSON.stringify({source})}}, {type: 'tool/result', data: {turn: 1, message: {source: {callId}, content: [{type: 'text', text}], isError}, meta}}); };
  for (const source of ['paper.pdf', 'broken.pdf', 'talk.wav']) await note(source);
  const written = await ctx.get('characterMedia').reports.write({seq: log.length, eventAt: seq => log[seq]}, {title: '第一季度经营情况', materials: ['paper.pdf', 'broken.pdf', 'talk.wav'], points: [
    {section: '收入', text: '收入比上一季度增长百分之十二，是本季度最明显的变化。', sources: [{material: 1, quote: 'Revenue grew 12 percent'}]}, {section: '收入', text: '推断：如果趋势不变，下一季度仍会增长。', sources: [{material: 1, quote: 'grew 12 percent'}]}]}, {workspace: cwd, signal: AbortSignal.timeout(90000)});
  return {written, pdf: read, toolsAfterSkill, python, convertedText: (await call('read_material', {source: converted.file})).text};
}

export const name = 'setup-probe';
export const inject = ['agents', 'agentPresets', 'llm', 'tools', 'skills'];
export function apply(ctx, {cwd, result, presets}) {
  const timer = setTimeout(async () => {
    const report = {}, handles = [];
    try {
      for (const preset of presets) {
        const handle = await ctx.agents.create({sessionId: randomUUID(), agentOptions: {provider: 'configured-provider', model: 'fixture'}, meta: {cwd, agentPreset: preset}, setup: async c => { await ctx.agentPresets.mount(c, preset); }});
        handles.push(handle);
        const agent = handle.agent;
        await new Promise(resolve => setTimeout(resolve, 1000));// some per-Agent tools register after create
        report[preset] = {
          system: JSON.stringify(await agent.ctx.systemPrompt.assemble({agent, scope: agent})),
          tools: toolNames(ctx, agent).sort(),
          skills: (await ctx.skills.list({scope: agent, cwd})).map(skill => skill.name).sort(),
        };
        if (preset === 'qq-character') {
          report.documents = await documents(ctx, agent, cwd);
          // From the reply policy, inside the scope of the character, to the service of character-media.
          const replies = ctx.get('voiceReplies'); let asked; replies.heard = message => { asked = message; };
          ctx.agentPresets.serviceFor(agent, 'interactionPolicy').get(agent).admitInput({id: 'probe'}, {text: '你好', voice: true}); delete replies.heard;
          report.heard = {agent: asked?.agent === agent, text: asked?.text, voice: asked?.voice, ask: typeof asked?.ask};
        }
      }
      const speech = ctx.get('speechToText')?.snapshot();
      report.speech = {providers: speech?.providers.map(p => [p.id, p.location, p.preparation.phase]), heard: ctx.get('voiceTranscriber')?.state()};
      const voice = ctx.get('textToSpeech'), {speaking} = ctx.get('characterMedia'); report.voice = {mode: speaking.mode(), providers: voice.snapshot().providers.map(p => [p.id, p.location])};
      if (report.voice.providers.length) { let bytes = 0; for await (const chunk of voice.synthesize(voice.resolve({text: '你好，今天过得怎么样？'}), AbortSignal.timeout(30000))) bytes += chunk.length; report.voice.seconds = bytes / 48000; }
    } catch (error) { report.error = [error, ...error.errors ?? []].map(e => e.stack).join('\n'); }
    for (const handle of handles) await handle.dispose().catch(() => {});
    fs.writeFileSync(result + '.tmp', JSON.stringify(report)); fs.renameSync(result + '.tmp', result);
  }, 1500);
  ctx.effect(() => () => clearTimeout(timer));
}

// Loaded by scripts/run-setup.mjs into the Home that `setup` installed. It opens
// one Agent per Preset and reports the instructions, tools and skills it is given.
// No turn runs: the Owner Preset refuses input outside its bound QQ conversation.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {toolNames} from './host-tools.mjs';
import {pdf} from './fixtures/media.mjs';

// What the model would call for a document. Straight to each tool: the Owner Preset
// refuses the Host's tool pipeline outside its bound QQ conversation.
async function documents(ctx, agent, cwd) {
  const call = (name, args) => ctx.tools.get(name, agent).execute(args, {agent, signal: AbortSignal.timeout(90000), callId: 'probe-' + randomUUID()});
  fs.writeFileSync(path.join(cwd, 'paper.pdf'), pdf(['Revenue grew 12 percent', '']));
  const read = await call('read_material', {source: 'paper.pdf'});
  // What the pipeline reports once the Office skill is loaded.
  ctx.emit('tools/result', {agent, name: 'skill', arguments: {name: 'office'}, callId: 'probe', signal: AbortSignal.timeout(1000)}, {isError: false, content: [], value: {}});
  const toolsAfterSkill = toolNames(ctx, agent).sort(), {python} = await call('load_workspace_dependencies', {});
  execFileSync(python, ['-c', "import docx,sys;d=docx.Document();d.add_heading('Report');d.add_paragraph('Every claim has a source');d.save(sys.argv[1])", path.join(cwd, 'report.docx')]);
  const converted = await call('document_convert', {input: path.join(cwd, 'report.docx'), format: 'pdf'});
  return {pdf: read, toolsAfterSkill, python, convertedText: await call('read_material', {source: converted.file})};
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
        if (preset === 'qq-character') report.documents = await documents(ctx, agent, cwd);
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

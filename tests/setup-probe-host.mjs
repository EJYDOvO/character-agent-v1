// Loaded by scripts/run-setup.mjs into the Home that `setup` installed. It opens
// one Agent per Preset and reports the instructions, tools and skills it is given.
// No turn runs: the Owner Preset refuses input outside its bound QQ conversation.
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {toolNames} from './host-tools.mjs';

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
      }
    } catch (error) { report.error = error.stack; }
    for (const handle of handles) await handle.dispose().catch(() => {});
    fs.writeFileSync(result + '.tmp', JSON.stringify(report)); fs.renameSync(result + '.tmp', result);
  }, 1500);
  ctx.effect(() => () => clearTimeout(timer));
}

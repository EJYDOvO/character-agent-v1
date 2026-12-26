// The tools an Agent's model step declares, through the public ToolsService
// interface of DSH 0.3.0-rc.4: getAll(agent) lists the entries of the root the
// Agent selects after shadowing and restrictions (a native root lists every
// visible registration). Replaces Alpha.2's private view()/schemas().
export const visibleTools=(ctx,agent)=>new Map(ctx.tools.getAll(agent).map(tool=>[tool.name,tool]));
export const toolNames=(ctx,agent)=>[...visibleTools(ctx,agent).keys()];

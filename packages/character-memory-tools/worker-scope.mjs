// Native mask over the Host-global tools a Worker inherits. It runs inside the
// Worker Preset's own composition, so it constrains only Agents bound to that
// Preset: ctx.tools.restrict() keeps presentation, lookup and execution aligned,
// and ctx.tools.guard() refuses execution in the window before a newly
// registered global tool is masked. Tools the Worker's own Preset mounts (for
// example ones an Owner adds through Preset Manager) stay usable.
// Not an approval path or second permission system.
//
// DSH 0.3.0-rc.4 lists tools through the root registry a scope selects
// (ctx.tools.getAll); the unscoped native root lists every Host-global tool.
// A PTC root lists only its `run_code` program entry, so the globals cannot be
// enumerated: the scope then refuses to compose instead of masking nothing.
//
// RC.4 also exempts an Agent's own-scope registrations from restrict(): computer
// use registers cua_run_code on every created Agent. The Preset therefore
// selects its own root, which offers a Worker only the entries its Preset scope
// resolves (Preset tools and the allowed globals) and nothing added to the
// individual Agent; any other call fails as an unknown tool.
import {scopeOf} from '@deepseek-ai/dsh-scope';
import {workerToolAllowlist} from './worker-policy.mjs';
export const name='character-worker-tool-scope';
export const inject=['tools'];
const RUN_CODE='run_code';
export class WorkerScopeError extends Error {}
// The Host-global tool names, or undefined while no root can be read.
export function globalToolNames(tools){
 let entries;
 try{entries=tools.getAll();}
 catch(error){if(error?.name==='ToolRegistryUnavailableError')return undefined;throw error;}
 const names=entries.map(tool=>tool.name);
 if(names.includes(RUN_CODE))throw new WorkerScopeError('Worker tool scope requires the native root tool registry: the Host-global root is a PTC registry, so inherited tools cannot be listed and masked. Mount @deepseek-ai/dsh-tool-registry-native as the unscoped root.');
 return names;
}
// The Preset's root: it includes the registrations each scope sees (as every
// root does) and admits an entry for an Agent only when the Preset scope itself
// resolves that same definition.
export function presetRoot(preset){
 const sources=[];
 const find=(name,scope)=>{for(const source of sources){const tool=source.get(name,scope);if(tool!==undefined)return tool;}};
 const admitted=(tool,scope)=>tool!==undefined&&(scope===preset||find(tool.name,preset)===tool);
 return {
  register(){throw new WorkerScopeError('The Worker Preset root has no tools of its own; register through ctx.tools');},
  include(source){sources.push(source);return()=>{const i=sources.indexOf(source);if(i>=0)sources.splice(i,1);};},
  get(name,scope){const tool=find(name,scope);return admitted(tool,scope)?tool:undefined;},
  getAll(scope){const seen=new Set(),out=[];for(const source of sources)for(const tool of source.getAll(scope))if(!seen.has(tool.name)){seen.add(tool.name);if(admitted(tool,scope))out.push(tool);}return out;},
 };
}
export function apply(ctx,config={}){
 const allow=new Set(workerToolAllowlist(config.allow));
 const preset=scopeOf(ctx);if(preset===undefined)throw new WorkerScopeError('Worker tool scope must run inside its Preset composition');
 let current='',lift;
 // Global tools can appear after the Preset is composed (MCP, late plugins).
 // A refresh that cannot read the root keeps the last mask: a tools/change
 // observer that throws would fail the Host's root selection.
 const refresh=initial=>{
  let names;
  try{names=globalToolNames(ctx.tools);}
  catch(error){if(initial)throw error;ctx.logger?.warn?.(error.message);return;}
  if(names===undefined){if(initial)throw new WorkerScopeError('Worker tool scope cannot read the Host-global tools: no root tool registry is selected');return;}
  const deny=names.filter(n=>!allow.has(n)).sort(),key=deny.join('\n');if(key===current)return;
  const previous=lift;current=key;lift=deny.length?ctx.tools.restrict({deny}):undefined;previous?.();
 };
 refresh(true);ctx.on('tools/change',()=>refresh(false));
 ctx.tools.setRoot(presetRoot(preset));
 ctx.effect(()=>()=>{lift?.();lift=undefined;current='';});
 ctx.tools.guard(exec=>{
  const tool=exec.name;if(typeof tool!=='string'||allow.has(tool)||exec.agent===undefined)return;
  let global,own;
  try{global=ctx.tools.get(tool);own=ctx.tools.get(tool,exec.agent);}
  catch{return `Worker cannot run ${tool}: the Host tool registry is unavailable. Report needs_input.`;}
  if(global!==undefined&&own===global)return `Worker cannot run the Host-global tool ${tool}. Report needs_input and let the Root supply the material or perform the action.`;
 });
}

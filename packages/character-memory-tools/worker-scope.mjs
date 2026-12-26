// Native mask over the Host-global tools a Worker inherits. It runs inside the
// Worker Preset's own composition, so it constrains only Agents bound to that
// Preset: ctx.tools.restrict() keeps presentation, lookup and execution aligned,
// and ctx.tools.guard() refuses execution in the window before a newly
// registered global tool is masked. Tools the Worker's own Preset mounts (for
// example ones an Owner adds through Preset Manager) stay usable.
// Not an approval path or second permission system.
//
// The Preset selects its own root (ctx.tools.setRoot). The Host hands that root
// the registrations each scope sees, and an unscoped query of them returns the
// Host-global tools whichever root the Host itself mounts: native, PTC (whose
// ctx.tools.get() answers only run_code) or none while one is being replaced.
// So the root decides on the registrations, never on the Host's current root.
//
// RC.4 also exempts an Agent's own-scope registrations from restrict(): computer
// use registers cua_run_code on every created Agent. The root offers a Worker
// only what its Preset scope resolves (Preset tools and the allowed globals) and
// nothing added to the individual Agent; any other call is refused.
import {scopeOf} from '@deepseek-ai/dsh-scope';
import {workerToolAllowlist} from './worker-policy.mjs';
export const name='character-worker-tool-scope';
export const inject=['tools'];
export class WorkerScopeError extends Error {}
// The Preset's root. It admits an entry for an Agent only when the Preset scope
// itself resolves that same definition and it is not a Host-global tool outside
// the allowlist.
export function presetRoot(preset,allow=new Set()){
 const sources=[];
 const find=(name,scope)=>{for(const source of sources){const tool=source.get(name,scope);if(tool!==undefined)return tool;}};
 const admitted=(tool,scope)=>tool!==undefined&&(allow.has(tool.name)||find(tool.name,undefined)!==tool)&&(scope===preset||find(tool.name,preset)===tool);
 return {
  register(){throw new WorkerScopeError('The Worker Preset root has no tools of its own; register through ctx.tools');},
  include(source){sources.push(source);return()=>{const i=sources.indexOf(source);if(i>=0)sources.splice(i,1);};},
  get(name,scope){const tool=find(name,scope);return admitted(tool,scope)?tool:undefined;},
  getAll(scope){const seen=new Set(),out=[];for(const source of sources)for(const tool of source.getAll(scope))if(!seen.has(tool.name)){seen.add(tool.name);if(admitted(tool,scope))out.push(tool);}return out;},
  hostGlobal:name=>find(name,undefined),
  hostGlobalNames:()=>[...new Set(sources.flatMap(source=>source.getAll(undefined).map(tool=>tool.name)))]
 };
}
export function apply(ctx,config={}){
 const allow=new Set(workerToolAllowlist(config.allow));
 const preset=scopeOf(ctx);if(preset===undefined)throw new WorkerScopeError('Worker tool scope must run inside its Preset composition');
 const root=presetRoot(preset,allow);ctx.tools.setRoot(root);
 let current='',lift;
 // The root already refuses unlisted globals; the native mask also keeps their
 // prompt guidance out. Global tools can appear later (MCP, late plugins). A
 // refresh that fails keeps the last mask: a tools/change observer that throws
 // would fail the Host's own root selection.
 const refresh=()=>{
  const deny=root.hostGlobalNames().filter(n=>!allow.has(n)).sort(),key=deny.join('\n');if(key===current)return;
  const previous=lift;current=key;lift=deny.length?ctx.tools.restrict({deny}):undefined;previous?.();
 };
 refresh();ctx.on('tools/change',()=>{try{refresh();}catch(error){ctx.logger?.warn?.(error.message);}});
 ctx.effect(()=>()=>{lift?.();lift=undefined;current='';});
 ctx.tools.guard(exec=>{
  const tool=exec.name;if(typeof tool!=='string'||allow.has(tool)||exec.agent===undefined)return;
  let global,own;
  try{global=root.hostGlobal(tool);own=ctx.tools.get(tool,exec.agent);}
  catch{return `Worker cannot run ${tool}: the Host tool registry is unavailable. Report needs_input.`;}
  if(global!==undefined&&(own===undefined||own===global))return `Worker cannot run the Host-global tool ${tool}. Report needs_input and let the Root supply the material or perform the action.`;
 });
}

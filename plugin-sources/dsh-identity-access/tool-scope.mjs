// Native Preset-local tool policy for the contact/guest role Presets. Covers
// inherited and late-registered global tools, not just the prompt catalog.
// Independent of Memory, Persona and the identity service.
//
// DSH 0.3.0-rc.4 exempts an Agent's own-scope registrations from restrict():
// computer use, for example, registers cua_run_code on every created Agent.
// The Preset therefore also selects its own native root registry limited to
// the allowed names (as the official chat Preset does), which hides and
// refuses every other entry, including Agent-scoped ones.
import {apply as nativeRoot} from '@deepseek-ai/dsh-tool-registry-native';
export const name='role-tool-scope';
export const inject=['tools'];
export function apply(ctx,config={}){
 const allow=config.allow??[];
 if(!Array.isArray(allow)||allow.some(n=>typeof n!=='string'||!/^\w+$/.test(n))||new Set(allow).size!==allow.length)throw Error('Invalid role Preset tool policy');
 ctx.effect(()=>ctx.tools.restrict({allow:[...allow]}));
 nativeRoot(ctx,{allow:[...allow]});
 const names=new Set(allow);
 ctx.tools.guard(exec=>typeof exec.name!=='string'||names.has(exec.name)?undefined:'Role Preset does not authorize this tool');
}

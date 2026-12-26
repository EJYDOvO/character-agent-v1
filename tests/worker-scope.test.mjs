import test from 'node:test';import assert from 'node:assert/strict';import {registerHooks} from 'node:module';
// Stand-in for the Host's scope tag: a fake Preset Context carries its key.
const stub='data:text/javascript,'+encodeURIComponent('export function scopeOf(ctx){return ctx.scopeKey;}');
const hooks=registerHooks({resolve(specifier,context,next){if(specifier==='@deepseek-ai/dsh-scope'&&context.parentURL?.endsWith('/character-memory-tools/worker-scope.mjs'))return next(stub,context);return next(specifier,context);}});
const {apply}=await import('../packages/character-memory-tools/worker-scope.mjs');hooks.deregister();
import {workerGlobalTools} from '../packages/character-memory-tools/worker-policy.mjs';

// Fake DSH 0.3.0-rc.4 registry: an unscoped native root listing the global
// tools (getAll), a Worker Preset tool and a Root-only shadow. `root.mode`
// switches the unscoped root to PTC (lists only run_code) or unavailable.
// Scope chain: global -> Preset (restrictions, preset_tool) -> Agent, whose own
// registrations (`agentOwn`, e.g. computer use) restrictions do not reach.
function fixture(globals,config,root={mode:'native'},agentOwn=[]){
 const tools=new Map(globals.map(n=>[n,{name:n}])),restrictions=[],guards=[],listeners=[],effects=[],warnings=[];let changes=0;
 const unavailable=()=>Object.assign(new Error('no root'),{name:'ToolRegistryUnavailableError'});
 const presetTool={name:'preset_tool'},worker={id:'worker'},presetKey={id:'preset'},own=new Map(agentOwn.map(n=>[n,{name:n}]));let presetRootSelected;
 const atPreset=()=>{const out=new Map(tools);out.set('preset_tool',presetTool);for(const r of restrictions)for(const n of r.deny)out.delete(n);return out;};
 const registrations=scope=>scope===presetKey?atPreset():scope===worker?new Map([...atPreset(),...own]):new Map(tools);
 const visible=agent=>agent===worker&&presetRootSelected?new Map(presetRootSelected.getAll(worker).map(t=>[t.name,t])):registrations(agent);
 const ctx={
  tools:{getAll(){if(root.mode==='unavailable')throw unavailable();return root.mode==='ptc'?[{name:'run_code'}]:[...tools.values()];},
   get(n,agent){if(root.mode==='unavailable')throw unavailable();return agent?visible(agent).get(n):tools.get(n);},
   setRoot(registry){assert.equal(presetRootSelected,undefined,'one root per scope');registry.include({get:(n,scope)=>registrations(scope).get(n),getAll:scope=>[...registrations(scope).values()]});presetRootSelected=registry;},
   restrict(filter){assert(filter.deny.every(n=>tools.has(n)),'unknown name');const r={deny:filter.deny};restrictions.push(r);changes++;return()=>{restrictions.splice(restrictions.indexOf(r),1);};},
   guard(g){guards.push(g);}},
  scopeKey:presetKey,on(event,fn){assert.equal(event,'tools/change');listeners.push(fn);},effect(fn){effects.push(fn());},
  logger:{warn:message=>warnings.push(message)}
 };
 apply(ctx,config);
 return {ctx,tools,own,restrictions,worker,root:()=>presetRootSelected,changes:()=>changes,emit(){for(const l of listeners)l();},
  warnings,denied:name=>guards.map(g=>g({name,agent:worker})).find(Boolean),visible:name=>visible(worker).has(name),dispose(){for(const e of effects)e();}};
}

test('Worker scope masks every Host-global tool except the read-only search allowlist',()=>{
 const f=fixture(['advanced_search','weather','long_task_create','qqbot_send_file','mcp__browser__browser_run_code_unsafe']);
 assert(f.visible('advanced_search')&&f.visible('weather')&&f.visible('preset_tool'));
 for(const n of ['long_task_create','qqbot_send_file','mcp__browser__browser_run_code_unsafe'])assert(!f.visible(n),n);
 assert.deepEqual(f.restrictions[0].deny,['long_task_create','mcp__browser__browser_run_code_unsafe','qqbot_send_file']);
 assert.equal(f.denied('advanced_search'),undefined);assert.equal(f.denied('preset_tool'),undefined);
});
test('A global tool registered later is masked on change and refused by the guard before that',()=>{
 const f=fixture(['advanced_search']);assert.equal(f.restrictions.length,0);
 f.tools.set('late_browser_tool',{name:'late_browser_tool'});
 assert.match(f.denied('late_browser_tool'),/Host-global tool late_browser_tool/);
 f.emit();assert(!f.visible('late_browser_tool'));assert.equal(f.restrictions.length,1);
 const before=f.changes();f.emit();assert.equal(f.changes(),before,'unchanged tool set must not re-restrict');
 f.tools.delete('late_browser_tool');f.emit();assert.equal(f.restrictions.length,0);
});
test('Explicit empty allowlist masks search too; disposal lifts only its own mask',()=>{
 const f=fixture(workerGlobalTools.slice(0,2),{allow:[]});
 for(const n of workerGlobalTools.slice(0,2))assert(!f.visible(n));
 f.dispose();assert.equal(f.restrictions.length,0);
 assert.throws(()=>fixture([],{allow:'advanced_search'}));
});
test('A PTC Host-global root cannot be enumerated: the Worker scope refuses to compose instead of masking nothing',()=>{
 assert.throws(()=>fixture(['long_task_create'],undefined,{mode:'ptc'}),/requires the native root tool registry/);
 assert.throws(()=>fixture(['long_task_create'],undefined,{mode:'unavailable'}),/no root tool registry is selected/);
});
test('A root that becomes PTC or unavailable later keeps the last mask; the guard refuses while lookups fail',()=>{
 const root={mode:'native'},f=fixture(['advanced_search','long_task_create'],undefined,root);
 assert(!f.visible('long_task_create'));
 for(const mode of ['ptc','unavailable']){root.mode=mode;f.tools.delete('long_task_create');f.emit();assert.equal(f.restrictions.length,1,mode+' keeps the mask');}
 assert.equal(f.warnings.length,1,'a PTC root is reported once per change');
 assert.match(f.denied('long_task_create'),/registry is unavailable/);
 root.mode='native';f.emit();assert.equal(f.restrictions.length,0,'native root restores the live mask');
});
test('Tools added to the Worker Agent itself (computer use) are neither offered nor resolvable; Preset tools and allowed search stay',()=>{
 const f=fixture(['advanced_search','long_task_create'],undefined,{mode:'native'},['cua_run_code']),root=f.root();
 assert(root,'the Worker Preset selects its own root');
 assert.deepEqual(root.getAll(f.worker).map(t=>t.name).sort(),['advanced_search','preset_tool']);
 assert.equal(root.get('cua_run_code',f.worker),undefined,'an unknown tool at execution');
 assert.equal(root.get('preset_tool',f.worker)?.name,'preset_tool');
 f.own.set('late_agent_tool',{name:'late_agent_tool'});assert.equal(root.get('late_agent_tool',f.worker),undefined,'late Agent-scoped tools too');
 assert.throws(()=>root.register({name:'x'}),/no tools of its own/);
});
test('The Worker scope refuses to compose outside a Preset scope',()=>{
 assert.throws(()=>apply({tools:{getAll:()=>[]},on(){},effect(){}},{}),/inside its Preset composition/);
});

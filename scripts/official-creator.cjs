// Locate the official Creator in the Host's own preset patch by its stable ID
// (row `preset-cordis`, Agent Preset `cordis`), never by position, and check
// the delegation layout Character builds on. An unknown layout is a build
// failure that names what was found, not a silently different composition.
const CREATOR_ROW='preset-cordis',CREATOR_ID='cordis',PRESET='@deepseek-ai/dsh-agent-preset',SUBAGENT='@deepseek-ai/dsh-tool-subagent';
const review=message=>Error(message+'; review the official Creator before building');
function findCreator(docs){
 if(!Array.isArray(docs))throw review('Official Creator patch is not a YAML sequence');
 const rows=docs.flatMap(doc=>Array.isArray(doc?.insert)?doc.insert:[]);
 const found=rows.filter(row=>row?.id===CREATOR_ROW);
 if(found.length!==1)throw review(`Official Creator row ${CREATOR_ROW} found ${found.length} times (rows: ${rows.map(row=>row?.id).join(', ')||'none'})`);
 const creator=found[0];
 if(creator.name!==PRESET||creator.config?.id!==CREATOR_ID||!Array.isArray(creator.config?.plugins))
  throw review(`Official Creator ${CREATOR_ROW} changed shape (plugin ${creator.name}, preset ${creator.config?.id})`);
 creatorDelegation(creator);
 return creator;
}
// DSH 0.3 keeps the delegation rows in a group "delegation"; DSH 0.4 lists them directly.
const delegationRows=({config:{plugins}})=>[...(plugins.find(p=>p.id==='delegation')?.config??[]),...plugins.filter(p=>/^tool-subagent/.test(p.id)||p.name===SUBAGENT)];
// The native Spawn row Character narrows to its Worker Presets.
// Model selection flags stay as the Host ships them.
function creatorDelegation(creator){
 const group=creator.config.plugins.find(plugin=>plugin.id==='delegation');
 if(group&&(group.name!=='cordis:group'||!Array.isArray(group.config)))throw review('Official Creator "delegation" is not a cordis:group');
 const rows=delegationRows(creator);
 const spawns=rows.filter(row=>row?.config?.provider==='spawn'&&row.name===SUBAGENT);
 if(spawns.length!==1||spawns[0].id!=='tool-subagent')
  throw review(`Official Creator Spawn composition changed (spawn rows: ${spawns.map(row=>row.id).join(', ')||'none'}; delegation rows: ${rows.map(row=>row?.id).join(', ')||'none'})`);
 return {rows,spawn:spawns[0]};
}
module.exports={findCreator,creatorDelegation,delegationRows,CREATOR_ROW,CREATOR_ID};

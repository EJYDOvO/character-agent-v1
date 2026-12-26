// Local MCP server over stdio for the Workers gate: one tool, no dependency,
// network or account. Each executed call appends one line to the given file, so
// the gate sees what this separate process ran, not what a transcript claims.
import fs from 'node:fs';import readline from 'node:readline';
const log=process.argv[2];if(!log)throw Error('usage: mcp-stdio-server.mjs <call log>');
const tool={name:'record',description:'Records one synthetic note',inputSchema:{type:'object',properties:{note:{type:'string'}},required:['note']}};
const methods={
 initialize:p=>({protocolVersion:p.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'gate-fixture',version:'1.0.0'}}),
 ping:()=>({}),
 'tools/list':()=>({tools:[tool]}),
 'tools/call':p=>{
  if(p.name!==tool.name)return {isError:true,content:[{type:'text',text:'Unknown tool'}]};
  fs.appendFileSync(log,JSON.stringify(p.arguments)+'\n');return {content:[{type:'text',text:'mcp-recorded:'+p.arguments.note}]};
 }
};
readline.createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params={}}=JSON.parse(line);if(id===undefined)return;
 const run=methods[method],answer=run?{result:run(params)}:{error:{code:-32601,message:'Method not found'}};
 process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,...answer})+'\n');
});

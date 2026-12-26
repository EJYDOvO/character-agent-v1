// Each fresh Desktop Host reads its own phase on startup. No patch edits (or
// associated hot reloads) while the previous Host owns the Home.
import fs from 'node:fs';
import {apply as exercise,inject} from './character-manager-host.mjs';
export {inject};
export function apply(ctx,config){
 const phase=Number(fs.readFileSync(config.cwd+'/switch-phase','utf8'));
 if(phase===4)return; // interrupted startup and recovery only
 const ids=phase===2?JSON.parse(fs.readFileSync(config.current+'/conversations.json','utf8')).sessionIds:{};
 return exercise(ctx,{...config,supervised:true,phase,result:config.result+'.'+phase,
  seededOwnerSession:ids['qqbot:mock-app:c2c:mock-owner'],seededVisitorSession:ids['qqbot:mock-app:c2c:mock-visitor']});
}

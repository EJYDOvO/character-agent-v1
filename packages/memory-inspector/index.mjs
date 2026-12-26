import {controller} from './controller.mjs';
import {handler} from './http.mjs';
export const name='memory-inspector';
export const inject=['webServer','connection','connection.authentication','memoryIdentity','dshMemory','ownerHttp'];
export function apply(ctx,config={}){
 if(config.enabled===false)return;
 if(!['127.0.0.1','::1'].includes(ctx.webServer.host))throw Error('Memory Inspector requires a loopback DSH Web listener');
 let closed=false;
 const serve=handler({ownerHttp:ctx.ownerHttp.handler,connection:ctx.connection,origin:()=>ctx.webServer.getOrigin(),dispatch:controller(ctx.dshMemory,ctx.memoryIdentity,{writable:config.writable===true}),isClosed:()=>closed});
 ctx.effect(()=>{const release=ctx.webServer.register({kind:'prefix',path:'/memory-inspector',auth:'required',handler:serve});return()=>{closed=true;release();};});
}

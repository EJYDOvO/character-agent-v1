// Where a path really is, for keeping private data out of a source checkout.
// A string prefix misses links, other letter case, /tmp aliases, firmlinks and
// Windows junctions, so directories are compared by file-system identity. The
// target need not exist: its nearest existing ancestor decides. Read-only.
const fs=require('node:fs'),path=require('node:path');
function nearestReal(target){
 for(let d=path.resolve(target);;){
  let found=true;try{fs.lstatSync(d);}catch(error){if(error.code!=='ENOENT'&&error.code!=='ENOTDIR')throw error;found=false;}
  if(found){try{return fs.realpathSync.native(d);}catch(error){throw Error('Unresolvable link in path: '+d,{cause:error});}}
  const up=path.dirname(d);if(up===d)throw Error('No existing ancestor: '+target);d=up;
 }
}
const id=dir=>{const s=fs.statSync(dir,{bigint:true});return s.ino===0n?undefined:s.dev+':'+s.ino;};
/** Whether `target` is `dir` or would be created inside it. */
function isInside(target,dir){
 if(!fs.existsSync(dir))return false;
 const real=fs.realpathSync.native(dir),wanted=id(real);
 for(let d=nearestReal(target);;){
  if(path.relative(real,d)===''||(wanted!==undefined&&id(d)===wanted))return true;
  const up=path.dirname(d);if(up===d)return false;d=up;
 }
}
module.exports={isInside,nearestReal};

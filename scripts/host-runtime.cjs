// Where the files of an official DSH Host are, per platform. Read-only.
//   Windows: <root>/DeepSeek Harness.exe, <root>/resources/app.asar
//   macOS:   <root> is "DeepSeek Harness.app" or its "Contents" folder;
//            Contents/MacOS/DeepSeek Harness, Contents/Resources/app.asar
//            (a folder that is not an app bundle keeps the Windows layout)
// DSH_RESOURCES_DIR (or the resourcesDir option) moves the resources folder of the
// Host the environment selects. An explicitly named Host is only its own files.
const fs=require('node:fs'),path=require('node:path');
const CLI='app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js';
function hostLayout(root,{platform=process.platform,env=process.env,resourcesDir}={}){
 if(root===undefined){root=env.DSH_CHARACTER_HOST_ROOT||env.DSH_INSTALL_ROOT;resourcesDir??=env.DSH_RESOURCES_DIR;}
 if(!root)throw Error('Set DSH_CHARACTER_HOST_ROOT (or DSH_INSTALL_ROOT) to the DSH Host');
 if(!path.isAbsolute(root))throw Error('DSH_CHARACTER_HOST_ROOT must be absolute');
 root=path.resolve(root);
 let exe,resources,executable;
 // A macOS app bundle; any other folder (e.g. a copied Windows Host or a test
 // fixture) keeps the flat <root>/resources layout on every platform.
 const bundle=platform==='darwin'&&(path.basename(root)==='Contents'||fs.existsSync(path.join(root,'Contents','MacOS')));
 if(bundle){
  const contents=path.basename(root)==='Contents'?root:path.join(root,'Contents');
  executable='MacOS/DeepSeek Harness';exe=path.join(contents,executable);resources=path.join(contents,'Resources');
  root=contents;
 }else{
  executable='DeepSeek Harness.exe';exe=path.join(root,executable);
  resources=path.join(root,fs.existsSync(path.join(root,'resources/app.asar'))||!fs.existsSync(path.join(root,'Resources/app.asar'))?'resources':'Resources');
 }
 if(resourcesDir)resources=path.resolve(resourcesDir);
 const asar=path.join(resources,'app.asar');
 return {platform,bundle,root,exe,executable,resources,asar,unpacked:asar+'.unpacked',cli:path.join(resources,CLI)};
}
// A DSH_RESOURCES_DIR that is not this Host's own folder: files checked here
// would not be the files another step loads. Returns the reason, or undefined.
function resourcesConflict(root,{env=process.env,platform}={}){
 if(!env.DSH_RESOURCES_DIR)return;
 const own=hostLayout(root,{env:{},...(platform?{platform}:{})}).resources,real=dir=>{try{return fs.realpathSync.native(dir);}catch{return path.resolve(dir);}};
 if(real(env.DSH_RESOURCES_DIR)!==real(own))return 'DSH_RESOURCES_DIR points outside the selected Host; unset it';
}
module.exports={hostLayout,resourcesConflict,CLI};
if(require.main===module)console.log(JSON.stringify(hostLayout(),null,2));

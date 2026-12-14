// Where the files of an official DSH Host are, per platform. Read-only.
//   Windows: <root>/DeepSeek Harness.exe, <root>/resources/app.asar
//   macOS:   <root> is "DeepSeek Harness.app" or its "Contents" folder;
//            Contents/MacOS/DeepSeek Harness, Contents/Resources/app.asar
//            (a folder that is not an app bundle keeps the Windows layout)
// DSH_RESOURCES_DIR overrides the resources folder on either platform.
const fs=require('node:fs'),path=require('node:path');
const CLI='app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js';
function hostLayout(root=process.env.DSH_CHARACTER_HOST_ROOT||process.env.DSH_INSTALL_ROOT,{platform=process.platform,env=process.env}={}){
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
 if(env.DSH_RESOURCES_DIR)resources=path.resolve(env.DSH_RESOURCES_DIR);
 const asar=path.join(resources,'app.asar');
 return {platform,bundle,root,exe,executable,resources,asar,unpacked:asar+'.unpacked',cli:path.join(resources,CLI)};
}
module.exports={hostLayout,CLI};
if(require.main===module)console.log(JSON.stringify(hostLayout(),null,2));

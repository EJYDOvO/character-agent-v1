// QQTK lives in this repository. An explicit clone path still overrides it.
const path=require('node:path');
module.exports=explicit=>path.resolve(explicit||process.env.DSH_QQTK_PROJECT||path.join(__dirname,'../qqtk'));

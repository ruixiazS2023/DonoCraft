const fs=require('node:fs'),path=require('node:path');
const root=process.env.DONOCRAFT_AGENT_SMOKE_ROOT,scenario=process.env.DONOCRAFT_WORKBENCH_SCENARIO;
fs.mkdirSync(path.join(root,'profile'),{recursive:true});
  const { bundledComposition } = require('./official-composition.cjs');
  const configFile = path.join(root,'profile/official-composition.json');
  let composition = bundledComposition(scenario === 'recovery' ? 'recovery' : 'default');
  if(scenario==='custom') {
    const manifest=structuredClone(require('../shared/official-workbench.cjs').DEFAULT_WORKBENCH);
    manifest.id='official.custom';manifest.navigation.reverse();manifest.navigation[0].title='编剧文稿';
    manifest.documents.reverse();manifest.documents[0].title='交付作品';
    composition.id='official.custom';composition.plugins.reverse();
    composition.plugins.find(row=>row.use==='official.workbench.default').config={manifest};
  }
  if(scenario==='declaration-recovery') composition.plugins.find(row=>row.use==='official.workbench.default').config={manifest:require('../shared/official-workbench.cjs').RECOVERY_WORKBENCH};
  if(scenario==='missing-policy') composition.plugins=composition.plugins.filter(row=>row.use!=='official.policy');
  if(scenario==='external-provider') composition.plugins.find(row=>row.use==='official.models').use='file:///tmp/untrusted-provider.cjs';
  if(scenario==='duplicate-service') composition.plugins.push({use:'official.policy'});
  if(scenario==='dono-failure') composition.id='official.retained';
  fs.writeFileSync(configFile, scenario==='malformed-config' ? '{invalid JSON' : JSON.stringify(composition));
  if(scenario==='workbench-failure') {
    const workbench=require('./official-workbench.cjs'),create=workbench.workbenchPlugin;
    workbench.workbenchPlugin=manifest=>{if(manifest.mode==='default')throw new Error('controlled workbench factory failure');return create(manifest);};
  }
  if(scenario==='dono-failure'||scenario==='policy-failure'||scenario==='extension-failure'){
    const Module=require('node:module'),load=Module._load;
    Module._load=function(request,parent,...args){
      if(scenario==='dono-failure'&&request==='./agent-runtime.cjs'&&parent?.filename.endsWith('host-runtime.cjs'))throw new Error('controlled Dono load failure');
      if(scenario==='extension-failure'&&request==='./dono-extensions.cjs'&&parent?.filename.endsWith('host-runtime.cjs'))throw new Error('controlled extension service failure');
      if(scenario==='policy-failure'&&request==='./official-application.cjs'&&parent?.filename.endsWith('host-runtime.cjs')) {
        const application = load.apply(this, arguments);
        return { applicationPlugins(...args) {
          const plugins = application.applicationPlugins(...args);
          plugins.policy.apply = () => { throw new Error('controlled policy load failure'); };
          return plugins;
        } };
      }
      return load.call(this,request,parent,...args);
    };
  }
  const hostModule=require('./host-runtime.cjs'),hostCreate=hostModule.createOfficialHost;
  hostModule.createOfficialHost=async options=>{const host=await hostCreate(options);globalThis.workbenchSmokeHost=host;return host;};
  require('./agent-smoke-bootstrap.cjs');
  if(scenario==='kernel-failure'||scenario==='policy-failure')require('electron').dialog.showMessageBox=async(_window,options)=>{
    fs.writeFileSync(path.join(root,'native-recovery.json'),JSON.stringify({title:options.title,message:options.message,buttons:options.buttons}));return{response:2};
  };

const { createOfficialHost } = require('./host-runtime.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
global.hostCompositionSmoke = { instances: 0, sources: [], hooks: [] };
const extensions = require('./dono-extensions.cjs'), createExtensions = extensions.createDonoExtensions;
let extensionContext;
extensions.createDonoExtensions = ctx => { extensionContext = ctx; return createExtensions(ctx); };
require('./host-runtime.cjs').createOfficialHost = async options => {
 const host = await createOfficialHost({
  ...options,
  createAgentRuntime(project, settings) {
    global.hostCompositionSmoke.instances++;
    const source = settings.plugins.source;
    settings.plugins.source = (...args) => {
      global.hostCompositionSmoke.sources.push(args[0]);
      return source(...args);
    };
    return new AgentRuntime(project, settings);
  },
 });
 await extensionContext.plugin({name:'official.hooks-smoke',inject:['donoExtensions'],apply(ctx){
  const note=(point,event)=>{global.hostCompositionSmoke.hooks.push({point,projectId:event.projectId,runId:event.runId,status:event.status,tool:event.tool?.name});};
  extensions.registerDonoExtension(ctx,{id:'official.hooks-smoke',
   context:event=>{note('context',event);return{text:'本地受信扩展验收：保留原权限与确认流程。'};},
   beforeTool:event=>{note('beforeTool',event);},afterTool:event=>{note('afterTool',event);},turnEnd:event=>{note('turnEnd',event);},
  });
 }});
 return host;
};
require('./agent-smoke-bootstrap.cjs');

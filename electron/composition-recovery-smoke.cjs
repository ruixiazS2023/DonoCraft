const {_electron,expect}=require('@playwright/test');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {initializeProject}=require('./project-store.cjs'),{readWorkspace,saveWorkspace}=require('./workspace-store.cjs');
const {PluginStore}=require('./plugin-store.cjs'),{PluginHost,projectKey}=require('./plugin-host.cjs');
const {installStudioComposition}=require('./plugin-studio.cjs');
const {PluginSharing,hash}=require('./plugin-sharing.cjs');
const {bundledComposition}=require('./official-composition.cjs');
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'dono-install-recovery-'));let app;
 try{
  const profile=path.join(root,'profile'),project={...await initializeProject(path.join(root,'project')),sessionId:'seed'};
  const before=readWorkspace(project);saveWorkspace(project,{...before,script:'安装中断也必须保留作品。'},before);
  const host=new PluginHost({store:new PluginStore(path.join(profile,'plugin-packages')),sandbox:{async run(_entry,input){return{text:input.input.map(item=>item.text).join('\n'),report:'fixture'};}}});host.open(project);
  await installStudioComposition(host,'seed');
  new (require('./recent-projects.cjs').RecentProjects)(path.join(profile,'recent-projects.json')).remember(project);
  const sharing=new PluginSharing({host,composition:{directory:profile,getCurrent:()=>bundledComposition('default')}});
  const next=bundledComposition('default');next.id='official.partial-install';
  sharing.compositions.begin({},next,hash(next));host.store.projects[projectKey(project)]={};host.store.save();
  await fs.writeFile(path.join(profile,'official-composition.json'),JSON.stringify(next));host.close();
  app=await _electron.launch({args:[path.join(__dirname,'agent-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root}});
  const page=await app.firstWindow();await page.waitForFunction(()=>window.donocraftDesktop);
  const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
  assert.equal((await bridge('getOfficialWorkbench')).id,'official.default');
  const current=await bridge('getActiveProject');assert.ok((await bridge('listPlugins',current.sessionId)).every(plugin=>plugin.enabledVersion));
  assert.equal((await bridge('readWorkspace',current.sessionId)).script,'安装中断也必须保留作品。');
  await assert.rejects(fs.access(path.join(profile,'composition-install.json')),{code:'ENOENT'});
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1100,800));
  await page.getByRole('button',{name:'插件',exact:true}).click();await expect(page.getByRole('button',{name:'导出当前组合',exact:true})).toBeVisible();
  await fs.mkdir('test-results/composition-sharing',{recursive:true});await page.screenshot({path:'test-results/composition-sharing/recovered.png'});
  console.log(JSON.stringify({passed:true,startupRollback:true,previousSelection:true,projectPreserved:true,paidCalls:0}));
 }finally{if(app)await app.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});

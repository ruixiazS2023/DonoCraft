// Open a real ASAR application using only isolated, pre-existing project/plugin data.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');
const { initializeProject } = require('./project-store.cjs');
const { readWorkspace, saveWorkspace } = require('./workspace-store.cjs');
const { RecentProjects } = require('./recent-projects.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginViews } = require('./plugin-views.cjs');
(async () => {
 const windows=process.platform==='win32';
 const appPath=await fs.realpath(path.resolve(process.argv[2]||(windows?'dist/host-preview/win-unpacked':`dist/host-preview/mac${process.arch==='arm64'?'-arm64':''}/DonoCraft.app`)));
 const resources=path.join(appPath,windows?'resources':'Contents/Resources'), archive=path.join(resources,'app.asar');
 const extract=file=>asar.extractFile(archive,path.normalize(file));
 const files=asar.listPackage(archive).map(file=>file.replaceAll('\\','/'));
 const expected=['electron/composition-packages.cjs','electron/bounded-file.cjs','electron/plugin-sharing.cjs','electron/dono-extensions.cjs','electron/official-composition.cjs','electron/compositions/default.json','electron/compositions/recovery.json','electron/official-workbench.cjs','electron/native-recovery.cjs','shared/official-workbench.cjs','electron/official-application.cjs','electron/official-projects.cjs','electron/async-resources.cjs','electron/host-runtime.cjs','electron/host-runtime/generated/cordis.mjs','electron/main.cjs','electron/preload.cjs','electron/plugin-views.cjs','electron/plugin-view-sdk.js','electron/plugin-studio.cjs','electron/plugin-agents.cjs','electron/plugin-nodes.cjs','electron/plugin-content.cjs','electron/plugin-events.cjs','electron/plugin-local.cjs','electron/plugin-sharing.cjs','electron/plugin-preview.cjs','electron/plugin-manifest.cjs','electron/plugin-host.cjs','electron/workflow-runner.cjs','electron/job-queue.cjs','shared/plugin-contract.cjs','shared/workflow-definitions.cjs','electron/plugins/screenwriter-studio/manifest.json','electron/plugins/screenwriter-studio/notes.js','electron/plugins/screenwriter-studio/characters.js','electron/plugins/screenwriter-studio/studio.css','electron/plugins/screenwriter-studio/subtitles.py','electron/plugins/screenwriter-studio/build-preview.sh','electron/plugins/studio-layouts/manifest.json','electron/plugins/studio-layouts/index.js','out/agent.html'];
 for(const file of expected) {
  assert.ok(files.includes('/'+file),file);
  assert.equal(extract(file).toString(),await fs.readFile(file,'utf8'),`${file}: archive matches source`);
 }
 for (const name of ['cordis','cosmokit']) assert.equal(await fs.readFile(path.join(resources,'licenses',name,'LICENSE'),'utf8'),await fs.readFile(path.join('vendor',name,'LICENSE'),'utf8'));
 assert.ok(!files.includes('/electron/plugin-view-prototype.cjs'));
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'donocraft-p1-package-')), profile=path.join(root,'profile');
 const project=await initializeProject(path.join(root,'project'));
 const base=readWorkspace(project);saveWorkspace(project,{...base,script:'林夏：包内视图验收。'},base);
 new RecentProjects(path.join(profile,'recent-projects.json')).remember(project);
 const bootComposition=JSON.parse(extract('electron/compositions/default.json'));
 bootComposition.id='official.package-smoke';bootComposition.plugins.reverse();
 bootComposition.plugins.find(row=>row.use==='official.workbench.default').config={manifest:{...require('../shared/official-workbench.cjs').DEFAULT_WORKBENCH,id:'official.package-smoke'}};
 await fs.writeFile(path.join(profile,'official-composition.json'),JSON.stringify(bootComposition));
 const host=new PluginHost({store:new PluginStore(path.join(profile,'plugin-packages')),sandbox:{async run(entry,input){return{text:input.input.map(i=>i.text).join('\n'),report:'fixture'};}}});
 host.open({...project,sessionId:'seed'});
 const manifest=JSON.parse(extract('electron/plugins/screenwriter-studio/manifest.json'));
 const bundle=Object.fromEntries([manifest.entry,...manifest.resources].map(file=>[file,extract('electron/plugins/screenwriter-studio/'+file).toString()]));
 await host.draft(manifest,bundle);host.manage('install','seed',manifest.id,manifest.version);
 const composition=JSON.parse(extract('electron/plugins/studio-layouts/manifest.json'));await host.draft(composition,{'index.js':extract('electron/plugins/studio-layouts/index.js').toString()});host.manage('install','seed',composition.id,composition.version);
 const views=new PluginViews({host,root:path.join(profile,'plugin-view-state')});
 const catalog=views.catalog('seed');views.layout('seed',{workspaceId:catalog.workspaces.find(w=>w.pluginId===composition.id).id,width:280});
 const note=views.open('seed',catalog.views[0].handle,'workspace-main');views.request('seed',note.id,'view.stage',{text:'ASAR 中恢复的创作笔记'});host.close();
 let application;
 try {
  application=await _electron.launch({executablePath:path.join(appPath,windows?'DonoCraft.exe':'Contents/MacOS/DonoCraft'),args:[`--user-data-dir=${profile}`,'--use-mock-keychain','--no-proxy-server'],cwd:root,env:windows?{SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,COMSPEC:process.env.COMSPEC,PATH:`${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`,TEMP:os.tmpdir(),TMP:os.tmpdir(),USERPROFILE:process.env.USERPROFILE,APPDATA:process.env.APPDATA,LOCALAPPDATA:process.env.LOCALAPPDATA}:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:os.tmpdir(),LANG:'en_US.UTF-8'},timeout:60000});
  const page=await application.firstWindow();
  await page.addInitScript(()=>{
    const seen=new WeakSet();
    document.addEventListener('load',event=>{
      const element=event.target;
      if(!(element instanceof HTMLIFrameElement)||seen.has(element))return;
      seen.add(element);queueMicrotask(()=>element.dispatchEvent(new Event('load')));
    },true);
  });
  await page.reload();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const state=await application.evaluate(({app})=>({packaged:app.isPackaged,path:app.getAppPath(),profile:app.getPath('userData'),versions:process.versions}));
  assert.equal(state.packaged,true);assert.equal(state.path,archive);assert.equal(state.profile,profile);
  await page.waitForFunction(()=>Boolean(window.donocraftDesktop));

  const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});const current=await bridge('getActiveProject');const agents=await bridge('pluginAgents',current.sessionId);assert.equal(agents.filter(item=>item.kind==='agent').length,2);assert.equal(agents.filter(item=>item.kind==='driver').length,1);assert.equal((await bridge('pluginNodes',current.sessionId)).length,3);assert.ok((await bridge('pluginLocalTasks',current.sessionId)).every(t=>t.binding===null));
  assert.equal((await bridge('getOfficialWorkbench')).id,'official.package-smoke');
  assert.deepEqual(await bridge('getCompositionStatus'),{canRestore:false,pendingRestart:false});
  const noteFrame=page.locator('.workspace-document:not([hidden])').frameLocator('iframe');
  await expect(noteFrame.locator('#notes')).toHaveValue('ASAR 中恢复的创作笔记');
  await expect(noteFrame.locator('#notes')).toBeEditable();
  const cast=page.locator('.plugin-workspace-secondary').frameLocator('iframe').locator('#cast');
  try { await expect(cast).toContainText('林夏'); }
  catch(error) {
    const parent=await page.locator('.plugin-workspace-secondary').evaluate(element=>({rect:element.getBoundingClientRect().toJSON(),display:getComputedStyle(element).display,workspace:document.querySelector('.agent-workspace')?.dataset,viewport:[innerWidth,innerHeight],visibility:document.visibilityState}));
    const frame=await cast.evaluate(async()=>{
      const sdk=window.donocraftView;
      const initial=await Promise.race([sdk.ready,new Promise(resolve=>setTimeout(()=>resolve('not-ready'),200))]);
      let latest;const unsubscribe=sdk.subscribe(value=>{latest=value;});unsubscribe();
      return{initial,latest,footer:document.querySelector('#footer')?.textContent};
    });
    console.error('packaged view diagnostic',JSON.stringify({parent,frame}));throw error;
  }
  const isolation=await noteFrame.locator('#notes').evaluate(()=>({bridge:typeof window.donocraftDesktop,node:typeof require}));assert.deepEqual(isolation,{bridge:'undefined',node:'undefined'});
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();await page.getByRole('button',{name:'恢复默认工作区',exact:true}).click();await expect(page.locator('#work-panel-canvas')).toBeVisible();
  await fs.mkdir('test-results/plugin-p6',{recursive:true});await page.screenshot({path:'test-results/plugin-p6/packaged-default.png'});
  assert.deepEqual(errors,[]);
  const report={passed:true,packaged:true,officialRuntime:true,trustedComposition:true,versions:state.versions,platform:process.platform,arch:process.arch,artifact:appPath,archiveMatchesSource:expected,fixture:'isolated pre-existing project and plugin',scope:'actual ASAR P0–P6 modules/resources, composed dependency workspace, formal restored note, Agent/node/local catalogs, live role view/default layout; model/process runs are tested in development fixture only',paidCalls:0};
  await fs.writeFile('test-results/plugin-p6/package-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 } finally {if(application)await application.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1});

const {_electron,expect}=require('@playwright/test');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {promisify}=require('node:util'),execFile=promisify(require('node:child_process').execFile);
const {readWorkspace}=require('./workspace-store.cjs');
async function seed(root, plugins = false) {
 await fs.mkdir(path.join(root,'profile'),{recursive:true});
 const project=await require('./project-store.cjs').initializeProject(path.join(root,'seed-project'));
 const store=require('./workspace-store.cjs'),base=store.readWorkspace(project);
 store.saveWorkspace(project,{...base,script:'林夏：保留的创作内容。'},base);
 new (require('./recent-projects.cjs').RecentProjects)(path.join(root,'profile/recent-projects.json')).remember(project);
 if(plugins){
  const host=new (require('./plugin-host.cjs').PluginHost)({store:new (require('./plugin-store.cjs').PluginStore)(path.join(root,'profile/plugin-packages')),sandbox:{async run(entry,input){return{text:input.input.map(item=>item.text).join('\n'),report:'场景检查报告'};}}});
  host.open({...project,sessionId:'seed'});
  const source=require('./plugin-studio.cjs').studioSource();await host.draft(source.manifest,source.files);host.manage('install','seed',source.manifest.id,source.manifest.version);
  const events=new (require('./plugin-events.cjs').PluginEvents)({host,nodes:new (require('./plugin-nodes.cjs').PluginNodes)({host,agents:{}})});
  events.enable('seed',events.catalog('seed')[0].id,true);events.stop();
  const views=new (require('./plugin-views.cjs').PluginViews)({host,root:path.join(root,'profile/plugin-view-state')});
  views.layout('seed',{workspaceId:views.catalog('seed').workspaces[0].id,width:280});
  const db=require('./project-store.cjs').openDatabase(project.rootPath),at=new Date(Date.now()+1000).toISOString();
  db.prepare("INSERT INTO generation_jobs(id,project_id,idempotency_key,status,input_json,created_at,updated_at,completed_at) VALUES(?,?,?,'succeeded',?,?,?,?)").run('recovery-event',project.id,'recovery-event',JSON.stringify({kind:'video',shot:'S01',script:'existing completion'}),at,at,at);db.close();host.close();
 }

}
(async()=>{
 const results=[];
 for(const scenario of ['custom','recovery','dono-failure','declaration-recovery','workbench-failure','extension-failure','missing-policy','external-provider','duplicate-service','malformed-config']){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dono-workbench-'));
  let app;
  try{
   await seed(root,scenario!=='custom');
   app=await _electron.launch({args:[path.join(__dirname,'official-workbench-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root,DONOCRAFT_WORKBENCH_SCENARIO:scenario}});
   const page=await app.firstWindow();page.setDefaultTimeout(15000);
   const errors=[];page.on('pageerror',error=>errors.push(error.message));
   await page.waitForFunction(()=>window.donocraftDesktop);
   const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
   const manifest=await bridge('getOfficialWorkbench'),project=await bridge('getActiveProject');assert.ok(project);
   const composition=await app.evaluate(()=>globalThis.workbenchSmokeHost.composition);
   const originalConfig=await fs.readFile(path.join(root,'profile/official-composition.json'),'utf8');
   if(scenario==='custom') {
    assert.equal(composition.id,'official.custom');assert.equal(composition.issue,null);
    assert.ok(composition.implementations.indexOf('official.policy')<composition.implementations.indexOf('official.dono'));
   } else {
    assert.equal(composition.mode,'recovery');assert.ok(!composition.implementations.includes('official.dono'));assert.ok(!composition.implementations.includes('official.dono-extensions'));
    assert.equal(await app.evaluate(()=>globalThis.workbenchSmokeHost.services.state.agentRuntimes.size),0);
    if(['missing-policy','external-provider','duplicate-service','malformed-config','declaration-recovery'].includes(scenario))assert.equal(composition.issue,'invalid-composition');
    if(['dono-failure','workbench-failure','extension-failure'].includes(scenario))assert.equal(composition.issue,'official-plugin-failure');
    if(scenario==='dono-failure'){
     assert.equal(JSON.parse(originalConfig).id,'official.retained');
     assert.equal((await fs.stat(path.join(root,'profile/official-recovery.json'))).isFile(),true);
    }
   }
   if(scenario==='custom'){
    assert.equal(manifest.id,'official.custom');
    await page.getByRole('button',{name:'编剧文稿',exact:true}).click();
    await expect(page.locator('#structured-script-body')).toHaveValue('林夏：保留的创作内容。');
    const labels=await page.locator('.creation-resource-rail > button').evaluateAll(items=>items.map(item=>item.getAttribute('aria-label')));
    assert.ok(labels.indexOf('编剧文稿')<labels.indexOf('制作画布'));
    await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
    await expect(page.getByRole('menuitem',{name:'交付作品',exact:true})).toBeVisible();
   }else{
    assert.equal(manifest.mode,'recovery');
    assert.equal((await bridge('pluginCatalog',project.sessionId)).workspaces.length,0);
    await expect(page.locator('.plugin-workspace-secondary iframe')).toHaveCount(0);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1100,800));
    await expect(page.getByRole('button',{name:'恢复官方工作台并重启',exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(()=>innerWidth<=1100)).toBe(true);
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    if (scenario === 'recovery') {
      const more = page.locator('.official-recovery-more summary');
      await expect(page.getByRole('button', { name: '备份项目', exact: true })).toBeHidden();
      await more.focus();
      await page.keyboard.press('Enter');
      const backup = page.getByRole('button', { name: '备份项目', exact: true });
      await expect(backup).toBeVisible();
      await expect(page.getByRole('button', { name: '下载并修复安装', exact: true })).toBeVisible();
      assert.ok(await backup.evaluate(button => {
        const bounds = button.getBoundingClientRect();
        return bounds.left >= 0 && bounds.right <= innerWidth;
      }));
      await page.keyboard.press('Enter');
      await expect(backup).toBeHidden();
    }
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1440,900));
    await expect(page.getByRole('heading',{name:'工作台恢复',exact:true})).toBeVisible();
    await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
    await page.getByRole('menuitem',{name:'项目剧本',exact:true}).click();
    await expect(page.locator('#structured-script-body')).toHaveJSProperty('readOnly',true);
    await assert.rejects(bridge('createProject'),/恢复模式/);
    await assert.rejects(bridge('installStudioPlugin',project.sessionId),/恢复模式/);
    const current=await bridge('readWorkspace',project.sessionId);
    await assert.rejects(bridge('writeWorkspace',project.sessionId,{...current,script:'forbidden'},current));
    assert.equal(readWorkspace(project).script,'林夏：保留的创作内容。');
    const empty=path.join(root,'empty-directory');await fs.mkdir(empty);
    await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});dialog.showMessageBox=async()=>({response:0});},empty);
    assert.equal(await bridge('openProject'),null);assert.deepEqual(await fs.readdir(empty),[]);
    await app.evaluate(()=>globalThis.workbenchSmokeHost.services.extensions.pluginEvents.tick());
    const db=require('./project-store.cjs').openDatabase(project.rootPath);
    assert.equal(db.prepare('SELECT count(*) AS count FROM plugin_event_receipts').get().count,0);
    assert.equal(db.prepare('SELECT count(*) AS count FROM plugin_content').get().count,0);db.close();
    const backup=await bridge('backupProject',project.sessionId);assert.ok(backup.rootPath);
    assert.equal(readWorkspace(await require('./project-store.cjs').openProject(backup.rootPath)).script,'林夏：保留的创作内容。');
    await expect(page.getByRole('button',{name:'恢复官方工作台并重启',exact:true})).toBeVisible();
    assert.equal(await fs.readFile(path.join(root,'profile/official-composition.json'),'utf8'),originalConfig);
   }
   assert.deepEqual(errors,[]);
   await fs.mkdir('test-results/cordis-migration',{recursive:true});
   await page.screenshot({path:`test-results/cordis-migration/${scenario}.png`});
   if(scenario!=='custom'){
    await app.evaluate(({app})=>{app.relaunch=()=>process.getBuiltinModule('node:fs').writeFileSync(process.getBuiltinModule('node:path').join(app.getPath('userData'),'relaunch-requested'),'yes');});
    const exited=new Promise(resolve=>app.process().once('exit',resolve));
    await bridge('restoreOfficialComposition');
    let timer;try{await Promise.race([exited,new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(new Error('restore restart timeout')),30000);})]);}finally{clearTimeout(timer);}
    app=null;
    assert.equal(await fs.readFile(path.join(root,'profile/relaunch-requested'),'utf8'),'yes');
    for(const file of ['official-composition.json','official-recovery.json'])await assert.rejects(fs.access(path.join(root,'profile',file)),{code:'ENOENT'});
   }
   results.push(scenario);
  }finally{if(app)await app.close();await fs.rm(root,{recursive:true,force:true});}
 }
 for(const scenario of ['policy-failure','kernel-failure']){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dono-native-'));
  try{
   await seed(root);
   let bootstrap=path.join(__dirname,'official-workbench-smoke-bootstrap.cjs');
   if(scenario==='kernel-failure'){
    const checkout=path.join(root,'checkout');await fs.mkdir(checkout);
    for(const name of ['electron','shared','packaging'])await fs.cp(path.join(__dirname,'..',name),path.join(checkout,name),{recursive:true,filter:file=>!file.includes(path.join('host-runtime','generated'))});
    await fs.copyFile(path.join(__dirname,'../package.json'),path.join(checkout,'package.json'));
    await fs.symlink(path.join(__dirname,'../node_modules'),path.join(checkout,'node_modules'),process.platform==='win32'?'junction':'dir');
    bootstrap=path.join(checkout,'electron/official-workbench-smoke-bootstrap.cjs');
   }
   await execFile(require('electron'),[bootstrap],{env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root,DONOCRAFT_WORKBENCH_SCENARIO:scenario},timeout:30000});
   const report=JSON.parse(await fs.readFile(path.join(root,'native-recovery.json'),'utf8'));
   assert.equal(report.title,'DonoCraft 启动失败');assert.ok(report.buttons.includes('定位项目文件夹'));
   assert.ok((await fs.readFile(path.join(root,'seed-project','donocraft.db'))).length);
   assert.equal(readWorkspace(await require('./project-store.cjs').openProject(path.join(root,'seed-project'))).script,'林夏：保留的创作内容。');
   results.push(scenario);
  }finally{await fs.rm(root,{recursive:true,force:true,maxRetries:3});}
 }
 console.log(JSON.stringify({passed:true,scenarios:results,paidCalls:0}));
})().catch(error=>{console.error(error);process.exitCode=1});

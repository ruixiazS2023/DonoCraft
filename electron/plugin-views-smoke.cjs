// Real renderer, project stores and sandboxed frame. No provider calls.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
 const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-p1-'));
 const screenshots = path.resolve('test-results/plugin-p1'); await fs.mkdir(screenshots,{recursive:true});
 const app = await _electron.launch({ args:[path.join(__dirname,'agent-smoke-bootstrap.cjs')], env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root} });
 const page = await app.firstWindow(); page.setDefaultTimeout(10000);
 const errors = []; page.on('pageerror',error=>errors.push(error.message));
 const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
 const menu=async name=>{await page.getByRole('button',{name:'打开工作内容',exact:true}).click();await page.getByRole('menuitem',{name,exact:true}).click();};
 const notebook=()=>page.locator('.workspace-document:not([hidden]) .plugin-view');
 const input=()=>notebook().frameLocator('iframe').locator('#notes');
 let stage='initialize';
 try {
  await page.waitForFunction(()=>Boolean(window.donocraftDesktop));
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1600,1000));
  const project=await bridge('createProject');
  await page.getByRole('button',{name:'插件',exact:true}).click();
  await page.locator('.plugin-install-menu > summary').click();
  await page.getByRole('button',{name:'安装并启用编剧工作室',exact:true}).click();
  await expect(page.getByRole('region',{name:'已安装的插件'})).toContainText('编剧工作室');
  await page.screenshot({path:path.join(screenshots,'sidebar-plugin-manager.png')});
  const managerBounds = await page.locator('#plugin-manager-panel').boundingBox();
  assert.ok(managerBounds.x > 50 && managerBounds.width >= 300);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button',{name:'插件',exact:true})).toBeFocused();
  await expect(page.locator('#plugin-manager-panel')).toHaveCount(0);
  await page.getByRole('navigation',{name:'创作快捷入口',exact:true}).getByRole('button',{name:'制作画布',exact:true}).click();
  await expect(page.locator('.plugin-workspace-bar')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'插件任务',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await expect(page.getByLabel('选择工作区',{exact:true})).toBeVisible();
  await page.keyboard.press('Escape');
  const catalog=await bridge('pluginCatalog',project.sessionId);
  assert.equal(catalog.views.length,2); assert.equal(catalog.workspaces.length,2);
  stage='built-in script + isolated character panel';
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByLabel('选择工作区',{exact:true}).selectOption(catalog.workspaces[0].id);
  await expect(page.locator('#structured-script-body')).toBeVisible();
  await page.locator('.plugin-workspace-secondary').frameLocator('iframe').locator('#cast').waitFor();
  await page.locator('#structured-script-body').fill('林夏：有人吗？\n老周：信放门口就行。\n林夏：我想留下来。');
  const sidebar=page.locator('.plugin-workspace-secondary');
  await expect(sidebar.frameLocator('iframe').locator('#cast')).toContainText('林夏');
  await expect(sidebar.frameLocator('iframe').locator('#cast')).toContainText('2 句对白');
  const script=(await bridge('readWorkspace',project.sessionId)).script;
  await sidebar.getByRole('separator',{name:'辅助视图宽度'}).focus();await page.keyboard.press('ArrowLeft');
  assert.equal((await bridge('pluginCatalog',project.sessionId)).layout.width,288);
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByRole('button',{name:'隐藏辅助视图',exact:true}).click();await expect(sidebar).toBeHidden();
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByRole('button',{name:'显示辅助视图',exact:true}).click();await expect(sidebar).toBeVisible();
  await page.screenshot({path:path.join(screenshots,'screenwriting-dark.png')});
  stage='multiple notes, dirty/save, focus and opaque-origin isolation';
  await menu('创作笔记');await input().fill('第一份笔记：中文与 English');
  await expect(notebook().getByRole('status')).toHaveText('未保存 · 恢复草稿已保留');
  const firstTab=await page.locator('.workspace-tab.is-active [role=tab]').getAttribute('id');
  const isolation=await input().evaluate(el=>{
   let parentBlocked=false;try{void parent.document.body}catch{parentBlocked=true}
   return {parentBlocked,bridge:typeof window.donocraftDesktop,node:typeof require,origin:location.origin};
  });
  assert.deepEqual(isolation,{parentBlocked:true,bridge:'undefined',node:'undefined',origin:'null'});
  await assert.rejects(input().evaluate(()=>window.donocraftView.request('project.read')),/未声明/);
  const childFrame = input();
  await childFrame.evaluate(()=>{location.href='https://example.invalid/blocked-navigation';});
  await expect(input()).toHaveValue('第一份笔记：中文与 English');
  const network=await input().evaluate(async()=>{try{await fetch('https://example.invalid/');return 'allowed'}catch{return 'blocked'}});assert.equal(network,'blocked');
  await notebook().getByRole('button',{name:'保存',exact:true}).click();await expect(notebook().getByRole('status')).toHaveText('已保存');
  await menu('新建文档：创作笔记');await input().fill('第二份笔记');
  await expect(notebook().getByRole('status')).toHaveText('未保存 · 恢复草稿已保留');
  const secondTitle=await page.locator('.workspace-tab.is-active [role=tab]').getAttribute('title');
  await page.locator(`#${firstTab}`).click();await expect(input()).toHaveValue('第一份笔记：中文与 English');
  await input().press('ControlOrMeta+A');assert.ok(await input().evaluate(el=>el.selectionEnd>el.selectionStart));
  stage='native dirty close: cancel, keep draft, reopen, discard';
  await app.evaluate(({dialog})=>{global.closeDecision=3;dialog.showMessageBox=async()=>({response:global.closeDecision})});
  await page.getByRole('tab',{name:secondTitle,exact:true}).click();
  await page.getByRole('button',{name:`关闭标签：${secondTitle}`,exact:true}).click();
  await expect(input()).toHaveValue('第二份笔记');
  await app.evaluate(()=>{global.closeDecision=1});
  await page.getByRole('button',{name:`关闭标签：${secondTitle}`,exact:true}).click();
  await expect(page.getByRole('tab',{name:secondTitle,exact:true})).toHaveCount(0);
  await menu(`重新打开文档：${secondTitle}`);await expect(input()).toHaveValue('第二份笔记');
  await notebook().getByRole('button',{name:'放弃更改',exact:true}).click();await expect(input()).toHaveValue('');
  stage='runtime failure retains draft and reopens';
  await input().fill('崩溃前的草稿');await expect(notebook().getByRole('status')).toHaveText('未保存 · 恢复草稿已保留');
  await input().evaluate(()=>setTimeout(()=>{throw new Error('P1 controlled view failure')},0));
  await expect(notebook().getByRole('alert')).toContainText('P1 controlled view failure');
  assert.equal((await bridge('pluginCatalog',project.sessionId)).errors.length,1);
  await notebook().getByRole('button',{name:'重新打开视图',exact:true}).click();await expect(input()).toHaveValue('崩溃前的草稿');
  assert.equal((await bridge('pluginCatalog',project.sessionId)).errors.length,0);
  stage='startup errors before frame handshake are reported and recoverable';
  await app.evaluate(({app}) => {
    const load = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
    const { PluginViews } = load('./plugin-views.cjs');
    const open = PluginViews.prototype.open;
    PluginViews.prototype.open = function (...args) {
      PluginViews.prototype.open = open;
      const value = open.apply(this, args);
      const nonce = value.html.match(/nonce="([^"]+)"/)[1];
      value.html = value.html.replace('</body>', `<script nonce="${nonce}">throw new Error('P1 controlled startup failure')</script></body>`);
      return value;
    };
  });
  await notebook().getByRole('button',{name:'重新打开视图',exact:true}).click();
  await expect(notebook().getByRole('alert')).toContainText('P1 controlled startup failure');
  await notebook().getByRole('button',{name:'重新打开视图',exact:true}).click();await expect(input()).toHaveValue('崩溃前的草稿');
  stage='preset view, theme, desktop resizing and layout reload';
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByLabel('选择工作区',{exact:true}).selectOption(catalog.workspaces[1].id);
  await expect(input()).toHaveValue('');await input().fill('故事构思室草稿');await expect(notebook().getByRole('status')).toHaveText('未保存 · 恢复草稿已保留');
  for(const [width,height] of [[980,720],[1440,900],[1920,1080]]) {
    await app.evaluate(({BrowserWindow},size)=>BrowserWindow.getAllWindows()[0].setContentSize(...size),[width,height]);
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    await expect.poll(()=>page.locator('.plugin-workspace-secondary').evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
    const bounds=await notebook().locator('iframe').boundingBox();assert.ok(bounds.width>200&&bounds.height>200,JSON.stringify(bounds));
  }

  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,780));
  await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(1280);
  await page.getByRole('button',{name:'全局设置',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'全局设置',exact:true});
  await settings.getByRole('tab',{name:'外观',exact:true}).click();
  await settings.getByRole('radio',{name:/明亮/}).check();
  await page.getByRole('button',{name:'关闭设置',exact:true}).click();
  await expect(notebook().frameLocator('iframe').locator('html')).toHaveAttribute('data-theme','light');
  await app.evaluate(({webContents})=>webContents.getAllWebContents().find(item=>item.getType()==='window').setZoomFactor(1.25));
  await expect.poll(()=>page.locator('.plugin-workspace-secondary').evaluate(el=>el.getBoundingClientRect().right<=innerWidth+1)).toBe(true);
  const zoomGeometry=await page.evaluate(()=>({innerWidth,innerHeight,sidebar:document.querySelector('.plugin-workspace-secondary').getBoundingClientRect().toJSON()}));
  await page.screenshot({path:path.join(screenshots,'story-room-light-125.png')});
  await app.evaluate(({webContents})=>webContents.getAllWebContents().find(item=>item.getType()==='window').setZoomFactor(1));
  const frames=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.map(f=>({url:f.url.split(',')[0],processId:f.processId})));
  await page.reload();await expect(input()).toHaveValue('故事构思室草稿');
  stage='disable/project switch retains script and view drafts';
  await bridge('disablePlugin',project.sessionId,'local.screenwriter-studio');
  await expect(page.getByLabel('选择工作区',{exact:true})).toHaveCount(0);await expect(page.locator('.plugin-view')).toHaveCount(0);
  await bridge('enablePlugin',project.sessionId,'local.screenwriter-studio',require('./plugin-studio.cjs').studioSource().manifest.version);
  await expect(input()).toHaveValue('故事构思室草稿');
  const other=await bridge('createProject');await expect(page.locator('.plugin-view')).toHaveCount(0);
  await assert.rejects(bridge('pluginCatalog',project.sessionId),/会话已失效/);
  await bridge('openRecentProject',project.id);const reopened=await bridge('getActiveProject');
  await expect(input()).toHaveValue('故事构思室草稿');
  assert.equal((await bridge('readWorkspace',reopened.sessionId)).script,script);
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByRole('button',{name:'恢复默认工作区',exact:true}).click();
  await expect(page.locator('#work-panel-canvas')).toBeVisible();await expect(sidebar).toHaveCount(0);
  await page.getByRole('button',{name:'打开工作内容',exact:true}).click();
  await page.getByLabel('选择工作区',{exact:true}).selectOption(catalog.workspaces[1].id);
  await expect(input()).toHaveValue('故事构思室草稿');
  stage='actual plugin renderer process crash and recovery';
  const processCrash = await app.evaluate(({BrowserWindow}) => {
    const main = BrowserWindow.getAllWindows()[0].webContents.mainFrame;
    const frame = main.framesInSubtree.find(frame => frame.url === 'about:srcdoc');
    if (!frame || frame.osProcessId === main.osProcessId) return { tested: false, reason: 'frame shares host process' };
    const pid = frame.osProcessId; process.kill(pid, 'SIGKILL'); return { tested: true, isolatedFromHost: true, pid, hostPid: main.osProcessId };
  });
  if (processCrash.tested) {
    // Chromium reports an OOP frame crash as a Playwright page crash. Inspect the live
    // host through Electron, then click its real reopen control and inspect the new frame.
    await expect.poll(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("document.body.innerText")),{timeout:25000}).toContain('插件视图没有响应');
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("document.querySelector('.workspace-document:not([hidden]) .plugin-view-toolbar button:last-child').click()"));
    await expect.poll(()=>app.evaluate(async({BrowserWindow})=>{
      for (const frame of BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree) {
        try {
          if (frame.url !== 'about:srcdoc') continue;
          const value=await frame.executeJavaScript("document.querySelector('#notes')?.value");
          if(value==='故事构思室草稿')return value;
        } catch { /* A crashed/replaced WebFrameMain may already be disposed. */ }
      }
      return null;
    }),{timeout:10000}).toBe('故事构思室草稿');
    const hostPid=await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].webContents.mainFrame.osProcessId);
    assert.equal(hostPid,processCrash.hostPid);processCrash.recoveredWithoutHostReload=true;
  }
  const expectedErrors=errors.filter(error=>!error.includes('P1 controlled view failure') && !error.includes('P1 controlled startup failure'));assert.deepEqual(expectedErrors,[]);
  const report={passed:true,scope:'P1 real custom views, project-scoped layout, independent notes, live roles, CSP/opaque origin, save/discard/close/recovery/runtime failure, disable/project switch, default restore, desktop 980–1920',frames,isolation,processCrash,zoomGeometry,realSystemIME:false,windowsTested:false,paidCalls:0};
  await fs.writeFile(path.join(screenshots,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));
 }catch(error){console.error('P1 failed at',stage, errors);await page.screenshot({path:path.join(screenshots,'failure.png')}).catch(()=>{});throw error;}
 finally{await app.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});

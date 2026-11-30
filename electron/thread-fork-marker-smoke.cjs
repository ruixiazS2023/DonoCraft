const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'dono-fork-marker-'));
  const out = path.resolve('test-results/thread-fork-marker');await fs.mkdir(out,{recursive:true});
  const app = await _electron.launch({args:[path.join(__dirname,'agent-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root}});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const bridge=(method,...args)=>page.evaluate(({method,args})=>window.donocraftDesktop[method](...args),{method,args});
  const nav=page.getByRole('navigation',{name:'对话',exact:true});
  const open=async()=>{const button=page.getByRole('button',{name:'打开对话列表',exact:true});if(await button.getAttribute('aria-expanded')!=='true')await button.click();};
  const marker=()=>page.getByRole('img',{name:'分叉对话',exact:true});
  try {
    await page.waitForFunction(()=>!!window.donocraftDesktop);const project=await bridge('createProject');
    const sent=await bridge('sendAgentMessage',project.sessionId,{text:'讨论分镜安排',mode:'auto'});
    await expect.poll(async()=>(await bridge('listAgentRuns',project.sessionId)).find(run=>run.id===sent.run.id)?.status).toBe('completed');
    const fork=await bridge('forkAgentThread',project.sessionId,sent.run.id);
    await page.reload();await open();await expect(nav.locator('.agent-fork-marker')).toHaveCount(1);
    const branch=nav.locator('.agent-thread-row').filter({has:marker()});
    await branch.locator('button').first().click();
    await expect(page.locator('.agent-conversation-title .agent-fork-marker')).toBeVisible();
    await expect(page.locator('.agent-conversation-title h1')).toHaveText('讨论分镜安排');
    await open();await branch.getByRole('button',{name:'对话操作：讨论分镜安排',exact:true}).click();
    await page.getByRole('menuitem',{name:'重命名',exact:true}).click();
    const dialog=page.getByRole('dialog',{name:'重命名对话',exact:true});
    const title='把 S02 整理成独立制作区：首帧在左，视频居中，配音在视频下方，保持角色与场景连续，等待审核';
    await dialog.getByRole('textbox',{name:'对话名称',exact:true}).fill(title);await dialog.getByRole('button',{name:'保存',exact:true}).click();await expect(dialog).toHaveCount(0);
    await expect(page.locator('.agent-conversation-title h1')).toHaveText(title);await expect(nav.locator('.agent-fork-marker')).toHaveCount(1);
    await page.reload();await open();await expect(nav.locator('.agent-fork-marker')).toHaveCount(1);
    assert.equal((await bridge('listAgentThreads',project.sessionId)).find(t=>t.id===fork.threadId).forked,true);
    for(const theme of ['light','dark']) {
      await page.getByRole('button',{name:'全局设置',exact:true}).click();const settings=page.getByRole('dialog',{name:'全局设置',exact:true});
      await settings.getByRole('tab',{name:'外观',exact:true}).click();await settings.getByRole('radio',{name:theme==='light'?/明亮/:/暗色/}).check();await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
      for(const width of [980,1440]) {
        await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);await page.setViewportSize({width,height:900});await open();
        await expect(nav.locator('.agent-fork-marker')).toBeVisible();await expect(page.locator('.agent-conversation-title .agent-fork-marker')).toBeVisible();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        await page.screenshot({path:path.join(out,`${theme}-${width}.png`),animations:'disabled'});
      }
    }
    assert.deepEqual(errors,[]);console.log('Fork markers passed: ordinary/branched isolation, list/header icons, rename/reload persistence, long titles, light/dark 980/1440; no paid requests.');
  }finally{await app.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1});

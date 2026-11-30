// Custom renderer menu and real IPC/SQLite; model replies use the local fixture.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-thread-rename-'));
  const screenshots = path.resolve('test-results/thread-rename'); await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const bridge = (method, ...args) => page.evaluate(({method,args}) => window.donocraftDesktop[method](...args), {method,args});
  const nav = page.getByRole('navigation', {name:'对话',exact:true});
  const menu = page.getByRole('menu', {name:'对话操作',exact:true});
  const openNav = async () => { if (!(await page.getByRole('button',{name:'打开对话列表',exact:true}).getAttribute('aria-expanded') === 'true')) await page.getByRole('button',{name:'打开对话列表',exact:true}).click(); };
  const row = title => nav.locator('.agent-thread-row').filter({has:page.locator('strong').filter({hasText:title})});
  const renameDialog = page.getByRole('dialog',{name:'重命名对话',exact:true});
  const input = renameDialog.getByRole('textbox',{name:'对话名称',exact:true});
  const snapshot = name => page.screenshot({path:path.join(screenshots,`${name}.png`),animations:'disabled'});
  try {
    await page.waitForFunction(()=>!!window.donocraftDesktop); const project = await bridge('createProject');
    const send = async (text, threadId) => {
      const sent = await bridge('sendAgentMessage', project.sessionId, {text,threadId,mode:'auto'});
      await expect.poll(async () => (await bridge('listAgentRuns',project.sessionId)).find(run=>run.id===sent.run.id)?.status).toBe('completed');return sent;
    };
    const first = await send('第一条会话'); await send('第二条会话');
    await openNav(); await row('第二条会话').locator('button').first().click(); await openNav();
    await row('第一条会话').locator('button').first().click({button:'right'});
    await expect(menu).toBeVisible(); assert.equal(await menu.getAttribute('popover'),null);
    await expect(menu.getByRole('menuitem',{name:'重命名',exact:true})).toBeFocused();
    await expect(page.locator('.agent-conversation-heading')).toContainText('第二条会话');
    await page.keyboard.press('ArrowDown'); await expect(menu.getByRole('menuitem',{name:'删除对话',exact:true})).toBeFocused();
    await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0);
    await row('第一条会话').locator('button').first().press('Shift+F10');
    await menu.getByRole('menuitem',{name:'重命名',exact:true}).click(); await expect(input).toBeFocused();
    await expect(renameDialog).toHaveAttribute('aria-modal','true');
    await expect.poll(()=>input.evaluate(el=>el.selectionStart===0&&el.selectionEnd===el.value.length)).toBe(true);
    await renameDialog.getByRole('button',{name:'保存',exact:true}).focus();await page.keyboard.press('Tab');
    await expect(renameDialog.getByRole('button',{name:'关闭',exact:true})).toBeFocused();await page.keyboard.press('Shift+Tab');
    await expect(renameDialog.getByRole('button',{name:'保存',exact:true})).toBeFocused();await input.focus();
    await input.fill('   '); await expect(renameDialog.getByRole('button',{name:'保存',exact:true})).toBeDisabled();
    await input.fill('取消的名字'); await input.press('Escape'); await expect(input).toHaveCount(0);
    assert.equal((await bridge('listAgentThreads',project.sessionId)).find(t=>t.id===first.threadId).title,'第一条会话');
    for (const name of ['取消','关闭']) {
      await nav.getByRole('button',{name:'对话操作：第一条会话',exact:true}).click();
      await menu.getByRole('menuitem',{name:'重命名',exact:true}).click();await input.fill('不应保存');
      await renameDialog.getByRole('button',{name,exact:true}).click();await expect(renameDialog).toHaveCount(0);
    }
    await nav.getByRole('button',{name:'对话操作：第一条会话',exact:true}).click();
    await menu.getByRole('menuitem',{name:'重命名',exact:true}).click(); await input.fill('站台分镜方案'); await input.press('Enter');
    await expect(input).toHaveCount(0); await expect(row('站台分镜方案')).toBeVisible();
    await expect(page.locator('.agent-conversation-heading')).toContainText('第二条会话');
    await row('站台分镜方案').locator('button').first().click(); await expect(page.locator('.agent-conversation-heading')).toContainText('站台分镜方案');
    await send('继续这条会话',first.threadId);
    await page.reload(); await openNav(); await expect(row('站台分镜方案')).toBeVisible();
    await app.evaluate(() => { process.env.DONOCRAFT_AGENT_HOLD_THINKING = '1'; });
    const running = await bridge('sendAgentMessage', project.sessionId, { text: '你好', threadId: first.threadId, mode: 'auto' });
    await expect.poll(async () => (await bridge('listAgentThreads',project.sessionId)).find(item=>item.id===first.threadId)?.running).toBe(true);
    await expect(row('站台分镜方案')).toContainText('进行中');
    await nav.getByRole('button',{name:'对话操作：站台分镜方案',exact:true}).click();
    await expect(menu.getByRole('menuitem',{name:'删除对话',exact:true})).toBeDisabled();
    await menu.getByRole('menuitem',{name:'重命名',exact:true}).click();
    await input.fill('站台分镜方案'); await input.press('Enter'); await expect(input).toHaveCount(0);
    await app.evaluate(() => { delete process.env.DONOCRAFT_AGENT_HOLD_THINKING; globalThis.agentSmokeThinking.release(); });
    await expect.poll(async () => (await bridge('listAgentRuns',project.sessionId)).find(run=>run.id===running.run.id)?.status).toBe('completed');
    const before = await bridge('listAgentRuns',project.sessionId,first.threadId);
    for (const theme of ['light','dark']) {
      await page.getByRole('button',{name:'全局设置',exact:true}).click();const settings=page.getByRole('dialog',{name:'全局设置',exact:true});
      await settings.getByRole('tab',{name:'外观',exact:true}).click();await settings.getByRole('radio',{name:theme==='light'?/明亮/:/暗色/}).check();await settings.getByRole('button',{name:'关闭设置',exact:true}).click();
      for (const width of [980,1440]) {
        await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);await page.setViewportSize({width,height:900});await openNav();
        await nav.getByRole('button',{name:'对话操作：站台分镜方案',exact:true}).click();await expect(menu).toBeVisible();
        assert.equal(await menu.evaluate(el=>{const b=el.getBoundingClientRect();return b.left>=0&&b.top>=0&&b.right<=innerWidth&&b.bottom<=innerHeight}),true);
        await snapshot(`${theme}-${width}`);await menu.getByRole('menuitem',{name:'重命名',exact:true}).click();
        const box=await renameDialog.boundingBox();assert.ok(Math.abs(box.x+box.width/2-width/2)<2,'rename dialog centered');assert.ok(box.width<=442);assert.equal(await renameDialog.evaluate(el=>el.scrollWidth>el.clientWidth),false);
        await snapshot(`editing-${theme}-${width}`);await input.press('Escape');
      }
    }
    assert.deepEqual(await bridge('listAgentRuns',project.sessionId,first.threadId),before);assert.deepEqual(errors,[]);
    console.log('Thread rename passed: custom context/ellipsis menus, inactive thread isolation, centered modal/focus trap/close/cancel/validation, persistence after messages/reload, unchanged runs, dark/light 980/1440; no paid requests.');
  } finally {await app.close();await fs.rm(root,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e);process.exitCode=1});

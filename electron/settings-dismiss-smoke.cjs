const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-settings-dismiss-'));
  const app = await _electron.launch({args:[path.join(__dirname,'global-settings-smoke-bootstrap.cjs')],env:{...process.env,DONOCRAFT_AGENT_SMOKE_ROOT:root}});
  try {
    const page = await app.firstWindow();page.setDefaultTimeout(10000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.waitForFunction(()=>Boolean(window.donocraftDesktop));
    await page.evaluate(()=>window.donocraftDesktop.createProject());
    const trigger=page.getByRole('button',{name:'全局设置',exact:true}),modal=page.getByRole('dialog',{name:'全局设置',exact:true});
    for(const width of [980,1440]) {
      await app.evaluate(({BrowserWindow},width)=>BrowserWindow.getAllWindows()[0].setContentSize(width,900),width);await page.setViewportSize({width,height:900});
      await trigger.click();await expect(modal).toBeVisible();
      await modal.getByRole('tab',{name:'外观',exact:true}).click();await modal.getByRole('heading',{name:'全局设置',exact:true}).click();await expect(modal).toBeVisible();
      const bounds=await modal.boundingBox();
      await page.mouse.move(bounds.x+30,bounds.y+25);await page.mouse.down();await page.mouse.move(4,4);await page.mouse.up();await expect(modal).toBeVisible();
      await page.mouse.move(4,4);await page.mouse.down();await page.mouse.move(bounds.x+30,bounds.y+25);await page.mouse.up();await expect(modal).toBeVisible();
      const outside=[[4,450],[width-4,450],[width/2,4],[width/2,896]];
      for(const [x,y] of outside) { await page.mouse.click(x,y);await expect(modal).toHaveCount(0);await expect(trigger).toBeFocused();await trigger.click();await expect(modal).toBeVisible(); }
      await page.keyboard.press('Escape');await expect(modal).toHaveCount(0);await expect(trigger).toBeFocused();
    }
    await trigger.click();await modal.getByRole('tab',{name:'个人偏好',exact:true}).click();
    await app.evaluate(()=>globalThis.holdSettingsDelete());
    await modal.getByRole('button',{name:'清除 Dono 记忆',exact:true}).click();await modal.getByRole('button',{name:'确认清除',exact:true}).click();
    await expect(modal.getByRole('button',{name:'关闭设置',exact:true})).toBeDisabled();
    await page.mouse.click(4,4);await expect(modal).toBeVisible();await page.keyboard.press('Escape');await expect(modal).toBeVisible();
    await app.evaluate(()=>globalThis.releaseSettingsDelete());await expect(modal.getByRole('button',{name:'关闭设置',exact:true})).toBeEnabled();
    await page.mouse.click(4,4);await expect(modal).toHaveCount(0);await expect(trigger).toBeFocused();
    assert.deepEqual(errors,[]);console.log('Settings dismissal passed: 980/1440 desktop, four outside edges, inside clicks/tab switches, boundary-crossing drags, Escape/focus restoration, busy protection and dismissal after completion; isolated fixture, no paid requests.');
  } finally { await app.close();await fs.rm(root,{recursive:true,force:true}); }
}
main().catch(error=>{console.error(error);process.exitCode=1});

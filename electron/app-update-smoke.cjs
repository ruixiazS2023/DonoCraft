const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-update-ui-'));
  const screenshots = path.resolve(__dirname, '../test-results/update-ui');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'app-update-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_UPDATE_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const trigger = page.getByRole('button', { name: '新版本 0.2.0 可下载' });
    await expect(trigger).toBeVisible();
    await expect(trigger.locator('.lucide-download')).toBeVisible();
    const dialog = page.getByRole('dialog', { name: '软件更新' });
    for (const width of [1440, 980]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width);
      await trigger.click();
      await expect(dialog).toContainText(/当前版本\s*0\.1\.0/); await expect(dialog).toContainText(/最新可用版本\s*0\.2\.0/);
      await expect(dialog).toContainText('<script>不能执行</script>'); assert.equal(await dialog.locator('script').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const box = await dialog.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width);
      await page.screenshot({ path: path.join(screenshots, `available-${width}.png`) });
      await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible();
    }
    await trigger.click();
    await app.evaluate(() => { process.env.DONOCRAFT_UPDATE_SMOKE_ERROR = '1'; });
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await expect(dialog.getByRole('status')).toContainText('检查更新失败'); await expect(page.getByRole('button', { name: '下载更新', exact: true })).toHaveCount(0);
    await app.evaluate(() => { delete process.env.DONOCRAFT_UPDATE_SMOKE_ERROR; process.env.DONOCRAFT_UPDATE_SMOKE_CURRENT = '1'; });
    await page.getByRole('button', { name: '检查更新', exact: true }).click(); await expect(dialog.getByRole('status')).toContainText('当前已是最新可用版本');
    await expect(page.locator('.workbench-actions > button .lucide-download')).toHaveCount(0);
    await expect(page.locator('.workbench-actions > button .lucide-refresh-cw')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '检查软件更新', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /新版本 .* 可下载/ })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: '下载更新', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.reload();
    await expect(page.locator('.workbench-actions')).toBeVisible();
    await expect(page.getByRole('button', { name: '检查软件更新', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /新版本 .* 可下载/ })).toHaveCount(0);
    await page.screenshot({ path: path.join(screenshots, 'current-980.png') });
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings=page.getByRole('dialog',{name:'全局设置',exact:true});
    await settings.getByRole('tab',{name:'检查更新',exact:true}).click();
    const panel=settings.getByRole('tabpanel',{name:'检查更新',exact:true});
    await expect(panel).toContainText(/当前版本\s*0\.1\.0/);
    await panel.getByRole('button',{name:'检查更新',exact:true}).click();
    await expect(panel.getByRole('status')).toContainText('当前已是最新可用版本');
    await page.screenshot({path:path.join(screenshots,'settings-current-980.png')});
    await app.evaluate(()=>{delete process.env.DONOCRAFT_UPDATE_SMOKE_CURRENT;process.env.DONOCRAFT_UPDATE_SMOKE_ERROR='1';});
    await panel.getByRole('button',{name:'检查更新',exact:true}).click();await expect(panel.getByRole('status')).toContainText('检查更新失败');
    await app.evaluate(()=>{delete process.env.DONOCRAFT_UPDATE_SMOKE_ERROR;});
    await panel.getByRole('button',{name:'检查更新',exact:true}).click();await expect(panel.getByRole('button',{name:'下载更新',exact:true})).toBeVisible();
    await page.screenshot({path:path.join(screenshots,'settings-available-980.png')});
    await settings.getByRole('button',{name:'关闭设置',exact:true}).click();

    await expect(page.getByRole('button', { name: '检查软件更新', exact: true })).toHaveCount(0);
    await app.evaluate(async () => { delete process.env.DONOCRAFT_UPDATE_SMOKE_CURRENT; const status = await globalThis.updateSmokeService.check(); globalThis.updateSmokeService.onChange(status); });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(dialog).toBeVisible();
    await app.evaluate(() => { delete process.env.DONOCRAFT_UPDATE_SMOKE_CURRENT; });
    await page.getByRole('button', { name: '检查更新', exact: true }).click();
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await expect(page.getByRole('progressbar', { name: '更新下载进度' })).toBeVisible();
    await expect(page.getByRole('button', { name: '检查更新', exact: true })).toBeDisabled();
    await page.screenshot({ path: path.join(screenshots, 'downloading-980.png') });
    await page.getByRole('button', { name: '取消下载', exact: true }).click(); await expect(dialog.getByRole('status')).toContainText('已取消下载');
    await app.evaluate(() => { process.env.DONOCRAFT_UPDATE_SMOKE_CORRUPT = '1'; });
    await page.getByRole('button', { name: '下载更新', exact: true }).click(); await expect(dialog.getByRole('status')).toContainText('下载或校验失败');
    await app.evaluate(() => { delete process.env.DONOCRAFT_UPDATE_SMOKE_CORRUPT; });
    await page.getByRole('button', { name: '重新下载', exact: true }).click();
    await expect(page.getByRole('button', { name: '重启并更新', exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, 'ready-980.png') });
    await app.evaluate(() => { globalThis.updateSmokeBlocked = true; });
    await page.getByRole('button', { name: '重启并更新', exact: true }).click(); await expect(dialog.getByRole('status')).toContainText('制作任务仍在进行');
    await expect(page.getByRole('button', { name: '重启并更新', exact: true })).toBeEnabled();
    // A failed draft flush must prevent installation even when the backend is idle.
    await app.evaluate(() => { globalThis.updateSmokeBlocked = false; });
    await page.evaluate(() => {
      const handler = (event) => event.preventDefault();
      window.addEventListener('donocraft:flush-draft', handler, { once: true });
    });
    await page.getByRole('button', { name: '重启并更新', exact: true }).click(); await expect(dialog.getByRole('status')).toContainText('草稿保存失败');
    assert.deepEqual(await app.evaluate(() => globalThis.updateSmokeInstalled), []);
    await page.getByRole('button', { name: '重启并更新', exact: true }).click();
    assert.deepEqual(await app.evaluate(() => globalThis.updateSmokeInstalled), ['0.2.0']);
    assert.deepEqual(await app.evaluate(() => globalThis.updateSmokeOpened), []); assert.deepEqual(errors, []);
    console.log('应用内更新桌面验收通过：1440/980、进度、取消、篡改拒绝/重试、任务保护、草稿保存保护、安装回执、无浏览器跳转');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

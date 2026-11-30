// Real local project data; no model or generation requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-search-'));
  const screenshots = path.resolve('test-results/project-search'); await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const dialog = page.getByRole('dialog', { name: '项目内查找', exact: true });
  const input = dialog.getByRole('textbox', { name: '项目内查找', exact: true });
  const open = () => page.getByRole('button', { name: '项目内查找', exact: true }).click();
  const snapshot = name => page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' });
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const shot = await bridge('createShot', project.sessionId, { title: 'Night 站台' });
    await bridge('createContinuityAsset', project.sessionId, null, { type: 'character', name: 'Night 主角', continuityNote: '' });
    await page.reload(); await open();
    await expect(input).toBeFocused();
    await expect(dialog.locator('.search-results button')).toHaveCount(0);
    await expect(dialog.getByRole('status')).toHaveText('输入名称查找');
    await input.fill('  '); await expect(dialog.locator('.search-results button')).toHaveCount(0);
    await input.fill('  nIgHt  ');
    await expect(dialog.locator('.search-results button')).toHaveCount(2);
    await expect(dialog).not.toContainText('操作'); await expect(dialog).not.toContainText('配置 ·');
    await dialog.getByRole('button', { name: `镜头 · ${shot.shotNumber} ${shot.title}`, exact: true }).click();
    await expect(dialog).toBeHidden(); await expect(page.getByRole('region', { name: '镜头制作', exact: true })).toBeVisible();
    await open(); await input.fill('Night 主角');
    await dialog.getByRole('button', { name: '素材 · Night 主角', exact: true }).click();
    await expect(dialog).toBeHidden(); await expect(page.locator('.workspace-document')).toContainText('Night 主角');
    await open(); await input.fill('图片生成');
    await dialog.getByRole('button', { name: '节点 · 图片生成', exact: true }).click();
    await expect(dialog).toBeHidden(); await expect(page.locator('.production-canvas .react-flow__node.is-located')).toHaveCount(1);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k'); await expect(dialog).toBeVisible();
    await input.fill('不存在的对象'); await expect(dialog.getByRole('status')).toHaveText('没有找到匹配的内容');
    for (const theme of ['light', 'dark']) {
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click(); await open();
      for (const width of [980, 1440, 1920]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
        await page.setViewportSize({ width, height: 900 }); await input.fill('Night');
        await expect(dialog.locator('.search-results button')).toHaveCount(2);
        assert.ok((await dialog.boundingBox()).width <= 562);
        assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
        await snapshot(`${theme}-${width}`);
      }
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await input.fill('Night'); await expect(dialog.locator('.search-results button')).toHaveCount(2);
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
    await snapshot('zoom-125');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await input.fill(''); await snapshot('empty');
    await input.fill('没有这个名字'); await snapshot('no-results');
    await page.keyboard.press('Escape');
    await page.evaluate(() => localStorage.setItem('donocraft:ui-language', 'en')); await page.reload();
    await page.getByRole('button', { name: 'Find in project', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Find in project', exact: true }).getByRole('status')).toHaveText('Enter a name to find');
    await snapshot('english'); assert.deepEqual(errors, []);
    console.log('Project search passed: empty/whitespace, trimmed case-insensitive matching, shot/material/node navigation, no operations/configs, no results, Cmd+K/Escape, light/dark 980–1920, 125% zoom, English; no paid requests.');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

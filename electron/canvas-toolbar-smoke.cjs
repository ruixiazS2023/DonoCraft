// Desktop canvas dock and popover dismissal; isolated project, no generation requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-tools-'));
  const screenshots = path.resolve('test-results/canvas-dock');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const dock = page.locator('.canvas-viewport-controls'), top = page.locator('.canvas-commandbar');
  const more = page.getByRole('button', { name: '更多画布工具', exact: true }), menu = page.locator('.canvas-options');
  const blank = () => page.locator('.react-flow__pane').evaluate(pane => {
    const b = pane.getBoundingClientRect();
    for (const y of [b.top + 24, b.top + b.height / 2, b.bottom - 110]) for (const x of [b.left + 16, b.right - 16, b.left + b.width / 2]) {
      if (document.elementFromPoint(x, y) === pane) return { x, y };
    }
    throw new Error('No unobstructed canvas point');
  });
  const open = async () => { await more.click(); await expect(menu).toBeVisible(); };
  const dismiss = async drag => {
    const p = await blank();
    if (drag) { await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 28, p.y + 18, { steps: 8 }); await page.mouse.up(); }
    else await page.mouse.click(p.x, p.y);
    await expect(menu).toBeHidden();
  };
  let stage = 'setup';
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await call('createProject');
    await call('writeWorkflow', project.sessionId, { nodes: [], edges: [] });
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    for (const theme of ['dark', 'light']) {
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      for (const width of [980, 1440, 1920]) for (const focus of [false, true]) {
        await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
        await page.setViewportSize({ width, height: 900 });
        if (focus) await page.getByRole('button', { name: '画布专注', exact: true }).click();
        stage = `${theme}/${width}/${focus ? 'fullscreen' : 'split'}`;
        await expect(dock).toBeVisible();
        for (const name of ['撤销', '重做', '定位当前对象', '抓手模式', '框选模式', '更多画布工具']) {
          await expect(dock.getByRole('button', { name, exact: true })).toBeVisible();
          await expect(top.getByRole('button', { name, exact: true })).toHaveCount(0);
        }
        for (const zoom of [1, 1.25]) {
          await app.evaluate(({ BrowserWindow }, zoom) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(zoom), zoom);
          await expect.poll(() => dock.evaluate(el => {
            const r = el.getBoundingClientRect(), b = el.closest('.react-flow').getBoundingClientRect();
            return Math.abs((r.left + r.right) / 2 - (b.left + b.right) / 2);
          })).toBeLessThan(0.6);
          assert.equal(await dock.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().bottom <= innerHeight), true);
          assert.equal(await top.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().height <= 50), true);
          if (zoom === 1.25) await dock.screenshot({ path: path.join(screenshots, `${theme}-${width}-${focus}-125.png`) });
        }
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
        for (const mode of ['抓手模式', '框选模式']) {
          await dock.getByRole('button', { name: mode, exact: true }).click();
          await open();
          const m = await menu.boundingBox(), d = await dock.boundingBox();
          assert.ok(m.y >= 0 && m.x >= 0 && m.x + m.width <= await page.evaluate(() => innerWidth) + 1 && m.y + m.height <= d.y + 2, 'menu opens above the dock within the window');
          await dismiss(false); await open(); await dismiss(true);
          await open(); await page.keyboard.press('Escape'); await expect(menu).toBeHidden(); await expect(more).toBeFocused();
          await expect(page.locator('.agent-workspace')).toHaveClass(focus ? /work-expanded/ : /^(?!.*work-expanded)/);
        }
        await open();
        if (await menu.getByLabel('流程范围', { exact: true }).count()) {
          await menu.getByLabel('流程范围', { exact: true }).selectOption('all');
          await menu.getByLabel('连线显示', { exact: true }).selectOption('all');
        } else {
          await dismiss(false);
          await dock.getByLabel('流程范围', { exact: true }).selectOption('all');
          await dock.getByLabel('连线显示', { exact: true }).selectOption('all'); await open();
        }
        await menu.getByRole('checkbox', { name: '小地图', exact: true }).check();
        await expect(menu).toBeVisible(); await expect(page.locator('.react-flow__minimap')).toBeVisible();
        const map = await page.locator('.react-flow__minimap').boundingBox(), d = await dock.boundingBox();
        assert.ok(map.y + map.height < d.y, 'minimap does not overlap dock');
        await menu.getByRole('checkbox', { name: '小地图', exact: true }).uncheck(); await dismiss(false);
        await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `${theme}-${width}-${focus}.png`) });
        if (focus) await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
      }
    }
    stage = 'add, undo, redo and zoom remain usable';
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.node-library').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await dock.getByRole('button', { name: '撤销', exact: true }).click(); await expect(page.locator('.react-flow__node')).toHaveCount(0);
    await dock.getByRole('button', { name: '重做', exact: true }).click(); await expect(page.locator('.react-flow__node')).toHaveCount(1);
    await dock.getByLabel('画布缩放', { exact: true }).selectOption('100');
    await expect.poll(() => dock.getByLabel('画布缩放', { exact: true }).inputValue()).toBe('100');
    await dock.getByRole('button', { name: '适配画布', exact: true }).click();
    await open(); await menu.getByRole('button', { name: '显示全部节点', exact: true }).click(); await expect(menu).toBeHidden();
    stage = 'node and context interactions still dismiss the options';
    await open(); await page.locator('.react-flow__node .node-media').click();
    await expect(menu).toBeHidden(); await expect(page.locator('.canvas-node-editor')).toBeVisible();
    await page.keyboard.press('Escape');
    await open(); const p = await blank(); await page.mouse.click(p.x, p.y, { button: 'right' });
    await expect(menu).toBeHidden(); await expect(page.getByRole('menu', { name: '画布快捷操作', exact: true })).toBeVisible();
    await page.keyboard.press('Escape'); await expect(page.getByRole('menu', { name: '画布快捷操作', exact: true })).toBeHidden();
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['bottom-center dock', 'single-row production bar', '24 desktop theme/window/focus/zoom combinations', 'pane click/drag dismissal in both modes', 'Escape focus and fullscreen retention', 'in-menu selectors and minimap', 'undo/redo and zoom'], screenshots }));
  } catch (error) { await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {}); console.error(`Canvas toolbar stage: ${stage}`); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

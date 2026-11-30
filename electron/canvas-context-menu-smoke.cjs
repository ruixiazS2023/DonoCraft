const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-context-menu-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const menu = page.getByRole('menu', { name: '画布快捷操作' });
  const canvas = page.locator('.production-canvas');
  const nodes = page.locator('.react-flow__node');
  const blank = async (edge = false) => {
    await page.locator('.react-flow__viewport').evaluate(el => new Promise(resolve => {
      let previous = el.getAttribute('style'), stable = 0;
      const frame = () => {
        const next = el.getAttribute('style');
        stable = next === previous ? stable + 1 : 0; previous = next;
        if (stable >= 15) resolve(); else requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    }));
    return page.evaluate(edge => {
      const pane = document.querySelector('.react-flow__pane');
      const b = pane.getBoundingClientRect();
      const xs = edge ? [b.right - 5, b.left + 5] : [b.left + 25, b.right - 25, b.left + b.width / 2];
      const ys = edge ? [b.bottom - 32, b.top + 5] : [b.top + 25, b.bottom - 60, b.top + b.height / 2];
      for (const x of xs) for (const y of ys) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y };
      throw new Error('No blank canvas point');
    }, edge);
  };
  const open = async point => {
    await page.mouse.click(point.x, point.y, { button: 'right' });
    await expect(menu).toBeVisible();
  };
  const screenshots = path.resolve('test-results/canvas-context-menu');
  await fs.mkdir(screenshots, { recursive: true });
  try {
    await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setIgnoreMouseEvents(true); window.setContentSize(1440, 900);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('writeWorkflow', project.sessionId, { nodes: [], edges: [] });
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    await expect(canvas).toBeVisible();
    await expect(nodes).toHaveCount(0);
    for (const theme of ['dark', 'light']) {
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      const point = await blank();
      const expected = await page.locator('.react-flow__viewport').evaluate((el, point) => {
        const matrix = new DOMMatrix(getComputedStyle(el).transform);
        const bounds = el.closest('.react-flow').getBoundingClientRect();
        return { x: (point.x - bounds.left - matrix.e) / matrix.a, y: (point.y - bounds.top - matrix.f) / matrix.d };
      }, point);
      await open(point);
      await expect(menu.getByRole('menuitem', { name: '图片生成', exact: true })).toBeFocused();
      await page.screenshot({ path: path.join(screenshots, `${theme}.png`) });
      await menu.getByRole('menuitem', { name: '图片生成', exact: true }).click();
      await expect(menu).toBeHidden();
      await expect(nodes).toHaveCount(1);
      await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.length).toBe(1);
      const graph = await bridge('getWorkflow', project.sessionId);
      assert.ok(Math.abs(graph.nodes[0].position.x - expected.x) < 1);
      assert.ok(Math.abs(graph.nodes[0].position.y - expected.y) < 1);
      assert.equal(graph.nodes[0].data.kind, 'image');
      await open(await blank());
      await menu.getByRole('menuitem', { name: '撤销', exact: true }).click();
      await expect(nodes).toHaveCount(0);
      await open(await blank());
      await menu.getByRole('menuitem', { name: '重做', exact: true }).click();
      await expect(nodes).toHaveCount(1);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect(nodes).toHaveCount(0);
    }
    // Edge placement, keyboard focus and native light dismissal.
    await open(await blank(true));
    const mb = await menu.boundingBox(), cb = await canvas.boundingBox();
    assert.ok(mb.x >= cb.x && mb.y >= cb.y && mb.x + mb.width <= cb.x + cb.width && mb.y + mb.height <= cb.y + cb.height);
    await page.keyboard.press('End');
    await expect(menu.getByRole('menuitemcheckbox', { name: '小地图' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('.react-flow__minimap')).toBeVisible();
    await canvas.focus();
    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(canvas).toBeFocused();
    await open(await blank());
    await page.locator('.production-context > strong').click();
    await expect(menu).toBeHidden();
    // Right dragging continues to pan without opening a shortcut menu, in both modes.
    for (const mode of ['框选模式', '抓手模式']) {
      await page.getByRole('button', { name: mode, exact: true }).click();
      const point = await blank();
      const before = await page.locator('.react-flow__viewport').getAttribute('style');
      await page.mouse.move(point.x, point.y); await page.mouse.down({ button: 'right' });
      await page.mouse.move(point.x + 55, point.y + 35, { steps: 12 }); await page.mouse.up({ button: 'right' });
      await expect(menu).toBeHidden();
      assert.notEqual(await page.locator('.react-flow__viewport').getAttribute('style'), before);
      await open(await blank());
      await menu.getByRole('menuitem', { name: '审核输出', exact: true }).click();
      await expect(nodes).toHaveCount(1);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await expect(nodes).toHaveCount(0);
    }
    await open(await blank());
    await menu.getByRole('menuitem', { name: '视频生成', exact: true }).click();
    await expect(nodes).toHaveCount(1);
    await open(await blank());
    await menu.getByRole('menuitem', { name: '按制作关系整理', exact: true }).click();
    await expect(page.getByRole('region', { name: '整理预览' })).toBeVisible();
    await page.mouse.click((await blank()).x, (await blank()).y, { button: 'right' });
    await expect(menu).toBeHidden();
    await page.getByRole('region', { name: '整理预览' }).getByRole('button', { name: '取消', exact: true }).click();
    await nodes.first().click({ button: 'right' });
    await expect(menu).toBeHidden();
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.length).toBe(1);
    await page.goto('donocraft://app/agent');
    await expect(nodes).toHaveCount(1);
    await open(await blank());
    await menu.getByRole('menuitem', { name: '台词配音', exact: true }).click();
    await expect(nodes).toHaveCount(2);
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.length).toBe(2);
    await page.reload();
    await expect(nodes).toHaveCount(2);
    // Existing toolbar palette and click-to-connect remain available.
    await page.getByRole('button', { name: '添加节点', exact: true }).click();
    await page.locator('.node-library').getByRole('button', { name: '图片生成', exact: true }).click();
    await expect(nodes).toHaveCount(3);
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.length).toBe(3);
    const connectedGraph = await bridge('getWorkflow', project.sessionId);
    const imageId = connectedGraph.nodes.find(node => node.data.kind === 'image').id;
    const videoId = connectedGraph.nodes.find(node => node.data.kind === 'video').id;
    await page.locator(`.react-flow__node[data-id="${imageId}"] .react-flow__handle.source`).click();
    await page.locator(`.react-flow__node[data-id="${videoId}"] .react-flow__handle.target`).click();
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    const message = page.getByRole('textbox', { name: '消息', exact: true });
    await message.fill('保留右键时的输入草稿');
    await message.click({ button: 'right' });
    await expect(menu).toBeHidden();
    await expect(message).toHaveValue('保留右键时的输入草稿');
    // Resized desktop window keeps the menu inside the canvas.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 720));
    await page.setViewportSize({ width: 980, height: 720 });
    await open(await blank(true));
    const smallMenu = await menu.boundingBox(), smallCanvas = await canvas.boundingBox();
    assert.ok(smallMenu.x >= smallCanvas.x && smallMenu.y >= smallCanvas.y && smallMenu.x + smallMenu.width <= smallCanvas.x + smallCanvas.width && smallMenu.y + smallMenu.height <= smallCanvas.y + smallCanvas.height);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, themes: ['dark', 'light'], routes: ['agent'], checks: ['pointer placement', 'undo/redo', 'keyboard', 'edge clamping', 'dismissal', 'right drag', 'read-only preview', 'node context isolation', 'persistence'], screenshots }));
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('./project-store.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-files-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const selectView = async (name, value) => {
    const select = page.getByRole('combobox', { name, exact: true });
    const hidden = !await select.isVisible();
    if (hidden) await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await select.selectOption(value);
    if (hidden) await page.keyboard.press('Escape');
  };
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await page.evaluate(sessionId => { window.__smokeProjectSessionId = sessionId; }, project.sessionId);
    await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), path.join(project.rootPath, 'reference.png'));
    await fs.writeFile(path.join(project.rootPath, 'notes.txt'), 'plain text');
    const screenshots = path.resolve('test-results/canvas-files');
    await fs.mkdir(screenshots, { recursive: true });
    await page.goto('donocraft://app/agent');
    await page.getByLabel('消息', { exact: true }).fill('保留这段草稿');
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
    await expect(page.locator('.production-canvas')).toBeVisible();
    await expect(page.getByRole('complementary', { name: '画布项目文件' })).toBeVisible();
    const pane = page.locator('.react-flow__pane');
    const row = page.getByRole('treeitem', { name: 'reference.png', exact: true });
    await expect(row).toBeVisible();
    await row.dragTo(pane, { targetPosition: { x: 360, y: 250 } });
    const sources = () => page.locator('.production-node').filter({ has: page.locator('.node-preview > img[alt="reference.png"]') });
    await expect(sources()).toHaveCount(1);
    await expect.poll(() => sources().first().locator('img').evaluate(image => image.naturalWidth)).toBe(640);
    await expect(sources().first().locator('.node-preview')).toHaveAttribute('data-loaded', 'true');
    await expect(sources().first().locator('img')).toHaveCSS('opacity', '1');
    await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true })));
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.filter(node => node.data.referenceVersionId).length).toBe(await sources().count());
    const graph = await bridge('getWorkflow', project.sessionId);
    const source = graph.nodes.find(node => node.data.referenceVersionId);
    assert.ok(source);
    assert.equal(source.data.configId, null);
    await expect(page.getByLabel('消息', { exact: true })).toHaveValue('保留这段草稿');
    await row.click();
    await expect(page.getByRole('region', { name: '文件预览', exact: true })).toBeVisible();
    await expect.poll(() => page.getByRole('region', { name: '文件预览', exact: true }).locator('img').evaluate(image => image.naturalWidth)).toBe(1920);
    await expect(pane).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, 'agent-desktop.png') });
    await page.getByRole('button', { name: '添加到画布', exact: true }).click();
    await expect(sources()).toHaveCount(2);
    await page.getByRole('button', { name: '收起资源', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(sources()).toHaveCount(1);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(sources()).toHaveCount(2);
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(elements => {
      const boxes = elements.map(element => element.getBoundingClientRect());
      return boxes.every((box, index) => boxes.slice(index + 1).every(other =>
        box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top));
    })).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true })));
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.filter(node => node.data.referenceVersionId).length).toBe(await sources().count());
    await page.reload();
    await expect(sources()).toHaveCount(2);
    await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
    await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.setData('application/x-donocraft-project-files', JSON.stringify({ sessionId: window.__smokeProjectSessionId, relativePaths: ['notes.txt'] }));
      const target = document.querySelector('.react-flow__pane');
      target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 520, clientY: 260 }));
      target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: 520, clientY: 260 }));
    });
    await expect(page.locator('.workbench-error')).toContainText('只能添加到当前项目');
    await expect(sources()).toHaveCount(2);
    await assert.rejects(bridge('importCanvasImage', project.sessionId, '../outside.png'));
    await assert.rejects(bridge('importCanvasImage', 'stale-session', 'reference.png'));
    await fs.symlink(path.join(__dirname, 'fixtures/reference.png'), path.join(project.rootPath, 'linked.png'));
    await assert.rejects(bridge('importCanvasImage', project.sessionId, 'linked.png'));
    await fs.writeFile(path.join(project.rootPath, 'broken.png'), 'not an image');
    await assert.rejects(bridge('importCanvasImage', project.sessionId, 'broken.png'));
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    for (const width of [1024, 980]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 780), width);
      await page.setViewportSize({ width, height: 780 });
      if (await page.getByRole('button', { name: '工作区', exact: true }).isVisible()) await page.getByRole('button', { name: '工作区', exact: true }).click();
      await expect(pane).toBeVisible();
      await expect(row).toBeVisible();
      await page.getByRole('button', { name: '收起资源', exact: true }).click();
      await page.locator('.react-flow__controls-fitview').click();
      await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(screenshots, `agent-${width}.png`) });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
    await expect(row).toBeVisible();
    await row.click();
    await expect(page.getByRole('region', { name: '文件预览', exact: true })).toBeVisible();
    await expect(pane).toBeVisible();
    await page.getByRole('button', { name: '添加到画布', exact: true }).click();
    await expect(sources()).toHaveCount(3);
    await page.getByRole('button', { name: '返回项目文件', exact: true }).click();
    await row.dragTo(pane, { targetPosition: { x: 360, y: 200 } });
    await expect(sources()).toHaveCount(4);
    await page.getByRole('button', { name: '收起资源', exact: true }).click();
    await selectView('流程范围', 'all');
    await page.getByRole('button', { name: '按制作关系整理', exact: true }).click();
    await page.getByRole('button', { name: '应用整理', exact: true }).click();
    await page.locator('.react-flow__controls-fitview').click();
    await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true })));
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.filter(node => node.data.referenceVersionId).length).toBe(await sources().count());
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await page.screenshot({ path: path.join(screenshots, 'manual-desktop.png') });
    await selectView('连线显示', 'all');
    await fs.unlink(path.join(project.rootPath, 'reference.png'));
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.reload();
      await expect(sources()).toHaveCount(4);
      await expect.poll(() => sources().first().locator('img').evaluate(image => image.naturalWidth)).toBe(640);
      await selectView('连线显示', 'all');
      await expect(page.locator('.react-flow__edge')).toHaveCount(graph.edges.length);
    }
    const db = openDatabase(project.rootPath);
    let relative;
    try { relative = db.prepare('SELECT relative_path FROM asset_versions WHERE id = ?').get(source.data.referenceVersionId).relative_path; }
    finally { db.close(); }
    const ownedImage = path.join(project.rootPath, relative);
    const brokenNode = page.locator(`.react-flow__node[data-id="${source.id}"]`);
    await fs.rename(ownedImage, `${ownedImage}.held`);
    await page.reload();
    await expect(brokenNode.locator('.node-preview')).toHaveAttribute('data-loaded', 'false');
    await expect(brokenNode).toContainText('预览文件无法读取');
    await fs.rename(`${ownedImage}.held`, ownedImage);
    await page.locator('.react-flow__controls-fitview').click();
    await brokenNode.getByRole('button', { name: '重新加载节点预览', exact: true }).click();
    await expect(brokenNode.locator('.node-preview')).toHaveAttribute('data-loaded', 'true');
    await expect.poll(() => brokenNode.locator('img').evaluate(image => image.naturalWidth)).toBe(640);
    assert.deepEqual(errors, []);
    console.log('Canvas files passed: shared layout, drag, preview, button, undo/redo, persistence, narrow viewports and rejected inputs.');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

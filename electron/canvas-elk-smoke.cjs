const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), assert = require('node:assert/strict');

async function main() {
  const out = path.resolve(process.argv[2] || 'test-results/promptfoo-elk');
  const baseline = JSON.parse(fs.readFileSync(path.join(out, 'baseline.json')));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-elk-smoke-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'canvas-elk-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_ELK_SMOKE_ROOT: root, DONOCRAFT_ELK_SMOKE_PROJECT: baseline.project.rootPath } });
  const page = await app.firstWindow(), errors = [];
  page.setDefaultTimeout(15000); page.on('pageerror', e => errors.push(e.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await call('openProject');
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(baseline.graph.nodes.length);
    await page.waitForFunction(() => [...document.querySelectorAll('.production-node')].every(n => n.offsetWidth > 0));
    const sizes = await page.locator('.react-flow__node').evaluateAll(elements => Object.fromEntries(elements.map(e => [e.dataset.id, { width: e.offsetWidth, height: e.offsetHeight }])));
    baseline.options.sizes = sizes;
    fs.writeFileSync(path.join(out, 'baseline.json'), JSON.stringify(baseline, null, 2));
    await call('writeWorkflow', project.sessionId, baseline.graph);
    const saved = await call('getWorkflow', project.sessionId);
    const { arrangeCanvas } = require('../shared/canvas-layout.cjs');
    const grid = { ...saved, nodes: arrangeCanvas(saved.nodes, baseline.options).nodes };
    await call('writeWorkflow', project.sessionId, grid); await page.reload();
    await expect(page.locator('.react-flow__node')).toHaveCount(saved.nodes.length);
    await page.locator('.react-flow__pane').click({ button: 'right', position: { x: 15, y: 70 } });
    await page.getByRole('menuitem', { name: '显示全部节点', exact: true }).click();
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(out, 'grid-desktop.png') });
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '按制作关系整理', exact: true }).click();
    const preview = page.getByRole('region', { name: '整理预览', exact: true });
    await expect(preview).toBeVisible();
    await page.waitForTimeout(350);
    assert.deepEqual(await call('getWorkflow', project.sessionId), grid, 'preview must not write');
    await page.screenshot({ path: path.join(out, 'elk-preview-desktop.png') });
    await preview.getByRole('button', { name: '应用整理', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await expect.poll(async () => JSON.stringify(await call('getWorkflow', project.sessionId)) !== JSON.stringify(grid)).toBe(true);
    const applied = await call('getWorkflow', project.sessionId);
    assert.notDeepEqual(applied, grid);
    assert.deepEqual(applied.edges, grid.edges);
    assert.deepEqual(applied.nodes.map(n => ({ ...n, position: null })), grid.nodes.map(n => ({ ...n, position: null })));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect.poll(() => call('getWorkflow', project.sessionId)).toEqual(grid);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 812));
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '按制作关系整理', exact: true }).click();
    await expect(preview).toBeVisible();
    await page.screenshot({ path: path.join(out, 'elk-preview-1024.png') });
    await preview.getByRole('button', { name: '取消', exact: true }).click();
    assert.deepEqual(await call('getWorkflow', project.sessionId), grid);
    await call('writeWorkflow', project.sessionId, saved);
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, 'desktop-result.json'), JSON.stringify({ nodes: saved.nodes.length, measuredNodes: Object.keys(sizes).length,
      previewReadOnly: true, applyOnlyPositions: true, undoRestores: true, cancelReadOnly: true, errors }, null, 2));
    console.log('ELK 迷雾之下桌面副本：实测尺寸、预览、应用、撤销、1024px取消与项目数据保护通过。');
  } catch (e) { await page.screenshot({ path: path.join(out, 'desktop-failure.png') }).catch(() => {}); throw e; }
  finally { await app.close(); fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

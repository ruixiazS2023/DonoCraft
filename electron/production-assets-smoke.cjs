const { openProduction, openNodeVersions } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-production-assets-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_ASSET_SMOKE: '1' } });
  let stage = 'open';
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), path.join(project.rootPath, 'reference.png'));
    const reference = await bridge('importCanvasImage', project.sessionId, 'reference.png');
    const ws = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...ws, script: '林夏走进办公室。', scriptEntities: {
      lin: { id: 'lin', type: 'character', name: '林夏', description: '灰色大衣', sourceQuote: '林夏', shotIds: [], reference: null, referenceImages: [] },
    } });
    await bridge('writeWorkflow', project.sessionId, { nodes: [{ id: 'asset-front', type: 'media', shotId: null, position: { x: 0, y: 0 },
      data: { kind: 'image', kindLabel: '图片生成', label: '林夏正面', meta: '', status: '待配置', tone: 'cyan' } }], edges: [] });
    await page.goto('donocraft://app/agent');
    await openProduction(page);
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    const node = page.locator('.react-flow__node[data-id="asset-front"]');
    await node.locator('.node-caption').click();
    const editor = node.locator('.canvas-node-editor');
    stage = 'configure asset through node';
    await editor.getByLabel('资产所属资料').selectOption('lin');
    await editor.getByLabel('资产视图').selectOption('front');
    await editor.getByLabel('节点提示词', { exact: true }).fill('林夏，灰色大衣，2D 正面立绘');
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes[0].data.generationDraft)
      .toMatchObject({ prompt: '林夏，灰色大衣，2D 正面立绘', assetTarget: { entityId: 'lin', view: 'front' } });
    const configuredGraph = await bridge('getWorkflow', project.sessionId);
    await bridge('writeWorkflow', project.sessionId, { ...configuredGraph, nodes: configuredGraph.nodes.map(item => ({ ...item,
      data: { ...item.data, generationDraft: { ...item.data.generationDraft, referenceVersionIds: [reference.versionId] } } })) });
    await page.reload();
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    await node.locator('.node-caption').click();
    await expect(editor.getByRole('button', { name: '运行当前节点', exact: true })).toBeEnabled();
    await page.screenshot({ path: '/tmp/donocraft-asset-editor.png' });
    stage = 'confirm local fixture generation';
    await editor.getByRole('button', { name: '运行当前节点', exact: true }).click();
    const dialog = page.getByRole('region', { name: '确认运行林夏正面', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('list', { name: '本次节点输入' })).toHaveText('reference · 本地参考图');
    await dialog.getByRole('button', { name: /^确认提交\s*1\s*个任务$/ }).click();
    stage = 'adopt before completing';
    const closeEditor = node.getByRole('button', { name: '收起编辑', exact: true });
    if (await closeEditor.isVisible()) await closeEditor.click();
    await expect(node.getByRole('region', { name: '节点候选', exact: true })).toHaveCount(0);
    const viewVersion = node.getByRole('button', { name: '有新版本 · 查看', exact: true });
    await expect(viewVersion).toBeVisible({ timeout: 15000 });
    await viewVersion.click();
    await expect(node.getByRole('region', { name: '版本', exact: true })).toBeVisible();
    await expect(node.getByRole('button', { name: /^采用V\d+$/ })).toBeEnabled({ timeout: 15000 });
    const runs = await bridge('listWorkflowRuns', project.sessionId);
    assert.equal(runs[0].status, 'waiting_review');
    await node.getByRole('button', { name: /^采用V\d+$/ }).click();
    await expect(node.getByText(/V\d+ · 已采用/, { exact: true })).toBeVisible();
    const saved = await bridge('readWorkspace', project.sessionId);
    assert.equal(saved.scriptEntities.lin.referenceImages[0].view, 'front');
    assert.equal((await bridge('listShots', project.sessionId)).length, 0);
    assert.equal((await bridge('getProductionState', project.sessionId)).nodes[0].needsUpdate, false);
    await page.screenshot({ path: '/tmp/donocraft-asset-adopted.png' });
    await closeEditor.click();
    await expect(node.getByRole('region', { name: '节点候选', exact: true })).toHaveCount(0);
    await expect(viewVersion).toHaveCount(0);
    await openNodeVersions(node);
    await expect(node.getByRole('button', { name: /^采用V\d+$/ })).toBeDisabled();
    await expect(node.getByText(/V\d+ · 已采用/, { exact: true })).toBeVisible();
    stage = 'show changed input without regeneration';
    await node.locator('.node-caption').click();
    await editor.getByLabel('节点提示词', { exact: true }).fill('林夏，黑色大衣，修订正面立绘');
    await expect(node.getByText(/输入已变化 · 待更新/)).toBeVisible({ timeout: 10000 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 720));
    await page.setViewportSize({ width: 980, height: 720 });
    await page.screenshot({ path: '/tmp/donocraft-asset-compact.png' });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    const jobs = await bridge('listJobs', project.sessionId);
    assert.equal(jobs.jobs.length, 1);
    assert.deepEqual(errors, []);
    console.log('项目资产 UI：独立配置、费用确认、采用归档，无新增镜头。');
  } catch (error) { throw new Error(`${stage}: ${error.message}`, { cause: error }); }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

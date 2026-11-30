const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-proposal-'));
  const screenshots = path.resolve('test-results/agent-canvas-proposal');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const ordered = graph => ({ nodes: [...graph.nodes].sort((a, b) => a.id.localeCompare(b.id)), edges: [...graph.edges].sort((a, b) => a.id.localeCompare(b.id)) });
  const preview = page.getByRole('region', { name: 'Dono 画布方案预览', exact: true });
  const lastTurn = () => page.locator('.agent-exchange').last().locator('.agent-turn:not(.is-user)');
  const send = async action => {
    await page.getByLabel('消息', { exact: true }).fill(`画布可视化验收：${action}`);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(preview).toBeVisible();
  };
  const apply = async () => {
    await preview.getByRole('button', { name: '应用本轮', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await expect(page.locator('.canvas-proposal-edge')).toHaveCount(0);
    await expect(page.locator('.production-node[data-proposal-state]')).toHaveCount(0);
  };
  const undo = async () => {
    await lastTurn().getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    await expect(lastTurn()).toContainText('这一轮的修改已撤销');
  };
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'visual-test', apiKey: 'test-only' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    const initial = await bridge('getWorkflow', project.sessionId);
    const nodes = ['image', 'video'].map((kind, index) => ({ ...initial.nodes.find(node => node.data.kind === kind), position: { x: index * 430, y: 100 } }));
    const original = { nodes, edges: [] };
    await bridge('writeWorkflow', project.sessionId, original);
    await page.goto('donocraft://app/agent');
    await page.getByRole('combobox', { name: '连线显示', exact: true }).selectOption('all');
    await page.getByLabel('权限模式', { exact: true }).selectOption('ask');
    await send('连接');
    const edge = page.locator('.canvas-proposal-edge.is-added .react-flow__edge-path');
    await expect(edge).toHaveCount(1);
    assert.equal(await edge.evaluate(element => getComputedStyle(element).strokeDasharray), '7px, 5px');
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);
    await expect(lastTurn().getByText('画布变更明细')).toBeVisible();
    assert.equal(await lastTurn().locator('.agent-script-edits details').evaluate(element => element.open), false);
    await page.screenshot({ path: path.join(screenshots, 'connection.png') });
    await preview.getByRole('button', { name: '当前画布', exact: true }).click();
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await preview.getByRole('button', { name: '拟议方案', exact: true }).click();
    await apply();
    await expect(page.locator('.react-flow__edge')).toHaveCount(1);
    const connected = await bridge('getWorkflow', project.sessionId);
    assert.equal(connected.edges.length, 1);
    assert.equal(await page.locator('.react-flow__edge-path').evaluate(element => getComputedStyle(element).strokeDasharray), 'none');
    await undo();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);
    await send('连接'); await apply();
    const linked = await bridge('getWorkflow', project.sessionId);
    await send('断开');
    await expect(page.locator('.canvas-proposal-edge.is-removed')).toHaveCount(1);
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await apply();
    await expect(page.locator('.react-flow__edge')).toHaveCount(0);
    await undo();
    const restored = await bridge('getWorkflow', project.sessionId);
    assert.deepEqual(ordered(restored), ordered(linked));
    await send('删除');
    await expect(page.locator('.production-node[data-proposal-state="removed"]')).toHaveCount(1);
    await expect(page.locator('.canvas-proposal-edge.is-removed')).toHaveCount(1);
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await page.screenshot({ path: path.join(screenshots, 'deletion.png') });
    await preview.press('Delete');
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await preview.getByRole('button', { name: '放弃方案', exact: true }).click();
    await expect(preview).toHaveCount(0);
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await send('删除'); await apply();
    assert.equal((await bridge('getWorkflow', project.sessionId)).nodes.length, 1);
    await undo();
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await send('新增与修改');
    await expect(page.locator('.production-node[data-proposal-state="added"]')).toHaveCount(1);
    await expect(page.locator('.production-node[data-proposal-state="changed"]')).toHaveCount(1);
    await expect(page.locator('.canvas-proposal-edge.is-added')).toHaveCount(1);
    assert.deepEqual(ordered(await bridge('getWorkflow', project.sessionId)), ordered(linked));
    await page.screenshot({ path: path.join(screenshots, 'nodes.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 812));
    await page.setViewportSize({ width: 1024, height: 812 });
    if (await page.getByRole('button', { name: '工作区', exact: true }).isVisible()) await page.getByRole('button', { name: '工作区', exact: true }).click();
    assert.ok(await preview.evaluate(element => element.scrollWidth <= element.clientWidth));
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(nodes => nodes.every(node => {
      const box = node.getBoundingClientRect(), viewport = node.closest('.react-flow').getBoundingClientRect();
      return box.left >= viewport.left && box.right <= viewport.right && box.top >= viewport.top && box.bottom <= viewport.bottom;
    }))).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'desktop-narrow.png') });
    await apply();
    const updated = await bridge('getWorkflow', project.sessionId);
    assert.equal(updated.nodes.length, 3);
    assert.equal(updated.nodes.find(node => node.id === nodes[1].id).data.label, '修改后的视频');
    assert.equal(updated.edges.length, 2);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.deepEqual(errors, []);
    console.log('Canvas proposal smoke passed: dashed link then solid, unlink, delete/apply/undo/discard, added/changed nodes, frozen read-only graph, folded details, desktop-narrow and no media jobs.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

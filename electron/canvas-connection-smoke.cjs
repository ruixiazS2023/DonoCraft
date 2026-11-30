const { openProduction, selectCanvasOption } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-connection-'));
  const app = await _electron.launch({
    args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root },
  });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { errors.push(`Unexpected system dialog: ${dialog.type()}`); void dialog.dismiss(); });
    const bridge = (method, ...args) => page.evaluate(
      ({ method, args }) => window.donocraftDesktop[method](...args), { method, args },
    );
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const initial = await bridge('getWorkflow', project.sessionId);
    let graph = { ...initial, nodes: [{ id: 'script-1', type: 'media', shotId: null, position: { x: -250, y: 150 },
      data: { kind: 'script', kindLabel: '剧本输入', label: '剧本输入', meta: '', status: '待配置', tone: 'amber', configId: null } }, ...initial.nodes] };
    const agentEdge = {
      id: 'agent-connection', source: 'script-1', target: 'image-1',
      sourceHandle: 'script:out', targetHandle: 'image:in',
    };
    await bridge('writeWorkflow', project.sessionId, { ...graph, edges: [agentEdge] });
    graph = await bridge('getWorkflow', project.sessionId);
    const handle = (id, type) => page.locator(`.react-flow__node[data-id="${id}"] .react-flow__handle.${type}`);
    const edges = page.locator('.react-flow__edge');
    const openCanvas = async () => {
      await openProduction(page);
      await selectCanvasOption(page, '连线显示', 'all');
    };
    const connect = async (source, target, method) => {
      await page.getByRole('button', { name: '适配画布', exact: true }).click();
      await handle(source, 'source').click({ trial: true });
      await handle(target, 'target').click({ trial: true });
      if (method === 'click') {
        await handle(source, 'source').click();
        await expect(page).toHaveURL('donocraft://app/agent');
        await handle(target, 'target').click();
      } else {
        const start = await handle(source, 'source').boundingBox();
        const end = await handle(target, 'target').boundingBox();
        assert.ok(start && end);
        await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
        await page.mouse.down();
        await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 15 });
        await page.mouse.up();
      }
    };
    const saved = (nodes, edges) => expect.poll(async () => {
      const graph = await bridge('getWorkflow', project.sessionId);
      return { nodes: graph.nodes.length, edges: graph.edges.length };
    }).toEqual({ nodes, edges });
    const screenshots = path.resolve('test-results/canvas-connections');
    await fs.mkdir(screenshots, { recursive: true });

    await page.goto('donocraft://app/agent'); await openCanvas();
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    await expect(handle('image-1', 'source')).toBeVisible();
    await expect(edges).toHaveCount(1);
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    await connect('image-1', 'video-1', 'click');
    await expect(edges).toHaveCount(2);
    await expect(page).toHaveURL('donocraft://app/agent');
    await connect('video-1', 'review-1', 'drag');
    await expect(edges).toHaveCount(3);
    await saved(4, 3);
    const connected = await bridge('getWorkflow', project.sessionId);
    assert.deepEqual(connected.nodes, graph.nodes, 'connecting does not change cards');
    for (const edge of connected.edges) {
      const source = graph.nodes.find(node => node.id === edge.source);
      const target = graph.nodes.find(node => node.id === edge.target);
      assert.equal(edge.sourceHandle, `${source.data.kind}:out`);
      assert.equal(edge.targetHandle, `${target.data.kind}:in`);
    }
    await connect('script-1', 'image-1', 'drag');
    await expect(edges).toHaveCount(3);
    await expect(handle('review-1', 'source')).toHaveCount(0);
    await expect(handle('script-1', 'target')).toHaveCount(0);
    await connect('video-1', 'image-1', 'drag');
    await expect(edges).toHaveCount(3);
    await page.screenshot({ path: path.join(screenshots, 'agent.png') });
    await page.reload(); await openCanvas();
    await expect(edges).toHaveCount(3);

    await page.goto('donocraft://app/agent'); await openCanvas();
    await expect(edges).toHaveCount(3);
    await connect('script-1', 'video-1', 'drag');
    await expect(edges).toHaveCount(4);
    await saved(4, 4);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(edges).toHaveCount(3);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(edges).toHaveCount(4);
    await saved(4, 4);
    await page.reload(); await openCanvas();
    await expect(edges).toHaveCount(4);
    let finalGraph = await bridge('getWorkflow', project.sessionId);
    assert.deepEqual(finalGraph.nodes, graph.nodes);
    assert.equal(finalGraph.edges.length, 4);
    await page.screenshot({ path: path.join(screenshots, 'manual.png') });

    const imageNode = page.locator('.react-flow__node[data-id="image-1"]');
    await imageNode.locator('.node-caption').click();
    const prompt = imageNode.getByRole('textbox', { name: '节点提示词', exact: true });
    const originalPrompt = await prompt.inputValue();
    await prompt.fill('草稿');
    await prompt.press('End');
    await prompt.press('Backspace');
    await expect(prompt).toHaveValue('草');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(edges).toHaveCount(4);
    await prompt.press('Home');
    await prompt.press('Delete');
    await expect(prompt).toHaveValue('');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await expect(edges).toHaveCount(4);
    await prompt.fill(originalPrompt);
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.find(node => node.id === 'image-1').data.generationDraft?.prompt).toBe(originalPrompt);
    finalGraph = await bridge('getWorkflow', project.sessionId);
    await page.getByRole('button', { name: '添加节点', exact: true }).focus();
    await page.keyboard.press('Delete');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    if (await imageNode.locator('.canvas-node-editor').isVisible()) await imageNode.getByRole('button', { name: '收起编辑', exact: true }).click();
    await imageNode.focus();
    await page.keyboard.press('Delete');
    const deletion = page.getByRole('alertdialog', { name: '确认删除节点吗？', exact: true });
    await expect(deletion).toBeVisible();
    await expect(imageNode).toHaveCount(1);
    await expect(edges).toHaveCount(4);
    await expect(deletion).toContainText('同时断开 2 条连线');
    await expect(deletion).toContainText('素材文件和历史生成记录会保留');
    await expect(deletion.getByRole('button', { name: '取消', exact: true })).toBeFocused();
    await page.keyboard.press('Delete');
    await expect(imageNode).toHaveCount(1);
    await page.screenshot({ path: path.join(screenshots, 'delete-confirm.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(deletion).not.toBeVisible();
    await expect(imageNode).toHaveCount(1);
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), finalGraph, 'Escape leaves saved graph unchanged');
    await imageNode.focus();
    await page.keyboard.press('Backspace');
    await expect(deletion).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(deletion).not.toBeVisible();
    await expect(imageNode).toHaveCount(1);
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '移除节点', exact: true }).click();
    await expect(deletion).toBeVisible();
    await deletion.getByRole('button', { name: '取消', exact: true }).click();
    await expect(imageNode).toHaveCount(1);
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '移除节点', exact: true }).click();
    await expect(deletion).toBeVisible();
    await deletion.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(imageNode).toHaveCount(0);
    await expect(edges).toHaveCount(2);
    await saved(3, 2);
    const deleted = await bridge('getWorkflow', project.sessionId);
    assert.equal(deleted.nodes.length, 3);
    assert.ok(deleted.edges.every(edge => edge.source !== 'image-1' && edge.target !== 'image-1'));
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(imageNode).toHaveCount(1);
    await expect(edges).toHaveCount(4);
    await saved(4, 4);
    const restored = await bridge('getWorkflow', project.sessionId);
    const byId = items => Object.fromEntries(items.map(item => [item.id, item]));
    assert.deepEqual(byId(restored.nodes), byId(finalGraph.nodes), 'one undo restores the node');
    assert.deepEqual(byId(restored.edges), byId(finalGraph.edges), 'the same undo restores its connections');
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(imageNode).toHaveCount(0);
    await saved(3, 2);
    await page.reload(); await openCanvas();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    await expect(edges).toHaveCount(2);

    await bridge('writeWorkflow', project.sessionId, finalGraph);
    await page.reload(); await openCanvas();
    await imageNode.locator('.node-caption').click();
    await expect(imageNode.locator('.canvas-node-editor')).toBeVisible();
    await page.goto('donocraft://app/agent'); await openCanvas();
    await expect(imageNode).toBeVisible();
    const message = page.getByLabel('消息', { exact: true });
    await message.fill('草稿');
    await message.press('Backspace');
    await expect(message).toHaveValue('草');
    await expect(page.locator('.react-flow__node')).toHaveCount(4);
    await imageNode.focus();
    await page.keyboard.press('Backspace');
    await expect(deletion).toBeVisible();
    await expect(imageNode).toHaveCount(1);
    await deletion.getByRole('button', { name: '确认删除', exact: true }).click();
    await expect(imageNode).toHaveCount(0);
    await expect(edges).toHaveCount(2);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(imageNode).toHaveCount(1);
    await expect(edges).toHaveCount(4);
    await page.goto('donocraft://app/agent'); await openCanvas();
    await imageNode.locator('.node-caption').click();
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '移除节点', exact: true }).click();
    await expect(deletion).toBeVisible();
    await page.setViewportSize({ width: 980, height: 844 });
    await expect(deletion).toBeVisible();
    const bounds = await deletion.boundingBox();
    assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 980, 'confirmation fits narrow window');
    await page.screenshot({ path: path.join(screenshots, 'delete-confirm-compact.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await expect(imageNode).toHaveCount(1);
    assert.deepEqual(errors, []);
    console.log('Canvas connections passed: ports, click/drag, in-app deletion confirmation, cancel/Escape, safe focus, atomic undo/redo, persistence, compact layout and text editing guards.');
  } finally {
    await app.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

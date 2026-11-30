const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-arrangement-'));
  const screenshots = path.resolve('test-results/agent-arrangement');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const preview = page.getByRole('region', { name: 'Dono 画布方案预览', exact: true });
  const lastTurn = () => page.locator('.agent-exchange').last().locator('.agent-turn:not(.is-user)');
  const send = async () => {
    await page.getByLabel('消息', { exact: true }).fill('按制作关系整理画布，只整理，不生成');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(preview).toBeVisible();
  };
  const positions = () => page.locator('.react-flow__node').evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.id, node.style.transform])));
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'arrangement-test', apiKey: 'test-only' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    const initial = await bridge('getWorkflow', project.sessionId);
    const nodes = ['image', 'video', 'review'].map((kind, index) => ({
      ...initial.nodes.find(node => node.data.kind === kind), position: { x: 500 - index * 230, y: index * 110 },
    }));
    const original = { nodes, edges: [{ id: 'iv', source: nodes[0].id, target: nodes[1].id, sourceHandle: 'image:out', targetHandle: 'video:in' }] };
    await bridge('writeWorkflow', project.sessionId, original);
    await page.goto('donocraft://app/agent');
    await page.getByLabel('权限模式', { exact: true }).selectOption('ask');
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(3);
    const before = await positions();
    await send();
    await expect(page.locator('.canvas-run-controls')).toHaveAttribute('inert', '');
    await expect(page.locator('.canvas-tool-controls')).toHaveAttribute('inert', '');
    await expect(preview.getByRole('button', { name: '关闭方案预览', exact: true })).toBeFocused();
    const proposal = (await bridge('listAgentRuns', project.sessionId)).find(run => run.kind === 'turn').output.pending[0].changes[0].after;
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original, 'automatic preview must not write the graph');
    assert.notDeepEqual(await positions(), before);
    await expect(page.locator('.production-node[data-proposal-state]')).not.toHaveCount(0);
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(nodes => nodes.every(node => {
      const box = node.getBoundingClientRect(), viewport = node.closest('.react-flow').getBoundingClientRect();
      return box.left >= viewport.left && box.right <= viewport.right && box.top >= viewport.top && box.bottom <= viewport.bottom;
    }))).toBe(true);
    await page.screenshot({ path: path.join(screenshots, 'proposal.png') });
    await preview.getByRole('button', { name: '当前画布', exact: true }).click();
    assert.deepEqual(await positions(), before);
    await expect(page.locator('.production-node[data-proposal-state]')).toHaveCount(0);
    await preview.getByRole('button', { name: '拟议方案', exact: true }).click();
    const rendered = await positions();
    for (const node of proposal.nodes) assert.equal(rendered[node.id], `translate(${node.position.x}px, ${node.position.y}px)`);
    // Delete and drag cannot alter a frozen proposal.
    await preview.press('Delete');
    const card = await page.locator('.node-media').first().boundingBox();
    await page.mouse.move(card.x + 20, card.y + 20); await page.mouse.down();
    await page.mouse.move(card.x + 90, card.y + 70, { steps: 5 }); await page.mouse.up();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);
    await preview.press('Escape');
    await expect(preview).toHaveCount(0);
    await expect(lastTurn().getByRole('button', { name: /^预览画布/ })).toBeVisible();
    await lastTurn().getByRole('button', { name: /^预览画布/ }).click();
    await expect(preview).toBeVisible();
    await preview.getByRole('button', { name: '应用本轮', exact: true }).click();
    await expect(preview).toHaveCount(0);
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), proposal);
    await lastTurn().getByRole('button', { name: '撤销这一轮的修改', exact: true }).click();
    await expect(lastTurn()).toContainText('这一轮的修改已撤销');
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);
    await send();
    await preview.getByRole('button', { name: '放弃方案', exact: true }).click();
    await expect(preview).toHaveCount(0);
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);
    await send();
    await preview.getByRole('button', { name: '关闭方案预览', exact: true }).click();
    const changed = structuredClone(original); changed.nodes[0].position.x += 30;
    await bridge('writeWorkflow', project.sessionId, changed);
    await page.reload();
    await expect(preview).toContainText('画布已变化，请重新提出方案');
    await expect(preview.getByRole('button', { name: '应用本轮', exact: true })).toBeDisabled();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), changed);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1024, 812));
    await page.setViewportSize({ width: 1024, height: 812 });
    if (await page.getByRole('button', { name: '工作区', exact: true }).isVisible()) await page.getByRole('button', { name: '工作区', exact: true }).click();
    await expect(preview).toBeVisible();
    assert.ok(await preview.evaluate(element => element.scrollWidth <= element.clientWidth), 'preview controls must fit narrow screens');
    await page.screenshot({ path: path.join(screenshots, 'desktop-narrow-stale.png') });
    await preview.getByRole('button', { name: '放弃方案', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 824));
    await page.setViewportSize({ width: 1440, height: 824 });
    await send();
    await page.getByRole('button', { name: '新对话', exact: true }).first().click();
    await expect(preview).toHaveCount(0);
    await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await page.getByRole('button', { name: /^按制作关系整理画布/ }).first().click();
    await expect(lastTurn().getByRole('button', { name: /^预览画布/ })).toBeVisible();
    await expect(preview).toHaveCount(0);
    await lastTurn().getByRole('button', { name: /^预览画布/ }).click();
    await expect(preview).toBeVisible();
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), changed);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    const nextProject = await bridge('createProject');
    await page.goto('donocraft://app/agent');
    await expect(preview).toHaveCount(0);
    assert.notDeepEqual(await bridge('getWorkflow', nextProject.sessionId), changed);
    assert.equal((await bridge('listJobs', nextProject.sessionId)).jobs.length, 0);
    assert.deepEqual(errors, []);
    console.log('Dono arrangement smoke passed: frozen preview, comparison, inert editing, close/reopen, apply/undo, discard, stale guard, thread/project isolation, desktop-narrow and zero media jobs.');
  } catch (error) {
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close(); await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

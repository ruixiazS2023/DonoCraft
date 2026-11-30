const { selectDefaultModel, revealModelField } = require('./smoke-model-fields.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { assertAgentComposer } = require('./agent-layout-smoke.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-studio-ui-'));
  const screenshots = path.resolve('test-results/studio-ui');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'viewport has no horizontal overflow');
  };
  const assertPopup = async locator => {
    await expect(locator.first()).toBeVisible();
    await expect.poll(() => locator.first().evaluate(element => {
      const owner = element.closest('select');
      return owner ? getComputedStyle(owner, '::picker(select)').opacity
        : getComputedStyle(element.closest('[role="listbox"]')).opacity;
    })).toBe('1');
    for (const option of await locator.all()) {
      await expect.poll(() => option.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.x >= 0 && box.right <= innerWidth + 1 && box.y >= 0 && box.bottom <= innerHeight + 1;
      })).toBe(true);
      const box = await option.boundingBox();
      if (!box) continue;
      const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
      assert.ok(box.x >= 0 && box.x + box.width <= viewport.width + 1, 'popup option stays inside viewport');
      assert.ok(box.y >= 0 && box.y + box.height <= viewport.height + 1, 'popup option is not clipped');
      assert.ok(await option.evaluate(element => {
        const box = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
      }), 'popup is above the dialog or canvas');
    }
  };
  let stage = 'launch';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    assert.ok(await page.evaluate(() => CSS.supports('appearance', 'base-select') && CSS.supports('anchor-scope', '--test')), 'desktop runtime supports styled pickers');
    const project = await bridge('createProject');
    await bridge('createShot', project.sessionId, { title: '海边日出' });
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-6', apiKey: 'fixture-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    await page.goto('donocraft://app/agent');
    await resize(1440, 900);
    await expect(page.locator('.agent-conversation')).toHaveAttribute('data-dono-state', 'idle');
    await assertAgentComposer(page);
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'workspace-desktop.png') });

    stage = 'single workspace rail and keyboard entry';
    await expect(page.getByRole('navigation', { name: '项目模块', exact: true })).toHaveCount(0);
    const canvasEntry = page.getByRole('button', { name: '制作画布', exact: true });
    await canvasEntry.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.production-canvas')).toBeVisible();
    await expect(canvasEntry).toBeFocused();
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'unified-workspace-desktop.png') });

    stage = 'permissions picker is styled, functional and does not submit';
    const mode = page.getByLabel('权限模式', { exact: true });
    await mode.click();
    await mode.getByRole('option', { name: '只提建议', exact: true }).click();
    await expect(mode).toHaveValue('plan');
    assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    await mode.selectOption('auto');

    stage = 'zoomed node picker and disabled options';
    const node = page.locator('.react-flow__node').filter({ has: page.locator('.kind-video') }).first();
    await node.locator('.node-media').click();
    const editor = node.locator('.canvas-node-editor');
    const aspect = editor.getByLabel('节点画幅', { exact: true });
    await editor.getByRole('button', { name: '生成设置', exact: true }).click();
    await aspect.click();
    await assertPopup(aspect.getByRole('option'));
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'node-picker-desktop.png') });
    await aspect.getByRole('option', { name: '9:16', exact: true }).click();
    await expect(aspect).toHaveValue('9:16');
    await editor.getByRole('button', { name: '关闭生成设置', exact: true }).click();
    await expect(editor).toBeVisible();
    const provider = editor.getByLabel('节点模型配置', { exact: true });
    await expect(provider.locator('option[value="minimax"]')).toHaveCount(0);
    await editor.getByLabel('选择节点模型', { exact: true }).click();
    await provider.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(provider).toHaveValue('video:local-demo');
    await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
    stage = 'secondary parameters are disclosed with keyboard and preserve editing';
    const generationSettings = editor.getByRole('button', { name: '生成设置', exact: true });
    await generationSettings.focus();
    await generationSettings.press('Enter');
    const settingsMenu = editor.getByRole('group', { name: '节点生成设置', exact: true });
    await expect(settingsMenu).toBeVisible();
    assert.ok(await settingsMenu.evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight; }));
    await editor.getByLabel('候选数量', { exact: true }).selectOption('2');
    await page.keyboard.press('Escape');
    await expect(settingsMenu).toBeHidden();
    await expect(generationSettings).toBeFocused();
    await expect(editor).toBeVisible();
    await editor.getByRole('button', { name: '收起编辑', exact: true }).click();

    stage = 'automatic add and copy avoid overlapping cards and support undo';
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.find(item => item.data.kind === 'video').data.generationDraft)
      .toMatchObject({ aspectRatio: '9:16', connectionId: 'video:local-demo', videoProviderId: null });
    const original = await bridge('getWorkflow', project.sessionId);
    for (let index = 0; index < 3; index++) {
      await page.getByRole('button', { name: '添加节点', exact: true }).click();
      await page.locator('.node-library').getByRole('button', { name: '图片生成', exact: true }).click();
      await expect(page.locator('.react-flow__node')).toHaveCount(original.nodes.length + index + 1);
    }
    await page.getByRole('button', { name: '更多画布工具', exact: true }).click();
    await page.getByRole('button', { name: '复制节点', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(original.nodes.length + 4);
    await page.locator('.react-flow__controls-fitview').click();
    await expect.poll(() => page.locator('.react-flow__node').evaluateAll(elements => {
      const boxes = elements.map(element => element.getBoundingClientRect());
      return boxes.every((box, index) => boxes.slice(index + 1).every(other =>
        box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top));
    })).toBe(true);
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.length).toBe(original.nodes.length + 4);
    const added = await bridge('getWorkflow', project.sessionId);
    assert.deepEqual(added.nodes.filter(item => original.nodes.some(node => node.id === item.id)), original.nodes, 'automatic placement leaves original positions intact');
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'placement-desktop.png') });
    for (let index = 0; index < 4; index++) await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(page.locator('.react-flow__node')).toHaveCount(original.nodes.length);
    await expect.poll(() => bridge('getWorkflow', project.sessionId)).toEqual(original);
    assert.deepEqual(await bridge('getWorkflow', project.sessionId), original);

    stage = 'model suggestions inside modal with pointer and keyboard';
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    await modal.getByRole('tab', { name: '模型服务', exact: true }).click();
    await modal.getByRole('button', { name: '编辑OpenAI', exact: true }).click();
    await revealModelField(modal, '#agent-model');
    const model = modal.locator('#agent-model');
    const suggestions = modal.getByRole('listbox', { name: '模型建议', exact: true });
    await model.fill('');
    await expect(suggestions).toBeVisible();
    await assertPopup(suggestions.getByRole('option'));
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'model-suggestions-desktop.png') });
    const chosen = await suggestions.getByRole('option').first().textContent();
    await model.press('ArrowDown');
    await expect(model).toHaveAttribute('aria-activedescendant', await suggestions.getByRole('option').first().getAttribute('id'));
    await model.press('Enter');
    await expect(model).toHaveValue(chosen);
    await expect(model).toBeFocused();
    await expect(suggestions).toBeHidden();
    await model.fill('');
    await suggestions.getByRole('option').last().click();
    await expect(suggestions).toBeHidden();
    await model.fill('custom-user-model');
    await expect(suggestions).toBeHidden();
    await model.fill('');
    await model.press('Escape');
    await expect(suggestions).toBeHidden();
    await expect(modal).toBeVisible();
    await selectDefaultModel(modal, 'agent', chosen);
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    const savedModels = await bridge('getProviderSettings');
    assert.equal(savedModels.agentConnections[savedModels.agent.profileId].model, chosen);
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();

    stage = 'narrow workspace and pickers';
    await resize(980, 812);
    await assertAgentComposer(page);
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    const tools = page.getByRole('button', { name: '更多画布工具', exact: true });
    await tools.focus();
    await tools.press('Enter');
    const toolMenu = page.getByRole('group', { name: '画布工具', exact: true });
    await expect(toolMenu).toBeVisible();
    await expect(page.locator('.canvas-viewport-controls').getByRole('button', { name: '重做', exact: true })).toBeVisible();
    await expect(page.locator('.canvas-run-controls').getByRole('button', { name: '按制作关系整理', exact: true })).toBeVisible();
    assert.ok(await page.locator('.canvas-commandbar').evaluate(element => element.getBoundingClientRect().height <= 50), 'production actions stay on one row');
    assert.ok(await toolMenu.evaluate(element => { const box = element.getBoundingClientRect(); return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight; }));
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'canvas-tools-compact-desktop.png') });
    await page.keyboard.press('Escape');
    await expect(toolMenu).toBeHidden();
    await expect(tools).toBeFocused();
    await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await modal.getByRole('tab', { name: '模型服务', exact: true }).click();
    await modal.getByRole('button', { name: '编辑OpenAI', exact: true }).click();
    await revealModelField(modal, '#agent-model');
    await model.fill('');
    await assertPopup(suggestions.getByRole('option'));
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'model-suggestions-compact-desktop.png') });
    await model.press('Escape');
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();

    stage = 'real conversation state and reduced motion';
    await app.evaluate(() => { process.env.DONOCRAFT_AGENT_HOLD_THINKING = '1'; });
    await page.getByLabel('消息', { exact: true }).fill('你好');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.locator('.agent-conversation')).toHaveAttribute('data-dono-state', 'thinking');
    await expect(page.locator('.agent-presence-label .spin')).toHaveCSS('animation-name', 'continuity-spin');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('.agent-presence-label .spin')).toHaveCSS('animation-name', 'none');
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'dono-thinking-compact-desktop.png') });
    await app.evaluate(() => { delete process.env.DONOCRAFT_AGENT_HOLD_THINKING; globalThis.agentSmokeThinking.release(); });
    await expect(page.locator('.agent-conversation')).toHaveAttribute('data-dono-state', 'idle');
    assert.deepEqual(errors, []);
    console.log('Studio UI passed: styled desktop pickers, disabled options, node scaling, keyboard selection/cancellation, modal suggestions, custom model persistence, automatic placement/undo, 980px desktop window, actual Dono state and reduced motion. No paid calls.');
  } catch (error) {
    console.error(`Studio UI failed at: ${stage}`);
    await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

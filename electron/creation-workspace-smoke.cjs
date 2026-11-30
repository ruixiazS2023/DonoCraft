const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { assertAgentComposer, verifyAgentLayout } = require('./agent-layout-smoke.cjs');

// Real project stores and Agent tools; only the model and native file picker use local fixtures.
async function main() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-creation-')));
  const screenshots = path.resolve('test-results/creation-workspace');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root }, timeout: 20000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/hydration|hydrated/i.test(message.text())) errors.push(message.text()); });
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const editor = page.getByRole('textbox', { name: '消息', exact: true });
  const work = page.getByRole('region', { name: '制作结果工作区', exact: true });
  const rail = page.getByRole('navigation', { name: '创作快捷入口', exact: true });
  const assertRailCurrent = async name => {
    await expect(rail.locator('button[aria-pressed="true"], button[aria-expanded="true"]')).toHaveCount(1);
    await expect(rail.getByRole('button', { name, exact: true })).toHaveAttribute(name === '打开对话列表' ? 'aria-expanded' : 'aria-pressed', 'true');
    await expect.poll(() => rail.locator('button:is([aria-pressed="false"], [aria-expanded="false"]):not(:hover)').evaluateAll(buttons =>
      buttons.every(button => getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)'))).toBe(true);
  };
  const lastTurn = () => page.locator('.agent-exchange').last().locator('.agent-turn:not(.is-user)');
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const theme = async value => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '全局设置', exact: true });
    await dialog.getByRole('tab', { name: '外观', exact: true }).click();
    await dialog.getByRole('radio', { name: value === 'light' ? /明亮/ : /暗色/ }).check();
    await dialog.getByRole('button', { name: '关闭设置', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', value);
  };
  const snapshot = name => page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' });
  const send = async text => {
    await editor.fill(text);
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(editor).toHaveValue('');
  };
  const newThread = async () => {
    await rail.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await page.getByRole('navigation', { name: '对话', exact: true }).getByRole('button', { name: '新对话', exact: true }).click();
  };
  let stage = 'welcome';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await resize(1440, 900);
    await page.goto('donocraft://app/projects');
    await expect(page.getByRole('heading', { name: '让想法，开始成形。' })).toBeVisible();
    await expect(page.getByRole('heading', { name: '还没有本地项目' })).toBeVisible();
    await snapshot('welcome-dark');
    await theme('light');
    await snapshot('welcome-light');
    await resize(980, 680);
    await expect(page.getByRole('button', { name: '新建项目', exact: true })).toBeInViewport();
    await snapshot('welcome-light-980');
    await resize(1440, 900);
    await page.getByRole('button', { name: '新建项目', exact: true }).click();
    await expect(page).toHaveURL('donocraft://app/agent');
    let project = await bridge('getActiveProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'smoke-planner-v1', apiKey: 'smoke-agent-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    await page.reload();
    for (const value of ['light', 'dark']) {
      stage = `${value} intro and transition`;
      if (value === 'dark') project = await bridge('createProject');
      await theme(value);
      await expect(page.locator('.agent-workspace')).toHaveClass(/creation-intro/);
      await expect(work).toBeHidden();
      await expect(editor).toBeEnabled();
      const mode = page.getByRole('combobox', { name: '权限模式', exact: true });
      const colors = [];
      for (const permission of ['plan', 'ask', 'auto']) {
        await mode.selectOption(permission);
        await mode.hover();
        await expect(page.locator('.agent-mode-control')).toHaveAttribute('data-mode', permission);
        await expect(mode.locator('button')).toHaveText('');
        colors.push(await page.locator('.agent-mode-icon').evaluate(element => getComputedStyle(element).color));
        await assertAgentComposer(page);
      }
      assert.equal(new Set(colors).size, 3, 'three permission states have different shield colors');
      await mode.click();
      await expect(mode.getByRole('option', { name: '修改前确认', exact: true })).toBeVisible();
      await mode.getByRole('option', { name: '修改前确认', exact: true }).click();
      await expect(mode).toHaveValue('ask');
      await mode.selectOption('auto');
      await page.locator('.agent-composer-area').screenshot({ path: path.join(screenshots, `composer-shields-${value}.png`) });
      await assertAgentComposer(page);
      await snapshot(`project-start-${value}`);
      await page.getByRole('button', { name: '写一段剧本', exact: true }).click();
      await expect(editor).toBeFocused();
      assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0, 'suggestions only prepare a draft');
      await page.getByRole('button', { name: '添加附件', exact: true }).click();
      await expect(page.getByRole('list', { name: '待发送附件', exact: true })).toContainText('reference.png');
      await editor.fill('你好');
      await page.evaluate(() => { window.creationComposer = document.getElementById('agent-input'); });
      const before = await editor.boundingBox();
      await editor.press('Enter');
      await expect(page.locator('.agent-workspace')).toHaveClass(/creation-active/);
      await expect(lastTurn()).toContainText('你好，我是 Dono');
      await expect(work).toBeVisible();
      await expect(page.locator('.react-flow__node')).toHaveCount(3);
      await expect.poll(() => page.locator('.agent-composer-area').evaluate(element => element.getAnimations().length)).toBe(0);
      assert.equal(await page.evaluate(() => window.creationComposer === document.getElementById('agent-input')), true, 'composer is never remounted during transition');
      await expect(editor).toBeFocused();
      assert.ok((await editor.boundingBox()).x < before.x, 'the same input moves from center into the conversation');
      await expect(page.getByRole('list', { name: '消息附件', exact: true })).toContainText('reference.png');
      assert.equal((await bridge('listAgentRuns', project.sessionId))[0].input.attachments.length, 1);
      assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0, 'opening and chatting cannot submit generation');
      await assertAgentComposer(page);
      await snapshot(`workspace-${value}`);
      await assertRailCurrent('Dono 对话');
      await rail.getByRole('button', { name: '项目剧本', exact: true }).click();
      await expect(page.locator('.script-structure')).toBeVisible();
      await assertRailCurrent('项目剧本');
      await page.keyboard.press('Escape');
      await assertRailCurrent('制作画布');
      await expect(rail.getByRole('button', { name: '项目记忆', exact: true })).toHaveCount(0);
      await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
      await expect(page.getByRole('tree', { name: '项目文件目录', exact: true })).toBeVisible();
      await assertRailCurrent('制作画布');
      await page.getByRole('navigation', { name: '创作快捷入口', exact: true }).getByRole('button', { name: '分镜板', exact: true }).click();
      await assertRailCurrent('分镜板');
      await expect(page.getByRole('region', { name: '分镜板', exact: true })).toBeVisible();
      await rail.getByRole('button', { name: '制作画布', exact: true }).click();
      await assertRailCurrent('制作画布');
      await page.locator('.production-tools').getByRole('button', { name: '打开项目文件', exact: true }).click();
      await rail.getByRole('button', { name: '制作画布', exact: true }).click();
      await expect(page.locator('.resource-panel')).toBeHidden();
      await assertRailCurrent('制作画布');
      await page.mouse.move(700, 450);
      await rail.screenshot({ path: path.join(screenshots, `rail-canvas-${value}.png`) });
      await rail.getByRole('button', { name: '项目剧本', exact: true }).click();
      await page.mouse.move(700, 450);
      await assertRailCurrent('项目剧本');
      await rail.screenshot({ path: path.join(screenshots, `rail-script-${value}.png`) });
      await page.getByRole('tab', { name: '制作画布', exact: true }).click();
      await assertRailCurrent('制作画布');
      await rail.getByRole('button', { name: '打开对话列表', exact: true }).click();
      await assertRailCurrent('打开对话列表');
      await rail.getByRole('button', { name: 'Dono 对话', exact: true }).click();
      await expect(page.getByRole('navigation', { name: '对话', exact: true })).toBeHidden();
      await assertRailCurrent('Dono 对话');
      await rail.getByRole('button', { name: '制作画布', exact: true }).focus();
      await page.keyboard.press('Enter');
      await assertRailCurrent('制作画布');
      await expect(rail.getByRole('button', { name: '制作画布', exact: true })).toBeFocused();
      assert.equal(await rail.getByRole('button', { name: '制作画布', exact: true }).evaluate(element => element.matches(':focus-visible')), true);
    }

    stage = 'layouts, drafts and existing navigation';
    await editor.fill('尚未发送的目标');
    await verifyAgentLayout({ page, resize, screenshots });
    await theme('light');
    for (const size of [[980, 680], [1280, 800], [1920, 1080]]) {
      await resize(...size);
      await assertAgentComposer(page);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await snapshot(`workspace-light-${size[0]}`);
    }
    await resize(1280, 800);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await expect.poll(async () => {
      try { await assertAgentComposer(page); return true; } catch { return false; }
    }, { message: 'composer fits after the desktop zoom layout has settled' }).toBe(true);
    await snapshot('workspace-light-scale-125');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await resize(1440, 900);
    await rail.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await expect(page.getByRole('button', { name: '关闭对话列表', exact: true })).toBeFocused();
    await snapshot('history-light');
    await rail.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await expect(page.getByRole('navigation', { name: '对话', exact: true })).toBeHidden();
    await rail.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('separator', { name: '侧栏宽度', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: '关闭对话列表', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(rail.getByRole('button', { name: '打开对话列表', exact: true })).toBeFocused();
    await expect(editor).toHaveValue('尚未发送的目标');

    stage = 'approval, real storyboard and stopping';
    await newThread();
    await page.getByRole('combobox', { name: '权限模式', exact: true }).selectOption('ask');
    await send('拆成三个镜头');
    await expect(lastTurn().getByRole('button', { name: '仅应用', exact: true })).toBeVisible();
    assert.equal((await bridge('listShots', project.sessionId)).length, 0);
    await lastTurn().getByRole('button', { name: '仅应用', exact: true }).click();
    await expect.poll(async () => (await bridge('listShots', project.sessionId)).length).toBe(3);
    await rail.getByRole('button', { name: '分镜板', exact: true }).click();
    const board = page.getByRole('region', { name: '分镜板', exact: true });
    await expect(board.getByRole('button', { name: '查看当前成片', exact: true })).toBeVisible();
    await expect(board.locator('.storyboard-item')).toHaveCount(3);
    await board.getByRole('button', { name: /^打开制作 / }).first().click();
    await expect(page.getByRole('button', { name: '将当前镜头交给 Dono', exact: true })).toBeEnabled();
    await newThread();
    await app.evaluate(() => { process.env.DONOCRAFT_AGENT_HOLD_THINKING = '1'; });
    await send('你好');
    await expect(page.getByRole('button', { name: '停止这一轮', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '停止这一轮', exact: true }).click();
    await expect.poll(async () => (await bridge('listAgentRuns', project.sessionId)).some(run => run.kind === 'turn' && run.status === 'stopped')).toBe(true);
    await app.evaluate(() => { delete process.env.DONOCRAFT_AGENT_HOLD_THINKING; });
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);

    stage = 'direct canvas, reduced motion and project management';
    const empty = await bridge('createProject');
    await expect(page.locator('.agent-workspace')).toHaveClass(/creation-intro/);
    await editor.fill('保留我的创作草稿');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '直接进入制作画布', exact: true }).click();
    await expect(work).toBeVisible();
    assert.equal(await page.locator('.agent-composer-area').evaluate(element => element.getAnimations().length), 0);
    await expect(editor).toHaveValue('保留我的创作草稿');
    await page.locator('.local-project-picker-trigger').click();
    await page.getByRole('button', { name: '项目库', exact: true }).click();
    const card = page.locator('.project-card.is-active');
    await card.getByRole('button', { name: '重命名项目', exact: true }).click();
    await card.getByRole('textbox', { name: '项目名称', exact: true }).fill('启动与创作验收');
    await card.getByRole('button', { name: '保存', exact: true }).click();
    await expect(card.getByRole('heading', { name: '启动与创作验收', exact: true })).toBeVisible();
    const backup = path.join(root, 'creation-backup');
    await app.evaluate(({ dialog }, folder) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: folder }); }, backup);
    await page.getByRole('button', { name: '备份当前项目', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: '备份已创建' })).toBeVisible();
    const restored = path.join(root, 'creation-restored');
    await app.evaluate(({ dialog }, folders) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folders.backup] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: folders.restored });
    }, { backup, restored });
    await page.getByRole('button', { name: '恢复备份', exact: true }).click();
    await expect.poll(async () => (await bridge('getActiveProject')).rootPath).toBe(restored);
    await page.locator('.local-project-picker-trigger').click();
    await page.getByRole('button', { name: '项目库', exact: true }).click();
    await snapshot('recent-projects-light');
    await card.getByRole('button', { name: '从最近项目移除', exact: true }).click();
    await expect(card).toHaveCount(0);
    assert.ok(await fs.stat(path.join(empty.rootPath, 'donocraft.project.json')));
    await bridge('openRecentProject', project.id);
    await expect(editor).toBeVisible();
    await expect(work).toBeVisible();
    assert.deepEqual(errors, []);
    console.log('Creation workspace smoke passed: startup/empty/active in both themes, real attachments and conversation, composer identity/focus, direct canvas, script/memory/files/history, sidebar and conversation resizing/persistence/keyboard/storage failure, desktop 980–1920 and 125% scale, reduced motion, approvals/storyboard/stop, project rename/backup/restore/remove. No paid calls.');
  } catch (error) {
    await snapshot('failure').catch(() => {});
    console.error(`Creation workspace smoke failed at: ${stage}`);
    throw error;
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

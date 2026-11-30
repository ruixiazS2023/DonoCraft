// Task panel presentation and existing actions, isolated IPC fixtures; no paid generation.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-task-panel-'));
  const out = path.resolve('test-results/task-panel'); await fs.mkdir(out, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const { provider } = await bridge('listJobs', project.sessionId);
    const dialog = page.getByRole('dialog', { name: '任务中心', exact: true });
    const open = () => page.locator('.tasks-trigger').click();
    await open(); await expect(dialog).toContainText('暂无任务');
    await dialog.getByRole('button', { name: '关闭', exact: true }).click();
    const jobs = ['running', 'queued', 'failed', 'succeeded', 'cancelled', 'reconciling'].map((status, index) => ({
      id: `fixture-${index}`, status, kind: index === 2 ? 'audio' : index === 3 ? 'image' : 'video',
      shot: `S0${index + 1}`, shotId: null, scope: 'shot', name: '', demo: false, realGeneration: true,
      provider: provider.id, model: index === 0 ? 'long-model-name-'.repeat(8) : 'fixture-model',
      nodeId: null, workflowRunId: null, agentRunId: null, configId: null,
      prompt: '雨夜站台，人物回头望向远方。'.repeat(20), assetRefs: [], aspectRatio: '16:9', durationSeconds: 6,
      seed: null, selected: false, parentJobId: null, changeNote: '', progress: .42,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      retryable: status === 'failed', providerStatus: status === 'reconciling' ? 'stopped_unknown' : null,
      error: status === 'failed' ? '模型服务暂时不可用' : null, artifactCount: 0, result: null,
    }));
    await app.evaluate(({ ipcMain }, { jobs, provider }) => {
      globalThis.taskPanelFixture = { jobs, provider, actions: [] };
      ipcMain.removeHandler('jobs:list');
      ipcMain.handle('jobs:list', () => ({ jobs: globalThis.taskPanelFixture.jobs, provider, error: null }));
      for (const [channel, status] of [['jobs:cancel', 'cancelled'], ['jobs:retry', 'queued']]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event, session, input) => {
          globalThis.taskPanelFixture.actions.push({ channel, id: input });
          const job = globalThis.taskPanelFixture.jobs.find(job => job.id === input); job.status = status; return job;
        });
      }
    }, { jobs, provider });
    await page.reload(); await open();
    await expect(dialog.locator('.task-card')).toHaveCount(6);
    await expect(dialog.locator('progress')).toHaveAttribute('value', '0.42');
    await expect(dialog.locator('.task-card-failed')).toContainText('音频');
    await expect(dialog.locator('.task-card-reconciling')).toContainText('本地已停止 · 远端待核对');
    await expect(dialog.locator('.task-card-reconciling')).toContainText('接受风险并解除重提限制');
    await dialog.getByRole('button', { name: /^失败/ }).click(); await expect(dialog.locator('.task-card')).toHaveCount(1);
    await dialog.locator('.task-summary').click(); await expect(dialog.locator('.task-summary')).toHaveAttribute('aria-expanded', 'true');
    await expect(dialog.locator('.task-detail')).toContainText('模型服务暂时不可用');
    await dialog.getByRole('button', { name: '重试', exact: true }).click(); await expect(dialog).toContainText('没有符合筛选的任务');
    await dialog.getByRole('button', { name: /^进行中/ }).click();
    await dialog.locator('.task-card-running').getByRole('button', { name: '取消任务', exact: true }).click();
    assert.deepEqual(await app.evaluate(() => globalThis.taskPanelFixture.actions), [{ channel: 'jobs:retry', id: 'fixture-2' }, { channel: 'jobs:cancel', id: 'fixture-0' }]);
    await app.evaluate(() => { globalThis.taskPanelFixture.jobs[0].status = 'running'; });
    await page.reload(); await open();
    await dialog.getByRole('button', { name: /^全部任务/ }).click();
    for (const theme of ['dark', 'light']) for (const width of [980, 1440]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 720), width);
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(theme => document.documentElement.dataset.theme = theme, theme);
      assert.ok(await dialog.evaluate(element => {
        const box = element.getBoundingClientRect();
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight && [...element.querySelectorAll('.task-card')].every(card => card.scrollWidth <= card.clientWidth);
      }), `${theme} ${width}: panel and cards fit`);
      await dialog.locator('.dialog-body').evaluate(element => element.scrollTop = 0);
      const summary = dialog.locator('.task-summary').first();
      await page.mouse.move(10, 10);
      const background = await summary.evaluate(element => getComputedStyle(element).backgroundColor);
      await summary.hover();
      assert.notEqual(await summary.evaluate(element => getComputedStyle(element).backgroundColor), background, 'hover feedback remains visible');
      assert.equal(await summary.evaluate(element => element.getAnimations().length), 0, 'row hover does not start paint transitions');
      await summary.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
      await expect(summary).toBeFocused(); await expect(summary).toHaveCSS('outline-style', 'solid');
      await summary.press('Enter'); await expect(summary).toHaveAttribute('aria-expanded', 'true');
      await summary.press('Enter'); await expect(summary).toHaveAttribute('aria-expanded', 'false');
      await page.screenshot({ path: path.join(out, `${theme}-${width}.png`), animations: 'disabled' });
    }
    await page.keyboard.press('Escape'); await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: '项目内查找', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '项目内查找', exact: true })).not.toHaveClass(/tasks-dialog/);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
    await settings.getByRole('tab', { name: '外观', exact: true }).click();
    await settings.getByRole('radio', { name: /明亮/ }).check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await settings.getByRole('tab', { name: '个人偏好', exact: true }).click();
    const sound = settings.getByLabel('任务完成提示音', { exact: true });
    await sound.uncheck(); await expect(sound).not.toBeChecked();
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await settings.getByRole('tab', { name: '个人偏好', exact: true }).click();
    await expect(sound).not.toBeChecked();
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => {
      const fixture = globalThis.taskPanelFixture;
      fixture.jobs = Array.from({ length: 105 }, (_, i) => ({ ...fixture.jobs[2], id: `large-${i}`, status: 'failed', shot: 'S01', retryable: true }));
      BrowserWindow.getAllWindows()[0].webContents.send('workspace:changed', {});
    });
    await page.reload(); await open();
    await expect(dialog.locator('.task-card')).toHaveCount(50);
    await dialog.getByRole('button', { name: '下一页', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog.locator('.task-summary').first()).toHaveAttribute('aria-controls', 'task-detail-large-50');
    await page.screenshot({ path: path.join(out, 'paginated-tasks.png') });
    await dialog.locator('.task-summary').first().click();
    await dialog.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(dialog.locator('.task-card')).toHaveCount(5);
    await expect(dialog.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: '上一页', exact: true }).click();
    await expect(dialog.locator('.task-summary').first()).toHaveAttribute('aria-expanded', 'true');
    await app.evaluate(({ BrowserWindow }, projectId) => {
      const fixture = globalThis.taskPanelFixture;
      fixture.jobs.unshift({ ...fixture.jobs[0], id: 'arrived-later' });
      BrowserWindow.getAllWindows()[0].webContents.send('workspace:changed', { projectId });
    }, project.id);
    await expect(dialog.getByRole('group', { name: '列表分页', exact: true })).toContainText('/ 106');
    await expect(dialog.locator('.task-summary').first()).toHaveAttribute('aria-controls', 'task-detail-large-50');
    await dialog.getByRole('button', { name: /^已完成/ }).click();
    await expect(dialog).toContainText('没有符合筛选的任务');
    await dialog.getByRole('button', { name: /^失败/ }).click();
    await expect(dialog.locator('.task-card')).toHaveCount(50);
    await page.keyboard.press('Escape');
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('agent:threads'); ipcMain.handle('agent:threads', () => Array.from({ length: 65 }, (_, i) => ({ id: `thread-${i}`, title: `历史条目${i}`, turns: 1, running: false, updatedAt: new Date().toISOString() })));
      ipcMain.removeHandler('agent-runs:list'); ipcMain.handle('agent-runs:list', () => []);
    });
    await page.reload();
    await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    const history = page.getByRole('navigation', { name: '对话', exact: true });
    await expect(history.locator('.agent-thread-row')).toHaveCount(30);
    await history.getByRole('button', { name: '下一页', exact: true }).click();
    await history.getByRole('button', { name: /历史条目30/ }).filter({ has: page.locator('strong') }).click();
    await page.reload();
    await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await expect(history.locator('[aria-current="true"]')).toContainText('历史条目30');
    await expect(history.locator('.agent-thread-row')).toHaveCount(30);
    await history.getByRole('button', { name: '下一页', exact: true }).click();
    await expect(history.locator('.agent-thread-row')).toHaveCount(5);
    await page.screenshot({ path: path.join(out, 'paginated-history.png') });
    assert.deepEqual(errors, []);
    console.log('Task panel smoke passed: filtering, details, retry/cancel IPC, unknown remote state, desktop sizes, themes, search isolation.');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

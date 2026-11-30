const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { openProduction, openNodeVersions } = require('./unified-smoke-navigation.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-cumulative-ui-'));
  let app, page;
  const launch = async () => {
    app = await _electron.launch({ args: [path.join(__dirname, 'parallel-generation-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
    page = await app.firstWindow(); page.setDefaultTimeout(15000);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
  };
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const settings = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    await modal.getByRole('tab', { name: '生成队列', exact: true }).click();
    return modal;
  };
  try {
    await launch();
    let project = await bridge('createProject');
    await app.evaluate((_electron, project) => globalThis.parallelSmoke.seed(project), project);
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    let modal = await settings();
    await modal.getByLabel('累计生成预算硬上限', { exact: true }).check();
    await modal.getByLabel('累计预算金额', { exact: true }).fill('5');
    await modal.getByRole('button', { name: '保存队列设置', exact: true }).click();
    await expect.poll(async () => (await bridge('getQueueSettings', project.sessionId)).cumulativeBudget).toBe(5);
    for (const [width, height] of [[1440, 900], [980, 720]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
      await page.setViewportSize({ width, height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.getByRole('button', { name: '运行流程', exact: true }).click();
    await expect(page.getByText(/累计生成预算不足/).first()).toBeVisible();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal((await app.evaluate(() => globalThis.parallelSmoke.records)).length, 0);
    await page.locator('.workflow-run-confirm').getByRole('button', { name: '取消', exact: true }).click();

    modal = await settings();
    await modal.getByLabel('累计预算金额', { exact: true }).fill('6');
    await modal.getByRole('button', { name: '保存队列设置', exact: true }).click();
    await expect.poll(async () => (await bridge('getQueueSettings', project.sessionId)).cumulativeBudget).toBe(6);
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.getByRole('button', { name: '运行流程', exact: true }).click();
    await page.getByRole('button', { name: /^确认提交\s*3\s*个任务$/ }).click();
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.length).toBe(3);
    for (let index = 0; index < 3; index++) {
      await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.filter(job => job.status === 'running').length).toBeGreaterThan(0);
      const running = (await bridge('listJobs', project.sessionId)).jobs.find(job => job.status === 'running');
      await app.evaluate((_electron, id) => globalThis.parallelSmoke.release(id), running.id);
      await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === running.id).status).toBe('succeeded');
    }
    assert.equal((await bridge('getQueueSettings', project.sessionId)).cumulative.charged, 6);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload(); await openProduction(page, 'canvas');
    await page.getByRole('button', { name: '适配画布', exact: true }).click();
    for (let i = 0; i < 3; i++) {
      const node = page.locator(`.react-flow__node[data-id="portrait-${i}"]`);
      await openNodeVersions(node);
      await node.getByRole('button', { name: /^采用V\d+$/ }).click();
    }
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0].status).toBe('succeeded');
    const state = await bridge('getProductionState', project.sessionId);
    assert.ok(state.nodes.every(node => node.adopted && !node.needsUpdate));
    await app.close(); app = null; await launch();
    project = await bridge('getActiveProject');
    const reopened = await bridge('getQueueSettings', project.sessionId);
    assert.equal(reopened.cumulativeBudget, 6); assert.equal(reopened.cumulative.remaining, 0);
    modal = await settings();
    await expect(modal.locator('dl[aria-label="累计生成预算"]')).toContainText('CNY 6.00');
    await expect(modal.getByLabel('累计预算金额', { exact: true })).toHaveValue('6');
    await expect(modal.locator('dl[aria-label="累计生成预算"]')).toContainText('CNY 0.00');
    await modal.getByLabel('累计生成预算硬上限', { exact: true }).uncheck();
    await modal.getByRole('button', { name: '保存队列设置', exact: true }).click();
    await expect.poll(async () => (await bridge('getQueueSettings', project.sessionId)).cumulativeBudget).toBe(null);
    await modal.getByLabel('累计生成预算硬上限', { exact: true }).check();
    await modal.getByRole('button', { name: '保存队列设置', exact: true }).click();
    await expect.poll(async () => (await bridge('getQueueSettings', project.sessionId)).cumulative.remaining).toBe(0);
    await modal.getByLabel('累计预算金额', { exact: true }).fill('5');
    await modal.getByRole('button', { name: '保存队列设置', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText('累计生成预算不足');
    assert.equal((await bridge('getQueueSettings', project.sessionId)).cumulativeBudget, 6);
    await fs.mkdir('test-results/cumulative-budget', { recursive: true });
    await page.screenshot({ path: 'test-results/cumulative-budget/persisted.png' });
    const records = (await fs.readFile(path.join(root, 'requests.ndjson'), 'utf8')).trim().split('\n');
    assert.equal(records.length, 3);
    console.log('累计预算桌面验收通过：设置保存、整流程超预算零提交、费用完成后保留、重启和停用再开启不清零、低于消耗拒绝；仅本地供应商夹具，无付费调用。');
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

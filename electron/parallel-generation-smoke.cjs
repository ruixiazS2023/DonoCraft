const { openProduction, openNodeVersions } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-parallel-generation-'));
  const screenshots = path.resolve('test-results/parallel-generation');
  await fs.mkdir(screenshots, { recursive: true });
  let app, page, stage = 'launch';
  const errors = [];
  const launch = async () => {
    app = await _electron.launch({ args: [path.join(__dirname, 'parallel-generation-smoke-bootstrap.cjs')],
      env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
    page = await app.firstWindow(); page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
  };
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const records = () => app.evaluate(() => globalThis.parallelSmoke.records);
  const release = id => app.evaluate((_electron, jobId) => globalThis.parallelSmoke.release(jobId), id);
  const snapshot = async (name, width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${name}: horizontal overflow`);
    const clipped = await page.locator('.queue-settings-panel').evaluateAll(panels => panels.filter(panel => panel.offsetParent).flatMap(panel =>
      [...panel.querySelectorAll('input, select, button, label, h3')].filter(element => {
        const rect = element.getBoundingClientRect(); return rect.width && (rect.left < 0 || rect.right > innerWidth);
      }).map(element => element.tagName)));
    assert.deepEqual(clipped, [], `${name}: clipped settings controls`);
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
  };
  const seed = project => app.evaluate((_electron, project) => globalThis.parallelSmoke.seed(project), project);
  const submit = async () => {
    await page.getByRole('button', { name: '运行流程', exact: true }).click();
    await expect(page.getByRole('button', { name: /^确认提交\s*3\s*个任务$/ })).toBeEnabled();
    await page.getByRole('button', { name: /^确认提交\s*3\s*个任务$/ }).click();
  };
  try {
    await launch();
    const project = await bridge('createProject');
    await expect(page).toHaveURL('donocraft://app/agent');
    await expect(page.getByText('正在打开工作区', { exact: true })).toHaveCount(0);
    await seed(project);
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    stage = 'queue settings';
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    await modal.getByRole('tab', { name: '生成队列' }).click();
    await expect(modal.getByLabel('项目并发上限')).toHaveValue('2');
    await modal.getByLabel('待完成任务预算上限').check();
    await modal.getByLabel('金额', { exact: true }).fill('6');
    await modal.getByRole('button', { name: '保存队列设置' }).click();
    await expect.poll(async () => (await bridge('getQueueSettings', project.sessionId)).outstandingBudget).toBe(6);
    await snapshot('settings-desktop', 1440, 900);
    await snapshot('settings-desktop-narrow', 1024, 844);
    await snapshot('settings-compact', 980, 720);
    await modal.getByRole('button', { name: '关闭设置' }).click();
    await snapshot('canvas-before', 1440, 900);
    stage = 'batch submit';
    await submit();
    await expect.poll(async () => (await records()).length).toBe(2);
    let jobs = (await bridge('listJobs', project.sessionId)).jobs;
    assert.equal(jobs.length, 3);
    assert.equal(jobs.filter(job => job.status === 'running').length, 2);
    assert.equal(jobs.filter(job => job.status === 'queued').length, 1);
    assert.equal((await bridge('getQueueSettings', project.sessionId)).reserved.amounts[0].amount, 6);
    await expect(page.getByRole('status', { name: '正在生成图片', exact: true })).toHaveCount(2);
    await snapshot('two-running', 1440, 900);
    const first = jobs.find(job => job.nodeId === 'portrait-0'), second = jobs.find(job => job.nodeId === 'portrait-1');
    await release(first.id);
    await expect.poll(async () => (await records()).length).toBe(3);
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0].nodes.find(node => node.nodeId === 'portrait-0').status).toBe('waiting_review');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === second.id).status, 'running');
    stage = 'independent cancel and recovery';
    await bridge('cancelJob', project.sessionId, second.id);
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0].status).toBe('failed');
    const third = jobs.find(job => job.nodeId === 'portrait-2');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === third.id).status, 'running');
    await release(third.id);
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === third.id).status).toBe('succeeded');
    const runId = (await bridge('listWorkflowRuns', project.sessionId))[0].id;
    await bridge('retryWorkflowRun', project.sessionId, runId);
    await expect.poll(async () => (await records()).filter(record => record.jobId === second.id).length).toBe(2);
    await release(second.id);
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0].nodes.filter(node => node.status === 'waiting_review').length).toBe(3);
    await page.reload();
    await expect(page.locator('.canvas-candidates')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '有新版本 · 查看', exact: true })).toHaveCount(3);
    await page.locator('.agent-work-heading').getByRole('button', { name: '画布专注', exact: true }).click();
    await page.locator('.react-flow__controls-fitview').click();
    await snapshot('three-candidates', 1440, 900);
    for (let i = 0; i < 3; i++) {
      const node = page.locator(`.react-flow__node[data-id="portrait-${i}"]`);
      await openNodeVersions(node);
      await node.getByRole('button', { name: /^采用V\d+$/ }).click();
    }
    await expect.poll(async () => (await bridge('listWorkflowRuns', project.sessionId))[0].status).toBe('succeeded');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 3);

    stage = 'restart';
    const restartProject = await bridge('createProject');
    await expect(page).toHaveURL('donocraft://app/agent');
    await expect(page.getByText('正在打开工作区', { exact: true })).toHaveCount(0);
    await seed(restartProject);
    await bridge('saveQueueSettings', restartProject.sessionId, { concurrency: 2, outstandingBudget: 6, currency: 'CNY' });
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas'); await submit();
    await expect.poll(async () => (await records()).filter(record => record.projectId === restartProject.id).length).toBe(2);
    const before = (await bridge('listJobs', restartProject.sessionId)).jobs;
    const remoteIds = before.filter(job => job.providerJobId).map(job => job.providerJobId).sort();
    await app.close(); app = null;
    await launch();
    const reopened = await bridge('getActiveProject');
    assert.equal(reopened.id, restartProject.id);
    await expect.poll(async () => (await records()).filter(record => record.operation === 'reconcile').length).toBe(2);
    assert.equal((await records()).filter(record => record.operation === 'create').length, 0);
    const resumed = (await bridge('listJobs', reopened.sessionId)).jobs;
    assert.deepEqual(resumed.filter(job => job.providerJobId).map(job => job.providerJobId).sort(), remoteIds);
    assert.equal((await bridge('getQueueSettings', reopened.sessionId)).reserved.amounts[0].amount, 6);
    for (const job of resumed.filter(job => job.status === 'reconciling')) await release(job.id);
    await expect.poll(async () => (await records()).filter(record => record.operation === 'create').length).toBe(1);
    const last = (await records()).find(record => record.operation === 'create'); await release(last.jobId);
    await expect.poll(async () => (await bridge('listWorkflowRuns', reopened.sessionId))[0].nodes.filter(node => node.status === 'waiting_review').length).toBe(3);
    const allRecords = (await fs.readFile(path.join(root, 'requests.ndjson'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(allRecords.filter(record => record.projectId === reopened.id && record.operation === 'create').length, 3);
    assert.deepEqual((await bridge('listJobs', reopened.sessionId)).jobs.map(job => job.id).sort(), before.map(job => job.id).sort());
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, scenarios: ['parallel submit', 'project settings', 'budget reservations', 'independent cancel', 'recovery', 'adoption', 'restart without duplicate submissions'], screenshots }));
  } catch (error) {
    console.error(`Parallel generation smoke failed at ${stage}`);
    if (page && !page.isClosed()) console.error(page.url(), (await page.locator('body').innerText()).slice(0, 2000));
    if (page && !page.isClosed()) await page.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {});
    throw error;
  } finally {
    if (app) await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

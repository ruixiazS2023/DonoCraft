const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-agent-batch-'));
  const screenshots = path.resolve('test-results/agent-batch');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-batch-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const batch = page.getByRole('region', { name: '本轮批量确认', exact: true });
  const prepare = async () => {
    const project = await bridge('createProject');
    await app.evaluate((_electron, project) => globalThis.parallelSmoke.seed(project), project);
    await page.goto('donocraft://app/agent');
    await page.getByLabel('权限模式', { exact: true }).selectOption('auto');
    await page.getByLabel('消息', { exact: true }).fill('生成这三个角色的图片');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(batch).toContainText(/3 个图片任务\s*·\s*3 次生成/);
    await expect(batch.getByRole('button', { name: '确认全部', exact: true })).toBeEnabled();
    return project;
  };
  const snapshot = async (name, width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await batch.scrollIntoViewIfNeeded();
    assert.ok(await batch.evaluate(element => element.scrollWidth <= element.clientWidth), 'batch controls overflow');
    assert.ok(await batch.evaluate(element => [...element.querySelectorAll('button')].every(button => {
      const outer = element.getBoundingClientRect(), box = button.getBoundingClientRect();
      return box.left >= outer.left && box.right <= outer.right;
    })), 'buttons outside batch');
    await page.screenshot({ path: path.join(screenshots, `${name}.png`) });
  };
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'batch-fixture', apiKey: 'test-only' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    const project = await prepare();
    await expect(batch).toContainText('预计 ¥6');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await expect(page.locator('.agent-card .agent-confirm-buttons .primary')).toHaveCount(0);
    await expect(batch.locator('.primary')).toHaveCount(1);
    await snapshot('desktop-confirmation', 1440, 900);
    await snapshot('desktop-narrow-confirmation', 1024, 844);
    await snapshot('compact-confirmation', 980, 720);
    await batch.getByRole('button', { name: '确认全部', exact: true }).click();
    await expect(batch).toHaveCount(0);
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.length).toBe(3);
    await expect.poll(() => app.evaluate(() => globalThis.parallelSmoke.records.length)).toBe(2);
    const runs = await bridge('listWorkflowRuns', project.sessionId);
    assert.equal(runs.length, 1);
    const cards = (await bridge('listAgentRuns', project.sessionId)).filter(run => run.kind === 'workflow');
    assert.equal(cards.length, 3);
    assert.ok(cards.every(card => card.linkedJobId === runs[0].id));
    await expect(page.locator('.agent-card .agent-workflow-steps > li')).toHaveCount(3);
    await assert.rejects(bridge('processAgentBatch', project.sessionId, 'confirm', cards.map(card => ({ id: card.id }))), /尚未确认/);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 3);

    const discarded = await prepare();
    await page.locator('.agent-card').first().getByRole('button', { name: '作废', exact: true }).click();
    await expect(batch).toContainText(/2 个图片任务\s*·\s*2 次生成/);
    await batch.getByRole('button', { name: '全部作废', exact: true }).click();
    await expect(batch).toHaveCount(0);
    assert.ok((await bridge('listAgentRuns', discarded.sessionId)).filter(run => run.kind === 'workflow').every(card => card.status === 'cancelled'));
    assert.equal((await bridge('listJobs', discarded.sessionId)).jobs.length, 0);

    const stale = await prepare();
    const graph = await bridge('getWorkflow', stale.sessionId);
    graph.nodes[1].data.generationDraft.prompt += ' 修改了提示词';
    await bridge('writeWorkflow', stale.sessionId, graph);
    await batch.getByRole('button', { name: '确认全部', exact: true }).click();
    await expect(page.locator('.agent-composer-area [role="alert"]')).toContainText('已变化');
    assert.equal((await bridge('listJobs', stale.sessionId)).jobs.length, 0);
    assert.equal((await bridge('listWorkflowRuns', stale.sessionId)).length, 0);
    await expect(batch.getByRole('button', { name: '全部作废', exact: true })).toBeEnabled();
    await batch.getByRole('button', { name: '全部作废', exact: true }).click();
    assert.deepEqual(errors, []);
    console.log('Dono 批量确认桌面验收通过：三张单节点卡一次确认、单项/整批作废、过期整批拒绝、重复提交防护及桌面/窄屏布局。');
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

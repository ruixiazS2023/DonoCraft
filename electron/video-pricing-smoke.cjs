const { revealModelField } = require('./smoke-model-fields.cjs');
const { openProduction, workspaceCommand } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTool } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-pricing-ui-'));
  const screenshots = path.resolve('test-results/video-pricing');
  await fs.mkdir(screenshots, { recursive: true });
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24', '-t', '4', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, 'preview.mp4')]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_MEDIA_FIXTURE: '1' } });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const resize = async (width, height) => {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
      await page.setViewportSize({ width, height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    const model = 'doubao-seedance-2-0-260128';
    const settings = maxAmount => ({
      agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-agent-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model, apiKey: 'fixture-video-key', billing: { maxAmount } },
    });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await app.evaluate((_electron, project) => globalThis.agentSmokeSeedProduction(project), project);
    await bridge('saveProviderSettings', settings(1));
    await page.goto('donocraft://app/agent');
    await resize(1440, 900);
    const send = async text => {
      await page.getByLabel('消息', { exact: true }).fill(text);
      await page.getByRole('button', { name: '发送', exact: true }).click();
    };
    await send('直接生成第一镜视频，不走画布');
    const card = page.locator('.agent-card').last();
    await expect(card).toContainText('3.9744');
    await expect(card).toContainText(/单次预算\s*1 CNY · 已拦截/);
    await expect(card.getByRole('button', { name: '确认生成', exact: true })).toBeDisabled();
    await card.getByText('计价依据 · 720p', { exact: true }).click();
    await expect(card).toContainText('86400 Token');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal(await app.evaluate(() => globalThis.agentSmokeRequests?.length || 0), 0);
    await page.screenshot({ path: path.join(screenshots, 'budget-block-desktop.png') });
    await resize(980, 812);
    await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
    await expect(card).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, 'budget-block-compact-desktop.png') });
    await resize(1440, 900);
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '全局设置', exact: true });
    await dialog.getByRole('button', { name: '编辑火山方舟', exact: true }).click();
    await revealModelField(dialog, '#video-budget');
    await expect(dialog.getByLabel('单次预算（CNY）', { exact: true })).toHaveValue('1');
    await dialog.getByLabel('输出分辨率', { exact: true }).selectOption('1080p');
    await dialog.getByLabel('单次预算（CNY）', { exact: true }).fill('12');
    await page.screenshot({ path: path.join(screenshots, 'settings-desktop.png') });
    await resize(980, 812);
    await dialog.getByLabel('单次预算（CNY）', { exact: true }).scrollIntoViewIfNeeded();
    assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
    await page.screenshot({ path: path.join(screenshots, 'settings-compact-desktop.png') });
    await dialog.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect.poll(async () => (await bridge('getProviderSettings')).video.billing.resolution).toBe('1080p');
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await resize(1440, 900);
    await bridge('saveProviderSettings', settings(4));
    await page.reload();
    await send('直接生成第一镜视频，不走画布');
    const accepted = page.locator('.agent-card').last();
    await expect(accepted.getByRole('button', { name: '确认生成', exact: true })).toBeEnabled();
    await accepted.getByRole('button', { name: '确认生成', exact: true }).click();
    await expect(accepted).toContainText('用量核算 4.14 CNY', { timeout: 30000 });
    const jobs = (await bridge('listJobs', project.sessionId)).jobs;
    assert.equal(jobs.length, 1); assert.equal(jobs[0].costEstimate.amount, 3.9744);
    assert.equal(jobs[0].result.billing.amount, 4.14);
    assert.equal((await app.evaluate(() => globalThis.agentSmokeRequests)).filter(item => item.method === 'POST').length, 1);
    await page.screenshot({ path: path.join(screenshots, 'usage-receipt.png') });
    // Check standalone pricing before the workflow binds this config to upstream image validation.
    await workspaceCommand(page, '打开生成设置');
    const inspector = page.getByRole('tabpanel', { name: '生成设置', exact: true });
    await expect(inspector).toContainText('3.9744');
    await inspector.locator('.generation-parameter-summary > summary').click();
    await inspector.getByLabel('节点时长', { exact: true }).selectOption('8');
    await expect(inspector).toContainText('7.9488');
    await expect(inspector.getByRole('button', { name: '生成新版本', exact: true })).toBeDisabled();
    await page.screenshot({ path: path.join(screenshots, 'manual-budget-block.png') });
    await inspector.getByLabel('节点时长', { exact: true }).selectOption('4');
    await expect(inspector).toContainText('3.9744');
    await send('准备图片到视频');
    await expect(page.getByRole('article', { name: '画布流程' }).last()).toContainText('3.9744');
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    await page.getByRole('button', { name: '运行流程', exact: true }).click();
    await expect(page.locator('.workflow-cost-quotes')).toContainText('3.9744');
    await page.screenshot({ path: path.join(screenshots, 'workflow-quote.png') });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await app.evaluate(() => globalThis.agentSmokeRequests)).filter(item => item.method === 'POST').length, 1);
    assert.deepEqual(errors, []);
    console.log('视频计价 Electron 验收通过：预算、设置、用量核算、画布估价及桌面/窄屏布局；请求全部由本地夹具响应。');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

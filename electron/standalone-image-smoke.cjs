const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-standalone-image-'));
  const screenshots = path.resolve('test-results/standalone-image');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_MEDIA_FIXTURE: '1' } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-agent-key' },
      image: { providerId: 'aliyun-wan', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'wan2.7-image', apiKey: 'fixture-wan-key' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    await page.goto('donocraft://app/agent');
    await page.getByLabel('权限模式', { exact: true }).selectOption('auto');
    await page.getByLabel('消息', { exact: true }).fill('独立图片验收：准备费用确认卡，先不要提交生成');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    const card = page.getByRole('article', { name: '画布流程' }).last();
    await expect(card).toContainText('回声信号｜动画首帧');
    await expect(card).toContainText('0.2 CNY');
    await expect(card.getByRole('button', { name: /^确认运行1 次生成$/ })).toBeEnabled();
    assert.deepEqual(await app.evaluate(() => globalThis.agentSmokeImageRecovery), ['invalid_arguments', 'repeated_failure']);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal(await app.evaluate(() => globalThis.agentSmokeRequests?.length || 0), 0);
    await page.screenshot({ path: path.join(screenshots, 'confirmation.png') });
    await page.reload(); await expect(card).toContainText('0.2 CNY');
    // The same configured node is runnable through the manual editor too.
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    const node = page.getByRole('group', { name: '回声信号｜动画首帧节点', exact: true });
    await node.click();
    await expect(page.getByLabel('资产所属资料', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('节点提示词', { exact: true })).toContainText('国漫动画电影风格');
    await expect(page.getByRole('button', { name: '运行当前节点', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: '运行当前节点', exact: true }).click();
    const quote = page.locator('.workflow-cost-quotes');
    await expect(quote).toContainText('0.2');
    await page.screenshot({ path: path.join(screenshots, 'manual-confirmation.png') });
    await page.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal(await app.evaluate(() => globalThis.agentSmokeRequests?.length || 0), 0);
    assert.deepEqual(errors, []);
    console.log('Standalone image passed: recover from invalid entity without unchanged retry; save Wan draft; agent/manual priced confirmations persist; zero generation jobs and zero media requests.');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

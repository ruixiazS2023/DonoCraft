const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-continue-ui-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_MEDIA_FIXTURE: '1' } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'local-fixture', apiKey: 'smoke-agent-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-pro', apiKey: 'smoke-video-key' } });
    await page.reload();
    await page.getByRole('combobox', { name: '权限模式', exact: true }).selectOption('ask');
    const composer = page.getByRole('textbox', { name: '消息', exact: true });
    await composer.fill('拆好分镜后，直接生成第一段视频');
    await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByRole('button', { name: '应用并继续', exact: true })).toBeEnabled();
    assert.equal((await bridge('listShots', project.sessionId)).length, 0);
    await composer.fill('还没发送的想法');
    await page.getByRole('button', { name: '应用并继续', exact: true }).click();
    await expect(page.getByText('修改已应用，第一段生成确认卡已准备。没有提交生成。', { exact: true })).toBeVisible();
    assert.equal((await bridge('listShots', project.sessionId)).length, 3);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await expect(composer).toHaveValue('还没发送的想法');
    const runs = await bridge('listAgentRuns', project.sessionId);
    const child = runs.find(run => run.kind === 'turn' && run.input.appliedRunId);
    assert.ok(child);
    assert.equal(runs.filter(run => run.kind === 'generate' && run.status === 'awaiting_confirmation').length, 1);
    assert.equal((await bridge('continueAppliedAgentTurn', project.sessionId, child.input.appliedRunId)).run.id, child.id);
    await page.reload();
    await expect(composer).toHaveValue('还没发送的想法');
    await expect(page.getByRole('button', { name: '继续处理', exact: true })).toHaveCount(0);
    await fs.mkdir('test-results/agent-continue', { recursive: true });
    await page.screenshot({ path: 'test-results/agent-continue/ready.png' });
    assert.deepEqual(errors, []);
    console.log('应用并继续桌面验收通过：真实修改应用、下一步确认卡、保留草稿、重载与重复点击，无媒体提交或付费调用。');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

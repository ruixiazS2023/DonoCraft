const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-ark-rejection-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_MEDIA_FIXTURE: '1', DONOCRAFT_AGENT_REJECT_ARK_REFERENCE: '1' } });
  try {
    const page = await app.firstWindow();page.setDefaultTimeout(10000);const errors = [];page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));const project = await bridge('createProject');
    await app.evaluate((_electron, project) => globalThis.agentSmokeSeedProduction(project), project);
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-agent-key' },
      image: { providerId: 'local-demo' },
      video: { providerId: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', apiKey: 'fixture-video-key' },
    });
    await page.goto('donocraft://app/agent');
    await page.getByLabel('消息', { exact: true }).fill('直接生成第一镜视频，不走画布');await page.getByRole('button', { name: '发送', exact: true }).click();
    const card = page.locator('.agent-card').last();await card.getByRole('button', { name: '确认生成', exact: true }).click();
    await expect(card).toContainText('真人人脸');await expect(card).toContainText('InputImageSensitiveContentDetected.PrivacyInformation');await expect(card).toContainText('HTTP 400');await expect(card).toContainText('20261017013500123456789abcdef0123456789');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs[0].status, 'failed');
    await page.reload();await expect(page.locator('.agent-card').last()).toContainText('PrivacyInformation');
    assert.equal((await app.evaluate(() => globalThis.agentSmokeRequests || [])).filter(request => request.method === 'POST').length, 1);
    await expect(page.getByText('fixture-private-provider-error', { exact: false })).toHaveCount(0);assert.deepEqual(errors, []);
    console.log('Ark rejection UI passed: native error -> queue -> persisted card/reload, explicit face-content reason, code/HTTP/request ID, no raw provider prose and one fixture-only POST. No real generation.');
  } finally { await app.close();await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error);process.exitCode = 1; });

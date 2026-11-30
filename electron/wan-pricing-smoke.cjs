const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { revealModelField } = require('./smoke-model-fields.cjs');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-wan-pricing-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();page.setDefaultTimeout(10000);const errors = [];page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));const project = await bridge('createProject');
    await app.evaluate((_electron, project) => globalThis.agentSmokeSeedProduction(project), project);
    const settings = {
      agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-agent-key' },
      image: { providerId: 'aliyun-wan', baseUrl: 'https://fixture.cn-beijing.maas.aliyuncs.com/api/v1', model: 'wan2.7-image-pro', apiKey: 'fixture-image-key' },
      video: { providerId: 'aliyun-wan', baseUrl: 'https://fixture.cn-beijing.maas.aliyuncs.com/api/v1', model: 'wan2.6-t2v', apiKey: 'fixture-video-key', billing: { resolution: '720p', unit: 'second', maxAmount: 1 } },
    };
    await bridge('saveProviderSettings', settings);await page.goto('donocraft://app/agent');
    const imageQuote = await bridge('quoteGeneration', project.sessionId, { kind: 'image', shot: 'S01', script: '雨夜', prompt: '雨夜', aspectRatio: '16:9' });
    assert.equal(imageQuote.cost.amount, 0.5);assert.equal(imageQuote.cost.details.checkedAt, '2026-10-17');
    await page.getByLabel('消息', { exact: true }).fill('直接生成第一镜视频，不走画布');await page.getByRole('button', { name: '发送', exact: true }).click();
    const card = page.locator('.agent-card').last();await expect(card).toContainText('2.4');
    await expect(card).toContainText(/单次预算\s*1 CNY · 已拦截/);await expect(card.getByRole('button', { name: '确认生成', exact: true })).toBeDisabled();
    await card.getByText('计价依据 · 720p', { exact: true }).click();await expect(card).toContainText('0.6 CNY/秒');await expect(card).toContainText('阿里云万相北京官方按量刊例价');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });await modal.getByRole('tab', { name: '模型服务' }).click();
    const videoCard = modal.locator('.model-provider-card').filter({ hasText: 'wan2.6-t2v' });await videoCard.getByRole('button', { name: /^编辑/ }).click();
    await revealModelField(modal, '#video-pricing-mode');await expect(modal.locator('#video-pricing-mode option:checked')).toHaveText('官方刊例价');
    await expect(modal.locator('#video-budget')).toHaveValue('1');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);assert.deepEqual(errors, []);
    console.log('Wan price UI passed: image IPC quote 0.50 CNY, video 2.40 CNY with official source and formula, budget disables confirmation, official pricing setting retained. No paid submissions.');
  } finally { await app.close();await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error);process.exitCode = 1; });

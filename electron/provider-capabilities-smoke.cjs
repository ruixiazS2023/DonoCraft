const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { selectDefaultModel, revealModelField, selectModelCapabilities } = require('./smoke-model-fields.cjs');
const cases = [
  ['volcengine-ark', { agent: 'doubao-seed-2-1-pro-260628', image: 'doubao-seedream-5-0-pro-260628', video: 'doubao-seedance-2-0-260128' }],
  ['minimax', { agent: 'MiniMax-M3', image: 'image-01', video: 'MiniMax-H3', audio: 'speech-2.8-hd' }],
  ['aliyun-wan', { image: 'wan2.7-image-pro', video: 'wan2.6-t2v' }],
];
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-capabilities-'));
  const screenshots = path.resolve('test-results/provider-capabilities');await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_MODEL_LIST_FAIL: '1' } });
  try {
    const page = await app.firstWindow();page.setDefaultTimeout(10000);
    const errors = [];page.on('pageerror', e => errors.push(e.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));await bridge('createProject');await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });await modal.getByRole('tab', { name: '模型服务' }).click();
    const savedProfiles = [];
    for (const [providerId, models] of cases) {
      await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
      await modal.locator('#connection-provider').click();await modal.locator('#provider-option-' + providerId).click();
      await expect(modal.locator('.model-capability-scope input:enabled')).toHaveCount(Object.keys(models).length);
      await selectModelCapabilities(modal, Object.keys(models));
      if (providerId === 'minimax') await expect(modal.locator('.model-capability-scope')).toContainText('文生图与人物主体参考');
      await revealModelField(modal, '#provider-profile-name');await modal.locator('#provider-profile-name').fill(`接入核查 ${providerId}`);
      if (providerId === 'aliyun-wan') { await revealModelField(modal, '#connection-base-url');await modal.locator('#connection-base-url').fill('https://fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');await modal.locator('#connection-base-url').blur(); }
      await modal.locator('#connection-api-key').fill(`fixture-${providerId}-shared-secret`);
      for (const [kind, model] of Object.entries(models)) await selectDefaultModel(modal, kind, model);
      await modal.locator('.model-capability-scope').screenshot({ path: path.join(screenshots, `${providerId}-capabilities.png`) });
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
      const card = modal.locator('.model-provider-card').filter({ hasText: `接入核查 ${providerId}` });await expect(card).toBeVisible();
      const settings = await bridge('getProviderSettings');const profile = settings.profiles.find(p => p.name === `接入核查 ${providerId}`);assert.ok(profile);
      const hints = new Set();
      for (const [kind, model] of Object.entries(models)) {
        const channel = settings.connections[kind][profile.id];assert.equal(channel.providerId, providerId);assert.equal(channel.model, model);assert.deepEqual(channel.models, [model]);assert.equal(channel.configured, true);hints.add(channel.apiKeyHint);
        if (providerId === 'aliyun-wan') assert.equal(channel.baseUrl, 'https://fixture.cn-beijing.maas.aliyuncs.com/api/v1');
      }
      assert.equal(hints.size, 1);savedProfiles.push({ profileId: profile.id, providerId, models });
      await card.getByRole('button', { name: /^编辑/ }).click();await expect(modal.locator('#connection-api-key')).toHaveValue('');
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();await expect(card).toBeVisible();
    }
    await page.reload();await page.getByRole('button', { name: '全局设置', exact: true }).click();await modal.getByRole('tab', { name: '模型服务' }).click();
    const settings = await bridge('getProviderSettings');
    for (const { profileId, providerId, models } of savedProfiles) for (const [kind, model] of Object.entries(models)) { assert.equal(settings.connections[kind][profileId].providerId, providerId);assert.equal(settings.connections[kind][profileId].model, model); }
    await modal.getByRole('tab', { name: '外观', exact: true }).click();await modal.getByRole('radio', { name: /明亮/ }).check();await modal.getByRole('tab', { name: '模型服务' }).click();
    await modal.screenshot({ path: path.join(screenshots, 'saved-profiles-light.png') });
    assert.deepEqual(errors, []);console.log('Provider capability UI passed: Ark chat/image/video, MiniMax chat/image/video/speech, Wan image/video, shared keys, independent curated defaults, blank-key retention and reload. No paid requests.');
  } finally { await app.close();await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e);process.exitCode = 1; });

const { revealModelField } = require('./smoke-model-fields.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { AGENT_PROVIDERS } = require('../shared/agent-providers.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-agent-providers-'));
  const screenshots = path.resolve('test-results/agent-providers');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: AGENT_PROVIDERS.openai.baseUrl, model: 'gpt-5.2', apiKey: 'fixture-openai-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    const before = await bridge('getProviderSettings');
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    let previous = AGENT_PROVIDERS.openai.name;
    const editCurrent = () => modal.locator('.model-provider-card').filter({ hasText: previous }).getByRole('button', { name: /^编辑/ }).click();
    for (const id of ['deepseek', 'aliyun', 'zhipu', 'kimi', 'volcengine-ark', 'minimax', 'anthropic']) {
      const provider = AGENT_PROVIDERS[id];
      await editCurrent();
      await modal.locator('#connection-api-key').fill('unsaved-previous-key');
      await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + id).click();
      await expect(modal.locator('#connection-base-url')).toHaveValue(provider.baseUrl);
      await expect(modal.locator('#agent-model')).toHaveValue('');
      await revealModelField(modal, '#agent-model'); await modal.locator('#agent-model').fill(provider.models[0]);
      await modal.getByRole('button', { name: '添加', exact: true }).click();
      await expect(modal.locator('#connection-api-key')).toHaveValue('');
      await expect(modal.locator('.model-key-field')).toContainText('未保存');
      await modal.locator('#connection-api-key').fill(`fixture-${id}-key`);
      await page.screenshot({ path: path.join(screenshots, `${id}-settings.png`) });
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
      await expect.poll(async () => (await bridge('getProviderSettings')).agent.providerId).toBe(id);
      const saved = await bridge('getProviderSettings');
      assert.equal(saved.agent.model, provider.models[0]);
      assert.equal(saved.agent.configured, true);
      assert.deepEqual(saved.image, before.image);
      assert.deepEqual(saved.video, before.video);
      previous = provider.name;
    }
    await editCurrent();
    await revealModelField(modal, '#agent-model'); await modal.locator('#agent-model').fill('claude-custom-model');
    await modal.getByRole('button', { name: '添加', exact: true }).click();
    await modal.locator('.model-selected-list > div').filter({ hasText: 'claude-custom-model' }).getByRole('button', { name: '设为默认', exact: true }).click();
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect.poll(async () => Object.values((await bridge('getProviderSettings')).agentConnections)[0].model).toBe('claude-custom-model');
    await editCurrent();
    for (const [width, height] of [[1440, 900], [980, 720], [1024, 844]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
      await page.setViewportSize({ width, height });
      await expect(modal.locator('#connection-provider')).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: path.join(screenshots, `claude-${width}.png`) });
    }
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    const picker = page.getByRole('region', { name: 'Dono 模型选择', exact: true });
    await expect(picker.getByRole('button', { name: 'claude-custom-model', exact: true })).toBeVisible();
    await expect(picker.getByRole('button', { name: AGENT_PROVIDERS.anthropic.models[0], exact: true })).toBeVisible();
    assert.deepEqual(errors, []);
    console.log('Agent provider UI passed: defaults, key isolation, persistence, custom models and 1440/980/1024px layouts. No paid calls.');
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { revealModelField, selectModelCapabilities } = require('./smoke-model-fields.cjs');
const expected = { image: ['image-01', 'image-01-live'], video: require('../shared/minimax-options.cjs').videoModels, audio: require('../shared/minimax-options.cjs').audioModels };
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-minimax-catalog-'));
  const requests = [];
  const server = http.createServer((request, response) => { requests.push(request.url);response.setHeader('Content-Type', 'application/json');response.end(JSON.stringify({ data: [{ id: 'MiniMax-M3' }] })); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let app;
  try {
    app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_REAL_MODEL_LIST: '1' } });
    const page = await app.firstWindow();page.setDefaultTimeout(10000);
    const errors = [];page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));await page.evaluate(() => window.donocraftDesktop.createProject());await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });await modal.getByRole('tab', { name: '模型服务' }).click();
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click();await modal.locator('#provider-option-minimax').click();
    await selectModelCapabilities(modal, Object.keys(expected));
    await revealModelField(modal, '#connection-base-url');await modal.locator('#connection-base-url').fill(`http://127.0.0.1:${server.address().port}/v1`);await modal.locator('#connection-base-url').blur();
    for (const [kind, models] of Object.entries(expected)) {
      await revealModelField(modal, `#${kind}-model`);
      const field = modal.locator('.model-curated-fields').filter({ has: page.locator(`#${kind}-model`) });
      // Local suggestions are usable before a key exists, and cannot imply account authorization.
      await expect(field.getByRole('button', { name: '获取模型列表', exact: true })).toHaveCount(0);
      await field.getByRole('button', { name: '查看官方模型', exact: true }).click();
      await expect(field.getByRole('status')).toHaveText('官方模型建议已更新，请选择要添加的模型。');
      await expect(field).toContainText('不是账户授权列表');
      await expect(modal.locator(`#${kind}-model`)).toBeFocused();
      await expect(modal.locator(`#${kind}-model`)).toHaveAttribute('aria-expanded', 'true');
      await expect(field.getByRole('listbox')).toBeVisible();
      // Closing and reopening through the same button must work, without the separate arrow.
      await modal.locator(`#${kind}-model`).press('Escape');
      await expect(field.getByRole('listbox')).not.toBeVisible();
      await field.getByRole('button', { name: '查看官方模型', exact: true }).click();
      await expect(field.getByRole('listbox')).toBeVisible();
      await expect(field.getByRole('status')).toHaveText('官方模型建议已更新，请选择要添加的模型。');
      await expect(field.getByRole('option')).toHaveText(models);
      await page.getByRole('option', { name: models[0], exact: true }).click();
      await field.getByRole('button', { name: '添加', exact: true }).click();
    }
    await modal.locator('#connection-api-key').fill('fixture-minimax-key');
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: 'MiniMax' })).toBeVisible();
    const settings = await page.evaluate(() => window.donocraftDesktop.getProviderSettings());
    for (const [kind, models] of Object.entries(expected)) assert.equal(settings[kind].model, models[0]);
    assert.deepEqual(requests, [], 'Media suggestions must never query the language catalogue');
    // The language model path still uses the real IPC/store/HTTP query.
    const models = await page.evaluate(baseUrl => window.donocraftDesktop.listAgentModels({ kind: 'agent', providerId: 'minimax', baseUrl, apiKey: 'fixture-minimax-key' }), `http://127.0.0.1:${server.address().port}/v1`);
    assert.deepEqual(models, ['MiniMax-M3']);assert.deepEqual(requests, ['/v1/models']);
    assert.deepEqual(errors, []);
    console.log('MiniMax media catalogue passed: official image/video/speech suggestions without key or requests, honest source label, selecting/saving all three capabilities, and live language catalogue IPC/HTTP retained. No paid calls.');
  } finally { await app?.close();await new Promise(resolve => server.close(resolve));await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error);process.exitCode = 1; });

const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { selectModelCapabilities, revealModelField } = require('./smoke-model-fields.cjs');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-wan-list-'));
  let forbidden = false;
  const requests = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');requests.push(url);
    assert.equal(url.pathname, '/api/v1/models');assert.equal(url.searchParams.get('providers'), 'wan');
    assert.equal(request.headers.authorization, 'Bearer fixture-wan-key');
    response.setHeader('Content-Type', 'application/json');
    if (forbidden) { response.writeHead(403);response.end(JSON.stringify({ message: 'fixture-wan-key' }));return; }
    const page = Number(url.searchParams.get('page_no'));
    const ids = url.searchParams.get('capabilities') === 'IG' ? ['wan2.7-image-pro', 'wan2.7-image'] : ['wan2.6-t2v', 'wan2.6-i2v'];
    response.end(JSON.stringify({ success: true, output: { total: 2, page_no: page, models: [{ model: ids[page - 1] }] } }));
  });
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
    await modal.locator('#connection-provider').click();await modal.locator('#provider-option-aliyun-wan').click();
    await selectModelCapabilities(modal, ['image', 'video']);
    await revealModelField(modal, '#connection-base-url');await modal.locator('#connection-base-url').fill(`http://127.0.0.1:${server.address().port}/api/v1`);await modal.locator('#connection-base-url').blur();
    await modal.locator('#connection-api-key').fill('fixture-wan-key');
    for (const [kind, model] of [['image', 'wan2.7-image'], ['video', 'wan2.6-i2v']]) {
      await revealModelField(modal, `#${kind}-model`);
      const field = modal.locator('.model-curated-fields').filter({ has: page.locator(`#${kind}-model`) });
      await field.getByRole('button', { name: '获取模型列表', exact: true }).click();
      await expect(field.getByRole('status')).toContainText('列表已更新');
      await field.getByRole('button', { name: '展开模型建议', exact: true }).click();await page.getByRole('option', { name: model, exact: true }).click();
      await field.getByRole('button', { name: '添加', exact: true }).click();
      await expect(field.locator('.model-selected-list')).toContainText(model);
    }
    forbidden = true;
    const imageField = modal.locator('.model-curated-fields').filter({ has: page.locator('#image-model') });
    await imageField.getByRole('button', { name: '获取模型列表', exact: true }).click();
    await expect(imageField.getByRole('status')).toContainText('无法获取模型列表');
    await expect(modal.getByText('fixture-wan-key', { exact: true })).toHaveCount(0);
    assert.ok(requests.some(url => url.searchParams.get('page_no') === '2'));assert.deepEqual(errors, []);
    console.log('Wan model catalogue UI passed through real IPC/store/HTTP: native response, image/video filtering, pagination, selecting models and denied-key handling. No paid calls.');
  } finally { await app?.close();await new Promise(resolve => server.close(resolve));await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error);process.exitCode = 1; });

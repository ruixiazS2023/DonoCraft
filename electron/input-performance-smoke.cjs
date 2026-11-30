const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-input-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await call('createProject'), key = `donocraft:agent-workspace:${project.id}`;
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', models: ['fixture'], apiKey: 'fixture-key' }, image: { providerId: 'local-demo' }, video: { providerId: 'local-demo' } });
    await page.reload();
    const input = page.getByRole('textbox', { name: '消息', exact: true }); await expect(input).toBeEnabled();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      window.draftWrites = 0; window.failDraftWrites = false;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('donocraft:agent-workspace:')) {
          window.draftWrites++;
          if (window.failDraftWrites) throw new DOMException('fixture', 'QuotaExceededError');
        }
        return original.call(this, key, value);
      };
    });
    await input.pressSequentially('x'.repeat(100), { delay: 1 });
    await expect(input).toHaveValue('x'.repeat(100));
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}').drafts?.new, key)).toBe('x'.repeat(100));
    const writes = await page.evaluate(() => window.draftWrites);
    assert.ok(writes < 15, `${writes} writes for 100 key events`);
    await input.fill('关闭前最后一段');
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true }))), true);
    assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).drafts.new, key), '关闭前最后一段');
    await page.evaluate(() => { window.failDraftWrites = true; });
    await input.fill('磁盘失败后仍保留');
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true }))), false);
    await expect(page.getByText('本机草稿保存失败，关闭窗口后可能丢失输入。', { exact: true })).toBeVisible();
    await assert.rejects(call('createProject'), /当前草稿保存失败/);
    await expect(input).toHaveValue('磁盘失败后仍保留');
    await page.evaluate(() => { window.failDraftWrites = false; });
    await input.fill('项目切换立即保存');
    await call('createProject');
    assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).drafts.new, key), '项目切换立即保存');
    await expect(input).toHaveValue('');
    console.log(JSON.stringify({ ok: true, keyEvents: 100, writes, cases: ['flush boundary', 'storage failure blocks switch', 'retry', 'project isolation'] }));
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

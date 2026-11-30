const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-stop-image-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'stop-reconciliation-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_STOP_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await bridge('createProject');
    const shot = await bridge('createShot', project.sessionId, { title: '停止核对测试' });
    const id = await bridge('enqueueJob', project.sessionId, { kind: 'image', shot: shot.shotNumber, script: '测试剧本', prompt: '测试图片' });
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === id)?.provider, 'stop-image-test');
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === id)?.status).toBe('reconciling');
    await page.locator('button[title="任务中心"]').click();
    await expect(page.getByRole('dialog', { name: '任务中心' })).toContainText('远端状态待核对');
    await page.getByRole('button', { name: '取消任务', exact: true }).click();
    await expect(page.getByRole('dialog', { name: '任务中心' })).toContainText('本地已停止 · 远端待核对');
    await expect(page.getByRole('button', { name: '取消任务', exact: true })).toHaveCount(0);
    const job = (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === id);
    assert.equal(job.providerStatus, 'stopped_unknown'); assert.equal(job.retryable, false);
    for (const width of [1440, 980]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 900), width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    await page.reload();
    await page.locator('button[title="任务中心"]').click();
    await expect(page.getByRole('dialog', { name: '任务中心' })).toContainText('本地已停止 · 远端待核对');
    console.log('Image reconciliation stop smoke passed: UI cancel, stopped label, no repeated cancel, preserved unknown/retry protection, reload, desktop widths');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// Real IPC and project state, isolated profile, no generation requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-refresh-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await call('createProject');
    await app.evaluate(({ ipcMain }) => {
      globalThis.refreshCounts = { jobs: 0, settings: 0, active: 0, max: 0 };
      for (const [channel, key] of [['jobs:list', 'jobs'], ['user-memory:list', 'settings']]) {
        const original = ipcMain._invokeHandlers.get(channel); ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (...args) => {
          const c = globalThis.refreshCounts; c[key]++;
          if (key === 'jobs') { c.max = Math.max(c.max, ++c.active); await new Promise(r => setTimeout(r, 100)); }
          try { return await original(...args); } finally { if (key === 'jobs') c.active--; }
        });
      }
    });
    await page.addInitScript(() => {
      window.hiddenPollTicks = 0;
      const schedule = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => schedule(typeof callback === 'function' && [1800, 6000, 15000].includes(delay)
        ? (...values) => { if (document.hidden) window.hiddenPollTicks++; return callback(...values); }
        : callback, delay, ...args);
    });
    await page.reload(); await page.waitForTimeout(2300);
    await app.evaluate(() => { globalThis.refreshCounts.jobs = 0; globalThis.refreshCounts.settings = 0; });
    await page.waitForTimeout(2500);
    assert.equal((await app.evaluate(() => globalThis.refreshCounts)).jobs, 0, 'idle interval exceeds legacy 1.8s');
    assert.equal((await app.evaluate(() => globalThis.refreshCounts)).settings, 0, 'settings are not read with every project refresh');
    await app.evaluate(({ BrowserWindow }, projectId) => {
      for (let i = 0; i < 20; i++) BrowserWindow.getAllWindows()[0].webContents.send('workspace:changed', { projectId });
    }, project.id);
    await expect.poll(() => app.evaluate(() => globalThis.refreshCounts.jobs)).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    assert.ok((await app.evaluate(() => globalThis.refreshCounts)).jobs <= 2, 'burst is coalesced');
    assert.equal((await app.evaluate(() => globalThis.refreshCounts)).max, 1, 'no concurrent job reads');
    const shot = await call('createShot', project.sessionId, { title: '变更即时刷新' });
    await page.getByRole('button', { name: '项目内查找', exact: true }).click();
    const search = page.getByRole('dialog', { name: '项目内查找', exact: true });
    await search.getByRole('textbox').fill('刷新');
    await expect(search).toContainText('变更即时刷新', { timeout: 2000 });
    await call('renameShot', project.sessionId, shot.id, '事件更新后的名称');
    await search.getByRole('textbox').fill('事件');
    await expect(search).toContainText('事件更新后的名称', { timeout: 2000 });
    await page.keyboard.press('Escape');
    // Simulate an OS return-to-window event, including a global settings catch-up.
    const before = await app.evaluate(() => globalThis.refreshCounts.settings);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => app.evaluate(() => globalThis.refreshCounts.settings)).toBeGreaterThan(before);
    // Exercise real OS visibility as well as the synthetic focus event above.
    // Disable the override on Playwright's own session: a second CDP session
    // cannot clear the original session's visibility override (Playwright 1.63).
    const cdp = page._connection.toImpl(page).delegate._mainFrameSession._client;
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const hiddenBefore = await page.evaluate(() => window.hiddenPollTicks);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(true);
    // Let the already scheduled foreground timer fire and adopt the hidden cadence.
    // Count the periodic timer, not a pending event refresh from the focus test.
    await expect.poll(() => page.evaluate(() => window.hiddenPollTicks), { timeout: 8000 }).toBeGreaterThan(hiddenBefore);
    await page.waitForTimeout(300);
    const hiddenJobs = await app.evaluate(() => globalThis.refreshCounts.jobs);
    await page.waitForTimeout(7000);
    assert.equal(await app.evaluate(() => globalThis.refreshCounts.jobs), hiddenJobs, 'hidden interval exceeds the 6s idle cadence');
    const hiddenSettings = await app.evaluate(() => globalThis.refreshCounts.settings);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false);
    await expect.poll(() => app.evaluate(() => globalThis.refreshCounts.jobs), { timeout: 2000 }).toBeGreaterThan(hiddenJobs);
    await expect.poll(() => app.evaluate(() => globalThis.refreshCounts.settings), { timeout: 2000 }).toBeGreaterThan(hiddenSettings);
    await call('createProject');
    await page.getByRole('button', { name: '项目内查找', exact: true }).click();
    await expect(search).not.toContainText('事件更新后的名称');
    assert.deepEqual(errors, []);
    console.log('Refresh passed: idle/settings IPC reduction, coalesced events, serial reads, mutation visibility, real hidden-window cadence and show catch-up, focus catch-up, project isolation.');
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

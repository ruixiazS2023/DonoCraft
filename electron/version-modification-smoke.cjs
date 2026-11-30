// Preview-to-revision navigation against the current tabbed workspace. Local fixtures only.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-version-modification-'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'shot-versions-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_ASSET_SMOKE: '1' } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const preview = page.getByRole('region', { name: '镜头版本预览', exact: true });
  const tabs = page.getByRole('tablist', { name: '镜头制作内容', exact: true });
  const select = async id => { const button = preview.locator(`.version-items article[data-take-id="${id}"] .version-thumb`); await button.click(); await expect(button).toHaveAttribute('aria-pressed', 'true'); };
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 900); w.webContents.setBackgroundThrottling(false); w.hide(); });
    await page.setViewportSize({ width: 1440, height: 900 });
    const project = await call('createProject'), shot = await call('createShot', project.sessionId, { title: '版本修改入口验收' });
    const ids = await app.evaluate((_electron, value) => globalThis.shotVersionsSmoke.seed(value.project, value.shot), { project, shot });
    const original = await call('readWorkspace', project.sessionId);
    const configs = Object.fromEntries(['image', 'video'].map(kind => {
      const id = `${shot.id}:${kind}`;
      return [id, { id, shotId: shot.id, kind, name: kind === 'image' ? '首帧配置' : '视频配置', prompt: '原配置草稿', model: '', aspectRatio: '16:9', durationSeconds: 6, seed: '', parentJobId: null, changeNote: '', revision: 1 }];
    }));
    await call('writeWorkspace', project.sessionId, { ...original, activeShotId: shot.id, activeConfigId: `${shot.id}:image`, configs, configSelections: { [shot.id]: `${shot.id}:image` }, previews: { [shot.id]: ids.revision } });
    await page.goto('donocraft://app/agent');
    await require('./unified-smoke-navigation.cjs').workspaceCommand(page, '打开生成设置'); await tabs.getByRole('tab', { name: '预览', exact: true }).click();
    const jobsBefore = (await call('listJobs', project.sessionId)).jobs.map(job => [job.id, job.selected]);
    for (const [id, kind] of [[ids.revision, 'image'], [ids.demo, 'video']]) {
      stage = `${kind}: clicked version opens the visible generation tab`;
      await select(id);
      const label = (await preview.locator('.viewer-current strong').innerText()).match(/V\d+/)[0];
      await preview.getByRole('button', { name: '基于此版本修改', exact: true }).click();
      await expect.poll(async () => (await call('readWorkspace', project.sessionId)).configs[`${shot.id}:${kind}`].parentJobId).toEqual(id);
      await expect(tabs.getByRole('tab', { name: '生成', exact: true })).toHaveAttribute('aria-selected', 'true');
      await expect(page.locator('.modification-fields strong')).toHaveText(`基于${label} 修改`);
      await expect(page.getByLabel('修改意见', { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: '生成新版本', exact: true })).toBeDisabled();
      const state = await call('readWorkspace', project.sessionId);
      assert.equal(state.activeConfigId, `${shot.id}:${kind}`); assert.equal(state.configs[state.activeConfigId].parentJobId, id);
      assert.equal(state.configs[state.activeConfigId].changeNote, ''); assert.equal(state.configs[state.activeConfigId].prompt, (await call('listJobs', project.sessionId)).jobs.find(job => job.id === id).prompt);
      await page.getByLabel('修改意见', { exact: true }).fill('保留构图，光线更柔和');
      await expect.poll(async () => (await call('readWorkspace', project.sessionId)).configs[`${shot.id}:${kind}`].changeNote).toEqual('保留构图，光线更柔和');
      await page.getByRole('button', { name: '取消版本修改', exact: true }).click(); await expect(page.locator('.modification-fields')).toHaveCount(0);
      await tabs.getByRole('tab', { name: '预览', exact: true }).click();
    }
    stage = 'failed versions and generation/adoption unchanged';
    await select(ids.failed); await expect(preview.getByRole('button', { name: '基于此版本修改', exact: true })).toHaveCount(0);
    assert.deepEqual((await call('listJobs', project.sessionId)).jobs.map(job => [job.id, job.selected]), jobsBefore);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, checks: ['image/video preview switches to generation tab', 'exact viewed version and matching kind selected', 'modification field visible and edits persist', 'no implicit submit or adoption', 'cancel and failed version guards'], paidRequests: 0 }));
  } catch (error) { console.error('Version modification stage:', stage); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });

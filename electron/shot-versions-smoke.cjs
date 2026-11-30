const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { runTool } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-shot-versions-'));
  const screenshots = path.resolve('test-results/shot-versions'); await fs.mkdir(screenshots, { recursive: true });
  for (const [index, duration] of [[1, 2], [2, 3]]) await runTool('ffmpeg', ['-v', 'error', '-loop', '1', '-i', path.join(__dirname, 'fixtures/reference.png'), '-t', String(duration), '-vf', 'scale=640:360', '-r', '24', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, `take-${index}.mp4`)]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'shot-versions-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_ASSET_SMOKE: '1' } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const viewer = page.getByRole('region', { name: '镜头版本预览', exact: true });
  const inspector = page.getByRole('region', { name: '生成设置', exact: true });
  const card = id => viewer.locator(`.version-items article[data-take-id="${id}"]`);
  const current = viewer.locator('.viewer-previews .take-preview').first();
  const open = (name = '打开生成设置') => require('./unified-smoke-navigation.cjs').workspaceCommand(page, name);
  const tabs = page.getByRole('tablist', { name: '镜头制作内容', exact: true });
  const previewTab = () => tabs.getByRole('tab', { name: '预览', exact: true }).click();
  const generationTab = () => tabs.getByRole('tab', { name: '生成', exact: true }).click();
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
  };
  const screenshot = name => page.screenshot({ animations: 'disabled', path: path.join(screenshots, `${name}.png`) });
  const select = async id => { await card(id).locator('.version-thumb').click(); await expect(card(id).locator('.version-thumb')).toHaveAttribute('aria-pressed', 'true'); };
  const geometry = async () => expect.poll(() => viewer.evaluate(el => {
    const bounds = el.getBoundingClientRect();
    return el.scrollWidth <= el.clientWidth + 1 && [...el.querySelectorAll('.viewer-overview,.viewer-previews,.viewer-actions,.version-strip')].every(child => {
      const box = child.getBoundingClientRect(); return box.x >= bounds.x - 1 && box.right <= bounds.right + 1;
    });
  })).toEqual(true);
  let stage = 'setup';
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true)); await resize(1800, 1100);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const permissions = await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const cases = [
        ['fullscreen', { isMainFrame: true, requestingUrl: 'donocraft://app/agent' }, contents],
        ['fullscreen', { isMainFrame: false, requestingUrl: 'donocraft://app/agent' }, contents],
        ['fullscreen', { isMainFrame: true, requestingUrl: 'https://example.com/' }, contents],
        ['fullscreen', { isMainFrame: true }, contents],
        ['fullscreen', { isMainFrame: true, requestingUrl: 'donocraft://app/agent' }, null],
        ...['automatic-fullscreen', 'media', 'clipboard-read', 'openExternal', 'notifications', 'display-capture'].map(permission => [permission, { isMainFrame: true, requestingUrl: 'donocraft://app/agent' }, contents]),
      ];
      return cases.map(([permission, details, contents]) => {
        let requested; globalThis.setPermissionRequestHandler(contents, permission, value => { requested = value; }, details);
        return [globalThis.setPermissionCheckHandler(contents, permission, '', details), requested];
      });
    });
    assert.deepEqual(permissions, [[true, true], ...Array.from({ length: 10 }, () => [false, false])]);
    const project = await bridge('createProject'); const shot = await bridge('createShot', project.sessionId, { title: '雨夜站台的重逢' });
    const first = await bridge('registerVideoArtifact', project.sessionId, shot.id), second = await bridge('registerVideoArtifact', project.sessionId, shot.id);
    await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.filter(item => item.status === 'ready').length).toEqual(2);
    await bridge('selectArtifact', project.sessionId, first.id); await bridge('listJobs', project.sessionId);
    const ids = await app.evaluate((_electron, { project, shot }) => globalThis.shotVersionsSmoke.seed(project, shot), { project, shot });
    const original = await bridge('readWorkspace', project.sessionId);
    const config = { id: `${shot.id}:image`, shotId: shot.id, kind: 'image', name: '站台首帧', prompt: '雨夜站台，人物回望', model: '', aspectRatio: '16:9', durationSeconds: 6, seed: '', parentJobId: null, changeNote: '', revision: 1 };
    await bridge('writeWorkspace', project.sessionId, { ...original, activeShotId: shot.id, activeConfigId: config.id, configs: { ...original.configs, [config.id]: config }, configSelections: { [shot.id]: config.id }, previews: { [shot.id]: first.id }, versionsOpen: true, panelSizes: { ...original.panelSizes, versions: 170 } });
    await bridge('writeWorkflow', project.sessionId, { nodes: [{ id: 'shot-image', type: 'media', shotId: shot.id, position: { x: 60, y: 60 }, data: { kind: 'image', kindLabel: '首帧', label: '站台首帧', configId: config.id, tone: 'cyan' } }], edges: [] });
    await page.goto('donocraft://app/agent'); await open(); await previewTab();
    await expect(card(ids.first)).toHaveAttribute('data-adopted', 'true');
    for (const theme of ['dark', 'light']) {
      stage = `${theme} preview, adoption and comparison`;
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click(); await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      await expect(viewer.getByRole('group', { name: '已采用版本', exact: true })).toContainText('V1 · 首帧');
      await expect(viewer.getByRole('group', { name: '已采用版本', exact: true })).toContainText('take-1.mp4');
      await select(ids.revision); await expect(current.locator('img')).toBeVisible();
      await expect.poll(() => current.locator('img').evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
      await expect(viewer.locator('.take-preview header')).toContainText('候选 · 未采用');
      await expect(viewer.locator('.viewer-lineage')).toContainText('修改自V1 · 首帧');
      const before = (await bridge('listJobs', project.sessionId)).jobs.map(job => [job.id, job.selected]);
      await select(first.id); await select(ids.revision);
      assert.deepEqual((await bridge('listJobs', project.sessionId)).jobs.map(job => [job.id, job.selected]), before);
      await generationTab(); await expect(inspector.locator('.generation-quote')).toContainText('本次估算');
      await expect(inspector.locator('.generation-quote strong')).not.toHaveText(/正在估算/); await previewTab();
      await screenshot(`versions-${theme}`);
      await viewer.getByRole('button', { name: '与父版本对比', exact: true }).click();
      await expect(viewer.locator('.viewer-previews .take-preview')).toHaveCount(2);
      await viewer.getByText('参数差异', { exact: true }).click(); await expect(viewer.locator('.comparison-differences')).toContainText('雨势减弱');
      await screenshot(`compare-${theme}`);
      await viewer.getByRole('button', { name: '退出对比', exact: true }).click();
      await select(first.id); await card(second.id).getByRole('button', { name: '对比 take-2.mp4', exact: true }).click();
      await expect(viewer.getByRole('button', { name: '播放对比', exact: true })).toBeEnabled();
      await viewer.getByRole('button', { name: '播放对比', exact: true }).click();
      await expect.poll(() => current.locator('video').evaluate(el => el.currentTime)).toBeGreaterThan(0);
      await viewer.getByRole('button', { name: '暂停对比', exact: true }).click();
      await viewer.getByLabel('对比音轨', { exact: true }).selectOption('B'); await viewer.getByLabel('对比音量', { exact: true }).fill('0.4');
      await viewer.getByRole('button', { name: '对比回到起点', exact: true }).click();
      await viewer.getByRole('button', { name: '退出对比', exact: true }).click();
      await select(ids.audio); await expect.poll(() => current.locator('audio').evaluate(el => el.duration)).toBeGreaterThan(0);
      await select(ids.failed); await expect(current).toContainText('服务暂不可用'); await expect(viewer.getByRole('button', { name: '采用', exact: true })).toBeDisabled();
      await select(ids.revision);
      for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) { await resize(width, height); await geometry(); }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25)); await geometry(); await screenshot(`versions-${theme}-scale-125`);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1)); await resize(1800, 1100);
    }
    stage = 'adoption persistence and independent media kinds';
    await viewer.getByRole('button', { name: '采用', exact: true }).click();
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === ids.revision).selected).toEqual(true);
    await expect(card(ids.revision)).toHaveAttribute('data-adopted', 'true'); await expect(card(ids.first)).toHaveAttribute('data-adopted', 'false');
    assert.ok((await bridge('listMedia', project.sessionId)).items.find(item => item.artifact_id === first.id).artifact_selected_at);
    await select(ids.audio); await viewer.getByRole('button', { name: '采用', exact: true }).click();
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.id === ids.audio).selected).toEqual(true);
    stage = 'parent revision and generation confirmation';
    await select(ids.revision); await viewer.getByRole('button', { name: '基于此版本修改', exact: true }).click();
    await expect(inspector.locator('.modification-fields')).toContainText('基于V2 修改');
    await expect(inspector.getByRole('button', { name: '生成新版本', exact: true })).toBeDisabled();
    await inspector.getByLabel('修改意见', { exact: true }).fill('灯光更柔和，保持画面构图。');
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).configs[config.id].changeNote).toEqual('灯光更柔和，保持画面构图。');
    await previewTab(); await generationTab();
    await inspector.getByRole('button', { name: '生成新版本', exact: true }).click();
    const confirm = inspector.getByRole('button', { name: /^确认提交\s*1\s*个任务$/ });
    await expect(confirm).toBeVisible(); await expect(inspector.locator('.generation-confirmation')).toContainText('已准备 1 个候选任务');
    const beforeGeneration = (await bridge('listJobs', project.sessionId)).jobs.length;
    await inspector.getByRole('button', { name: '返回调整', exact: true }).click();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, beforeGeneration);
    await inspector.getByRole('button', { name: '生成新版本', exact: true }).click(); await confirm.click();
    await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.filter(job => job.id !== ids.revision && job.parentJobId === ids.revision && job.status === 'succeeded').length).toEqual(1);
    const generated = (await bridge('listJobs', project.sessionId)).jobs.find(job => job.parentJobId === ids.revision);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, beforeGeneration + 1);
    await generationTab();
    await inspector.getByRole('button', { name: '取消版本修改', exact: true }).click();
    await expect(inspector.locator('.modification-fields')).toHaveCount(0);
    await previewTab();
    await select(generated.id); await expect.poll(() => current.locator('img').evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
    stage = 'version strip resize/collapse and fullscreen';
    const resizer = viewer.getByRole('separator', { name: '版本带高度', exact: true }); await resizer.focus(); await page.keyboard.press('ArrowUp');
    await expect(resizer).toHaveAttribute('aria-valuenow', '178');
    const collapse = viewer.getByRole('button', { name: /版本 ·/ }); await collapse.click(); await expect(viewer.locator('.version-items')).toHaveCount(0); await collapse.click();
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setIgnoreMouseEvents(false); window.show(); window.focus(); globalThis.shotFullscreenEntered = window.isFullScreen(); window.once('enter-full-screen', () => { globalThis.shotFullscreenEntered = true; }); });
    await page.bringToFront();
    await current.getByRole('button', { name: '全屏预览', exact: true }).click(); await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toEqual(true);
    // macOS can ignore Escape while its native fullscreen transition is still in progress.
    if (process.platform === 'darwin') await expect.poll(() => app.evaluate(() => globalThis.shotFullscreenEntered), { timeout: 15000 }).toEqual(true);
    await page.keyboard.press('Control+Shift+d'); await expect(page.locator('#agent-input')).toBeFocused();
    assert.equal(await page.locator('#dono-conversation').evaluate(el => el.matches(':popover-open')), true);
    await page.keyboard.press('Control+Shift+d'); await expect(page.locator('#dono-conversation')).toBeHidden();
    assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true);
    await page.keyboard.press('Escape');
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toEqual(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    stage = 'review uses adopted video, demo label and reload';
    await open('审核镜头'); await expect(current).toContainText('take-1.mp4'); await expect(viewer.getByRole('region', { name: '候选版本', exact: true })).toHaveCount(0);
    await previewTab(); await select(ids.demo); await expect(current).toContainText('演示记录无媒体产物');
    await viewer.getByRole('button', { name: '选定演示记录', exact: true }).click(); await expect(card(ids.demo)).toHaveAttribute('data-adopted', 'true');
    await select(generated.id); await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).previews[shot.id]).toEqual(generated.id); await page.reload(); await open(); await previewTab(); await expect(card(generated.id).locator('.version-thumb')).toHaveAttribute('aria-pressed', 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' }); assert.equal(await current.locator('img').evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, themes: ['dark', 'light'], checks: ['preview/adoption separation', 'image/video/audio', 'parent lineage', 'differences and linked video playback', 'adoption across kinds', 'revision config and confirmed fixture generation', 'strip resize/collapse', 'fullscreen', 'review', 'demo and failed output', 'save/reload', 'desktop resize/125% scale/reduced motion'], paidRequests: 0, screenshots }));
  } catch (error) { await screenshot('failure').catch(() => {}); console.error(`Shot versions stage: ${stage}`); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

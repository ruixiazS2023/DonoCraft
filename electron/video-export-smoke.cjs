const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTool, probe, hashFile } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-video-export-ui-'));
  await fs.mkdir(path.join(root, 'delivery'));
  const screenshots = path.resolve('test-results/video-export');
  await fs.mkdir(screenshots, { recursive: true });
  for (const [index, color, size] of [[1, 'red', '640x360'], [2, 'blue', '360x640']]) {
    await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=30`, '-t', '0.6', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, `take-${index}.mp4`)]);
  }
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_EXPORT_AGENT: '1' } });
  let stage = 'launch';
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const shots = [];
    for (const title of ['开场', '收尾']) {
      const shot = await bridge('createShot', project.sessionId, { title });
      shots.push(shot);
      const artifact = await bridge('registerVideoArtifact', project.sessionId, shot.id);
      await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === artifact.id)?.status).toBe('ready');
      await bridge('selectArtifact', project.sessionId, artifact.id);
    }
    const workspace = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...workspace, activeShotId: shots[0].id, shotOrder: shots.map(shot => shot.id).reverse(), currentCut: shots.map(shot => shot.id).reverse() });
    await page.goto('donocraft://app/agent'); await openProduction(page, 'shot');
    await expect(page.getByRole('tabpanel', { name: '生成设置', exact: true })).toBeVisible();
    stage = 'retained media pauses when switching work tabs';
    await page.getByRole('tab', { name: '预览', exact: true }).click();
    const player=page.locator('#work-panel-shot .take-preview video').first();
    await expect(player).toBeVisible();
    await player.evaluate(async video => { video.muted=true; video.loop=true; await video.play(); window.retainedWorkVideo=video; });
    await page.getByRole('tab', { name: '制作画布', exact: true }).click();
    assert.equal(await page.evaluate(() => window.retainedWorkVideo.paused),true);
    await page.locator('#work-tab-shot').click();
    await expect(player).toBeVisible();
    assert.equal(await player.evaluate(video => video===window.retainedWorkVideo && video.paused),true);
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click();
    await expect(page.getByRole('heading', { name: '成片导出', exact: true })).toHaveCount(1);
    await expect(page.locator('.shot-workspace')).toBeHidden();
    await expect(page.getByRole('button', { name: '上一镜', exact: true })).toHaveCount(0);
    await page.getByRole('tab', { name: '制作画布', exact: true }).click();
    await expect(page.locator('.production-canvas')).toBeVisible();
    await expect(page.getByRole('button', { name: '分镜板', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click();
    const compose = page.getByRole('region', { name: '合成导出', exact: true });
    const submit = compose.getByRole('button', { name: '合成导出', exact: true });
    await expect(submit).toBeEnabled();
    const rows = page.locator('.delivery-table tbody tr');
    await expect(rows.first()).toContainText('S02');
    stage = 'saved non-destructive trim';
    await page.getByRole('button', { name: '裁切 S02', exact: true }).click();
    const trimDialog = page.getByRole('dialog', { name: 'S02 基础裁切', exact: true });
    await trimDialog.getByRole('spinbutton', { name: '裁切入点', exact: true }).fill('0.5');
    await trimDialog.getByRole('spinbutton', { name: '裁切出点', exact: true }).fill('0.2');
    await expect(trimDialog.getByRole('button', { name: '保存裁切', exact: true })).toBeDisabled();
    await trimDialog.getByRole('spinbutton', { name: '裁切入点', exact: true }).fill('0.1');
    await trimDialog.getByRole('spinbutton', { name: '裁切出点', exact: true }).fill('0.4');
    await page.screenshot({ path: path.join(screenshots, 'basic-trim.png') });
    await trimDialog.getByRole('button', { name: '预览选段', exact: true }).click();
    await expect.poll(() => trimDialog.locator('video').evaluate(video => video.currentTime >= .39 && video.currentTime < .48 && video.paused)).toBe(true);
    await trimDialog.getByRole('button', { name: '保存裁切', exact: true }).click();
    await expect(trimDialog).toBeHidden();
    const selectedMedia = (await bridge('listMedia', project.sessionId)).items.find(item => item.artifact_shot_id === shots[1].id && item.artifact_selected_at);
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).cutTrims[selectedMedia.artifact_id]).toEqual({ shotId: shots[1].id, startSeconds: .1, endSeconds: .4 });
    await expect(compose).toContainText('0.9 秒');
    await page.getByRole('button', { name: '裁切 S02', exact: true }).click();
    await expect(trimDialog.getByRole('spinbutton', { name: '裁切入点', exact: true })).toHaveValue('0.1');
    await trimDialog.getByRole('button', { name: '恢复默认区间', exact: true }).click();
    await trimDialog.getByRole('button', { name: '保存裁切', exact: true }).click();
    await expect(compose).toContainText('1.2 秒');
    stage = 'options, selection and cancelled native dialog';
    await page.getByRole('checkbox', { name: '选择全部镜头', exact: true }).uncheck();
    await expect(submit).toBeDisabled();
    await page.getByRole('button', { name: /添加范围外镜头/ }).click();
    await page.getByRole('checkbox', { name: '选择 S02', exact: true }).click();
    await page.getByRole('button', { name: '返回当前成片', exact: true }).click();
    await expect(submit).toBeEnabled();
    await expect(compose).toContainText('1 个镜头');
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).currentCut).toEqual([shots[1].id]);
    await page.reload(); await openProduction(page, 'shot');
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('S02');
    await bridge('createShot', project.sessionId, { title: '历史方案保留' });
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).currentCut).toEqual([shots[1].id]);
    await expect(rows).toHaveCount(1);
    await page.getByRole('button', { name: /添加范围外镜头/ }).click();
    await page.getByRole('checkbox', { name: '选择 S01', exact: true }).click();
    await page.getByRole('button', { name: '返回当前成片', exact: true }).click();
    await expect(rows).toHaveCount(2);
    await page.getByRole('button', { name: '下移成片 S02', exact: true }).click();
    await expect(rows.first()).toContainText('S01');
    await page.getByRole('button', { name: '上移成片 S02', exact: true }).click();
    await expect(rows.first()).toContainText('S02');
    assert.equal((await bridge('listShots', project.sessionId)).length, 3);
    await expect(page.getByRole('button', { name: '添加范围外镜头（1）', exact: true })).toBeVisible();
    await require('./unified-smoke-navigation.cjs').workspaceCommand(page, '分镜板');
    await expect(page.locator('.storyboard-item')).toHaveCount(2);
    await expect(page.locator('.storyboard-item').first()).toContainText('S02');
    await page.getByRole('button', { name: '查看全部镜头', exact: true }).click();
    await expect(page.locator('.storyboard-item')).toHaveCount(3);
    await page.getByRole('button', { name: '查看当前成片', exact: true }).click();
    await expect(page.locator('.storyboard-item')).toHaveCount(2);
    await page.screenshot({ path: path.join(screenshots, 'current-cut-board.png') });
    await page.getByRole('button', { name: '设置当前成片范围', exact: true }).click();
    await expect(submit).toBeEnabled();

    await app.evaluate(() => { process.env.DONOCRAFT_CANCEL_EXPORT = '1'; });
    await submit.click();
    await expect(compose.getByRole('status')).toContainText('合成已取消');
    assert.equal((await bridge('getVideoExportStatus', project.sessionId)).status, 'cancelled');
    await assert.rejects(fs.stat(path.join(root, 'delivery', 'movie.mp4')), { code: 'ENOENT' });
    await app.evaluate(() => { delete process.env.DONOCRAFT_CANCEL_EXPORT; });
    stage = 'real local encoding through UI';
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByText(/已合成 2 个镜头/)).toBeVisible({ timeout: 30000 });
    const state = await bridge('getVideoExportStatus', project.sessionId);
    const metadata = await probe(state.result.videoPath);
    assert.equal(metadata.width, 1280); assert.equal(metadata.height, 720); assert.equal(metadata.hasAudio, true);
    assert.ok(Math.abs(metadata.duration - 1.2) < 0.2);
    const manifest = JSON.parse(await fs.readFile(state.result.manifestPath, 'utf8'));
    assert.deepEqual(manifest.clips.map(clip => clip.number), ['S02', 'S01']);
    assert.equal(manifest.output.sha256, await hashFile(state.result.videoPath));
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await assert.rejects(bridge('prepareVideoExport', 'invalid-session', { shotIds: [shots[0].id], aspectRatio: '16:9', resolution: '720p', includeAudio: true }));
    await page.screenshot({ path: path.join(screenshots, 'desktop.png') });
    stage = 'same-name output protection';
    const before = await hashFile(state.result.videoPath);
    await submit.click();
    await expect(page.getByRole('alert').first()).toContainText('同名文件');
    assert.equal(await hashFile(state.result.videoPath), before);
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    stage = 'narrow layout';
    for (const width of [980, 1024]) {
      await app.evaluate(({ BrowserWindow }, width) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(860, 600); window.setContentSize(width, 844); }, width);
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await submit.scrollIntoViewIfNeeded();
      const bounds = await compose.boundingBox();
      const button = await submit.boundingBox();
      await page.screenshot({ path: path.join(screenshots, `width-${width}.png`) });
      assert.ok(button && bounds && button.x >= bounds.x - 1 && button.x + button.width <= bounds.x + bounds.width + 1 && button.height >= 44,
        JSON.stringify({ width, bounds, button }));
    }
    stage = 'Dono prepares and confirms the same local exporter';
    await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setContentSize(1440, 900); });
    await page.setViewportSize({ width: 1440, height: 900 });
    await fs.unlink(state.result.videoPath);
    await fs.unlink(state.result.manifestPath);
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'local-export-fixture', apiKey: 'fixture-key' },
      image: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'gpt-image-2', apiKey: 'fixture-key' },
      video: { providerId: 'volcengine-ark', baseUrl: 'https://fixture.invalid/v3', model: 'ep-fixture', apiKey: 'fixture-key' },
    });
    await page.goto('donocraft://app/agent');
    const sendExport = async () => {
      await page.locator('#agent-input').fill('把采用的视频合成成片');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(page.getByRole('region', { name: '导出确认', exact: true }).last()).toBeVisible();
    };
    await sendExport();
    const card = () => page.getByRole('article', { name: '成片导出', exact: true }).last();
    await expect(card()).toContainText('本地合成 · 无模型费用');
    await card().getByText('镜头顺序与采用版本').click();
    await expect(card().locator('li').first()).toContainText('S02');
    await app.evaluate(() => { process.env.DONOCRAFT_CANCEL_EXPORT = '1'; });
    await card().getByRole('button', { name: '选择位置并导出', exact: true }).click();
    await expect(card()).toContainText('合成已取消');
    await app.evaluate(() => { delete process.env.DONOCRAFT_CANCEL_EXPORT; });
    await sendExport();
    await card().getByRole('button', { name: '选择位置并导出', exact: true }).click();
    await expect(card()).toContainText(/已合成\s*2\s*个镜头/, { timeout: 30000 });
    const final = await bridge('getVideoExportStatus', project.sessionId);
    assert.equal(final.status, 'succeeded');
    assert.equal((await probe(final.result.videoPath)).width, 1280);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    const runs = await bridge('listAgentRuns', project.sessionId);
    assert.equal(runs.filter(run => run.kind === 'export' && run.status === 'succeeded').length, 1);
    await page.screenshot({ path: path.join(screenshots, 'dono-export.png') });
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, shots: 2, screenshots }));
  } catch (error) { console.error(`Video export smoke failed at: ${stage}`); throw error; }
  finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

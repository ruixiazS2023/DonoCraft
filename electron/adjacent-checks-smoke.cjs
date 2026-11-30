const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runTool, hashFile } = require('./media-library.cjs');
const { openDatabase } = require('./project-store.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-adjacent-')), out = path.resolve('test-results/adjacent-checks');
  await fs.mkdir(out, { recursive: true });
  for (const [i, first, last, size] of [[1, 'red', 'green', '640x360'], [2, 'yellow', 'blue', '360x640']]) await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${first}:s=${size}:r=24:d=2`, '-f', 'lavfi', '-i', `color=c=${last}:s=${size}:r=24:d=2`, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, `take-${i}.mp4`)]);
  await fs.copyFile(path.join(root, 'take-1.mp4'), path.join(root, 'take-3.mp4'));
  await runTool('ffmpeg', ['-v', 'error', '-i', path.join(root, 'take-1.mp4'), '-t', '0.5', '-c', 'copy', path.join(root, 'short-proxy.mp4')]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  let stage = 'launch', testPage;
  try {
    const page = await app.firstWindow(); testPage = page; page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject'), shots = [], artifacts = [];
    for (const title of ['前景', '远景']) {
      const shot = await bridge('createShot', project.sessionId, { title }); shots.push(shot);
      const artifact = await bridge('registerVideoArtifact', project.sessionId, shot.id); artifacts.push(artifact);
      await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === artifact.id)?.status).toBe('ready');
      await bridge('selectArtifact', project.sessionId, artifact.id);
    }
    const history = await bridge('createShot', project.sessionId, { title: '范围外历史' });
    await bridge('writeWorkspace', project.sessionId, { ...await bridge('readWorkspace', project.sessionId), currentCut: [shots[1].id, shots[0].id], cutTrims: {
      [artifacts[0].id]: { shotId: shots[0].id, startSeconds: .5, endSeconds: 3 }, [artifacts[1].id]: { shotId: shots[1].id, startSeconds: 1, endSeconds: 3 },
    } });
    const openDelivery = async () => { await openProduction(page, 'shot'); await page.getByRole('button', { name: '打开导出清单', exact: true }).click(); };
    await page.goto('donocraft://app/agent'); await openDelivery();
    const dialog = page.getByRole('dialog', { name: '相邻镜头检查', exact: true }), checked = dialog.getByRole('button', { name: '标记已核对', exact: true });
    const open = async () => { await page.getByRole('button', { name: '逐对检查', exact: true }).click(); await expect(dialog).toBeVisible(); };
    const close = async () => { await dialog.getByRole('button', { name: '关闭相邻检查', exact: true }).click(); await expect(dialog).toBeHidden(); };
    const label = dialog.locator('.adjacent-status');
    stage = 'saved-cut boundary frames, scope, no competing player and focus trap';
    const playlist = page.getByRole('region', { name: '当前成片连续播放', exact: true });
    await expect(playlist.getByRole('button', { name: '连续播放', exact: true })).toBeEnabled();
    await playlist.getByRole('button', { name: '连续播放', exact: true }).click();
    await expect(playlist.getByRole('button', { name: '暂停连续播放', exact: true })).toBeEnabled();
    await open(); await expect(playlist).toHaveCount(0);
    await expect(dialog.getByRole('combobox', { name: '选择相邻镜头对', exact: true }).locator('option')).toHaveCount(1);
    await expect(checked).toBeEnabled();
    const left = dialog.getByRole('region', { name: '前镜裁切末尾', exact: true }), right = dialog.getByRole('region', { name: '后镜裁切开头', exact: true });
    assert.ok(await left.locator('video').evaluate(video => video.paused && Math.abs(video.currentTime - (3 - 1 / 24)) < .01));
    assert.ok(await right.locator('video').evaluate(video => video.paused && Math.abs(video.currentTime - .5) < .01));
    await expect(dialog.getByRole('list', { name: '相邻镜头资料提示', exact: true })).toContainText('画幅比例不同');
    await page.keyboard.press('Tab'); assert.equal(await dialog.evaluate(element => element.contains(document.activeElement)), true);
    await page.screenshot({ path: path.join(out, 'boundary-1440.png') });
    stage = 'human record independent of shot approval persists on reload';
    const priorStatus = (await bridge('listShots', project.sessionId)).map(shot => shot.status);
    await dialog.getByRole('textbox', { name: '衔接备注', exact: true }).fill('核对服装和人物运动方向，切换画幅需要留意');
    await dialog.getByRole('button', { name: '标记需要调整', exact: true }).click(); await expect(label).toContainText('需要调整');
    await checked.click(); await expect(label).toContainText('人工已核对');
    const key = `${shots[1].id}:${shots[0].id}`, record = (await bridge('readWorkspace', project.sessionId)).cutChecks[key];
    assert.match(record.fingerprint, /^[a-f0-9]{64}$/); assert.equal(record.status, 'checked'); assert.match(record.note, /服装/);
    assert.deepEqual((await bridge('listShots', project.sessionId)).map(shot => shot.status), priorStatus);
    stage = 'local tail-head playback stops after the two excerpts';
    const replay = dialog.getByRole('region', { name: '接缝局部回放', exact: true });
    await replay.getByRole('button', { name: '连续播放', exact: true }).click();
    await expect(replay.getByRole('status')).toContainText('接缝局部回放结束');
    assert.ok(await replay.locator('video').evaluate(video => video.paused && video.currentTime >= 2.49 && video.currentTime < 2.6));
    await close(); await page.reload(); await openDelivery(); await open(); await expect(label).toContainText('人工已核对');
    await expect(dialog.getByRole('textbox', { name: '衔接备注', exact: true })).toHaveValue(record.note);
    stage = 'existing continuity reference versions invalidate the local human record';
    const asset = await bridge('createContinuityAsset', project.sessionId, shots[0].id, { type: 'character', name: '人物资料', continuityNote: '深色外套' });
    await expect(right).toContainText('人物资料 V1'); await expect(label).toContainText('内容已变更'); await expect(checked).toBeEnabled(); await checked.click();
    await bridge('createContinuityVersion', project.sessionId, shots[0].id, asset.id, { continuityNote: '浅色外套' });
    await expect(right).toContainText('人物资料 V2'); await expect(label).toContainText('内容已变更'); await expect(checked).toBeEnabled(); await checked.click();
    const beforeTrim = (await bridge('readWorkspace', project.sessionId)).cutChecks[key];
    stage = 'existing trim action and changed-version invalidation';
    await dialog.getByRole('button', { name: /^裁切\s*S01$/ }).click(); await expect(dialog).toBeHidden();
    const trim = page.getByRole('dialog', { name: 'S01 基础裁切', exact: true });
    await trim.getByRole('spinbutton', { name: '裁切入点', exact: true }).fill('.8'); await trim.getByRole('button', { name: '保存裁切', exact: true }).click();
    await open(); await expect(label).toContainText('内容已变更'); await expect(checked).toBeEnabled();
    assert.equal((await bridge('readWorkspace', project.sessionId)).cutChecks[key].fingerprint, beforeTrim.fingerprint);
    await checked.click(); await expect(label).toContainText('人工已核对'); await close();
    const alternate = await bridge('registerVideoArtifact', project.sessionId, shots[0].id);
    await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === alternate.id)?.status).toBe('ready');
    await bridge('selectArtifact', project.sessionId, alternate.id);
    await expect.poll(() => page.locator('.delivery-table').textContent()).toContain('take-3.mp4');
    await open(); await expect(label).toContainText('内容已变更'); await expect(checked).toBeEnabled();
    assert.equal(await right.locator('video').evaluate(video => video.currentTime), 0); await close();
    stage = 'missing middle clip is never skipped; valid records stay outside the range';
    await page.getByRole('button', { name: '添加范围外镜头（1）', exact: true }).click();
    await page.getByRole('checkbox', { name: `选择 ${history.shotNumber}`, exact: true }).click();
    await page.getByRole('button', { name: '返回当前成片', exact: true }).click(); await open();
    await dialog.getByRole('combobox', { name: '选择相邻镜头对', exact: true }).selectOption('1');
    await expect(dialog).toContainText('尚未采用视频'); await expect(checked).toBeDisabled();
    await dialog.getByRole('textbox', { name: '衔接备注', exact: true }).fill('后镜暂无视频，不视为通过');
    await dialog.getByRole('button', { name: '标记需要调整', exact: true }).click(); await expect(label).toContainText('需要调整'); await close();
    await page.getByRole('button', { name: `上移成片 ${history.shotNumber}`, exact: true }).click(); await open();
    assert.deepEqual(await dialog.getByRole('combobox', { name: '选择相邻镜头对', exact: true }).locator('option').allTextContents(), ['1 / 2 · S02 → S03', '2 / 2 · S03 → S01']);
    assert.ok((await bridge('readWorkspace', project.sessionId)).cutChecks[key]); await close();
    await page.getByRole('checkbox', { name: `选择 ${history.shotNumber}`, exact: true }).click();
    stage = 'actual missing and truncated proxies cannot be marked checked; recovery rereads';
    const db = openDatabase(project.rootPath); let proxy;
    try { proxy = db.prepare('SELECT proxy_path FROM media_items WHERE artifact_id = ?').get(alternate.id).proxy_path; } finally { db.close(); }
    const proxyPath = path.join(project.rootPath, proxy), bytes = await fs.readFile(proxyPath);
    await fs.unlink(proxyPath); await open(); await expect(right).toContainText('视频预览无法读取'); await expect(checked).toBeDisabled();
    await fs.writeFile(proxyPath, await fs.readFile(path.join(root, 'short-proxy.mp4')));
    await dialog.getByRole('button', { name: '重新读取预览与资料', exact: true }).click();
    await expect(right).toContainText('视频预览无法读取'); await expect(checked).toBeDisabled();
    await fs.writeFile(proxyPath, bytes); await dialog.getByRole('button', { name: '重新读取预览与资料', exact: true }).click(); await expect(checked).toBeEnabled();
    stage = 'desktop dialog widths and zoom';
    for (const width of [980, 1440]) {
      await app.evaluate(({ BrowserWindow }, width) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(860, 600); window.setContentSize(width, 900); }, width);
      await page.setViewportSize({ width, height: 900 });
      assert.equal(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth + 1), true);
      await checked.scrollIntoViewIfNeeded(); await checked.click(); await expect(label).toContainText('人工已核对');
      await dialog.evaluate(element => { element.scrollTop = 0; }); await page.screenshot({ path: path.join(out, `width-${width}.png`) });
    }
    await close(); await page.getByRole('button', { name: '全局设置', exact: true }).click(); await page.getByRole('tab', { name: '外观', exact: true }).click(); await page.getByRole('radio', { name: /明亮/ }).check(); await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await open(); await expect(checked).toBeEnabled(); await page.screenshot({ path: path.join(out, 'light.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await checked.scrollIntoViewIfNeeded(); await checked.click(); await expect(label).toContainText('人工已核对');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    stage = 'review action and project switch';
    await dialog.getByRole('button', { name: '打开S01审核', exact: true }).click(); await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: '打开导出清单', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click(); await open();
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    for (const artifact of [...artifacts, alternate]) assert.equal(await hashFile(path.join(project.rootPath, artifact.relativePath)), artifact.sha256);
    await bridge('createProject'); await openProduction(page, 'shot'); await expect(dialog).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, generationJobs: 0, out }));
  } catch (error) {
    console.error(`Adjacent checks smoke failed at: ${stage}`);
    if (testPage) { console.error(await testPage.evaluate(() => ({ videos: [...document.querySelectorAll('video')].map(video => ({ label: video.getAttribute('aria-label'), time: video.currentTime, duration: video.duration, ready: video.readyState, error: video.error?.code })), status: document.querySelector('.adjacent-status')?.textContent }))); await testPage.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {}); }
    throw error;
  }
  finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

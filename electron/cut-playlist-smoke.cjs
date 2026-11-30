const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { runTool, hashFile } = require('./media-library.cjs');
const { openDatabase } = require('./project-store.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-cut-playlist-'));
  const screenshots = path.resolve('test-results/cut-playlist');
  await fs.mkdir(screenshots, { recursive: true });
  for (const [index, color] of [[1, 'red'], [2, 'blue']]) await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=640x360:r=24`, '-t', '4', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, `take-${index}.mp4`)]);
  await fs.copyFile(path.join(root, 'take-1.mp4'), path.join(root, 'take-3.mp4'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  let stage = 'launch';
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject'), shots = [], artifacts = [];
    for (const title of ['开场', '收尾']) {
      const shot = await bridge('createShot', project.sessionId, { title }); shots.push(shot);
      const artifact = await bridge('registerVideoArtifact', project.sessionId, shot.id); artifacts.push(artifact);
      await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === artifact.id)?.status).toBe('ready');
      await bridge('selectArtifact', project.sessionId, artifact.id);
    }
    const history = await bridge('createShot', project.sessionId, { title: '范围外历史，无视频' });
    const workspace = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...workspace, currentCut: [shots[1].id, shots[0].id], cutTrims: {
      [artifacts[0].id]: { shotId: shots[0].id, startSeconds: .5, endSeconds: 2.5 },
      [artifacts[1].id]: { shotId: shots[1].id, startSeconds: 1.25, endSeconds: 3.25 },
    } });
    await page.goto('donocraft://app/agent'); await openProduction(page, 'shot');
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click();
    const playlist = page.getByRole('region', { name: '当前成片连续播放', exact: true });
    const start = playlist.getByRole('button', { name: '连续播放', exact: true });
    await expect(start).toBeEnabled();
    stage = 'native pause and manual navigation preserve adopted trim';
    await start.click();
    const pause = playlist.getByRole('button', { name: '暂停连续播放', exact: true });
    await expect(pause).toBeVisible(); await pause.click();
    await expect(playlist.getByRole('status')).toContainText('已暂停 S02');
    await expect.poll(() => playlist.locator('video').evaluate(video => video.paused && video.currentTime >= 1.25 && video.currentTime < 3.25)).toBe(true);
    await playlist.getByRole('button', { name: '连续播放下一镜', exact: true }).click();
    await expect(playlist.locator('video')).toHaveAttribute('aria-label', 'S01 连续播放预览');
    await expect.poll(() => playlist.locator('video').evaluate(video => video.paused && Math.abs(video.currentTime - .5) < .02)).toBe(true);
    await playlist.getByRole('button', { name: '连续播放上一镜', exact: true }).click();
    await expect(playlist.locator('video')).toHaveAttribute('aria-label', 'S02 连续播放预览');
    stage = 'automatic playlist uses current cut order and stops at out points';
    await playlist.evaluate(element => {
      window.playlistLabels = [];
      const record = () => { const label = element.querySelector('video')?.getAttribute('aria-label'); if (label && window.playlistLabels.at(-1) !== label) window.playlistLabels.push(label); };
      record(); new MutationObserver(record).observe(element, { subtree: true, childList: true, attributes: true });
    });
    await playlist.getByRole('button', { name: '继续连续播放', exact: true }).click();
    await expect(playlist.getByRole('status')).toContainText('当前成片播放完毕');
    assert.deepEqual(await page.evaluate(() => window.playlistLabels), ['S02 连续播放预览', 'S01 连续播放预览']);
    await expect.poll(() => playlist.locator('video').evaluate(video => video.paused && video.currentTime >= 2.49 && video.currentTime < 2.59)).toBe(true);
    await expect(playlist.getByRole('progressbar')).toHaveAttribute('value', '4');
    await page.screenshot({ path: path.join(screenshots, 'completed.png') });
    stage = 'reorder resets playback without automatically restarting';
    await playlist.getByRole('button', { name: '从头播放', exact: true }).click();
    await expect(pause).toBeVisible(); await pause.click();
    await page.getByRole('button', { name: '下移成片 S02', exact: true }).click();
    await expect(start).toBeEnabled(); await expect(playlist.locator('video')).toHaveCount(0);
    await start.click(); await expect(pause).toBeVisible(); await pause.click();
    await expect(playlist.locator('video')).toHaveAttribute('aria-label', 'S01 连续播放预览');
    stage = 'trim change resets preview and uses saved range';
    await page.getByRole('button', { name: '裁切 S01', exact: true }).click();
    const trim = page.getByRole('dialog', { name: 'S01 基础裁切', exact: true });
    await trim.getByRole('spinbutton', { name: '裁切入点', exact: true }).fill('1');
    await trim.getByRole('button', { name: '保存裁切', exact: true }).click();
    await expect(start).toBeEnabled(); await expect(playlist.locator('video')).toHaveCount(0);
    await start.click(); await expect(pause).toBeVisible(); await pause.click();
    await expect.poll(() => playlist.locator('video').evaluate(video => video.paused && video.currentTime >= 1 && video.currentTime < 2.5)).toBe(true);
    stage = 'desktop width, light theme and 125 percent controls';
    for (const width of [980, 1440]) {
      await app.evaluate(({ BrowserWindow }, width) => { const window = BrowserWindow.getAllWindows()[0]; window.setMinimumSize(860, 600); window.setContentSize(width, 900); }, width);
      await page.setViewportSize({ width, height: 900 });
      await playlist.scrollIntoViewIfNeeded();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await playlist.getByRole('button', { name: '连续播放下一镜', exact: true }).click();
      await expect(playlist.locator('video')).toHaveAttribute('aria-label', 'S02 连续播放预览');
      await playlist.getByRole('button', { name: '连续播放上一镜', exact: true }).click();
      await page.screenshot({ path: path.join(screenshots, `width-${width}.png`) });
    }
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await page.getByRole('tab', { name: '外观', exact: true }).click();
    await page.getByRole('radio', { name: /明亮/ }).check();
    await page.getByRole('button', { name: '关闭设置', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await playlist.getByRole('button', { name: '连续播放下一镜', exact: true }).click();
    await expect(playlist.locator('video')).toHaveAttribute('aria-label', 'S02 连续播放预览');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await page.screenshot({ path: path.join(screenshots, 'light.png') });
    stage = 'adoption change resets playback; unreadable new proxy stops rather than skipping';
    const alternate = await bridge('registerVideoArtifact', project.sessionId, shots[0].id);
    await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === alternate.id)?.status).toBe('ready');
    // Use an unplayed version to test an actual file-read failure, without Chromium's already decoded buffer.
    // Mutate only the isolated fixture's proxy, leaving the adopted source intact.
    const db = openDatabase(project.rootPath);
    let proxy;
    try { proxy = db.prepare('SELECT proxy_path FROM media_items WHERE artifact_id = ?').get(alternate.id).proxy_path; } finally { db.close(); }
    const proxyPath = path.join(project.rootPath, proxy), bytes = await fs.readFile(proxyPath);
    await fs.unlink(proxyPath);
    await bridge('selectArtifact', project.sessionId, alternate.id);
    await expect(start).toBeEnabled(); await expect(playlist.locator('video')).toHaveCount(0);
    await start.click();
    await expect(playlist.getByRole('alert')).toContainText('S01 视频或配音无法播放');
    await expect(playlist.getByRole('button', { name: '连续播放下一镜', exact: true })).toBeDisabled();
    await fs.writeFile(proxyPath, bytes);
    stage = 'retry reads restored proxy';
    await playlist.getByRole('button', { name: '重试当前镜头', exact: true }).click();
    await expect(playlist.getByRole('alert')).toHaveCount(0);
    await expect(pause).toBeEnabled(); await pause.click();
    await expect.poll(() => playlist.locator('video').evaluate(video => video.paused && video.currentTime < 1)).toBe(true);
    stage = 'missing adopted video blocks whole cut, history remains';
    await page.getByRole('button', { name: '添加范围外镜头（1）', exact: true }).click();
    await page.getByRole('checkbox', { name: `选择 ${history.shotNumber}`, exact: true }).click();
    await page.getByRole('button', { name: '返回当前成片', exact: true }).click();
    await expect(start).toBeDisabled(); await expect(playlist.getByRole('status')).toContainText('尚未采用唯一视频版本');
    await page.getByRole('checkbox', { name: `选择 ${history.shotNumber}`, exact: true }).click();
    await expect(start).toBeEnabled();
    await start.click(); await expect(pause).toBeVisible(); await pause.click();
    stage = 'project switch releases old player and source preservation';
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal((await bridge('listShots', project.sessionId)).length, 3);
    for (let i = 0; i < artifacts.length; i++) assert.equal(await hashFile(path.join(project.rootPath, artifacts[i].relativePath)), artifacts[i].sha256);
    assert.equal(await hashFile(path.join(project.rootPath, alternate.relativePath)), alternate.sha256);
    await bridge('createProject');
    await openProduction(page, 'shot');
    await expect(playlist.locator('video')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '连续播放', exact: true })).toHaveCount(0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, screenshots }));
  } catch (error) { console.error(`Cut playlist smoke failed at: ${stage}`); throw error; }
  finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

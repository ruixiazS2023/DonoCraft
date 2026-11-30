const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { runTool } = require('./media-library.cjs');
const { openProduction } = require('./unified-smoke-navigation.cjs');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-visible-media-'));
  const video = path.join(root, 'preview.mp4'), image = path.join(root, 'reference.png');
  await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), image);
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24', '-t', '4', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', video]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await call('createProject'); await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.id = 'media-fixture'; document.body.append(input); });
    await page.locator('#media-fixture').setInputFiles([image, video]);
    await page.evaluate(async session => {
      const files = [...document.querySelector('#media-fixture').files].map(file => window.donocraftDesktop.getPathForFile(file));
      await window.donocraftDesktop.importCanvasFiles(session, files);
    }, project.sessionId);
    // Imported assets are returned separately; register their nodes in the real graph.
    const imported = await call('listProjectAssets', project.sessionId);
    const graph = await call('getWorkflow', project.sessionId);
    const reference = imported.find(asset => asset.latestVersion?.referenceImage || asset.latestVersion?.image) || imported[0];
    const version = reference.latestVersion.id;
    await expect.poll(async () => (await call('listMedia', project.sessionId)).items.some(item => item.status === 'ready')).toBe(true);
    const ready = (await call('listMedia', project.sessionId)).items.find(item => item.status === 'ready');
    const base = graph.nodes[0];
    const nodes = [
      { ...base, id: 'visible-video', shotId: null, position: { x: 40, y: 40 }, data: { kind: 'video', kindLabel: '视频素材', label: '代理视频', meta: '', tone: 'cyan', status: 'ready', mediaArtifactId: ready.artifact_id } },
      ...Array.from({ length: 20 }, (_, i) => ({ ...base, id: `offscreen-${i}`, shotId: null, position: { x: 5000 + i * 400, y: 40 }, data: { kind: 'image', kindLabel: '图片素材', label: `缩略图${i}`, meta: '', tone: 'cyan', status: 'ready', referenceVersionId: version } })),
    ];
    await call('writeWorkflow', project.sessionId, { nodes, edges: [] });
    const state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, scope: 'all', viewports: { all: { x: 0, y: 0, zoom: 1 } } });
    await page.reload(); await openProduction(page, 'canvas');
    const near = page.locator('[data-id="visible-video"] video');
    await expect(near).toHaveCount(1);
    await expect.poll(() => near.evaluate(el => el.videoWidth)).toBeGreaterThan(0);
    assert.equal(await page.locator('.node-preview img').count(), 0, 'offscreen image sources are not mounted');
    await near.evaluate(async el => { el.muted = true; await el.play(); });
    await expect.poll(() => near.evaluate(el => el.currentTime)).toBeGreaterThan(.1);
    const time = await near.evaluate(el => el.currentTime);
    const transform = await page.locator('.react-flow__viewport').evaluate(el => { const old = el.style.transform; el.style.transform = 'translate(-5000px, 0px) scale(1)'; return old; });
    await expect.poll(() => near.evaluate(el => el.paused)).toBe(true);
    const far = page.locator('[data-id="offscreen-0"] img');
    await expect.poll(() => far.evaluate(el => el.naturalWidth)).toBe(640);
    await expect(far).toHaveAttribute('src', /thumbnail=1/);
    assert.ok(await page.locator('.node-preview img').count() < 20);
    await page.locator('.react-flow__viewport').evaluate((el, transform) => { el.style.transform = transform; }, transform);
    assert.ok(await near.evaluate(el => el.currentTime) >= time, 'playhead is retained');
    assert.equal(await near.evaluate(el => el.paused), true, 'returning onscreen does not autoplay');
    await near.evaluate(el => el.play());
    await expect.poll(() => near.evaluate(el => el.paused)).toBe(false);
    const beforeHide = await near.evaluate(el => el.currentTime);
    // Playwright's default focus emulation otherwise masks OS visibility changes.
    // Use its original CDP session; disabling a second session leaves the override.
    const cdp = page._connection.toImpl(page).delegate._mainFrameSession._client;
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(true);
    await expect.poll(() => near.evaluate(el => el.paused)).toBe(true);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.show(); w.focus(); });
    await expect.poll(() => page.evaluate(() => document.hidden)).toBe(false);
    assert.ok(await near.evaluate(el => el.currentTime) >= beforeHide, 'hidden-window playhead is retained');
    assert.equal(await near.evaluate(el => el.paused), true, 'showing the window does not autoplay');
    const url = await far.getAttribute('src');
    const originalWidth = await page.evaluate(url => new Promise((resolve, reject) => { const image = new Image(); image.onload = () => resolve(image.naturalWidth); image.onerror = reject; image.src = url.replace('?thumbnail=1', ''); }), url);
    assert.equal(originalWidth, 1920);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, nodes: 21, offscreenImagesInitiallyMounted: 0, thumbnailWidth: 640, originalWidth, checks: ['proxy playback', 'offscreen pause', 'playhead retention', 'no autoplay on return', 'real window hide/show pause and retention'] }));
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

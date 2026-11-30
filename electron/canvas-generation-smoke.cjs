const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { openDatabase } = require('./project-store.cjs');
const { runTool } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-generation-'));
  const image = path.join(root, '外部图片.png'), video = path.join(root, '外部视频.mp4'), invalid = path.join(root, 'notes.txt');
  await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), image);
  await fs.writeFile(invalid, 'unsupported');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=640x360:r=24', '-t', '0.5', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', video]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const screenshots = path.resolve('test-results/canvas-generation');
  await fs.mkdir(screenshots, { recursive: true });
  let completed = false;
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    const canvas = page.locator('.production-canvas');
    await expect(canvas).toBeVisible();
    await assert.rejects(bridge('importCanvasFiles', project.sessionId, [image]), /拖拽/);
    // Files from a real input carry OS paths through Electron webUtils, unlike synthetic File objects.
    await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.multiple = true; input.id = 'native-file-fixture'; input.hidden = true; document.body.append(input); });
    const drop = async files => {
      await page.locator('#native-file-fixture').setInputFiles(files);
      const bounds = await canvas.boundingBox();
      await page.evaluate(point => {
        const transfer = new DataTransfer();
        for (const file of document.querySelector('#native-file-fixture').files) transfer.items.add(file);
        const target = document.querySelector('.react-flow__pane');
        target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer, ...point }));
        target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer, ...point }));
      }, { clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 });
    };
    await drop([image, video, invalid]);
    await expect(page.locator('.production-node').filter({ hasText: '外部图片.png' })).toHaveCount(1);
    const videoNode = page.locator('.production-node').filter({ hasText: '外部视频.mp4' });
    await expect(videoNode.locator('video')).toHaveCount(1);
    await expect.poll(() => videoNode.locator('video').evaluate(el => el.videoWidth)).toBe(640);
    await expect(page.getByRole('alert').first()).toContainText('notes.txt');
    assert.equal(await videoNode.locator('.canvas-node-composer').count(), 0);
    const savedImports = () => expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes
      .filter(node => node.data.referenceVersionId || node.data.mediaArtifactId).length).toBe(2);
    await savedImports();
    let graph = await bridge('getWorkflow', project.sessionId);
    assert.equal(graph.nodes.filter(node => node.data.referenceVersionId || node.data.mediaArtifactId).length, 2);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(videoNode).toHaveCount(0);
    await page.getByRole('button', { name: '重做', exact: true }).click();
    await expect(videoNode.locator('video')).toHaveCount(1);
    await savedImports();
    // Imported nodes use a different property order from canonical IPC nodes.
    // A shared rendering snapshot must not replace the backend save baseline.
    assert.equal(await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true }))), true,
      'saving imported nodes again after undo/redo must not report a stale graph');
    await fs.unlink(image); await fs.unlink(video);
    await page.reload();
    await expect.poll(() => videoNode.locator('video').evaluate(el => el.videoWidth)).toBe(640);
    await expect.poll(() => page.locator('.production-node img[alt="外部图片.png"]').evaluate(el => el.naturalWidth)).toBe(640);
    graph = await bridge('getWorkflow', project.sessionId);
    await bridge('saveWorkflow', project.sessionId, { ...graph, nodes: graph.nodes.map((node, index) => ({ ...node, position: { x: index * 460, y: 0 } })) });
    const ids = { old: randomUUID(), image: randomUUID(), video: randomUUID(), artifact: randomUUID() };
    const bytes = await fs.readFile(path.join(__dirname, 'fixtures/reference.png'));
    const oldRelative = `exports/images/${ids.artifact}.png`;
    await fs.mkdir(path.join(project.rootPath, 'exports/images'), { recursive: true });
    await fs.writeFile(path.join(project.rootPath, oldRelative), bytes);
    const db = openDatabase(project.rootPath);
    try {
      const now = new Date().toISOString();
      const insert = db.prepare(`INSERT INTO generation_jobs (id, project_id, node_id, status, provider, model, source_type, execution_location,
        idempotency_key, input_json, input_hash, selected_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'ui-fixture', 'fixture', 'generated', 'local', ?, ?, ?, ?, ?, ?)`);
      for (const [key, kind, nodeId, status, selected] of [['old', 'image', 'image-1', 'succeeded', now], ['image', 'image', 'image-1', 'running', null], ['video', 'video', 'video-1', 'queued', null]]) {
        insert.run(ids[key], project.id, nodeId, status, ids[key], JSON.stringify({ kind, nodeId, shot: 'S01', script: 'test', prompt: 'test', model: 'fixture', aspectRatio: '16:9', durationSeconds: 4 }), ids[key], selected, now, now);
      }
      db.prepare(`INSERT INTO generation_artifacts (id, project_id, job_id, kind, source_type, relative_path, mime_type, width, height,
        size_bytes, sha256, metadata_json, created_at) VALUES (?, ?, ?, 'image', 'generated', ?, 'image/png', 1920, 1080, ?, ?, '{}', ?)`)
        .run(ids.artifact, project.id, ids.old, oldRelative, bytes.length, createHash('sha256').update(bytes).digest('hex'), now);
    } finally { db.close(); }
    await page.reload();
    const imageNode = page.locator('.react-flow__node[data-id="image-1"]'), generatorVideo = page.locator('.react-flow__node[data-id="video-1"]');
    await expect(imageNode.getByRole('status', { name: '正在生成图片', exact: true })).toBeVisible();
    await expect(generatorVideo.getByRole('status', { name: '排队中', exact: true })).toBeVisible();
    await expect.poll(() => imageNode.locator('.node-preview > img').evaluate(el => el.naturalWidth)).toBe(640);
    const first = await imageNode.locator('.node-media').screenshot({ animations: 'allow' });
    await page.waitForTimeout(300);
    const second = await imageNode.locator('.node-media').screenshot({ animations: 'allow' });
    assert.notDeepEqual(first, second, 'waiting preview pixels animate');
    await page.screenshot({ path: path.join(screenshots, 'desktop.png'), animations: 'allow' });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    assert.equal(await imageNode.locator('.dono-ring').evaluate(el => getComputedStyle(el).animationName), 'none');
    assert.equal(await imageNode.locator('.node-rendering-dots i').first().evaluate(el => getComputedStyle(el).animationName), 'none');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const changed = openDatabase(project.rootPath);
    changed.prepare("UPDATE generation_jobs SET status = 'reconciling' WHERE id = ?").run(ids.image);
    changed.close();
    await expect(imageNode.getByRole('status', { name: '核对远端任务状态', exact: true })).toBeVisible();
    const ended = openDatabase(project.rootPath);
    ended.prepare("UPDATE generation_jobs SET status = 'failed' WHERE id IN (?, ?)").run(ids.image, ids.video);
    ended.close();
    await expect(page.locator('.node-rendering')).toHaveCount(0);
    await expect(imageNode.locator('.node-preview > img')).toHaveCount(1);
    for (const width of [980, 1024]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 780), width);
      await page.setViewportSize({ width, height: 780 });
      await page.locator('.react-flow__controls-fitview').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(screenshots, `${width}.png`) });
    }
    assert.deepEqual(errors, []);
    completed = true;
    console.log('Canvas generation smoke passed: native file drop, partial errors, proxy playback, undo/redo, persistence, active status over selected history, animated pixels, reduced motion and responsive layout. Paid API calls: 0.');
  } finally {
    if (!completed) await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => window.destroy())).catch(() => {});
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { initializeProject, saveWorkflow, workflowState } = require('./project-store.cjs');
const { AssetReferenceLibrary } = require('./asset-reference-library.cjs');
const { MediaLibrary, runTool } = require('./media-library.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { importCanvasFiles } = require('./canvas-media-import.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-import-'));
  const project = await initializeProject(path.join(root, 'project'));
  const images = new AssetReferenceLibrary(project), videos = new MediaLibrary(project);
  t.after(() => videos.stop());
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, project, images, videos, assertCurrent: () => {} };
}

test('canvas batch imports images/videos independently, persists owned sources and never generates a job', async t => {
  const context = await fixture(t);
  const image = path.join(context.root, '角色.png'), video = path.join(context.root, '镜头.mp4'), bad = path.join(context.root, 'broken.png');
  await fs.copyFile(path.join(__dirname, 'fixtures/reference.png'), image);
  await fs.writeFile(bad, 'invalid image');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=24', '-t', '0.3', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', video]);
  const result = await importCanvasFiles([image, bad, video], context);
  assert.deepEqual(result.items.map(item => item.kind), ['image', 'video']);
  assert.equal(result.failures.length, 1);
  const source = { id: 'local-video', type: 'media', shotId: null, position: { x: 20, y: 40 }, data: {
    kind: 'video', kindLabel: '视频素材', label: '镜头.mp4', meta: '', configId: null, mediaArtifactId: result.items[1].artifactId, status: '素材', tone: 'blue' } };
  const review = { ...source, id: 'review', data: { kind: 'review', kindLabel: '审核', label: '审核', meta: '', status: '待审核', tone: 'green' } };
  const graph = { nodes: [source, review], edges: [{ id: 'video-review', source: source.id, target: review.id }] };
  saveWorkflow(context.project, graph);
  assert.equal(workflowState(context.project).nodes[0].data.mediaArtifactId, result.items[1].artifactId);
  assert.throws(() => saveWorkflow(context.project, { ...graph, nodes: [{ ...source, data: { ...source.data, mediaArtifactId: randomUUID() } }, review] }), /视频素材不属于/);
  assert.throws(() => saveWorkflow(context.project, { ...graph, nodes: [{ ...source, data: { ...source.data, configId: 'config' } }, review] }), /视频素材不属于/);
  await fs.unlink(image); await fs.unlink(video);
  for (let i = 0; i < 100 && context.videos.list()[0].status !== 'ready'; i++) await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(context.videos.list()[0].status, 'ready');
  const queue = new JobQueue(context.project), runner = new WorkflowRunner(context.project, queue);
  t.after(() => { runner.stop(); queue.stop(); });
  assert.equal(runner.preview({ scope: 'all' }).generations, 0);
  assert.throws(() => runner.preview({ scope: 'node', nodeId: source.id }), /请选择一个生成节点/);
  const run = runner.create({ scope: 'all', confirmedGenerations: 0 });
  for (let i = 0; i < 100 && runner.get(run.id).status !== 'waiting_review'; i++) { runner.tick(); await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.equal(runner.get(run.id).status, 'waiting_review');
  assert.equal(runner.get(run.id).nodes.find(node => node.nodeId === 'review').mediaInputs[0].artifactId, result.items[1].artifactId);
  assert.equal(queue.list().length, 0);
});

test('canvas import rejects paths, linked/empty/oversize files and stale project changes', async t => {
  const context = await fixture(t);
  await assert.rejects(importCanvasFiles(['relative.png'], context), /本地图片或视频/);
  await assert.rejects(importCanvasFiles(Array(9).fill('/tmp/file.png'), context), /最多/);
  const empty = path.join(context.root, 'empty.png'), large = path.join(context.root, 'large.png'), linked = path.join(context.root, 'linked.png');
  await fs.writeFile(empty, '');
  await fs.writeFile(large, ''); await fs.truncate(large, 26 * 1024 ** 2);
  await fs.symlink(path.join(__dirname, 'fixtures/reference.png'), linked);
  const result = await importCanvasFiles([empty, large, linked, path.join(context.root, 'notes.txt')], context);
  assert.equal(result.items.length, 0); assert.equal(result.failures.length, 4);
  await assert.rejects(importCanvasFiles([empty], { ...context, assertCurrent: () => { throw new Error('会话已失效'); } }), /会话已失效/);
});

test('video import rolls back its copy when the project switches during probing', async t => {
  const context = await fixture(t), source = path.join(context.root, 'source.mp4');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24', '-t', '0.3', '-c:v', 'libx264', '-threads', '2', source]);
  let checks = 0;
  await assert.rejects(context.videos.registerArtifact(source, { assertCurrent: () => { if (++checks > 1) throw new Error('会话已失效'); } }), /会话已失效/);
  assert.equal(context.videos.list().length, 0);
  assert.deepEqual(await fs.readdir(path.join(context.project.rootPath, 'exports/videos/unassigned')), []);
});

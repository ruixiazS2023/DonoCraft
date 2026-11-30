const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { initializeProject, openProject, openDatabase } = require("./project-store.cjs");
const { createShot } = require("./project-store.cjs");
const { MediaLibrary, runTool, probe, safePath } = require("./media-library.cjs");
const { JobQueue } = require("./job-queue.cjs");
const { mediaResponse } = require("./media-response.cjs");

async function root(t) {
  const result = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-media-test-"));
  t.after(() => fs.rm(result, { recursive: true, force: true }));
  return result;
}
async function ready(library) {
  for (let i = 0; i < 200; i++) {
    const item = library.list()[0];
    if (item?.status === "failed") assert.fail(item.error);
    if (item?.status === "ready") return item;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.fail("Proxy generation timed out");
}

test("imports real video, preserves source, creates verified proxy and survives relocation", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "测试 视频.mp4");
  await runTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=1600x900:r=24", "-t", "0.5", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", source]);
  const original = await fs.readFile(source);
  const project = await initializeProject(path.join(directory, "project"));
  const library = new MediaLibrary(project);
  await library.importFile(source);
  const item = await ready(library);
  assert.deepEqual(await fs.readFile(source), original);
  assert.deepEqual(await fs.readFile(path.join(project.rootPath, item.original_path)), original);
  const proxy = await library.previewPath(item.id);
  const metadata = await probe(proxy);
  assert.ok(metadata.width <= 1280 && metadata.height <= 720);
  assert.notEqual(proxy, source);
  const db = openDatabase(project.rootPath);
  db.prepare("UPDATE media_items SET status = 'failed' WHERE id = ?").run(item.id);
  db.close();
  library.retry(item.id);
  await ready(library);
  assert.notEqual(await library.previewPath(item.id), proxy);
  assert.ok((await fs.stat(proxy)).size > 0); // Retrying never overwrites an earlier proxy.
  library.stop();
  const moved = path.join(directory, "moved");
  await fs.rename(project.rootPath, moved);
  const restored = new MediaLibrary(await openProject(moved));
  assert.equal(restored.list()[0].status, "ready");
  assert.ok((await restored.previewPath(item.id)).startsWith(await fs.realpath(moved)));
  const other = new MediaLibrary(await initializeProject(path.join(directory, "other")));
  await assert.rejects(other.previewPath(item.id));
  assert.throws(() => other.retry(item.id));
});

test("registers an external video as an immutable shot artifact and links media preview", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "external-result.mp4");
  await runTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=green:s=640x360:r=24", "-t", "0.6", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", source]);
  const original = await fs.readFile(source);
  const project = await initializeProject(path.join(directory, "project"));
  const shot = createShot(project, { title: "外部生成结果" });
  const library = new MediaLibrary(project);
  const artifact = await library.registerArtifact(source, { shotId: shot.id, metadata: { provider: "external" } });
  assert.equal(artifact.sourceType, "imported");
  assert.equal(artifact.shotId, shot.id);
  assert.match(artifact.relativePath, new RegExp(`^exports/videos/${shot.id}/[\\da-f-]{36}\\.mp4$`));
  assert.deepEqual(await fs.readFile(path.join(project.rootPath, artifact.relativePath)), original);
  const digest = createHash("sha256").update(original).digest("hex");
  assert.equal(artifact.sha256, digest);
  const db = openDatabase(project.rootPath);
  const row = db.prepare("SELECT * FROM generation_artifacts WHERE id = ? AND project_id = ?").get(artifact.id, project.id);
  assert.equal(row.source_type, "imported");
  assert.equal(row.shot_id, shot.id);
  assert.equal(row.sha256, digest);
  db.close();
  const item = await ready(library);
  assert.equal(item.id, artifact.id);
  assert.equal(item.artifact_id, artifact.id);
  assert.equal(item.artifact_source_type, "imported");
  assert.equal(item.artifact_sha256, digest);
  assert.equal(item.artifact_selected_at, null);
  library.selectArtifact(artifact.id);
  assert.ok(library.list()[0].artifact_selected_at);
  assert.ok((await library.previewPath(item.id)).includes(`/.donocraft/media/${item.id}/proxy-`));
  const deliveryDirectory = path.join(directory, "delivery");
  await fs.mkdir(deliveryDirectory);
  const delivery = await library.exportShotDelivery(shot.id, path.join(deliveryDirectory, "S01-delivery.json"));
  assert.equal(delivery.artifactCount, 1);
  const manifest = JSON.parse(await fs.readFile(path.join(deliveryDirectory, "S01-delivery.json"), "utf8"));
  assert.equal(manifest.projectId, project.id);
  assert.equal(manifest.shot.id, shot.id);
  assert.equal(manifest.artifacts[0].sha256, digest);
  assert.deepEqual(await fs.readFile(path.join(deliveryDirectory, manifest.artifacts[0].deliveryFile)), original);
  await assert.rejects(library.exportShotDelivery(shot.id, path.join(deliveryDirectory, "S01-delivery-again.json")));
  assert.deepEqual(await fs.readFile(source), original);
  library.stop();
});

test("artifact registration rejects symlink inputs and mismatched project shots", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "source.mp4");
  await runTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=320x240:r=24", "-t", "0.4", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", source]);
  const project = await initializeProject(path.join(directory, "project"));
  const other = await initializeProject(path.join(directory, "other"));
  const shot = createShot(other, { title: "另一个项目镜头" });
  const library = new MediaLibrary(project);
  const linked = path.join(directory, "linked.mp4");
  await fs.symlink(source, linked);
  await assert.rejects(library.registerArtifact(linked), /独立文件|链接/);
  await assert.rejects(library.registerArtifact(source, { shotId: shot.id }), /不属于当前项目/);
  assert.equal(library.list().length, 0);
  library.stop();
});

test("registers a generated artifact before queue completion and repairs the job after restart", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "generated.mp4");
  await runTool("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=cyan:s=320x180:r=24", "-t", "0.4", "-c:v", "libx264", "-threads", "2", "-pix_fmt", "yuv420p", source]);
  const project = await initializeProject(path.join(directory, "project"));
  const shot = createShot(project, { title: "真实生成" });
  const id = "77777777-7777-4777-8777-777777777777";
  const now = new Date().toISOString();
  const db = openDatabase(project.rootPath);
  db.prepare(`INSERT INTO generation_jobs (id, project_id, shot_id, status, provider, model, source_type,
    execution_location, provider_job_id, provider_status, progress, idempotency_key, input_json, input_hash,
    attempts, created_at, updated_at) VALUES (?, ?, ?, 'running', 'seedance-test', 'ep-test', 'generated',
    'remote', 'remote-777', 'succeeded', 0.95, ?, ?, 'hash', 1, ?, ?)`).run(id, project.id, shot.id, id,
      JSON.stringify({ kind: "video", shot: shot.shotNumber, shotId: shot.id, script: "真实视频", prompt: "测试",
        aspectRatio: "16:9", durationSeconds: 8, seed: null, assetRefs: [] }), now, now);
  db.close();
  const library = new MediaLibrary(project);
  const artifact = await library.registerGeneratedArtifact(source, { shotId: shot.id, jobId: id,
    metadata: { provider: "seedance-test", providerTaskId: "remote-777" } });
  assert.equal(artifact.sourceType, "generated");
  assert.equal(library.generatedArtifactForJob(id).id, artifact.id);
  assert.equal((await library.registerGeneratedArtifact(source, { shotId: shot.id, jobId: id })).id, artifact.id);
  const restored = new JobQueue(project);
  restored.stop();
  const reopened = openDatabase(project.rootPath);
  const repaired = reopened.prepare("SELECT status, result_json AS result FROM generation_jobs WHERE id = ?").get(id);
  reopened.close();
  assert.equal(repaired.status, "succeeded");
  assert.equal(JSON.parse(repaired.result).artifactId, artifact.id);
  await ready(library);
  assert.equal(library.list()[0].artifact_selected_at, null);
  restored.select(id);
  assert.ok(library.list()[0].artifact_selected_at);
  assert.equal(restored.list().find((job) => job.id === id).selected, true);
  const external = await library.registerArtifact(source, { shotId: shot.id });
  await ready(library);
  const approved = openDatabase(project.rootPath);
  approved.prepare("UPDATE shots SET status = 'approved' WHERE id = ?").run(shot.id);
  approved.close();
  library.selectArtifact(external.id);
  assert.equal(restored.list().find((job) => job.id === id).selected, false);
  assert.deepEqual(library.list().filter((item) => item.artifact_selected_at).map((item) => item.id), [external.id]);
  const reopenedReview = openDatabase(project.rootPath);
  assert.equal(reopenedReview.prepare('SELECT status FROM shots WHERE id = ?').get(shot.id).status, 'review');
  reopenedReview.close();
  restored.select(id);
  assert.deepEqual(library.list().filter((item) => item.artifact_selected_at).map((item) => item.id), [artifact.id]);
  library.stop();
});

test("rejects playlist disguised as video and project symlinks", async (t) => {
  const directory = await root(t);
  const source = path.join(directory, "fake.mp4");
  await fs.writeFile(source, "#EXTM3U\nhttp://127.0.0.1:9/private\n");
  const project = await initializeProject(path.join(directory, "project"));
  const library = new MediaLibrary(project);
  await assert.rejects(library.importFile(source));
  assert.equal(library.list().length, 0);
  assert.match(await fs.readFile(source, "utf8"), /EXTM3U/);
  await assert.rejects(safePath(project.rootPath, "../secret"));
  const outside = path.join(directory, "outside");
  await fs.mkdir(outside);
  await fs.mkdir(path.join(project.rootPath, "exports"), { recursive: true });
  await fs.symlink(outside, path.join(project.rootPath, "exports", "escape"));
  await assert.rejects(safePath(project.rootPath, "exports/escape/file.mp4", true), /链接/);
  assert.equal((await fs.readdir(outside)).length, 0);
});

test("recovers interrupted proxy as failed without silently discarding source", async (t) => {
  const project = await initializeProject(await root(t));
  new MediaLibrary(project);
  const db = openDatabase(project.rootPath);
  db.prepare(`INSERT INTO media_items (id, project_id, name, original_path, width, height, duration, size_bytes, status, created_at, updated_at)
    VALUES ('interrupted', ?, 'video', 'assets/media/source.mp4', 100, 100, 1, 100, 'processing', 'now', 'now')`).run(project.id);
  db.close();
  const restored = new MediaLibrary(project);
  assert.equal(restored.list()[0].status, "failed");
  assert.match(restored.list()[0].error, /中断/);
  assert.equal(restored.list()[0].original_path, "assets/media/source.mp4");
});

test("stream supports full, byte, suffix, HEAD and invalid ranges", async (t) => {
  const file = path.join(await root(t), "proxy.mp4");
  await fs.writeFile(file, "0123456789");
  const get = (range, method = "GET") => mediaResponse(file, new Request("http://local/proxy", { method, headers: range ? { range } : {} }));
  assert.equal(await (await get()).text(), "0123456789");
  const part = await get("bytes=2-5");
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(await part.text(), "2345");
  assert.equal(await (await get("bytes=-3")).text(), "789");
  assert.equal((await get("bytes=100-")).status, 416);
  assert.equal((await get("bytes=0-1,3-4")).status, 416);
  assert.equal(await (await get(null, "HEAD")).text(), "");
  assert.equal((await get(null, "POST")).status, 405);
});

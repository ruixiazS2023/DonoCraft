const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { initializeProject, createShot, openDatabase } = require("./project-store.cjs");
const { defineProvider } = require("./generation-provider.cjs");
const { JobQueue } = require("./job-queue.cjs");
const { ImageArtifactLibrary } = require("./image-artifact-library.cjs");

async function until(check) {
  for (let i = 0; i < 100; i++) { const value = check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 10)); }
  assert.fail("Image artifact job did not finish");
}

test("registers a generated image inside the project and verifies previews", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-image-artifact-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const shot = createShot(project, { title: "测试镜头" });
  const source = path.join(root, "source.png");
  await fs.writeFile(source, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("image") ]));
  const library = new ImageArtifactLibrary(project, () => ({ width: 1536, height: 864 }));
  const provider = defineProvider({
    id: "image-test", displayName: "图片测试", model: "test-image-v1", sourceType: "generated", executionLocation: "remote",
    realGeneration: true, sendsAssets: false, kinds: ["image"], cost: { mode: "unknown" },
    run: async (input, context) => {
      const artifact = await library.registerGeneratedArtifact(source, { shotId: input.shotId, jobId: context.job.id, metadata: { provider: "image-test" } });
      return { artifactId: artifact.id };
    },
  });
  const queue = new JobQueue(project, { providers: [provider] });
  t.after(() => queue.stop());
  const id = queue.enqueue({ kind: "image", shot: shot.shotNumber, shotId: shot.id, script: "雨夜山门" });
  const job = await until(() => queue.list().find((item) => item.id === id && item.status === "succeeded"));
  assert.equal(job.artifactCount, 1);
  assert.match(job.artifactId, /^[\da-f-]{36}$/);
  const artifact = library.generatedArtifactForJob(id);
  assert.equal(artifact.width, 1536);
  assert.match(artifact.relativePath, new RegExp(`^exports/images/${shot.id}/`));
  const preview = await library.preview(artifact.id);
  assert.deepEqual(await fs.readFile(preview.file), await fs.readFile(source));
  assert.equal((await library.registerGeneratedArtifact(source, { shotId: shot.id, jobId: id })).id, artifact.id);
  await fs.appendFile(preview.file, "changed");
  await assert.rejects(library.preview(artifact.id), /已变化/);
});

test("adopting a generated image promotes it to a reusable project asset version", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-image-adoption-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const shot = createShot(project, { title: "首帧镜头" });
  const source = path.join(root, "source.png");
  await fs.writeFile(source, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("image") ]));
  const library = new ImageArtifactLibrary(project, () => ({ width: 1536, height: 864 }));
  const provider = defineProvider({
    id: "image-adoption-test", displayName: "图片采用测试", model: "test-image-v1", sourceType: "generated", executionLocation: "local",
    realGeneration: true, sendsAssets: false, kinds: ["image"], cost: { mode: "none" },
    run: async (input, context) => ({ artifactId: (await library.registerGeneratedArtifact(source, { shotId: input.shotId, jobId: context.job.id })).id }),
  });
  const queue = new JobQueue(project, { providers: [provider] });
  t.after(() => queue.stop());
  const id = queue.enqueue({ kind: "image", shot: shot.shotNumber, shotId: shot.id, script: "首帧" });
  await until(() => queue.list().find((item) => item.id === id && item.status === "succeeded"));
  const artifactId = queue.list()[0].artifactId;
  queue.select(id);
  const db = openDatabase(project.rootPath);
  const artifact = db.prepare("SELECT metadata_json FROM generation_artifacts WHERE id = ?").get(artifactId);
  const version = db.prepare("SELECT a.id AS assetId, v.id AS versionId, v.relative_path AS relativePath FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE a.project_id = ? AND a.asset_type = 'reference'").get(project.id);
  db.close();
  assert.ok(version);
  assert.match(version.relativePath, /^\.donocraft\/references\//);
  assert.deepEqual(JSON.parse(artifact.metadata_json).continuityAsset, { assetId: version.assetId, versionId: version.versionId });
  assert.ok(await fs.stat(path.join(project.rootPath, version.relativePath)));
});

test("registers project-scoped generated images without a shot", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-project-image-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const source = path.join(root, "source.png");
  await fs.writeFile(source, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("image") ]));
  const library = new ImageArtifactLibrary(project, () => ({ width: 1024, height: 1024 }));
  const provider = defineProvider({
    id: "image-test", displayName: "图片测试", model: "test-image-v1", sourceType: "generated", executionLocation: "remote",
    realGeneration: true, sendsAssets: false, kinds: ["image"], cost: { mode: "unknown" },
    run: async (input, context) => ({ artifactId: (await library.registerGeneratedArtifact(source, { shotId: input.shotId, jobId: context.job.id })).id }),
  });
  const queue = new JobQueue(project, { providers: [provider] });
  t.after(() => queue.stop());
  const id = queue.enqueue({ scope: "project", kind: "image", shot: "PROJECT", name: "概念图", script: "古老山门" });
  await until(() => queue.list().find((item) => item.id === id && item.status === "succeeded"));
  const artifact = library.generatedArtifactForJob(id);
  assert.equal(artifact.shotId, null);
  assert.match(artifact.relativePath, /^exports\/images\/project\//);
});

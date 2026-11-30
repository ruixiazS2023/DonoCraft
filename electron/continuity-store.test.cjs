const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { initializeProject, createShot, openDatabase, setShotStatus } = require("./project-store.cjs");
const {
  createAsset,
  createAssetVersion,
  setAssetVersionLocked,
  setShotAssetReference,
  continuityState,
  snapshotOf,
  assetDetail,
} = require("./continuity-store.cjs");
const { JobQueue } = require("./job-queue.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-continuity-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return initializeProject(root);
}

async function until(check) {
  for (let index = 0; index < 100; index++) {
    if (check()) return;
    await delay(10);
  }
  assert.fail("Queue did not reach expected state");
}

test("creates versioned assets, binds exact versions and rejects cross-project IDs", async (t) => {
  const project = await fixture(t);
  const shot = createShot(project, { title: "白气初现" });
  const character = createAsset(project, shot.id, { type: "character", name: "郭大石", continuityNote: "深色圆领袍，左袖结霜" });
  assert.equal(character.latestVersion.version, 1);
  assert.equal(continuityState(project, shot.id).references[0].versionId, character.latestVersion.id);
  assert.throws(() => createAsset(project, shot.id, { type: "character", name: "郭大石", continuityNote: "重复" }), /已存在/);

  const version = createAssetVersion(project, shot.id, character.id, { continuityNote: "深色圆领袍，左袖白气更明显" });
  assert.equal(version.version, 2);
  setAssetVersionLocked(project, version.id, true);
  const state = continuityState(project, shot.id);
  assert.equal(state.assets[0].versionCount, 2);
  assert.equal(state.references[0].locked, true);

  const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-continuity-other-test-"));
  t.after(() => fs.rm(otherRoot, { recursive: true, force: true }));
  const other = await initializeProject(otherRoot);
  const otherShot = createShot(other, { title: "另一个项目" });
  assert.throws(() => setShotAssetReference(other, otherShot.id, character.id, version.id), /不属于当前项目/);
  assert.throws(() => setAssetVersionLocked(other, version.id, false), /不属于当前项目/);
});

test("does not impose categories or cross-shot matching on selected references", async (t) => {
  const project = await fixture(t);
  const first = createShot(project, { title: "东市长街" });
  const second = createShot(project, { title: "白气出现" });
  const character = createAsset(project, first.id, { type: "character", name: "郭大石", continuityNote: "深色圆领袍" });
  const scene = createAsset(project, first.id, { type: "scene", name: "东市长街", continuityNote: "六月烈日，正午" });
  setShotAssetReference(project, second.id, character.id, character.latestVersion.id);
  setShotAssetReference(project, second.id, scene.id, scene.latestVersion.id);
  const nextCharacter = createAssetVersion(project, second.id, character.id, { continuityNote: "袖口已经结霜" });
  assert.deepEqual(continuityState(project, second.id).issues, []);

  const otherScene = createAsset(project, second.id, { type: "scene", name: "夜巷", continuityNote: "夜间灯笼光" });
  const blocked = continuityState(project, second.id, "image");
  assert.equal(blocked.summary.errors, 0);
  assert.deepEqual(blocked.issues, []);
  setShotAssetReference(project, second.id, otherScene.id, null);
  assert.equal(continuityState(project, second.id, "image").summary.errors, 0);
  assert.equal(continuityState(project, second.id).references.find((item) => item.assetId === character.id).versionId, nextCharacter.id);
});

test('asset history retains exact versions and reports their current shot usage without rebinding', async (t) => {
  const project = await fixture(t);
  const first = createShot(project, { title: '首镜' });
  const second = createShot(project, { title: '次镜' });
  const asset = createAsset(project, first.id, { type: 'prop', name: '皮箱', continuityNote: '旧说明' });
  setShotAssetReference(project, second.id, asset.id, asset.latestVersion.id);
  const next = createAssetVersion(project, first.id, asset.id, { continuityNote: '新说明' });
  setAssetVersionLocked(project, asset.latestVersion.id, true);
  const detail = assetDetail(project, asset.id);
  assert.deepEqual(detail.versions.map((version) => version.id), [next.id, asset.latestVersion.id]);
  assert.equal(detail.versions[1].locked, true);
  assert.equal(detail.versions[1].continuityNote, '旧说明');
  assert.deepEqual(detail.versions.map((version) => version.usages.map((usage) => usage.shotId)), [[first.id], [second.id]]);
  assert.equal(continuityState(project, first.id).references[0].versionId, next.id);
  const other = await fixture(t);
  assert.throws(() => assetDetail(other, asset.id), /不属于当前项目/);
  assert.throws(() => assetDetail(project, '../outside'), /资产编号/);
});
test('project assets and new versions can be created before shots and stay unbound', async (t) => {
  const project = await fixture(t);
  const asset = createAsset(project, null, { type: 'scene', name: '车站', continuityNote: '夜间' });
  const version = createAssetVersion(project, null, asset.id, { continuityNote: '清晨' });
  assert.equal(version.version, 2);
  assert.ok(assetDetail(project, asset.id).versions.every((item) => item.usages.length === 0));
  const shot = createShot(project, { title: '首镜' });
  assert.equal(continuityState(project, shot.id).references.length, 0);
  setShotAssetReference(project, shot.id, asset.id, version.id);
  assert.equal(continuityState(project, shot.id).references[0].versionId, version.id);
  const other = await fixture(t);
  assert.throws(() => createAssetVersion(other, null, asset.id, { continuityNote: '' }), /不属于当前项目/);
  assert.throws(() => createAsset(project, undefined, { type: 'prop', name: '无效引用', continuityNote: '' }), /镜头编号/);
});

test("generation snapshots make changed references stale and reopen approved shots", async (t) => {
  const project = await fixture(t);
  const shot = createShot(project, { title: "第一口白气" });
  const character = createAsset(project, shot.id, { type: "character", name: "郭大石", continuityNote: "左袖冒白气" });
  const scene = createAsset(project, shot.id, { type: "scene", name: "东市长街", continuityNote: "六月烈日" });
  const initial = continuityState(project, shot.id, "image");
  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => queue.stop());
  const imageId = queue.enqueue({ kind: "image", shot: shot.shotNumber, script: "白气初现", assetRefs: snapshotOf(initial.references) });
  await until(() => queue.versions("image", shot.shotNumber)[0].status === "succeeded");
  queue.select(imageId);
  const db = openDatabase(project.rootPath);
  db.prepare("UPDATE generation_jobs SET provider = 'seedance-test', source_type = 'generated', execution_location = 'remote' WHERE id = ?").run(imageId);
  db.close();
  assert.equal(continuityState(project, shot.id, "video").summary.errors, 0);

  setShotStatus(project, shot.id, "approved");
  createAssetVersion(project, shot.id, character.id, { continuityNote: "左袖结出更厚白霜" });
  const stale = continuityState(project, shot.id, "video");
  assert.ok(stale.issues.some((item) => item.code === "image-assets-outdated"));
  assert.equal(stale.shot.status, "changes_requested");
  assert.equal(stale.references.length, 2);
  assert.equal(scene.latestVersion.version, 1);

  setShotStatus(project, shot.id, "approved");
  createAsset(project, shot.id, { type: "prop", name: "深红漆木匣", continuityNote: "封蜡完整" });
  assert.equal(continuityState(project, shot.id).shot.status, "changes_requested");
});

test("video-only providers can generate and review without a selected image version", async (t) => {
  const project = await fixture(t);
  const shot = createShot(project, { title: "直接视频生成" });
  createAsset(project, shot.id, { type: "character", name: "旅人", continuityNote: "深色风衣" });
  const videoState = continuityState(project, shot.id, "video", { requiresImage: false });
  assert.equal(videoState.requiresImage, false);
  assert.equal(videoState.issues.some((item) => item.code === "image-version-missing"), false);
  assert.equal(videoState.summary.errors, 0);
  const reviewState = continuityState(project, shot.id, "review", { requiresImage: false });
  assert.equal(reviewState.issues.some((item) => item.code === "image-version-missing"), false);
  assert.equal(reviewState.issues.some((item) => item.code === "video-version-missing"), true);
});

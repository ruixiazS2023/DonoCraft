const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { AssetReferenceLibrary, MAX_IMAGE_BYTES, inspectImageBuffer } = require("./asset-reference-library.cjs");
const { continuityState, createAsset, listAssets, snapshotOf } = require("./continuity-store.cjs");
const { JobQueue } = require("./job-queue.cjs");
const { runTool } = require("./media-library.cjs");
const { createShot, initializeProject, openDatabase, openProject } = require("./project-store.cjs");

const fixtureImage = path.join(__dirname, "fixtures", "reference.png");

test("direct image selection binds a neutral snapshot and can generate video without asset setup", async (t) => {
  const { project, source } = await fixture(t);
  const shot = createShot(project, { title: "直接选图" });
  const library = new AssetReferenceLibrary(project);
  const imported = await library.importAssets([source], { type: "reference" }, { shotId: shot.id });
  assert.equal(imported.failures.length, 0);
  const state = continuityState(project, shot.id, "video");
  assert.deepEqual(state.issues, []);
  assert.equal(state.references.length, 1);
  assert.equal(state.references[0].type, "reference");
  await fs.unlink(source);
  const preview = await library.preview(state.references[0].versionId);
  assert.ok(preview.file.includes("/.donocraft/references/"));
  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => queue.stop());
  const id = queue.enqueue({ kind: "video", shot: shot.shotNumber, script: "直接选图生成视频", assetRefs: snapshotOf(state.references) });
  assert.equal(queue.list().find((job) => job.id === id).assetRefs[0].image.sha256, state.references[0].image.sha256);
  const reopened = new AssetReferenceLibrary(await openProject(project.rootPath));
  assert.equal((await reopened.preview(state.references[0].versionId)).sha256, preview.sha256);
});

test("batch import preserves image file identity, disambiguates names and isolates invalid files", async (t) => {
  const { parent, project, source } = await fixture(t);
  const bad = path.join(parent, "broken.png");
  await fs.writeFile(bad, "not an image");
  const library = new AssetReferenceLibrary(project);
  const result = await library.importAssets([source, bad, source], { type: "scene" });
  assert.deepEqual(result.assets.map((asset) => asset.name), ["reference", "reference (2)"]);
  assert.deepEqual(result.assets.map((asset) => asset.fileName), ["reference.png", "reference (2).png"]);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].name, "broken.png");
  for (const asset of result.assets) {
    assert.equal(asset.type, "scene");
    assert.equal(asset.versionCount, 1);
    assert.equal(asset.latestVersion.version, 1);
    assert.equal(asset.latestVersion.image.width, 1920);
    assert.ok((await library.preview(asset.latestVersion.id)).file.includes("assets/scenes/"));
  }
  assert.equal(listAssets(project).length, 3);
  assert.equal((await fs.readdir(path.join(project.rootPath, "assets", "scenes"))).length, 2);
  assert.ok(await fs.stat(source));
  assert.equal(library.isImporting(), false);
});

test("named image card keeps its description and failed creation leaves no empty card", async (t) => {
  const { project, source } = await fixture(t);
  const library = new AssetReferenceLibrary(project);
  const input = { type: "character", name: "旅人设定", continuityNote: "黑色长发\n灰色外套" };
  const result = await library.importAssets([source], input);
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0].name, input.name);
  assert.equal(result.assets[0].fileName, null);
  assert.equal(result.assets[0].latestVersion.continuityNote, input.continuityNote);
  const duplicate = await library.importAssets([source], input);
  assert.equal(duplicate.assets.length, 0);
  assert.match(duplicate.failures[0].error, /名称已存在/);
  assert.equal(listAssets(project).length, 2);
  const files = await fs.readdir(path.join(project.rootPath, "assets", "characters"));
  assert.deepEqual(files, [result.assets[0].id]);
});

test("previews legacy generated character assets kept under the references folder", async (t) => {
  const { project, source } = await fixture(t);
  const library = new AssetReferenceLibrary(project);
  const imported = await library.importAssets([source], { type: "character", name: "旧生成角色" });
  const version = imported.assets[0].latestVersion;
  const db = openDatabase(project.rootPath);
  const row = db.prepare("SELECT relative_path, metadata_json FROM asset_versions WHERE id = ?").get(version.id);
  const legacyPath = `.donocraft/references/${imported.assets[0].id}/${version.id}/reference.png`;
  await fs.mkdir(path.dirname(path.join(project.rootPath, legacyPath)), { recursive: true });
  await fs.rename(path.join(project.rootPath, row.relative_path), path.join(project.rootPath, legacyPath));
  const metadata = { ...JSON.parse(row.metadata_json), assetTarget: { type: "character", entityId: "legacy", view: "front" } };
  db.prepare("UPDATE asset_versions SET relative_path = ?, metadata_json = ? WHERE id = ?").run(legacyPath, JSON.stringify(metadata), version.id);
  db.close();

  const preview = await library.preview(version.id);
  assert.equal(preview.mimeType, "image/png");
  assert.equal(preview.sizeBytes, (await fs.stat(path.join(project.rootPath, legacyPath))).size);
});

test("batch import validates input, serializes imports and aborts writes after project switch", async (t) => {
  const { project, shot, asset, source } = await fixture(t);
  let switched = false;
  let checkedLock = false;
  const library = new AssetReferenceLibrary(project, { afterCopy: async () => {
    assert.equal(library.isImporting(), true);
    await assert.rejects(library.importFile(source, shot.id, asset.id), /正在导入/);
    await assert.rejects(library.importAssets([source], { type: "scene" }), /正在导入/);
    checkedLock = true;
    switched = true;
  } });
  await assert.rejects(library.importAssets([], { type: "scene" }), /1 至 100/);
  await assert.rejects(library.importAssets(Array(101).fill(source), { type: "scene" }), /1 至 100/);
  await assert.rejects(library.importAssets([source], { type: "invalid" }), /资产类型/);
  await assert.rejects(library.importAssets([source], { type: "scene", name: "" }), /资产名称/);
  await assert.rejects(library.importAssets([source, source], { type: "scene", name: "名称" }), /请选择一张/);
  const result = await library.importAssets([source, source], { type: "scene" }, { assertCurrent: () => {
    if (switched) throw new Error("项目已切换");
  } });
  assert.equal(checkedLock, true);
  assert.equal(result.assets.length, 0);
  assert.equal(result.failures.length, 2);
  assert.equal(listAssets(project).length, 1);
  assert.deepEqual(await fs.readdir(path.join(project.rootPath, "assets", "scenes")), []);
  assert.equal(library.isImporting(), false);
});

async function fixture(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-reference-test-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, "project");
  const project = await initializeProject(root);
  const shot = createShot(project, { title: "参考图镜头" });
  const asset = createAsset(project, shot.id, { type: "character", name: "旅人", continuityNote: "深色风衣" });
  const source = path.join(parent, "reference.png");
  await fs.copyFile(fixtureImage, source);
  return { parent, root, project, shot, asset, source };
}

test("imports a project-owned immutable reference version and retains it in generation snapshots", async (t) => {
  const { project, shot, asset, source } = await fixture(t);
  const library = new AssetReferenceLibrary(project);
  assert.equal(continuityState(project, shot.id).references[0].image, null);
  const version = await library.importFile(source, shot.id, asset.id);
  assert.equal(version.version, 2);
  assert.equal(version.image.width, 1920);
  assert.equal(version.image.height, 1080);
  assert.equal(version.image.format, "png");
  assert.match(version.image.sha256, /^[\da-f]{64}$/);

  const state = continuityState(project, shot.id);
  assert.equal(state.references[0].versionId, version.id);
  assert.deepEqual(snapshotOf(state.references)[0].image, version.image);
  const preview = await library.preview(version.id);
  assert.equal(preview.sizeBytes, (await fs.stat(source)).size);
  assert.ok(preview.file.startsWith(await fs.realpath(project.rootPath)));

  const db = openDatabase(project.rootPath);
  const row = db.prepare("SELECT relative_path, metadata_json FROM asset_versions WHERE id = ?").get(version.id);
  db.close();
  assert.match(row.relative_path, new RegExp(`^assets/characters/${asset.id}/${version.id}/reference\\.png$`));
  assert.equal(row.relative_path.includes(source), false);
  assert.equal(JSON.stringify(row).includes(path.dirname(source)), false);

  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => queue.stop());
  queue.enqueue({ kind: "image", shot: shot.shotNumber, script: "旅人入画", assetRefs: snapshotOf(state.references) });
  assert.equal(queue.list()[0].assetRefs[0].image.sha256, version.image.sha256);

  const handle = await fs.open(preview.file, "r+");
  await handle.write(Buffer.from([0]), 0, 1, 0);
  await handle.close();
  await assert.rejects(library.preview(version.id), /不存在/);
});

test("rejects disguised, malformed, linked, oversized and unstable source files", async (t) => {
  const { parent, project, shot, asset, source } = await fixture(t);
  const library = new AssetReferenceLibrary(project);

  const disguised = path.join(parent, "disguised.jpg");
  await fs.copyFile(source, disguised);
  await assert.rejects(library.importFile(disguised, shot.id, asset.id), /扩展名与文件内容不一致/);

  const malformed = path.join(parent, "malformed.png");
  await fs.writeFile(malformed, Buffer.from("not an image"));
  await assert.rejects(library.importFile(malformed, shot.id, asset.id), /损坏或格式不受支持/);

  const linked = path.join(parent, "linked.png");
  await fs.symlink(source, linked);
  await assert.rejects(library.importFile(linked, shot.id, asset.id), /非空独立文件/);

  const hardSource = path.join(parent, "hard-source.png");
  const hardLinked = path.join(parent, "hard-linked.png");
  await fs.copyFile(source, hardSource);
  await fs.link(hardSource, hardLinked);
  await assert.rejects(library.importFile(hardLinked, shot.id, asset.id), /非空独立文件/);

  const oversized = path.join(parent, "oversized.png");
  await fs.writeFile(oversized, Buffer.alloc(1));
  await fs.truncate(oversized, MAX_IMAGE_BYTES + 1);
  await assert.rejects(library.importFile(oversized, shot.id, asset.id), /不超过 25 MB/);

  const unstable = path.join(parent, "unstable.png");
  await fs.copyFile(source, unstable);
  const unstableLibrary = new AssetReferenceLibrary(project, { afterCopy: (selected) => fs.appendFile(selected, Buffer.from([0])) });
  await assert.rejects(unstableLibrary.importFile(unstable, shot.id, asset.id), /复制过程中发生变化/);
  assert.equal(continuityState(project, shot.id).assets[0].versionCount, 1);
});

test("checks image dimensions and PNG integrity before registration", async (t) => {
  const { parent, source } = await fixture(t);
  const valid = await fs.readFile(source);
  const corrupt = Buffer.from(valid);
  corrupt[40] ^= 0xff;
  assert.throws(() => inspectImageBuffer(corrupt, ".png"), /损坏或格式不受支持/);

  const extreme = Buffer.from(valid);
  extreme.writeUInt32BE(16385, 16);
  let crc = 0xffffffff;
  for (const byte of extreme.subarray(12, 29)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  extreme.writeUInt32BE((crc ^ 0xffffffff) >>> 0, 29);
  const extremePath = path.join(parent, "extreme.png");
  await fs.writeFile(extremePath, extreme);
  assert.throws(() => inspectImageBuffer(extreme, ".png"), /尺寸无效/);
});

test("recognizes decoded JPEG and WebP content instead of trusting extensions", async (t) => {
  const { parent } = await fixture(t);
  const jpeg = path.join(parent, "reference.jpeg");
  const webp = path.join(parent, "reference.webp");
  await runTool("ffmpeg", ["-v", "error", "-i", fixtureImage, "-frames:v", "1", jpeg]);
  await fs.writeFile(webp, Buffer.from("UklGRjgAAABXRUJQVlA4ICwAAACwAQCdASoCAAIAAgA0JQBOgCHe08gAAM45sd06giKt8x9VU9fjcrSaOUAAAA==", "base64"));
  assert.deepEqual(inspectImageBuffer(await fs.readFile(jpeg), ".jpeg"), {
    width: 1920, height: 1080, format: "jpeg", mimeType: "image/jpeg",
  });
  assert.deepEqual(inspectImageBuffer(await fs.readFile(webp), ".webp"), {
    width: 2, height: 2, format: "webp", mimeType: "image/webp",
  });
});

test("isolates project IDs and resolves relative references after project relocation", async (t) => {
  const { parent, root, project, shot, asset, source } = await fixture(t);
  const library = new AssetReferenceLibrary(project);
  const version = await library.importFile(source, shot.id, asset.id);

  const otherRoot = path.join(parent, "other-project");
  const other = await initializeProject(otherRoot);
  const otherShot = createShot(other, { title: "另一个项目" });
  const otherLibrary = new AssetReferenceLibrary(other);
  await assert.rejects(otherLibrary.preview(version.id), /不存在/);
  await assert.rejects(otherLibrary.importFile(source, otherShot.id, asset.id), /不属于当前项目/);

  const movedRoot = path.join(parent, "moved-project");
  await fs.rename(root, movedRoot);
  const moved = await openProject(movedRoot);
  const relocatedPreview = await new AssetReferenceLibrary(moved).preview(version.id);
  assert.ok(relocatedPreview.file.startsWith(await fs.realpath(movedRoot)));
  assert.equal((await fs.stat(relocatedPreview.file)).size, relocatedPreview.sizeBytes);
});

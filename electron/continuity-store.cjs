const crypto = require("node:crypto");
const path = require("node:path");
const { openDatabase } = require("./project-store.cjs");

const ASSET_TYPES = ["character", "scene", "prop", "effect", "reference"];
const REFERENCE_USAGES = ["general", "subject", "identity", "scene", "composition", "style"];
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;

function assertUuid(value, label) {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) throw new Error(`无效${label}`);
  return value;
}

function cleanText(value, label, maxLength, required = true, multiline = false) {
  const result = typeof value === "string" ? value.trim() : "";
  const invalidControl = multiline ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/ : /[\u0000-\u001f\u007f]/;
  if ((required && !result) || result.length > maxLength || invalidControl.test(result)) {
    throw new Error(`${label}需要为${required ? ` 1—${maxLength}` : `不超过 ${maxLength}`} 个可见字符`);
  }
  return result;
}

function withDatabase(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id)) throw new Error("项目数据库不匹配");
    return operation(db);
  } finally {
    db.close();
  }
}

function parseMetadata(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizeAssetRow(row) {
  const metadata = parseMetadata(row.metadata_json);
  const original = parseMetadata(row.initial_metadata_json).sourceFileName;
  return {
    id: row.id,
    type: row.asset_type,
    name: row.name,
    fileName: typeof original === "string" ? row.name + path.extname(original) : null,
    versionCount: row.version_count,
    latestVersion: {
      id: row.version_id,
      version: row.version,
      continuityNote: typeof metadata.continuityNote === "string" ? metadata.continuityNote : "",
      locked: Boolean(row.is_locked),
      createdAt: row.version_created_at,
      image: normalizeReferenceImage(metadata.referenceImage, row.relative_path),
    },
  };
}

function listAssetsInDatabase(db, projectId) {
  return db.prepare(`
    SELECT a.id, a.asset_type, a.name,
      v.id AS version_id, v.version, v.relative_path, v.metadata_json, v.is_locked, v.created_at AS version_created_at,
      (SELECT metadata_json FROM asset_versions original WHERE original.asset_id = a.id AND original.version = 1) AS initial_metadata_json,
      (SELECT count(*) FROM asset_versions versions WHERE versions.asset_id = a.id) AS version_count
    FROM assets a
    JOIN asset_versions v ON v.id = (
      SELECT latest.id FROM asset_versions latest WHERE latest.asset_id = a.id ORDER BY latest.version DESC LIMIT 1
    )
    WHERE a.project_id = ?
    ORDER BY CASE a.asset_type WHEN 'character' THEN 0 WHEN 'scene' THEN 1 WHEN 'prop' THEN 2 ELSE 3 END,
      a.name COLLATE NOCASE
  `).all(projectId).map(normalizeAssetRow);
}

function listAssets(project) {
  return withDatabase(project, (db) => listAssetsInDatabase(db, project.id));
}

function assetDetail(project, assetId) {
  assertUuid(assetId, '资产编号');
  return withDatabase(project, (db) => {
    const asset = listAssetsInDatabase(db, project.id).find((item) => item.id === assetId);
    if (!asset) throw new Error('资产不存在或不属于当前项目');
    const usages = db.prepare(`SELECT r.asset_version_id AS versionId, s.id AS shotId,
      s.shot_number AS shotNumber, s.title, s.status FROM shot_asset_refs r
      JOIN shots s ON s.id = r.shot_id AND s.project_id = r.project_id
      WHERE r.project_id = ? AND r.asset_id = ? ORDER BY s.shot_number`).all(project.id, assetId);
    const versions = db.prepare('SELECT * FROM asset_versions WHERE asset_id = ? ORDER BY version DESC').all(assetId).map((row) => {
      const metadata = parseMetadata(row.metadata_json);
      return { id: row.id, version: row.version, continuityNote: typeof metadata.continuityNote === 'string' ? metadata.continuityNote : '',
        locked: Boolean(row.is_locked), createdAt: row.created_at,
        image: normalizeReferenceImage(metadata.referenceImage, row.relative_path),
        usages: usages.filter((usage) => usage.versionId === row.id) };
    });
    return { asset, versions };
  });
}

function getShot(db, projectId, shotId) {
  const shot = db.prepare(`SELECT id, shot_number AS shotNumber, title, status
    FROM shots WHERE id = ? AND project_id = ?`).get(assertUuid(shotId, "镜头编号"), projectId);
  if (!shot) throw new Error("镜头不存在或不属于当前项目");
  return shot;
}

function normalizeReferenceImage(value, relativePath) {
  const mimeTypes = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
  if (!relativePath || !value || typeof value !== "object" ||
      !["png", "jpeg", "webp"].includes(value.format) ||
      value.mimeType !== mimeTypes[value.format] ||
      !Number.isInteger(value.width) || value.width < 1 || value.width > 16384 ||
      !Number.isInteger(value.height) || value.height < 1 || value.height > 16384 ||
      value.width * value.height > 100_000_000 ||
      !Number.isSafeInteger(value.sizeBytes) || value.sizeBytes < 1 || value.sizeBytes > 25 * 1024 * 1024 ||
      !/^[\da-f]{64}$/i.test(value.sha256 || "")) return null;
  return {
    format: value.format,
    mimeType: value.mimeType,
    width: value.width,
    height: value.height,
    sizeBytes: value.sizeBytes,
    sha256: value.sha256.toLowerCase(),
  };
}

function referencesInDatabase(db, projectId, shotId) {
  return db.prepare(`
    SELECT r.asset_id, r.asset_version_id, r.usage, a.asset_type, a.name,
      v.version, v.relative_path, v.metadata_json, v.is_locked
    FROM shot_asset_refs r
    JOIN assets a ON a.id = r.asset_id AND a.project_id = r.project_id
    JOIN asset_versions v ON v.id = r.asset_version_id AND v.asset_id = r.asset_id
    WHERE r.project_id = ? AND r.shot_id = ?
    ORDER BY CASE a.asset_type WHEN 'character' THEN 0 WHEN 'scene' THEN 1 WHEN 'prop' THEN 2 ELSE 3 END,
      a.name COLLATE NOCASE
  `).all(projectId, shotId).map((row) => {
    const metadata = parseMetadata(row.metadata_json);
    return {
      assetId: row.asset_id,
      versionId: row.asset_version_id,
      usage: REFERENCE_USAGES.includes(row.usage) ? row.usage : "general",
      type: row.asset_type,
      name: row.name,
      version: row.version,
      continuityNote: typeof metadata.continuityNote === "string" ? metadata.continuityNote : "",
      locked: Boolean(row.is_locked),
      image: normalizeReferenceImage(metadata.referenceImage, row.relative_path),
    };
  });
}

function touchProject(db, projectId, now) {
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, projectId);
}

function markApprovedShotStale(db, projectId, shotId, now) {
  db.prepare(`UPDATE shots SET status = 'changes_requested', updated_at = ?
    WHERE id = ? AND project_id = ? AND status = 'approved'`).run(now, shotId, projectId);
}

function normalizeAssetInput(input) {
  const type = input?.type;
  if (!ASSET_TYPES.includes(type)) throw new Error("无效资产类型");
  const name = cleanText(input?.name, "资产名称", 80);
  const continuityNote = cleanText(input?.continuityNote, "连续性说明", 1000, false, true);
  return { type, name, continuityNote };
}

function createAsset(project, shotId, input, { reference, uniqueName = false } = {}) {
  let { type, name, continuityNote } = normalizeAssetInput(input);
  const image = reference && normalizeReferenceImage(reference.image, reference.relativePath);
  if (reference && (!image || typeof reference.relativePath !== "string")) throw new Error("无效参考图版本");
  const id = reference ? assertUuid(reference.assetId, "资产编号") : crypto.randomUUID();
  const versionId = reference ? assertUuid(reference.id, "资产版本编号") : crypto.randomUUID();
  return withDatabase(project, (db) => db.transaction(() => {
    if (shotId !== null) getShot(db, project.id, shotId);
    if (type !== "reference" && db.prepare("SELECT count(*) AS n FROM assets WHERE project_id = ? AND asset_type != 'reference'").get(project.id).n >= 200) {
      throw new Error("单个项目最多 200 个连续性资产");
    }
    if (shotId !== null && db.prepare("SELECT count(*) AS n FROM shot_asset_refs WHERE project_id = ? AND shot_id = ?").get(project.id, shotId).n >= 12) {
      throw new Error("每个镜头最多选择 12 张参考图");
    }
    const existingName = db.prepare("SELECT id FROM assets WHERE project_id = ? AND asset_type = ? AND lower(name) = lower(?)");
    const baseName = name;
    for (let index = 2; existingName.get(project.id, type, name); index++) {
      if (!uniqueName) throw new Error("同类型资产名称已存在");
      const suffix = ` (${index})`;
      name = baseName.slice(0, 80 - suffix.length) + suffix;
    }
    const now = new Date().toISOString();
    db.prepare("INSERT INTO assets (id, project_id, asset_type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, project.id, type, name, now, now);
    db.prepare(`INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at)
      VALUES (?, ?, 1, ?, ?, ?)`).run(versionId, id, reference?.relativePath || "", JSON.stringify({ continuityNote,
        ...(image ? { referenceImage: image } : {}), ...(reference?.sourceFileName ? { sourceFileName: reference.sourceFileName } : {}) }), now);
    if (shotId !== null) db.prepare(`INSERT INTO shot_asset_refs (project_id, shot_id, asset_id, asset_version_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(project.id, shotId, id, versionId, now, now);
    markApprovedShotStale(db, project.id, shotId, now);
    touchProject(db, project.id, now);
    return listAssetsInDatabase(db, project.id).find((asset) => asset.id === id);
  })());
}

function createAssetVersion(project, shotId, assetId, input) {
  const continuityNote = cleanText(input?.continuityNote, "连续性说明", 1000, false, true);
  assertUuid(assetId, "资产编号");
  return withDatabase(project, (db) => db.transaction(() => {
    if (shotId !== null) getShot(db, project.id, shotId);
    const asset = db.prepare("SELECT id FROM assets WHERE id = ? AND project_id = ?").get(assetId, project.id);
    if (!asset) throw new Error("资产不存在或不属于当前项目");
    const version = db.prepare("SELECT coalesce(max(version), 0) + 1 AS value FROM asset_versions WHERE asset_id = ?").get(assetId).value;
    if (version > 1000) throw new Error("单个资产最多 1000 个版本");
    const versionId = crypto.randomUUID();
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at)
      VALUES (?, ?, ?, '', ?, ?)`).run(versionId, assetId, version, JSON.stringify({ continuityNote }), now);
    if (shotId !== null) db.prepare(`INSERT INTO shot_asset_refs (project_id, shot_id, asset_id, asset_version_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(shot_id, asset_id) DO UPDATE SET asset_version_id = excluded.asset_version_id, updated_at = excluded.updated_at`)
      .run(project.id, shotId, assetId, versionId, now, now);
    db.prepare("UPDATE assets SET updated_at = ? WHERE id = ? AND project_id = ?").run(now, assetId, project.id);
    markApprovedShotStale(db, project.id, shotId, now);
    touchProject(db, project.id, now);
    return listAssetsInDatabase(db, project.id).find((item) => item.id === assetId).latestVersion;
  })());
}

function createReferenceVersion(project, shotId, assetId, reference) {
  assertUuid(assetId, "资产编号");
  assertUuid(reference?.id, "资产版本编号");
  const image = normalizeReferenceImage(reference?.image, reference?.relativePath);
  if (typeof reference?.relativePath !== "string" || !reference.relativePath || !image) {
    throw new Error("无效参考图版本");
  }
  return withDatabase(project, (db) => db.transaction(() => {
    if (shotId !== null) getShot(db, project.id, shotId);
    const asset = db.prepare("SELECT id FROM assets WHERE id = ? AND project_id = ?").get(assetId, project.id);
    if (!asset) throw new Error("资产不存在或不属于当前项目");
    const version = db.prepare("SELECT coalesce(max(version), 0) + 1 AS value FROM asset_versions WHERE asset_id = ?").get(assetId).value;
    if (version > 1000) throw new Error("单个资产最多 1000 个版本");
    const current = db.prepare(`SELECT v.metadata_json FROM shot_asset_refs r
      JOIN asset_versions v ON v.id = r.asset_version_id AND v.asset_id = r.asset_id
      WHERE r.project_id = ? AND r.shot_id = ? AND r.asset_id = ?`).get(project.id, shotId, assetId) ||
      db.prepare("SELECT metadata_json FROM asset_versions WHERE asset_id = ? ORDER BY version DESC LIMIT 1").get(assetId);
    const continuityNote = parseMetadata(current?.metadata_json).continuityNote;
    const metadata = { continuityNote: typeof continuityNote === "string" ? continuityNote : "", referenceImage: image };
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`).run(reference.id, assetId, version, reference.relativePath, JSON.stringify(metadata), now);
    if (shotId !== null) db.prepare(`INSERT INTO shot_asset_refs (project_id, shot_id, asset_id, asset_version_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(shot_id, asset_id) DO UPDATE SET asset_version_id = excluded.asset_version_id, updated_at = excluded.updated_at`)
      .run(project.id, shotId, assetId, reference.id, now, now);
    db.prepare("UPDATE assets SET updated_at = ? WHERE id = ? AND project_id = ?").run(now, assetId, project.id);
    markApprovedShotStale(db, project.id, shotId, now);
    touchProject(db, project.id, now);
    return listAssetsInDatabase(db, project.id).find((item) => item.id === assetId).latestVersion;
  })());
}

function setAssetVersionLocked(project, versionId, locked) {
  assertUuid(versionId, "资产版本编号");
  if (typeof locked !== "boolean") throw new Error("无效锁定状态");
  return withDatabase(project, (db) => db.transaction(() => {
    const version = db.prepare(`SELECT v.id, v.asset_id FROM asset_versions v
      JOIN assets a ON a.id = v.asset_id WHERE v.id = ? AND a.project_id = ?`).get(versionId, project.id);
    if (!version) throw new Error("资产版本不存在或不属于当前项目");
    if (locked) db.prepare("UPDATE asset_versions SET is_locked = 0 WHERE asset_id = ?").run(version.asset_id);
    db.prepare("UPDATE asset_versions SET is_locked = ? WHERE id = ?").run(locked ? 1 : 0, versionId);
    touchProject(db, project.id, new Date().toISOString());
    return { versionId, locked };
  })());
}

function setShotAssetReference(project, shotId, assetId, versionId, usage) {
  assertUuid(assetId, "资产编号");
  if (versionId !== null) assertUuid(versionId, "资产版本编号");
  if (usage !== undefined && !REFERENCE_USAGES.includes(usage)) throw new Error("参考用途无效");
  return withDatabase(project, (db) => db.transaction(() => {
    getShot(db, project.id, shotId);
    const asset = db.prepare("SELECT id FROM assets WHERE id = ? AND project_id = ?").get(assetId, project.id);
    if (!asset) throw new Error("资产不存在或不属于当前项目");
    const now = new Date().toISOString();
    if (versionId === null) {
      db.prepare("DELETE FROM shot_asset_refs WHERE project_id = ? AND shot_id = ? AND asset_id = ?")
        .run(project.id, shotId, assetId);
    } else {
      const version = db.prepare("SELECT id FROM asset_versions WHERE id = ? AND asset_id = ?").get(versionId, assetId);
      if (!version) throw new Error("资产版本与资产不匹配");
      const currentCount = db.prepare("SELECT count(*) AS n FROM shot_asset_refs WHERE project_id = ? AND shot_id = ?").get(project.id, shotId).n;
      const exists = db.prepare("SELECT 1 FROM shot_asset_refs WHERE project_id = ? AND shot_id = ? AND asset_id = ?").get(project.id, shotId, assetId);
      if (!exists && currentCount >= 20) throw new Error("单个镜头最多引用 20 个资产");
      const referenceUsage = usage || db.prepare("SELECT usage FROM shot_asset_refs WHERE project_id = ? AND shot_id = ? AND asset_id = ?")
        .get(project.id, shotId, assetId)?.usage || "general";
      db.prepare(`INSERT INTO shot_asset_refs (project_id, shot_id, asset_id, asset_version_id, usage, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(shot_id, asset_id) DO UPDATE SET asset_version_id = excluded.asset_version_id,
          usage = excluded.usage, updated_at = excluded.updated_at`)
        .run(project.id, shotId, assetId, versionId, referenceUsage, now, now);
    }
    markApprovedShotStale(db, project.id, shotId, now);
    touchProject(db, project.id, now);
    return referencesInDatabase(db, project.id, shotId);
  })());
}

function selectedJobInput(db, projectId, shot, kind) {
  const rows = db.prepare(`SELECT shot_id AS shotId, input_json FROM generation_jobs
    WHERE project_id = ? AND status = 'succeeded' AND selected_at IS NOT NULL
    ORDER BY selected_at DESC, rowid DESC`).all(projectId);
  for (const row of rows) {
    try {
      const input = JSON.parse(row.input_json);
      if (input.kind === kind && (row.shotId ? row.shotId === shot.id : input.shot === shot.shotNumber)) return input;
    } catch {}
  }
  return null;
}

function snapshotOf(references) {
  return references.map((reference) => ({
    assetId: reference.assetId,
    versionId: reference.versionId,
    usage: reference.usage,
    type: reference.type,
    name: reference.name,
    version: reference.version,
    continuityNote: reference.continuityNote,
    locked: reference.locked,
    image: reference.image,
  }));
}

function comparableRefs(value) {
  if (!Array.isArray(value)) return [];
  return value.filter((item) => item && typeof item.assetId === "string" && typeof item.versionId === "string")
    .map((item) => `${item.assetId}:${item.versionId}:${item.usage || "general"}:${item.image?.sha256 || "none"}`).sort();
}

function refsEqual(left, right) {
  const a = comparableRefs(left);
  const b = comparableRefs(right);
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function continuityState(project, shotId, mode = "assets", { requiresImage = true } = {}) {
  if (!["assets", "image", "video", "review"].includes(mode)) throw new Error("无效连续性检查模式");
  if (typeof requiresImage !== "boolean") throw new Error("无效连续性检查选项");
  return withDatabase(project, (db) => {
    const shot = getShot(db, project.id, shotId);
    const assets = listAssetsInDatabase(db, project.id);
    const references = referencesInDatabase(db, project.id, shot.id);
    const issues = [];
    const add = (severity, code, title, detail) => issues.push({ severity, code, title, detail });
    const needsGeneratedImage = requiresImage && !references.some((item) => item.image);

    const selectedImage = selectedJobInput(db, project.id, shot, "image");
    const selectedVideo = selectedJobInput(db, project.id, shot, "video");
    const currentSnapshot = snapshotOf(references);
    const checkSelected = (selected, label, severity) => {
      if (selected && !refsEqual(selected.assetRefs, currentSnapshot)) {
        add(severity, `${label}-assets-outdated`, `${label === "image" ? "图片首帧" : "视频"}资产引用已过期`,
          "当前镜头的资产版本已变化，请重新生成并选定新版本。");
      }
    };

    if (mode === "video") {
      if (needsGeneratedImage && !selectedImage) add("error", "image-version-missing", "尚未选择参考图片", "请选择本地图片，或选定一个图片首帧版本。");
      else if (needsGeneratedImage) checkSelected(selectedImage, "image", "error");
    } else if (mode === "review") {
      if (needsGeneratedImage && !selectedImage) add("error", "image-version-missing", "尚未选定图片首帧", "审核前需要选定图片首帧版本。");
      if (!selectedVideo) add("error", "video-version-missing", "尚未选定视频版本", "审核前需要选定视频版本。");
      if (needsGeneratedImage) checkSelected(selectedImage, "image", "error");
      checkSelected(selectedVideo, "video", "error");
      if (needsGeneratedImage && selectedImage && selectedVideo && !refsEqual(selectedImage.assetRefs, selectedVideo.assetRefs)) {
        add("error", "generation-assets-mismatch", "图片与视频使用了不同资产版本", "重新生成过期环节，使图片首帧和视频引用同一组资产版本。");
      }
    } else if (mode === "assets") {
      checkSelected(selectedImage, "image", "warning");
      checkSelected(selectedVideo, "video", "warning");
    }

    const summary = {
      errors: issues.filter((item) => item.severity === "error").length,
      warnings: issues.filter((item) => item.severity === "warning").length,
      infos: issues.filter((item) => item.severity === "info").length,
    };
    const revision = crypto.createHash("sha256").update(JSON.stringify({ shotId, mode, requiresImage, currentSnapshot, issues })).digest("hex");
    return { shot, assets, references, issues, summary, enabled: references.length > 0, requiresImage, revision };
  });
}

module.exports = {
  normalizeAssetInput,
  assetDetail,
  ASSET_TYPES,
  REFERENCE_USAGES,
  listAssets,
  createAsset,
  createAssetVersion,
  createReferenceVersion,
  setAssetVersionLocked,
  setShotAssetReference,
  continuityState,
  snapshotOf,
  refsEqual,
};

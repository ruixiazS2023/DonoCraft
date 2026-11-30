const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { openDatabase } = require("./project-store.cjs");
const { safePath } = require("./media-library.cjs");
const { createAsset, createReferenceVersion, normalizeAssetInput } = require("./continuity-store.cjs");

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_EDGE = 16384;
const MAX_IMAGE_PIXELS = 100_000_000;
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const formats = {
  ".png": { format: "png", extension: "png", mimeType: "image/png" },
  ".jpg": { format: "jpeg", extension: "jpg", mimeType: "image/jpeg" },
  ".jpeg": { format: "jpeg", extension: "jpg", mimeType: "image/jpeg" },
  ".webp": { format: "webp", extension: "webp", mimeType: "image/webp" },
};
const assetFolders = { character: "characters", scene: "scenes", prop: "props", effect: "effects", reference: "references" };

class AssetReferenceError extends Error {}

function invalidImage(message = "参考图文件损坏或格式不受支持") {
  throw new AssetReferenceError(message);
}

function assertDimensions(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > MAX_IMAGE_EDGE || height > MAX_IMAGE_EDGE || width * height > MAX_IMAGE_PIXELS) {
    invalidImage("参考图尺寸无效：最长边不能超过 16384 像素，总像素不能超过 1 亿");
  }
  return { width, height };
}

let crcTable;
function crc32(buffer, start, end) {
  if (!crcTable) {
    crcTable = Array.from({ length: 256 }, (_, value) => {
      let result = value;
      for (let bit = 0; bit < 8; bit++) result = (result >>> 1) ^ ((result & 1) ? 0xedb88320 : 0);
      return result >>> 0;
    });
  }
  let result = 0xffffffff;
  for (let index = start; index < end; index++) result = crcTable[(result ^ buffer[index]) & 0xff] ^ (result >>> 8);
  return (result ^ 0xffffffff) >>> 0;
}

function pngDimensions(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (buffer.length < 45 || !buffer.subarray(0, 8).equals(signature)) return null;
  let offset = 8;
  let dimensions;
  let hasImageData = false;
  let ended = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > buffer.length || crc32(buffer, offset + 4, dataEnd) !== buffer.readUInt32BE(dataEnd)) invalidImage();
    if (!dimensions) {
      if (type !== "IHDR" || length !== 13) invalidImage();
      const bitDepth = buffer[dataStart + 8];
      const colorType = buffer[dataStart + 9];
      const validDepths = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
      if (!validDepths[colorType]?.includes(bitDepth) || buffer[dataStart + 10] !== 0 ||
          buffer[dataStart + 11] !== 0 || ![0, 1].includes(buffer[dataStart + 12])) invalidImage();
      dimensions = assertDimensions(buffer.readUInt32BE(dataStart), buffer.readUInt32BE(dataStart + 4));
    } else if (type === "IHDR") invalidImage();
    if (type === "acTL") invalidImage("不支持动画 PNG，请选择静态 PNG、JPEG 或 WebP");
    if (type === "IDAT") hasImageData = true;
    if (type === "IEND") {
      if (length !== 0 || chunkEnd !== buffer.length) invalidImage();
      ended = true;
      break;
    }
    offset = chunkEnd;
  }
  if (!dimensions || !hasImageData || !ended) invalidImage();
  return dimensions;
}

function jpegDimensions(buffer) {
  if (buffer.length < 12 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
  if (buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) invalidImage();
  const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let offset = 2;
  let dimensions;
  while (offset < buffer.length - 2) {
    if (buffer[offset] !== 0xff) invalidImage();
    while (buffer[offset] === 0xff) offset++;
    const marker = buffer[offset++];
    if (marker === 0xd9) break;
    if (marker === 0xda) {
      if (!dimensions) invalidImage();
      return dimensions;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) invalidImage();
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) invalidImage();
    if (startOfFrame.has(marker)) {
      if (length < 8 || dimensions) invalidImage();
      dimensions = assertDimensions(buffer.readUInt16BE(offset + 5), buffer.readUInt16BE(offset + 3));
      if (buffer[offset + 7] < 1) invalidImage();
    }
    offset += length;
  }
  invalidImage();
}

function uint24LE(buffer, offset) {
  return buffer[offset] | (buffer[offset + 1] << 8) | (buffer[offset + 2] << 16);
}

function webpDimensions(buffer) {
  if (buffer.length < 20 || buffer.toString("ascii", 0, 4) !== "RIFF" || buffer.toString("ascii", 8, 12) !== "WEBP") return null;
  if (buffer.readUInt32LE(4) + 8 !== buffer.length) invalidImage();
  let offset = 12;
  let dimensions;
  let hasImageData = false;
  while (offset + 8 <= buffer.length) {
    const type = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buffer.length) invalidImage();
    if (type === "ANIM" || type === "ANMF") invalidImage("不支持动画 WebP，请选择静态 PNG、JPEG 或 WebP");
    if (type === "VP8X") {
      if (length !== 10 || (buffer[dataStart] & 0x02)) invalidImage("不支持动画 WebP，请选择静态 PNG、JPEG 或 WebP");
      dimensions = assertDimensions(uint24LE(buffer, dataStart + 4) + 1, uint24LE(buffer, dataStart + 7) + 1);
    } else if (type === "VP8 ") {
      if (length < 10 || buffer[dataStart + 3] !== 0x9d || buffer[dataStart + 4] !== 0x01 || buffer[dataStart + 5] !== 0x2a) invalidImage();
      const imageDimensions = assertDimensions(buffer.readUInt16LE(dataStart + 6) & 0x3fff, buffer.readUInt16LE(dataStart + 8) & 0x3fff);
      dimensions ||= imageDimensions;
      hasImageData = true;
    } else if (type === "VP8L") {
      if (length < 5 || buffer[dataStart] !== 0x2f) invalidImage();
      const bits = buffer.readUInt32LE(dataStart + 1);
      const imageDimensions = assertDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      dimensions ||= imageDimensions;
      hasImageData = true;
    }
    offset = dataEnd + (length % 2);
  }
  if (offset !== buffer.length || !dimensions || !hasImageData) invalidImage();
  return dimensions;
}

function inspectImageBuffer(buffer, extension) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) invalidImage();
  const expected = formats[String(extension).toLowerCase()];
  if (!expected) invalidImage("仅支持 PNG、JPEG 和 WebP 参考图");
  let detected;
  let dimensions;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    detected = formats[".png"];
    dimensions = pngDimensions(buffer);
  } else if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    detected = formats[".jpg"];
    dimensions = jpegDimensions(buffer);
  } else if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") {
    detected = formats[".webp"];
    dimensions = webpDimensions(buffer);
  } else invalidImage();
  if (detected.format !== expected.format) invalidImage("参考图扩展名与文件内容不一致");
  return { ...dimensions, format: detected.format, mimeType: detected.mimeType };
}

function sourceUnchanged(before, after) {
  return after.isFile() && after.nlink === 1 && before.dev === after.dev && before.ino === after.ino &&
    before.size === after.size && before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
}

function generatedArtifactPath(project, relativePath) {
  if (typeof relativePath !== "string" || path.isAbsolute(relativePath) || relativePath.includes("\\") || relativePath.includes("\0")) {
    throw new AssetReferenceError("生成图片路径无效");
  }
  const root = fs.realpathSync(project.rootPath);
  const file = path.resolve(root, relativePath);
  if (!file.startsWith(`${root}${path.sep}`)) throw new AssetReferenceError("生成图片路径无效");
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new AssetReferenceError("生成图片不存在");
  return { file, stat };
}

function generatedImageMetadata(artifact) {
  const formatByMime = { "image/png": "png", "image/jpeg": "jpeg", "image/webp": "webp" };
  const format = formatByMime[artifact.mime_type];
  if (!format || !Number.isInteger(artifact.width) || !Number.isInteger(artifact.height) ||
      artifact.width < 1 || artifact.height < 1 || artifact.width > MAX_IMAGE_EDGE || artifact.height > MAX_IMAGE_EDGE ||
      artifact.width * artifact.height > MAX_IMAGE_PIXELS || !Number.isSafeInteger(artifact.size_bytes) || artifact.size_bytes < 1 ||
      artifact.size_bytes > MAX_IMAGE_BYTES || !/^[\da-f]{64}$/i.test(artifact.sha256 || "")) {
    throw new AssetReferenceError("生成图片信息无效");
  }
  return { format, mimeType: artifact.mime_type, width: artifact.width, height: artifact.height, sizeBytes: artifact.size_bytes, sha256: artifact.sha256.toLowerCase() };
}

function parseMetadata(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

// A generated image is initially an output artifact. Promote it to a normal project asset
// before it can be referenced by a later node as a first frame or reference image.
function promoteGeneratedImageArtifact(db, project, artifactId) {
  const artifact = db.prepare(`SELECT id, shot_id, kind, source_type, relative_path, mime_type, width, height,
    size_bytes, sha256, metadata_json FROM generation_artifacts WHERE id = ? AND project_id = ?`).get(artifactId, project.id);
  if (!artifact || artifact.kind !== "image" || artifact.source_type !== "generated") throw new AssetReferenceError("生成图片产物不存在");
  let metadata = {};
  try { metadata = JSON.parse(artifact.metadata_json || "{}"); } catch { metadata = {}; }
  const existing = metadata.continuityAsset;
  if (existing && UUID_PATTERN.test(existing.assetId || "") && UUID_PATTERN.test(existing.versionId || "") &&
      db.prepare("SELECT 1 FROM asset_versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ? AND a.id = ? AND v.id = ?").get(project.id, existing.assetId, existing.versionId)) {
    const target = db.prepare('SELECT input_json FROM generation_jobs WHERE id = (SELECT job_id FROM generation_artifacts WHERE id = ?)').get(artifactId);
    const assetTarget = target && JSON.parse(target.input_json).assetTarget;
    if (assetTarget) require('./agent-production-store.cjs').adoptEntityImageInDb(db, project, assetTarget, existing);
    return existing;
  }
  const image = generatedImageMetadata(artifact);
  const { file, stat } = generatedArtifactPath(project, artifact.relative_path);
  if (stat.size !== artifact.size_bytes || hashFileSync(file) !== image.sha256) throw new AssetReferenceError("生成图片已变化");
  const job = db.prepare('SELECT input_json FROM generation_jobs WHERE id = (SELECT job_id FROM generation_artifacts WHERE id = ?)').get(artifactId);
  const target = job && JSON.parse(job.input_json).assetTarget;
  const previous = target && db.prepare(`SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id = a.id
    WHERE a.project_id = ? AND json_extract(v.metadata_json, '$.assetTarget.entityId') = ?
    AND json_extract(v.metadata_json, '$.assetTarget.view') = ? ORDER BY v.created_at DESC LIMIT 1`).get(project.id, target.entityId, target.view);
  const assetId = previous?.id || randomUUID();
  const versionId = randomUUID();
  const extension = image.format === "jpeg" ? "jpg" : image.format;
  // Generated project assets use the same typed folders as imported assets so the
  // strict preview protocol can verify their ownership from the path alone.
  const base = target?.type && target.type !== "reference"
    ? `assets/${assetFolders[target.type] || "references"}`
    : ".donocraft/references";
  const relativePath = `${base}/${assetId}/${versionId}/reference.${extension}`;
  const root = fs.realpathSync(project.rootPath);
  const destination = path.resolve(root, relativePath);
  if (!destination.startsWith(`${root}${path.sep}`)) throw new AssetReferenceError("参考图路径无效");
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  try {
    fs.copyFileSync(file, destination, fs.constants.COPYFILE_EXCL);
    const copied = fs.lstatSync(destination);
    if (!copied.isFile() || copied.isSymbolicLink() || copied.nlink !== 1 || copied.size !== artifact.size_bytes) throw new AssetReferenceError("生成图片复制失败");
    const shot = artifact.shot_id ? db.prepare("SELECT shot_number FROM shots WHERE id = ? AND project_id = ?").get(artifact.shot_id, project.id) : null;
    const baseName = target ? `${target.name} · ${require('../shared/production-assets.cjs').assetViews[target.view]}`.slice(0, 80) : `${shot?.shot_number || "项目"} · 首帧图片`;
    let name = baseName;
    for (let index = 2; db.prepare("SELECT 1 FROM assets WHERE project_id = ? AND asset_type = 'reference' AND lower(name) = lower(?)").get(project.id, name); index++) {
      const suffix = ` (${index})`;
      name = `${baseName.slice(0, 80 - suffix.length)}${suffix}`;
    }
    const now = new Date().toISOString();
    if (!previous) db.prepare("INSERT INTO assets (id, project_id, asset_type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(assetId, project.id, target?.type || 'reference', name, now, now);
    const version = db.prepare('SELECT COALESCE(MAX(version), 0) + 1 AS version FROM asset_versions WHERE asset_id = ?').get(assetId).version;
    db.prepare("INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(versionId, assetId, version, relativePath, JSON.stringify({ continuityNote: target?.description || "由生成图片候选登记", referenceImage: image, ...(target ? { assetTarget: target } : {}) }), now);
    if (target) require('./agent-production-store.cjs').adoptEntityImageInDb(db, project, target, { assetId, versionId });
    const nextMetadata = { ...metadata, continuityAsset: { assetId, versionId } };
    db.prepare("UPDATE generation_artifacts SET metadata_json = ? WHERE id = ? AND project_id = ?")
      .run(JSON.stringify(nextMetadata), artifact.id, project.id);
    return { assetId, versionId };
  } catch (error) {
    fs.rmSync(path.dirname(destination), { recursive: true, force: true });
    throw error;
  }
}

function hashFileSync(file) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(file));
  return hash.digest("hex");
}

function resolveGeneratedImageVersion(db, projectId, artifactId) {
  const row = db.prepare("SELECT metadata_json FROM generation_artifacts WHERE id = ? AND project_id = ? AND kind = 'image' AND source_type = 'generated'").get(artifactId, projectId);
  if (!row) return null;
  try {
    const value = JSON.parse(row.metadata_json || "{}").continuityAsset;
    if (!UUID_PATTERN.test(value?.assetId || "") || !UUID_PATTERN.test(value?.versionId || "")) return null;
    return db.prepare("SELECT a.id AS assetId, v.id AS versionId FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE a.project_id = ? AND a.id = ? AND v.id = ?").get(projectId, value.assetId, value.versionId) || null;
  } catch { return null; }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    fs.createReadStream(file).on("data", (chunk) => hash.update(chunk)).once("error", reject).once("end", () => resolve(hash.digest("hex")));
  });
}

class AssetReferenceLibrary {
  constructor(project, { verifyImage, afterCopy } = {}) {
    this.project = project;
    this.verifyImage = verifyImage;
    this.afterCopy = afterCopy;
    this.importing = false;
  }

  withDb(operation) {
    const db = openDatabase(this.project.rootPath);
    try {
      if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(this.project.id)) throw new Error("项目数据库不匹配");
      return operation(db);
    } finally { db.close(); }
  }

  assetContext(shotId, assetId) {
    if ((shotId !== null && !UUID_PATTERN.test(shotId)) || !UUID_PATTERN.test(assetId)) throw new AssetReferenceError("资产或镜头编号无效");
    return this.withDb((db) => {
      if (shotId !== null && !db.prepare("SELECT 1 FROM shots WHERE id = ? AND project_id = ?").get(shotId, this.project.id)) {
        throw new AssetReferenceError("镜头不存在或不属于当前项目");
      }
      const asset = db.prepare("SELECT id, asset_type FROM assets WHERE id = ? AND project_id = ?").get(assetId, this.project.id);
      if (!asset || !assetFolders[asset.asset_type]) throw new AssetReferenceError("资产不存在或不属于当前项目");
      const count = db.prepare("SELECT count(*) AS n FROM asset_versions WHERE asset_id = ?").get(assetId).n;
      if (count >= 1000) throw new AssetReferenceError("单个资产最多 1000 个版本");
      return asset;
    });
  }

  async importFile(source, shotId, assetId, { assertCurrent } = {}) {
    if (this.importing) throw new AssetReferenceError("正在导入参考图，请稍后再试");
    this.importing = true;
    try {
      return await this.copyImage(source, shotId, assetId, { assertCurrent });
    } finally {
      this.importing = false;
    }
  }

  async importAssets(sources, input, { assertCurrent, shotId = null } = {}) {
    if (this.importing) throw new AssetReferenceError("正在导入参考图，请稍后再试");
    if (!Array.isArray(sources) || !sources.length || sources.length > 100) throw new AssetReferenceError("每次可导入 1 至 100 张图片");
    const named = input?.name !== undefined;
    const normalized = normalizeAssetInput({ ...input, name: named ? input.name : "图片" });
    if (named && sources.length !== 1) throw new AssetReferenceError("一张资产卡请选择一张参考图");
    const result = { assets: [], failures: [] };
    this.importing = true;
    try {
      for (const source of sources) {
        const fileName = typeof source === "string" ? path.basename(source) : "未知文件";
        try {
          assertCurrent?.();
          const name = named ? normalized.name : path.parse(fileName).name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80) || "未命名";
          const asset = await this.copyImage(source, shotId, randomUUID(), {
            assertCurrent,
            assetInput: { ...normalized, name },
            uniqueName: !named,
            sourceFileName: named ? undefined : fileName,
          });
          result.assets.push(asset);
        } catch (error) {
          result.failures.push({ name: fileName, error: error instanceof AssetReferenceError ? error.message : "导入失败，请检查项目状态后重试" });
        }
      }
      return result;
    } finally {
      this.importing = false;
    }
  }

  async copyImage(source, shotId, assetId, { assertCurrent, assetInput, uniqueName, sourceFileName } = {}) {
    let destination;
    let copied = false;
    try {
      if (typeof source !== "string" || !source || source.length > 4096 || source.includes("\0")) invalidImage();
      const sourceFormat = formats[path.extname(source).toLowerCase()];
      if (!sourceFormat) invalidImage("仅支持 PNG、JPEG 和 WebP 参考图");
      const asset = assetInput ? { asset_type: assetInput.type } : this.assetContext(shotId, assetId);
      const before = await fsp.lstat(source);
      if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size < 1 || before.size > MAX_IMAGE_BYTES) {
        throw new AssetReferenceError("参考图必须是非空独立文件，且不超过 25 MB");
      }
      const versionId = randomUUID();
      const base = asset.asset_type === "reference" ? ".donocraft/references" : `assets/${assetFolders[asset.asset_type]}`;
      const relativePath = `${base}/${assetId}/${versionId}/reference.${sourceFormat.extension}`;
      destination = await safePath(this.project.rootPath, relativePath, true);
      await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied = true;
      await this.afterCopy?.(source, destination);
      const [copiedStat, after] = await Promise.all([fsp.lstat(destination), fsp.lstat(source)]);
      if (!copiedStat.isFile() || copiedStat.isSymbolicLink() || copiedStat.nlink !== 1 || copiedStat.size !== before.size || !sourceUnchanged(before, after)) {
        throw new AssetReferenceError("源图片在复制过程中发生变化，请重试");
      }
      const buffer = await fsp.readFile(destination);
      let inspected = inspectImageBuffer(buffer, path.extname(source));
      if (this.verifyImage) {
        const decoded = await this.verifyImage(destination);
        const matchesHeader = decoded && ((decoded.width === inspected.width && decoded.height === inspected.height) ||
          (decoded.width === inspected.height && decoded.height === inspected.width));
        if (!matchesHeader) invalidImage();
        assertDimensions(decoded.width, decoded.height);
        inspected = { ...inspected, width: decoded.width, height: decoded.height };
      }
      assertCurrent?.();
      const image = {
        ...inspected,
        sizeBytes: copiedStat.size,
        sha256: createHash("sha256").update(buffer).digest("hex"),
      };
      let version;
      try {
        version = assetInput
          ? createAsset(this.project, shotId, assetInput, { reference: { assetId, id: versionId, relativePath, image, sourceFileName }, uniqueName })
          : createReferenceVersion(this.project, shotId, assetId, { id: versionId, relativePath, image });
      } catch (error) {
        if (["同类型资产名称已存在", "单个项目最多 200 个连续性资产", "每个镜头最多选择 12 张参考图"].includes(error.message)) throw new AssetReferenceError(error.message);
        throw error;
      }
      destination = null;
      return version;
    } catch (error) {
      if (error instanceof AssetReferenceError) throw error;
      throw new AssetReferenceError("参考图导入失败，请检查项目文件和磁盘空间后重试");
    } finally {
      if (destination && copied) {
        await fsp.unlink(destination).catch(() => {});
        await fsp.rmdir(path.dirname(destination)).catch(() => {});
        if (assetInput) await fsp.rmdir(path.dirname(path.dirname(destination))).catch(() => {});
      }
    }
  }

  async preview(versionId) {
    if (typeof versionId !== "string" || !UUID_PATTERN.test(versionId)) throw new AssetReferenceError("参考图不存在");
    const item = this.withDb((db) => db.prepare(`SELECT v.id, v.asset_id, v.relative_path, v.metadata_json, a.asset_type
      FROM asset_versions v JOIN assets a ON a.id = v.asset_id
      WHERE v.id = ? AND a.project_id = ?`).get(versionId, this.project.id));
    if (!item) throw new AssetReferenceError("参考图不存在");
    let metadata;
    try { metadata = JSON.parse(item.metadata_json); } catch { throw new AssetReferenceError("参考图不存在"); }
    const image = metadata?.referenceImage;
    const expectedFolder = assetFolders[item.asset_type];
    const expectedPath = image && formats[`.${image.format === "jpeg" ? "jpg" : image.format}`];
    const match = /^(?:assets\/(characters|scenes|props|effects)|\.donocraft\/(references))\/([\da-f-]{36})\/([\da-f-]{36})\/reference\.(png|jpg|webp)$/.exec(item.relative_path);
    // Early generated character/scene assets were written under the generic
    // references folder. Keep those existing project assets readable only when
    // their persisted assetTarget agrees with the database asset type.
    const legacyGenerated = match?.[2] === "references" && item.asset_type !== "reference" &&
      parseMetadata(item.metadata_json)?.assetTarget?.type === item.asset_type;
    const folderMatches = match && ((match[1] || match[2]) === expectedFolder || legacyGenerated);
    if (!expectedFolder || !expectedPath || !match || !folderMatches || match[3] !== item.asset_id || match[4] !== item.id ||
        match[5] !== expectedPath.extension || image.mimeType !== expectedPath.mimeType ||
        !Number.isSafeInteger(image.sizeBytes) || image.sizeBytes < 1 || image.sizeBytes > MAX_IMAGE_BYTES ||
        !/^[\da-f]{64}$/i.test(image.sha256 || "")) {
      throw new AssetReferenceError("参考图不存在");
    }
    const file = await safePath(this.project.rootPath, item.relative_path);
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size !== image.sizeBytes) throw new AssetReferenceError("参考图不存在");
    if ((await sha256File(file)) !== image.sha256.toLowerCase()) throw new AssetReferenceError("参考图不存在");
    return { file, mimeType: image.mimeType, sizeBytes: image.sizeBytes, sha256: image.sha256 };
  }

  isImporting() { return this.importing; }
}

module.exports = {
  AssetReferenceError,
  AssetReferenceLibrary,
  MAX_IMAGE_BYTES,
  MAX_IMAGE_EDGE,
  inspectImageBuffer,
  sourceUnchanged,
  promoteGeneratedImageArtifact,
  resolveGeneratedImageVersion,
};

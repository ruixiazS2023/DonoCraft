const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { openDatabase } = require("./project-store.cjs");
const { assertSafeResult } = require("./generation-provider.cjs");

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

async function safePath(root, relative, createDirectories = false) {
  if (typeof relative !== "string" || path.isAbsolute(relative) || relative.includes("\\") || relative.includes("\0")) throw new Error("无效图片路径");
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("无效图片路径");
  let current = await fsp.realpath(root);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    if (createDirectories && index < parts.length - 1) await fsp.mkdir(current).catch((error) => { if (error.code !== "EEXIST") throw error; });
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory()) ||
          (index === parts.length - 1 && (!stat.isFile() || stat.nlink !== 1))) throw new Error("图片路径不能包含链接或特殊文件");
    } catch (error) {
      if (error.code !== "ENOENT" || index !== parts.length - 1 || !createDirectories) throw error;
    }
  }
  return current;
}

async function hashFile(file) {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

class ImageArtifactLibrary {
  constructor(project, inspectImage) {
    if (!project || typeof inspectImage !== "function") throw new Error("图片产物库初始化失败");
    this.project = project;
    this.inspectImage = inspectImage;
  }

  withDb(operation) {
    const db = openDatabase(this.project.rootPath);
    try {
      if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(this.project.id)) throw new Error("项目数据库不匹配");
      return operation(db);
    } finally { db.close(); }
  }

  generatedArtifactForJob(jobId) {
    if (!UUID_PATTERN.test(jobId || "")) throw new Error("任务编号无效");
    return this.withDb((db) => db.prepare(`SELECT id, project_id AS projectId, shot_id AS shotId, job_id AS jobId,
      kind, source_type AS sourceType, relative_path AS relativePath, mime_type AS mimeType, width, height,
      duration, size_bytes AS sizeBytes, sha256, created_at AS createdAt
      FROM generation_artifacts WHERE project_id = ? AND job_id = ? AND kind = 'image' AND source_type = 'generated' LIMIT 1`)
      .get(this.project.id, jobId) || null);
  }

  async registerGeneratedArtifact(source, { shotId, jobId, metadata = {}, signal } = {}) {
    if ((shotId !== null && !UUID_PATTERN.test(shotId || "")) || !UUID_PATTERN.test(jobId || "")) throw new Error("图片任务归属无效");
    const existing = this.generatedArtifactForJob(jobId);
    if (existing) return existing;
    const safeMetadata = assertSafeResult(metadata);
    const sourceStat = await fsp.lstat(source);
    if (!sourceStat.isFile() || sourceStat.nlink !== 1 || sourceStat.size <= 0 || sourceStat.size > MAX_IMAGE_BYTES) {
      throw new Error("生成图片必须为不超过 50 MB 的独立文件");
    }
    const dimensions = this.inspectImage(source);
    if (!dimensions || !Number.isInteger(dimensions.width) || !Number.isInteger(dimensions.height) ||
        dimensions.width < 16 || dimensions.height < 16 || dimensions.width > 16384 || dimensions.height > 16384) {
      throw new Error("生成图片无法识别或尺寸无效");
    }
    const artifactId = randomUUID();
    const relative = `exports/images/${shotId || "project"}/${artifactId}.png`;
    const destination = await safePath(this.project.rootPath, relative, true);
    let copied = false;
    try {
      await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied = true;
      const copiedStat = await fsp.lstat(destination);
      const sourceAfterCopy = await fsp.lstat(source);
      if (!copiedStat.isFile() || copiedStat.nlink !== 1 || copiedStat.size !== sourceStat.size ||
          sourceAfterCopy.size !== sourceStat.size || sourceAfterCopy.mtimeMs !== sourceStat.mtimeMs) {
        throw new Error("生成图片在复制过程中发生变化");
      }
      const sha256 = await hashFile(destination);
      const now = new Date().toISOString();
      signal?.throwIfAborted();
      return this.withDb((db) => db.transaction(() => {
        const job = db.prepare("SELECT shot_id AS shotId, status, provider_status AS providerStatus, input_json AS inputJson FROM generation_jobs WHERE id = ? AND project_id = ?").get(jobId, this.project.id);
        if (!job || job.providerStatus === "stopped_unknown" || !["running", "reconciling", "succeeded"].includes(job.status) || JSON.parse(job.inputJson || "{}").kind !== "image") {
          throw new Error("只能登记当前项目中处于可接收状态的图片任务产物");
        }
        const validShot = shotId === null || db.prepare("SELECT id FROM shots WHERE id = ? AND project_id = ?").get(shotId, this.project.id);
        if (job.shotId !== shotId || !validShot) {
          throw new Error("图片任务与镜头不匹配");
        }
        db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type,
          relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, selected_at, created_at)
          VALUES (?, ?, ?, ?, 'image', 'generated', ?, 'image/png', ?, ?, NULL, ?, ?, ?, NULL, ?)`).run(
          artifactId, this.project.id, shotId, jobId, relative, dimensions.width, dimensions.height,
          copiedStat.size, sha256, JSON.stringify(safeMetadata), now);
        return { id: artifactId, projectId: this.project.id, shotId, jobId, kind: "image", sourceType: "generated",
          relativePath: relative, mimeType: "image/png", width: dimensions.width, height: dimensions.height,
          duration: null, sizeBytes: copiedStat.size, sha256, createdAt: now };
      })());
    } catch (error) {
      if (copied) await fsp.unlink(destination).catch(() => {});
      throw error;
    }
  }

  async preview(artifactId) {
    if (!UUID_PATTERN.test(artifactId || "")) throw new Error("图片产物编号无效");
    const artifact = this.withDb((db) => db.prepare(`SELECT relative_path AS relativePath, mime_type AS mimeType,
      size_bytes AS sizeBytes, sha256 FROM generation_artifacts
      WHERE id = ? AND project_id = ? AND kind = 'image' LIMIT 1`).get(artifactId, this.project.id));
    if (!artifact) throw new Error("图片产物不存在");
    const file = await safePath(this.project.rootPath, artifact.relativePath);
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== artifact.sizeBytes || await hashFile(file) !== artifact.sha256) {
      throw new Error("图片产物已变化");
    }
    return { ...artifact, file };
  }
}

module.exports = { ImageArtifactLibrary, safePath };

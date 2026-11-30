const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { spawn } = require("node:child_process");
const { openDatabase } = require("./project-store.cjs");
const { assertSafeResult } = require("./generation-provider.cjs");
const { executable } = require("./media-tools.cjs");

const formats = { ".mp4": "mov", ".mov": "mov", ".mkv": "matroska", ".webm": "matroska" };
const mimeTypes = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska", ".webm": "video/webm" };
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
function runTool(name, args, { signal, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable(name), args, { stdio: ["ignore", "pipe", "pipe"], shell: false, signal });
    let output = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeout);
    child.stdout.on("data", (chunk) => {
      output += chunk;
      if (output.length > 1024 * 1024) child.kill("SIGKILL");
    });
    child.stderr.resume(); // Do not expose paths or arbitrary decoder diagnostics to the renderer.
    child.once("error", () => { clearTimeout(timer); reject(new Error("媒体工具启动失败或操作已取消")); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error("媒体处理失败或超时，请检查文件格式和本地工具"));
    });
  });
}

function inputArgs(file) {
  const format = formats[path.extname(file).toLowerCase()];
  if (!format) throw new Error("仅支持 MP4、MOV、MKV 和 WebM 视频");
  return ["-protocol_whitelist", "file", "-f", format,
    ...(format === "mov" ? ["-enable_drefs", "0", "-use_absolute_path", "0"] : []), "-i", file];
}

async function probe(file, signal) {
  const output = await runTool("ffprobe", ["-v", "error", ...inputArgs(file),
    "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json"], { signal });
  const data = JSON.parse(output);
  const video = data.streams?.find((item) => item.codec_type === "video");
  const duration = Number(data.format?.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0 || duration > 21600 ||
      !Number.isInteger(video.width) || !Number.isInteger(video.height) || video.width < 2 || video.height < 2 ||
      video.width > 16384 || video.height > 16384) throw new Error("视频无有效画面或超过六小时/16K限制");
  return { width: video.width, height: video.height, duration, hasAudio: data.streams.some((item) => item.codec_type === "audio") };
}

async function hashFile(file, signal) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = fs.createReadStream(file, { signal });
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(value);
    };
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", (error) => finish(error));
    stream.once("end", () => finish(null, hash.digest("hex")));
  });
}

// Reject symlinks at every project-relative component, including the final file.
async function safePath(root, relative, createDirectories = false) {
  if (typeof relative !== "string" || path.isAbsolute(relative) || relative.includes("\\") || relative.includes("\0")) throw new Error("无效媒体路径");
  const parts = relative.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) throw new Error("无效媒体路径");
  let current = await fsp.realpath(root);
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    if (createDirectories && index < parts.length - 1) await fsp.mkdir(current).catch((error) => { if (error.code !== "EEXIST") throw error; });
    try {
      const stat = await fsp.lstat(current);
      if (stat.isSymbolicLink() || (index < parts.length - 1 && !stat.isDirectory()) ||
          (index === parts.length - 1 && (!stat.isFile() || stat.nlink !== 1))) throw new Error("媒体路径不能包含链接或特殊文件");
    } catch (error) {
      if (error.code !== "ENOENT" || index !== parts.length - 1 || !createDirectories) throw error;
    }
  }
  return current;
}

class MediaLibrary {
  constructor(project) {
    this.project = project;
    this.active = null;
    this.importing = false;
    this.stopped = false;
    this.error = null;
    this.withDb((db) => {
      db.prepare("UPDATE media_items SET status = 'failed', error = '代理生成被中断，请重试' WHERE project_id = ? AND status = 'processing'").run(project.id);
    });
  }
  withDb(operation) {
    const db = openDatabase(this.project.rootPath);
    try {
      if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(this.project.id)) throw new Error("项目数据库不匹配");
      return operation(db);
    } finally { db.close(); }
  }
  list() {
    return this.withDb((db) => db.prepare(`SELECT media_items.*, generation_artifacts.source_type AS artifact_source_type,
      generation_artifacts.job_id AS artifact_job_id, generation_artifacts.sha256 AS artifact_sha256,
      generation_artifacts.selected_at AS artifact_selected_at, generation_artifacts.shot_id AS artifact_shot_id
      FROM media_items LEFT JOIN generation_artifacts ON generation_artifacts.id = media_items.artifact_id
      WHERE media_items.project_id = ? ORDER BY media_items.created_at DESC`).all(this.project.id));
  }

  listArtifacts(shotId = null) {
    if (shotId !== null && (typeof shotId !== "string" || !UUID_PATTERN.test(shotId))) throw new Error("镜头编号无效");
    return this.withDb((db) => db.prepare(`SELECT generation_artifacts.*, media_items.status AS media_status,
      media_items.proxy_path AS proxy_path, shots.shot_number AS shot_number
      FROM generation_artifacts
      LEFT JOIN media_items ON media_items.artifact_id = generation_artifacts.id AND media_items.project_id = generation_artifacts.project_id
      LEFT JOIN shots ON shots.id = generation_artifacts.shot_id AND shots.project_id = generation_artifacts.project_id
      WHERE generation_artifacts.project_id = ? AND (? IS NULL OR generation_artifacts.shot_id = ?)
      ORDER BY generation_artifacts.created_at DESC`).all(this.project.id, shotId, shotId));
  }

  selectArtifact(id) {
    if (typeof id !== "string" || !UUID_PATTERN.test(id)) throw new Error("产物编号无效");
    this.withDb((db) => db.transaction(() => {
      require('./adopt-artifact.cjs').adoptArtifact(db, this.project.id, id);
    })());
  }

  async exportShotDelivery(shotId, manifestPath) {
    if (typeof shotId !== "string" || !UUID_PATTERN.test(shotId)) throw new Error("镜头编号无效");
    if (typeof manifestPath !== "string" || !path.isAbsolute(manifestPath) || path.extname(manifestPath).toLowerCase() !== ".json") throw new Error("交付清单路径无效");
    const shot = this.withDb((db) => db.prepare("SELECT id, shot_number AS shotNumber, title FROM shots WHERE id = ? AND project_id = ?").get(shotId, this.project.id));
    if (!shot) throw new Error("镜头不存在或不属于当前项目");
    const artifacts = this.listArtifacts(shotId).filter((item) => item.kind === "video" && item.media_status === "ready" && item.selected_at);
    if (!artifacts.length) throw new Error("当前镜头没有可交付的已登记视频");
    const parent = await fsp.realpath(path.dirname(manifestPath));
    const requested = path.resolve(parent, path.basename(manifestPath));
    const deliveryFiles = [];
    try {
      for (let index = 0; index < artifacts.length; index++) {
        const artifact = artifacts[index];
        const source = await safePath(this.project.rootPath, artifact.relative_path);
        const sourceStat = await fsp.stat(source);
        if (sourceStat.size !== artifact.size_bytes || await hashFile(source) !== artifact.sha256) throw new Error("产物文件已变化，无法导出；请重新登记该视频");
        const extension = path.extname(artifact.relative_path).toLowerCase() || ".mp4";
        const name = `${shot.shotNumber}-${String(index + 1).padStart(2, "0")}-${artifact.id}${extension}`;
        const target = path.join(parent, name);
        await fsp.copyFile(source, target, fs.constants.COPYFILE_EXCL);
        deliveryFiles.push({ file: name, artifactId: artifact.id, sha256: artifact.sha256, sizeBytes: artifact.size_bytes });
      }
      const manifest = {
        version: 1, product: "DonoCraft", projectId: this.project.id,
        shot: { id: shot.id, number: shot.shotNumber, title: shot.title },
        generatedAt: new Date().toISOString(),
        artifacts: artifacts.map((artifact, index) => ({
          id: artifact.id, kind: artifact.kind, sourceType: artifact.source_type,
          mimeType: artifact.mime_type, width: artifact.width, height: artifact.height,
          duration: artifact.duration, sizeBytes: artifact.size_bytes, sha256: artifact.sha256,
          metadata: JSON.parse(artifact.metadata_json || "{}"), deliveryFile: deliveryFiles[index].file,
          createdAt: artifact.created_at,
        })),
      };
      await fsp.writeFile(requested, `${JSON.stringify(manifest, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
      return { manifestPath: requested, files: deliveryFiles.map((item) => item.file), artifactCount: artifacts.length };
    } catch (error) {
      await Promise.all(deliveryFiles.map((item) => fsp.unlink(path.join(parent, item.file)).catch(() => {})));
      throw error;
    }
  }

  generatedArtifactForJob(jobId) {
    if (typeof jobId !== "string" || !UUID_PATTERN.test(jobId)) throw new Error("任务编号无效");
    return this.withDb((db) => db.prepare(`SELECT id, project_id AS projectId, shot_id AS shotId, job_id AS jobId,
      kind, source_type AS sourceType, relative_path AS relativePath, mime_type AS mimeType, width, height,
      duration, size_bytes AS sizeBytes, sha256, created_at AS createdAt
      FROM generation_artifacts WHERE project_id = ? AND job_id = ? AND source_type = 'generated' LIMIT 1`)
      .get(this.project.id, jobId) || null);
  }

  async withRegistration(operation, signal) {
    // Imports and generated results share one local publication lane. A busy disk
    // writer must not turn another completed remote result into a failed task.
    const previous = this.registration || Promise.resolve();
    let release;
    this.registration = new Promise(resolve => { release = resolve; });
    await previous;
    try { signal?.throwIfAborted(); return await operation(); }
    finally { release(); }
  }

  async registerArtifact(source, options = {}) {
    return this.withRegistration(() => this.registerArtifactWithStatuses(source, options, new Set(['succeeded'])), options.signal);
  }

  async registerGeneratedArtifact(source, options = {}) {
    return this.withRegistration(() => this.registerArtifactWithStatuses(source, { ...options, sourceType: 'generated' }, new Set(['running', 'reconciling', 'succeeded'])), options.signal);
  }

  async registerArtifactWithStatuses(source, { shotId = null, jobId = null, sourceType = "imported", metadata = {}, signal: parentSignal, assertCurrent = () => {}, validateArtifact = null } = {}, allowedJobStatuses) {
    assertCurrent();
    if (this.importing || this.stopped) throw new Error("正在登记视频，请稍后再试");
    if (!['imported', 'generated'].includes(sourceType)) throw new Error("视频来源无效");
    if (shotId !== null && !UUID_PATTERN.test(shotId)) throw new Error("镜头编号无效");
    if (jobId !== null && !UUID_PATTERN.test(jobId)) throw new Error("任务编号无效");
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) throw new Error("产物元数据无效");
    const safeMetadata = assertSafeResult(metadata);
    let resolvedShotId = shotId;
    if (jobId !== null) {
      const existing = sourceType === "generated" ? this.generatedArtifactForJob(jobId) : null;
      if (existing) return existing;
      const job = this.withDb((db) => db.prepare("SELECT shot_id AS shotId, status, provider_status AS providerStatus, input_json AS inputJson FROM generation_jobs WHERE id = ? AND project_id = ?").get(jobId, this.project.id));
      if (!job || job.providerStatus === "stopped_unknown" || !allowedJobStatuses.has(job.status)) throw new Error("只能登记当前项目中处于可接收状态的任务产物");
      let input;
      try { input = JSON.parse(job.inputJson || "{}"); } catch { input = {}; }
      if (sourceType !== "generated" || input.kind !== "video") throw new Error("生成任务产物必须来自已完成的视频任务");
      if (job.shotId && resolvedShotId && job.shotId !== resolvedShotId) throw new Error("任务与镜头不匹配");
      resolvedShotId = resolvedShotId || job.shotId;
      if (!resolvedShotId) throw new Error("生成任务缺少镜头归属");
    }
    if (resolvedShotId && !this.withDb((db) => db.prepare("SELECT id FROM shots WHERE id = ? AND project_id = ?").get(resolvedShotId, this.project.id))) {
      throw new Error("镜头不存在或不属于当前项目");
    }
    this.importing = true;
    this.importController = new AbortController();
    const signal = parentSignal ? AbortSignal.any([parentSignal, this.importController.signal]) : this.importController.signal;
    let destination;
    let copied = false;
    try {
      signal.throwIfAborted();
      executable("ffmpeg"); executable("ffprobe");
      const extension = path.extname(source).toLowerCase();
      if (!formats[extension]) throw new Error("仅支持 MP4、MOV、MKV 和 WebM 视频");
      const sourceInfo = await fsp.lstat(source);
      if (!sourceInfo.isFile() || sourceInfo.nlink !== 1) throw new Error("视频必须为非空独立文件，不能使用链接");
      const stat = sourceInfo;
      if (stat.size <= 0 || stat.size > 10 * 1024 ** 3) throw new Error("视频必须为非空独立文件，且不超过10GB");
      const artifactId = randomUUID();
      const relative = `exports/videos/${resolvedShotId || "unassigned"}/${artifactId}${extension}`;
      destination = await safePath(this.project.rootPath, relative, true);
      await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied = true;
      const copiedStat = await fsp.stat(destination);
      const sourceAfterCopy = await fsp.stat(source);
      if (copiedStat.size !== stat.size || sourceAfterCopy.size !== stat.size || sourceAfterCopy.mtimeMs !== stat.mtimeMs) throw new Error("源视频在复制过程中发生变化，请重试");
      const info = await probe(destination, signal);
      const sha256 = await hashFile(destination, signal);
      if(validateArtifact)await validateArtifact({artifactId,mimeType:mimeTypes[extension],width:info.width,height:info.height,duration:info.duration,sizeBytes:copiedStat.size,sha256},destination,signal);
      signal.throwIfAborted();
      assertCurrent();
      if (this.stopped) throw new Error("应用正在退出");
      const now = new Date().toISOString();
      const artifact = this.withDb((db) => db.transaction(() => {
        if (resolvedShotId && !db.prepare("SELECT id FROM shots WHERE id = ? AND project_id = ?").get(resolvedShotId, this.project.id)) throw new Error("镜头不存在或不属于当前项目");
        if (jobId) {
          const job = db.prepare("SELECT id, shot_id AS shotId, status, provider_status AS providerStatus, input_json AS inputJson FROM generation_jobs WHERE id = ? AND project_id = ?").get(jobId, this.project.id);
          if (!job || job.providerStatus === "stopped_unknown" || !allowedJobStatuses.has(job.status)) throw new Error("只能登记当前项目中处于可接收状态的任务产物");
          if (sourceType !== "generated" || JSON.parse(job.inputJson || "{}").kind !== "video") throw new Error("生成任务产物必须来自已完成的视频任务");
          if (job.shotId && resolvedShotId && job.shotId !== resolvedShotId) throw new Error("任务与镜头不匹配");
        }
        const selectedAt = null;
        db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type,
          relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, selected_at, created_at)
          VALUES (?, ?, ?, ?, 'video', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          artifactId, this.project.id, resolvedShotId, jobId, sourceType, relative, mimeTypes[extension], info.width,
          info.height, info.duration, stat.size, sha256, JSON.stringify({ ...safeMetadata, hasAudio: info.hasAudio, originalName: path.basename(source) }), selectedAt, now);
        db.prepare(`INSERT INTO media_items (id, project_id, name, original_path, artifact_id, width, height, duration,
          size_bytes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`).run(
          artifactId, this.project.id, path.basename(source), relative, artifactId, info.width, info.height, info.duration, stat.size, now, now);
        return { id: artifactId, projectId: this.project.id, shotId: resolvedShotId, jobId, kind: "video", sourceType,
          relativePath: relative, mimeType: mimeTypes[extension], width: info.width, height: info.height,
          duration: info.duration, sizeBytes: stat.size, sha256, createdAt: now };
      })());
      destination = null;
      this.kick();
      return artifact;
    } finally {
      if (destination && copied) await fsp.unlink(destination).catch(() => {});
      this.importing = false;
      this.importController = null;
    }
  }
  async importFile(source) {
    return this.withRegistration(() => this.importFileNow(source));
  }

  async importFileNow(source) {
    if (this.importing || this.stopped) throw new Error("正在导入，请稍后再试");
    this.importing = true;
    this.importController = new AbortController();
    let destination;
    let copied = false;
    try {
      executable("ffmpeg"); executable("ffprobe");
      const extension = path.extname(source).toLowerCase();
      if (!formats[extension]) throw new Error("仅支持 MP4、MOV、MKV 和 WebM 视频");
      const stat = await fsp.stat(source);
      if (!stat.isFile() || stat.size <= 0 || stat.size > 10 * 1024 ** 3) throw new Error("视频必须为非空文件，且不超过10GB");
      const id = randomUUID();
      const relative = `.donocraft/media/${id}/original${extension}`;
      destination = await safePath(this.project.rootPath, relative, true);
      await fsp.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
      copied = true;
      const copiedStat = await fsp.stat(destination);
      const sourceAfterCopy = await fsp.stat(source);
      if (copiedStat.size !== stat.size || sourceAfterCopy.size !== stat.size || sourceAfterCopy.mtimeMs !== stat.mtimeMs) throw new Error("源视频在复制过程中发生变化，请重试");
      const info = await probe(destination, this.importController.signal);
      if (this.stopped) throw new Error("应用正在退出");
      const now = new Date().toISOString();
      this.withDb((db) => db.prepare(`INSERT INTO media_items (id, project_id, name, original_path,
        width, height, duration, size_bytes, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)`)
        .run(id, this.project.id, path.basename(source), relative, info.width, info.height, info.duration, stat.size, now, now));
      destination = null;
      this.kick();
      return id;
    } finally {
      // Only remove this operation's incomplete copy, never the selected source.
      if (destination && copied) await fsp.unlink(destination).catch(() => {});
      this.importing = false;
      this.importController = null;
    }
  }
  retry(id) {
    const result = this.withDb((db) => db.prepare("UPDATE media_items SET status = 'queued', error = NULL, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'failed'")
      .run(new Date().toISOString(), id, this.project.id));
    if (!result.changes) throw new Error("只能重试本项目中失败的代理任务");
    this.kick();
  }
  kick() {
    if (this.active || this.stopped) return;
    try {
      const item = this.withDb((db) => db.prepare("SELECT * FROM media_items WHERE project_id = ? AND status = 'queued' ORDER BY created_at LIMIT 1").get(this.project.id));
      if (!item) return;
      this.withDb((db) => db.prepare("UPDATE media_items SET status = 'processing', updated_at = ? WHERE id = ?").run(new Date().toISOString(), item.id));
      this.active = new AbortController();
      this.error = null;
      void this.transcode(item, this.active.signal);
    } catch { this.error = "媒体数据库暂时不可用，请检查磁盘并重新打开应用"; }
  }
  async transcode(item, signal) {
    let temporary;
    try {
      const source = await safePath(this.project.rootPath, item.original_path);
      const relative = `.donocraft/media/${item.id}/proxy-${randomUUID()}.mp4`;
      temporary = await safePath(this.project.rootPath, relative, true);
      await runTool("ffmpeg", ["-hide_banner", "-v", "error", "-nostdin", "-n", ...inputArgs(source),
        "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1",
        "-vf", "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p", "-threads", "2",
        "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", temporary], { signal, timeout: 30 * 60 * 1000 });
      await probe(temporary, signal);
      if (this.stopped) throw new Error("应用正在退出");
      this.withDb((db) => db.prepare("UPDATE media_items SET status = 'ready', proxy_path = ?, error = NULL, updated_at = ? WHERE id = ? AND project_id = ?")
        .run(relative, new Date().toISOString(), item.id, this.project.id));
      temporary = null;
    } catch {
      try {
        if (!this.stopped) this.withDb((db) => db.prepare("UPDATE media_items SET status = 'failed', error = '代理生成失败，请检查磁盘空间和 ffmpeg 后重试', updated_at = ? WHERE id = ? AND project_id = ?")
          .run(new Date().toISOString(), item.id, this.project.id));
      } catch { this.error = "代理状态写盘失败，请修复磁盘后重启应用"; }
    } finally {
      if (temporary) await fsp.unlink(temporary).catch(() => {});
      this.active = null;
      if (!this.error) this.kick();
    }
  }
  async previewPath(id) {
    const item = this.withDb((db) => db.prepare("SELECT proxy_path FROM media_items WHERE id = ? AND project_id = ? AND status = 'ready'").get(id, this.project.id));
    if (!item || typeof item.proxy_path !== "string" || !/^(?:assets|\.donocraft)\/media\/[\da-f-]+\/proxy-[\da-f-]+\.mp4$/.test(item.proxy_path)) throw new Error("代理尚不可用");
    return safePath(this.project.rootPath, item.proxy_path);
  }
  stop() { this.stopped = true; this.active?.abort(); this.importController?.abort(); }
}
module.exports = { MediaLibrary, safePath, runTool, probe, inputArgs, hashFile };

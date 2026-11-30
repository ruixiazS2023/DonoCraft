const { renderAttachments } = require('./prompts/index.cjs');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { constants } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { openDatabase } = require('./project-store.cjs');
const { videoReferenceSchema, validateVideoFile, readVideoReference } = require('./video-reference.cjs');
const { ProjectFiles } = require('./project-files.cjs');

const MAX_FILES = 8;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const videoPath = /^exports\/videos\/(?:unassigned|[0-9a-f-]{36})\/[0-9a-f-]{36}\.(?:mp4|mov)$/;
const TEXT_BUDGET = 24000;
const IMAGE_TYPES = { '.png': ['png', 'image/png'], '.jpg': ['jpeg', 'image/jpeg'], '.jpeg': ['jpeg', 'image/jpeg'], '.webp': ['webp', 'image/webp'], '.gif': ['gif', 'image/gif'] };
const TEXT_TYPES = new Set(['.txt', '.md', '.markdown', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.srt', '.vtt', '.log']);
const attachmentPath = /^attachments\/[0-9a-f-]{36}\/[^/\\\x00-\x1f]{1,200}$/;

async function readFile(file, name) {
  const extension = path.extname(name).toLowerCase();
  const imageType = IMAGE_TYPES[extension];
  if (!imageType && !TEXT_TYPES.has(extension)) throw new Error('暂不支持此格式，请选择图片、TXT、Markdown、字幕或结构化文本文件');
  const limit = imageType ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES;
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  let bytes;
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('请选择普通文件，不支持文件夹或链接');
    if (!info.size) throw new Error('文件为空');
    if (info.size > limit) throw new Error(imageType ? '图片不能超过 10 MB' : '文本文件不能超过 1 MB');
    // Bound the read even if another process grows the file after stat().
    const buffer = Buffer.alloc(info.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, length);
      if (!read.bytesRead) break;
      length += read.bytesRead;
    }
    if (length !== info.size) throw new Error('文件正在变化，请稍后重新添加');
    bytes = buffer.subarray(0, length);
  } finally { await handle.close(); }
  if (imageType) {
    let metadata, image;
    try {
      metadata = await sharp(bytes, { limitInputPixels: 24_000_000 }).metadata();
      image = await sharp(bytes, { limitInputPixels: 24_000_000 }).rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
    } catch { throw new Error('图片无法解码或超过 2400 万像素，请换一张图片'); }
    if (metadata.format !== imageType[0]) throw new Error('图片内容与扩展名不匹配');
    if (!metadata.width || !metadata.height) throw new Error('图片无法解码');
    // Model input uses a bounded, decoded still image; the original stays in the project.
    return { bytes, kind: 'image', mimeType: imageType[1], image: `data:image/jpeg;base64,${image.toString('base64')}` };
  }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  let text;
  try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
  catch { throw new Error('文本编码无法读取，请转换为 UTF-8 后重试'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new Error('文件包含二进制内容，不能作为文本读取');
  return { bytes, kind: 'text', mimeType: 'text/plain', text };
}

class AgentAttachments {
  constructor(project, { mediaLibrary = null } = {}) { this.files = new ProjectFiles(project); this.mediaLibrary = mediaLibrary; }

  async import(sources, { assertCurrent = () => {} } = {}) {
    if (!Array.isArray(sources) || !sources.length || sources.length > MAX_FILES || sources.some(source => typeof source !== 'string' || !path.isAbsolute(source))) throw new Error('每次请选择 1 至 8 个本地文件');
    const result = { attachments: [], failures: [] };
    let total = 0, videoTotal = 0;
    for (const source of sources) {
      const name = path.basename(source);
      let directory;
      try {
        assertCurrent();
        if (!name || name.length > 200 || /[\\\x00-\x1f]/.test(name)) throw new Error('文件名无效或过长');
        if (['.mp4', '.mov'].includes(path.extname(name).toLowerCase())) {
          const relative = path.relative(this.files.project.rootPath, source).split(path.sep).join('/');
          if (videoPath.test(relative)) {
            const attached = await this.readVideo(relative);
            assertCurrent();
            if (result.attachments.some(item => item.relativePath === relative)) continue;
            if (videoTotal + attached.size > MAX_VIDEO_BYTES) throw new Error('视频附件总大小不能超过200MB');
            videoTotal += attached.size;
            result.attachments.push(attached);
            continue;
          }
          const stat = await fs.lstat(source);
          if (!stat.isFile() || stat.nlink !== 1) throw new Error('视频必须为非空独立文件，不能使用链接');
          if (!stat.size || stat.size > MAX_VIDEO_BYTES || videoTotal + stat.size > MAX_VIDEO_BYTES) throw new Error('视频附件总大小不能超过200MB');
          if (!this.mediaLibrary) throw new Error('视频导入服务不可用，请重新打开项目');
          const artifact = await this.mediaLibrary.registerArtifact(source, { assertCurrent, validateArtifact: async (snapshot, file, signal) => {
            const checked = videoReferenceSchema.safeParse(snapshot);
            if (!checked.success) throw new Error('视频附件需为2–30秒、300–6000像素、不超过200MB的MP4/MOV');
            if (videoTotal + snapshot.sizeBytes > MAX_VIDEO_BYTES) throw new Error('视频附件总大小不能超过200MB');
            await validateVideoFile(snapshot, file, signal);
          } });
          videoTotal += artifact.sizeBytes;
          result.attachments.push({ relativePath: artifact.relativePath, name, kind: 'video', mimeType: artifact.mimeType,
            size: artifact.sizeBytes, artifactId: artifact.id, duration: artifact.duration, width: artifact.width, height: artifact.height });
          continue;
        }
        const data = await readFile(source, name);
        if (total + data.bytes.length > MAX_TOTAL_BYTES) throw new Error('附件总大小不能超过 20 MB');
        assertCurrent();
        const root = await this.files.resolve();
        await fs.mkdir(path.join(root, 'attachments'), { recursive: true });
        const folder = await this.files.resolve('attachments');
        const id = randomUUID();
        directory = path.join(folder, id);
        await fs.mkdir(directory);
        const relativePath = `attachments/${id}/${name}`;
        await fs.writeFile(path.join(directory, name), data.bytes, { flag: 'wx' });
        assertCurrent();
        result.attachments.push({ relativePath, name, kind: data.kind, mimeType: data.mimeType, size: data.bytes.length });
        total += data.bytes.length;
      } catch (error) {
        if (directory) await fs.rm(directory, { recursive: true, force: true });
        result.failures.push({ name, error: error.code ? '文件无法读取，请检查是否存在以及访问权限' : error.message });
      }
    }
    return result;
  }

  async readVideo(relativePath) {
    const project = this.files.project, db = openDatabase(project.rootPath);
    let row;
    try { row = db.prepare("SELECT id, metadata_json FROM generation_artifacts WHERE project_id=? AND relative_path=? AND kind='video' AND source_type IN ('imported','generated')").get(project.id, relativePath); }
    finally { db.close(); }
    if (!row) throw new Error('视频附件不属于当前项目或已移出项目，请重新添加');
    const snapshot = await readVideoReference(project, row.id);
    let name;
    try { name = JSON.parse(row.metadata_json).originalName; } catch {}
    return { relativePath, name: typeof name === 'string' ? name.slice(0, 200) : path.posix.basename(relativePath), kind: 'video',
      mimeType: snapshot.mimeType, size: snapshot.sizeBytes, artifactId: snapshot.artifactId,
      duration: snapshot.duration, width: snapshot.width, height: snapshot.height };
  }

  async importProject(paths, options = {}) {
    if (!Array.isArray(paths) || !paths.length || paths.length > MAX_FILES || new Set(paths).size !== paths.length || paths.some(value => typeof value !== 'string' || !value)) throw new Error('每次请选择 1 至 8 个项目文件');
    options.assertCurrent?.();
    const sources = await Promise.all(paths.map(relative => this.files.resolve(relative)));
    options.assertCurrent?.();
    // Keep a bounded snapshot so later edits or removals in the file browser cannot rewrite conversation history.
    return this.import(sources, options);
  }

  async read(paths = [], { textBudget = TEXT_BUDGET, imageOffset = 0 } = {}) {
    if (!Array.isArray(paths) || paths.length > MAX_FILES || new Set(paths).size !== paths.length || paths.some(value => typeof value !== 'string' || !(attachmentPath.test(value) || videoPath.test(value)))) throw new Error('附件列表无效');
    const attachments = [], images = [], blocks = [];
    let remaining = textBudget, total = 0, videoTotal = 0;
    for (const relativePath of paths) {
      if (videoPath.test(relativePath)) {
        const attachment = await this.readVideo(relativePath);
        videoTotal += attachment.size;
        if (videoTotal > MAX_VIDEO_BYTES) throw new Error('视频附件总大小不能超过200MB');
        attachments.push(attachment);
        blocks.push(JSON.stringify({ ...attachment, note: '视频已导入项目，可用artifactId配置视频生视频；规格不等于看过画面。只有本轮附带attached-video-observations时才有模型返回的视频观察。' }));
        continue;
      }
      const name = path.posix.basename(relativePath);
      let file;
      try { file = await this.files.resolve(relativePath); }
      catch { throw new Error(`附件「${name}」不存在或已移出项目，请移除后重新添加`); }
      let data;
      try { data = await readFile(file, name); }
      catch (error) { throw new Error(`附件「${name}」读取失败：${error.code ? '文件已变化或无法访问，请重新添加' : error.message}`); }
      total += data.bytes.length;
      if (total > MAX_TOTAL_BYTES) throw new Error('附件总大小不能超过 20 MB');
      const text = data.kind === 'text' ? data.text.slice(0, remaining) : null;
      if (text !== null) remaining -= text.length;
      const attachment = { relativePath, name, kind: data.kind, mimeType: data.mimeType, size: data.bytes.length,
        ...(text !== null ? { characters: data.text.length, includedCharacters: text.length, truncated: text.length < data.text.length } : {}) };
      attachments.push(attachment);
      blocks.push(JSON.stringify({ ...attachment, ...(text !== null ? { text } : { imageIndex: imageOffset + images.length + 1 }) }));
      if (data.image) images.push(data.image);
    }
    return { attachments, images, text: renderAttachments(blocks) };
  }

  // Read the immutable project attachment at full text length for an explicit script import.
  // Conversation context remains bounded; importing a script must not silently truncate it.
  async readText(relativePath) {
    if (typeof relativePath !== 'string' || !attachmentPath.test(relativePath)) throw new Error('附件路径无效');
    const name = path.posix.basename(relativePath);
    const file = await this.files.resolve(relativePath);
    const data = await readFile(file, name);
    if (data.kind !== 'text') throw new Error(`附件「${name}」不是文本剧本`);
    return { name, text: data.text, size: data.bytes.length };
  }

  // Applying an ask-mode proposal is intentionally synchronous so the existing IPC contract stays synchronous.
  // This path is only for text attachments and repeats the same path, size and encoding checks as readText().
  readTextSync(relativePath) {
    if (typeof relativePath !== 'string' || !attachmentPath.test(relativePath)) throw new Error('附件路径无效');
    const name = path.posix.basename(relativePath);
    const parts = relativePath.split('/');
    if (parts.some((part) => !part || part === '.' || part === '..' || part.includes('\\') || /[\x00-\x1f]/.test(part))) throw new Error('附件路径无效');
    const file = path.join(this.files.project.rootPath, ...parts);
    let info;
    try { info = fsSync.lstatSync(file); } catch (error) { throw new Error(`附件「${name}」不存在或已移出项目，请移除后重新添加`); }
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`附件「${name}」不是普通文本文件`);
    if (!info.size) throw new Error('文件为空');
    if (info.size > MAX_TEXT_BYTES) throw new Error('文本文件不能超过 1 MB');
    const bytes = fsSync.readFileSync(file);
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
    let text;
    try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
    catch { throw new Error('文本编码无法读取，请转换为 UTF-8 后重试'); }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) throw new Error('文件包含二进制内容，不能作为文本读取');
    if (!TEXT_TYPES.has(path.extname(name).toLowerCase())) throw new Error(`附件「${name}」不是文本剧本`);
    return { name, text, size: bytes.length };
  }
}

module.exports = { AgentAttachments, MAX_FILES, TEXT_BUDGET, MAX_TOTAL_BYTES, MAX_VIDEO_BYTES };

const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { openDatabase, openProject, PROJECT_FILE, DATABASE_FILE } = require("./project-store.cjs");
const { systemErrorCode } = require('./operation-error.cjs');

const BACKUP_FILE = "donocraft.backup.json";

function assertSeparate(source, target) {
  const from = path.resolve(source);
  const to = path.resolve(target);
  const relative = path.relative(from, to);
  if (!relative || (!relative.startsWith("..") && !path.isAbsolute(relative))) throw new Error("备份目标不能位于项目目录内部");
}

async function copyTree(source, target, root = true) {
  const entries = await fsp.readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (root && [DATABASE_FILE, `${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`, `${DATABASE_FILE}-journal`, BACKUP_FILE].includes(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    const info = await fsp.lstat(from);
    if (info.isSymbolicLink() || (!info.isFile() && !info.isDirectory()) || (info.isFile() && info.nlink !== 1)) throw new Error("项目包含链接或特殊文件，无法安全备份");
    if (info.isDirectory()) { await fsp.mkdir(to); await copyTree(from, to, false); }
    else await fsp.copyFile(from, to, fs.constants.COPYFILE_EXCL);
  }
}

async function snapshotProject(sourceRoot, targetRoot, { requireBackup = false } = {}) {
  const source = await fsp.realpath(sourceRoot);
  const target = path.resolve(targetRoot);
  assertSeparate(source, target);
  try { await fsp.access(target); throw new Error("目标位置已存在，请选择一个新目录"); }
  catch (error) { if (error.message.includes("已存在")) throw error; if (error.code !== "ENOENT") throw error; }
  const project = await openProject(source);
  if (requireBackup) {
    let marker;
    try { marker = JSON.parse(await fsp.readFile(path.join(source, BACKUP_FILE), "utf8")); }
    catch { throw new Error("这不是有效的 DonoCraft 备份"); }
    if (marker?.version !== 1 || marker?.projectId !== project.id) throw new Error("这不是有效的 DonoCraft 备份");
  }
  const staging = `${target}.partial-${randomUUID()}`;
  await fsp.mkdir(staging, { recursive: false });
  try {
    const db = openDatabase(source);
    try { await db.backup(path.join(staging, DATABASE_FILE)); } finally { db.close(); }
    await copyTree(source, staging);
    await fsp.writeFile(path.join(staging, BACKUP_FILE), `${JSON.stringify({ version: 1, projectId: project.id, projectName: project.name, createdAt: new Date().toISOString() }, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
    const verified = await openProject(staging);
    if (verified.id !== project.id) throw new Error("备份身份校验失败");
    const snapshot = openDatabase(staging);
    try {
      const artifacts = snapshot.prepare('SELECT relative_path AS file, size_bytes AS size, sha256 FROM generation_artifacts WHERE project_id = ?').all(project.id);
      for (const item of artifacts) {
        const file = await require('./media-library.cjs').safePath(staging, item.file);
        if ((await fsp.stat(file)).size !== item.size || await require('./media-library.cjs').hashFile(file) !== item.sha256) throw new Error('备份中的媒体产物不完整或已变化，原项目保留，请在操作停止后重新备份');
      }
    } finally { snapshot.close(); }
    await fsp.rename(staging, target);
    return openProject(target);
  } catch (error) {
    try { await fsp.rm(staging, { recursive: true, force: true }); }
    catch (cleanupError) {
      const code = systemErrorCode(cleanupError) || 'CLEANUP_FAILED';
      error.message += `；临时备份目录清理失败（${code}），原项目保留`;
      error.details = { ...error.details, causes: [...(error.details?.causes || []), { layer: 'cleanup', systemCode: code }] };
    }
    throw error;
  }
}

const createBackup = (sourceRoot, targetRoot) => snapshotProject(sourceRoot, targetRoot);
const restoreBackup = (backupRoot, targetRoot) => snapshotProject(backupRoot, targetRoot, { requireBackup: true });

module.exports = { createBackup, restoreBackup, BACKUP_FILE };

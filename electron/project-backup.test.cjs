const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { initializeProject, openProject } = require("./project-store.cjs");
const { createBackup, restoreBackup, BACKUP_FILE } = require("./project-backup.cjs");

test("creates and restores a verified portable project snapshot", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-backup-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, "source"), { name: "六月霜" });
  await fs.mkdir(path.join(project.rootPath, "scripts"));
  await fs.writeFile(path.join(project.rootPath, "scripts", "chapter.txt"), "不可丢失");
  const backup = path.join(root, "backup");
  await createBackup(project.rootPath, backup);
  const marker = JSON.parse(await fs.readFile(path.join(backup, BACKUP_FILE), "utf8"));
  assert.equal(marker.projectId, project.id);
  const restoredPath = path.join(root, "restored");
  const restored = await restoreBackup(backup, restoredPath);
  assert.equal(restored.id, project.id);
  assert.equal(await fs.readFile(path.join(restoredPath, "scripts", "chapter.txt"), "utf8"), "不可丢失");
  assert.equal((await openProject(restoredPath)).name, "六月霜");
  await assert.rejects(createBackup(project.rootPath, path.join(project.rootPath, "nested")), /内部/);
});

test("rejects unmarked restore sources and linked project files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-backup-reject-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, "source"));
  await fs.mkdir(path.join(project.rootPath, "assets"));
  await assert.rejects(restoreBackup(project.rootPath, path.join(root, "restore")), /有效的 DonoCraft 备份/);
  await fs.symlink(path.join(project.rootPath, "donocraft.project.json"), path.join(project.rootPath, "assets", "linked"));
  await assert.rejects(createBackup(project.rootPath, path.join(root, "backup")), /链接或特殊文件/);
});

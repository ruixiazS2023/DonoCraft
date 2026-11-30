const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { initializeProject } = require("./project-store.cjs");
const { ProjectFiles } = require("./project-files.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-files-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, "project"));
  return { root, project, files: new ProjectFiles(project) };
}

test("lists actual folders, observes external moves and keeps project internals private", async (t) => {
  const { project, files } = await fixture(t);
  assert.deepEqual(await files.list(), []);
  await fs.mkdir(path.join(project.rootPath, "我的资料"));
  await fs.mkdir(path.join(project.rootPath, ".donocraft"));
  await fs.writeFile(path.join(project.rootPath, "我的资料", "custom.png"), "image");
  assert.deepEqual((await files.list()).map((item) => item.name), ["我的资料"]);
  assert.deepEqual(await files.list("我的资料"), [{ name: "custom.png", relativePath: "我的资料/custom.png", kind: "image" }]);
  await fs.rename(path.join(project.rootPath, "我的资料"), path.join(project.rootPath, "新目录"));
  assert.equal((await files.list())[0].name, "新目录");
  for (const relative of ["../outside", "/etc/passwd", ".donocraft", "donocraft.db", "新目录/../donocraft.db", "新目录\\escape"]) await assert.rejects(files.resolve(relative));
  await fs.symlink(project.rootPath, path.join(project.rootPath, "link"));
  await assert.rejects(files.list("link"), /链接/);
  await assert.rejects(files.preview("新目录"), /不支持预览/);
});

test("imports arbitrary files and nested folders without categorizing or overwriting", async (t) => {
  const { root, project, files } = await fixture(t);
  const source = path.join(root, "原有项目");
  await fs.mkdir(path.join(source, "自定义", "更深一层"), { recursive: true });
  await fs.writeFile(path.join(source, "自定义", "更深一层", "角色卡.psd"), "source");
  await fs.writeFile(path.join(root, "笔记.txt"), "notes");
  const imported = await files.import([source, path.join(root, "笔记.txt")], "");
  assert.equal(imported.failures.length, 0);
  assert.equal(await fs.readFile(path.join(project.rootPath, "原有项目", "自定义", "更深一层", "角色卡.psd"), "utf8"), "source");
  const again = await files.import([source, path.join(root, "笔记.txt")], "");
  assert.deepEqual(again.imported, ["原有项目 (1)", "笔记 (1).txt"]);
  const nested = await files.import([path.join(root, "笔记.txt")], "原有项目/自定义");
  assert.deepEqual(nested.imported, ["原有项目/自定义/笔记.txt"]);
  assert.equal(await fs.readFile(path.join(root, "笔记.txt"), "utf8"), "notes");
});

test("reports failed files, denies recursive imports and rolls back a stale session", async (t) => {
  const { root, project, files } = await fixture(t);
  await fs.writeFile(path.join(root, "keep.txt"), "keep");
  const result = await files.import([path.join(root, "missing"), path.join(root, "keep.txt"), project.rootPath], "");
  assert.deepEqual(result.imported, ["keep.txt"]);
  assert.equal(result.failures.length, 2);
  let checks = 0;
  const stale = await files.import([path.join(root, "keep.txt")], "", { assertCurrent: () => { if (++checks > 2) throw new Error("会话失效"); } });
  assert.equal(stale.imported.length, 0);
  assert.equal(stale.failures.length, 1);
  assert.deepEqual((await files.list()).map((item) => item.name), ["keep.txt"]);
  const linked = path.join(root, "linked-folder");
  await fs.mkdir(linked);
  await fs.symlink(path.join(root, "keep.txt"), path.join(linked, "link.txt"));
  assert.equal((await files.import([linked], "")).failures.length, 1);
  await assert.rejects(fs.stat(path.join(project.rootPath, "linked-folder")), { code: "ENOENT" });
});

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { ensureProjectsRoot, projectsRootPath, resolveNewProjectPath } = require("./project-workspace.cjs");

test("new projects default to the workspace but may be created anywhere", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-workspace-test-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const documents = path.join(root, "Documents");
  assert.equal(projectsRootPath(documents), path.join(documents, "DonoCraftProjects"));
  const projectsRoot = await ensureProjectsRoot(documents);
  assert.equal(projectsRoot, await fs.realpath(path.join(documents, "DonoCraftProjects")));

  const projectPath = path.join(projectsRoot, "六月霜");
  assert.equal(await resolveNewProjectPath(projectPath), projectPath);
  for (const candidate of [path.join(projectsRoot, "nested", "project"), path.join(root, "outside"), path.join(root, "其他文件夹", "电影项目")]) {
    assert.equal(await resolveNewProjectPath(candidate), candidate);
  }
  await assert.rejects(resolveNewProjectPath('   '), /不能为空/);

  const outside = path.join(root, "outside-target");
  await fs.mkdir(outside);
  const linked = path.join(projectsRoot, "linked-project");
  await fs.symlink(outside, linked, "dir");
  await assert.rejects(resolveNewProjectPath(linked), /不能是链接/);
});

test("managed workspace cannot be redirected through a symlink", async (t) => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-workspace-link-test-")));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const documents = path.join(root, "Documents");
  await fs.mkdir(documents);
  const outside = path.join(root, "outside");
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(documents, "DonoCraftProjects"), "dir");
  await assert.rejects(ensureProjectsRoot(documents), /不能是链接/);
});

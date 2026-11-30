const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { RecentProjects } = require("./recent-projects.cjs");

test("recent projects persist, reorder and remain bounded", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "donocraft-recents-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "recent-projects.json");
  const store = new RecentProjects(file);
  for (let i = 0; i < 14; i++) store.remember({ id: `id-${i}`, name: `项目 ${i}`, projectType: "short_drama", rootPath: path.join(root, `${i}`) });
  assert.equal(store.list().length, 12);
  store.remember({ id: "id-5", name: "更新名称", projectType: "short_drama", rootPath: path.join(root, "5") });
  assert.equal(new RecentProjects(file).latest().name, "更新名称");
  store.forget("id-5");
  assert.equal(store.find("id-5"), null);
});

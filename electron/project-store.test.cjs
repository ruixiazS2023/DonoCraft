const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { initializeProject, openProject, renameProject, openDatabase, PROJECT_FILE, DATABASE_FILE } = require("./project-store.cjs");
const { readDraft, writeDraft, createShot, listShots, setShotStatus, workflowState, saveWorkflow } = require("./project-store.cjs");

const sampleDraft = { version: 1, script: "六月霜", fileName: "第一章.txt", showSample: false,
  step: "image", selectedShot: "S01", generation: "running", brief: null };

test("drafts survive reopen and relocation and remain isolated", async (t) => {
  const root = await fixture(t);
  const a = await initializeProject(path.join(root, "A"));
  const b = await initializeProject(path.join(root, "B"));
  assert.equal(readDraft(a), null);
  writeDraft(a, sampleDraft);
  assert.equal(readDraft(b), null);
  writeDraft(b, { ...sampleDraft, script: "另一个故事" });
  assert.equal(readDraft(await openProject(a.rootPath)).script, "六月霜");
  const moved = path.join(root, "moved");
  await fs.rename(a.rootPath, moved);
  assert.equal(readDraft(await openProject(moved)).script, "六月霜");
  writeDraft(b, null);
  assert.equal(readDraft(await openProject(b.rootPath)), null);
});

test("invalid input leaves the last valid draft intact", async (t) => {
  const project = await initializeProject(await fixture(t));
  writeDraft(project, sampleDraft);
  for (const invalid of [undefined, {}, { ...sampleDraft, script: "a".repeat(200001) },
    { ...sampleDraft, step: "unknown" }, { ...sampleDraft, selectedShot: "../../escape" }]) {
    assert.throws(() => writeDraft(project, invalid));
    assert.equal(readDraft(project).script, sampleDraft.script);
  }
  writeDraft(project, { ...sampleDraft, apiKey: "must-not-persist" });
  assert.equal(readDraft(project).apiKey, undefined);
});

test("persists a bounded shot brief without accepting malformed fields", async (t) => {
  const project = await initializeProject(await fixture(t));
  const brief = {
    intent: "product", subject: "一只青瓷茶杯", action: "缓慢转动展示釉面",
    visualFocus: "柔和侧光，桌面水汽清晰", referenceNotes: "保持青绿色，不出现文字",
    aspectRatio: "16:9", durationSeconds: 8,
  };
  writeDraft(project, { ...sampleDraft, brief });
  assert.deepEqual(readDraft(project).brief, brief);
  for (const invalidBrief of [
    { ...brief, intent: "unknown" },
    { ...brief, subject: "x".repeat(121) },
    { ...brief, durationSeconds: 7 },
    { ...brief, referenceNotes: "x".repeat(241) },
  ]) {
    assert.throws(() => writeDraft(project, { ...sampleDraft, brief: invalidBrief }));
    assert.deepEqual(readDraft(project).brief, brief);
  }
});

test("shot status uses stored project data", async (t) => {
  const project = await initializeProject(await fixture(t));
  writeDraft(project, { ...sampleDraft, script: "真实剧本" });
  assert.equal(readDraft(project).script, "真实剧本");
  const shot = createShot(project, { title: "真实第一镜" });
  assert.equal(shot.shotNumber, "S01");
  assert.equal(listShots(project)[0].title, "真实第一镜");
  assert.equal(setShotStatus(project, shot.id, "approved").status, "approved");
  assert.equal(listShots(project)[0].status, "approved");
  assert.throws(() => setShotStatus(project, shot.id, "deleted"), /审核状态/);
  const other = await initializeProject(path.join(await fixture(t), "other"));
  assert.throws(() => setShotStatus(other, shot.id, "approved"), /不属于当前项目/);
});

test("new projects include provider task and artifact columns", async (t) => {
  const project = await initializeProject(await fixture(t));
  const db = openDatabase(project.rootPath);
  const jobs = new Set(db.prepare("PRAGMA table_info(generation_jobs)").all().map((row) => row.name));
  const artifacts = new Set(db.prepare("PRAGMA table_info(generation_artifacts)").all().map((row) => row.name));
  const agentRuns = new Set(db.prepare("PRAGMA table_info(agent_runs)").all().map((row) => row.name));
  const workflowRuns = new Set(db.prepare("PRAGMA table_info(workflow_runs)").all().map((row) => row.name));
  const workflowRunNodes = new Set(db.prepare("PRAGMA table_info(workflow_run_nodes)").all().map((row) => row.name));
  const workflowRunNodeForeignKeys = db.prepare("PRAGMA foreign_key_list(workflow_run_nodes)").all();
  db.close();
  for (const column of ["shot_id", "source_type", "execution_location", "provider_job_id", "provider_status", "progress",
    "agent_run_id", "submitted_at", "completed_at", "error_code", "retryable", "input_json", "input_hash", "result_json", "attempts", "selected_at"]) {
    assert.ok(jobs.has(column), `missing job column ${column}`);
  }
  for (const column of ["project_id", "parent_run_id", "kind", "status", "goal", "base_workspace_revision", "input_json", "output_json", "generation_limit", "generation_count", "linked_job_id"]) {
    assert.ok(agentRuns.has(column), `missing agent run column ${column}`);
  }
  for (const column of ["project_id", "shot_id", "job_id", "kind", "source_type", "relative_path", "mime_type", "size_bytes", "sha256", "metadata_json", "selected_at"]) {
    assert.ok(artifacts.has(column), `missing artifact column ${column}`);
  }
  for (const column of ["snapshot_json", "workspace_revision"]) assert.ok(workflowRuns.has(column), `missing workflow run column ${column}`);
  for (const column of ["node_snapshot_json", "input_snapshot_json", "output_artifact_id", "output_json", "attempt_count", "review_decision", "review_note"]) {
    assert.ok(workflowRunNodes.has(column), `missing workflow run node column ${column}`);
  }
  assert.equal(workflowRunNodeForeignKeys.some((row) => row.table === "workflow_nodes"), false);
});

test("migrates legacy run nodes away from live workflow node cascading deletes", async (t) => {
  const project = await initializeProject(await fixture(t));
  const db = openDatabase(project.rootPath);
  const runId = "11111111-1111-4111-8111-111111111111";
  const timestamp = new Date().toISOString();
  db.prepare(`INSERT INTO workflow_runs (id, project_id, scope, status, created_at, updated_at)
    VALUES (?, ?, 'all', 'running', ?, ?)`).run(runId, project.id, timestamp, timestamp);
  db.pragma("foreign_keys = OFF");
  db.exec(`DROP TABLE workflow_run_nodes;
    CREATE TABLE workflow_run_nodes (
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL REFERENCES workflow_nodes(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending', job_id TEXT REFERENCES generation_jobs(id) ON DELETE SET NULL,
      error_message TEXT, started_at TEXT, completed_at TEXT, updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, node_id)
    );`);
  db.prepare(`INSERT INTO workflow_run_nodes (run_id, node_id, status, updated_at) VALUES (?, 'image-1', 'succeeded', ?)`)
    .run(runId, timestamp);
  db.close();

  const migrated = openDatabase(project.rootPath);
  assert.equal(migrated.prepare("SELECT status FROM workflow_runs WHERE id = ?").get(runId).status, "failed");
  assert.equal(migrated.prepare("SELECT node_id AS nodeId FROM workflow_run_nodes WHERE run_id = ?").get(runId).nodeId, "image-1");
  migrated.prepare("DELETE FROM workflow_nodes WHERE id = 'image-1' AND project_id = ?").run(project.id);
  assert.equal(migrated.prepare("SELECT count(*) AS value FROM workflow_run_nodes WHERE run_id = ?").get(runId).value, 1);
  assert.equal(migrated.prepare("PRAGMA foreign_key_list(workflow_run_nodes)").all().some((row) => row.table === "workflow_nodes"), false);
  migrated.close();
});

test("adds the Agent job linkage before indexing an older project database", async (t) => {
  const project = await initializeProject(await fixture(t));
  const oldDb = openDatabase(project.rootPath);
  oldDb.exec("DROP INDEX idx_jobs_agent_run; ALTER TABLE generation_jobs DROP COLUMN agent_run_id");
  oldDb.close();
  const migrated = openDatabase(project.rootPath);
  const columns = new Set(migrated.prepare("PRAGMA table_info(generation_jobs)").all().map((row) => row.name));
  const index = migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_jobs_agent_run'").get();
  migrated.close();
  assert.ok(columns.has("agent_run_id"));
  assert.equal(index.name, "idx_jobs_agent_run");
});

test("new projects start with a generic persisted workflow and save edits", async (t) => {
  const project = await initializeProject(await fixture(t));
  const initial = workflowState(project);
  assert.equal(initial.nodes.length, 3);
  assert.equal(initial.edges.length, 2);
  assert.deepEqual(initial.nodes.map((node) => node.data.label), ["图片生成", "视频生成", "镜头审核"]);
  assert.equal(initial.nodes.every((node) => node.data.status === "待配置"), true);

  const edited = {
    nodes: initial.nodes.map((node) => node.id === "video-1" ? { ...node, data: { ...node.data, label: "视频版本" }, position: { x: 700, y: 120 } } : node),
    edges: initial.edges,
  };
  const saved = saveWorkflow(project, edited);
  assert.equal(saved.nodes.find((node) => node.id === "video-1").data.label, "视频版本");
  assert.deepEqual(workflowState(project).nodes.find((node) => node.id === "video-1").position, { x: 700, y: 120 });
  saveWorkflow(project, { nodes: [], edges: [] });
  assert.deepEqual(workflowState(project), { nodes: [], edges: [] });
  assert.throws(() => saveWorkflow(project, { nodes: [{ ...initial.nodes[0], shotId: "../../outside" }], edges: [] }), /镜头编号无效/);
  assert.throws(() => saveWorkflow(project, { nodes: [{ ...initial.nodes[0], data: { ...initial.nodes[0].data, kind: "shell" } }], edges: [] }), /节点类型无效/);

  assert.throws(() => saveWorkflow(project, { nodes: [{ ...initial.nodes[0], data: { ...initial.nodes[0].data, kind: "music" } }], edges: [] }), /节点类型无效/);
});

test('unbound generation drafts persist without creating shots and reject invalid fields', async (t) => {
  const project = await initializeProject(await fixture(t));
  const graph = workflowState(project);
  const video = graph.nodes.find(node => node.data.kind === 'video');
  const draft = { prompt: '清晨海边，镜头缓慢推进', model: 'video-model', aspectRatio: '9:16', durationSeconds: 4 };
  video.data.generationDraft = draft;
  saveWorkflow(project, graph);
  const reopened = await openProject(project.rootPath);
  assert.deepEqual(workflowState(reopened).nodes.find(node => node.id === video.id).data.generationDraft, draft);
  assert.equal(listShots(reopened).length, 0);
  for (const invalid of [{ ...draft, prompt: 'x'.repeat(4001) }, { ...draft, durationSeconds: 1 },
    { ...draft, durationSeconds: 3.5 }, { ...draft, aspectRatio: 'invalid' }, { ...draft, model: '\u0000' }]) {
    video.data.generationDraft = invalid;
    assert.throws(() => saveWorkflow(project, graph));
    assert.deepEqual(workflowState(project).nodes.find(node => node.id === video.id).data.generationDraft, draft);
  }
});

test("empty workflows receive the default workflow when the canvas is first opened", async (t) => {
  const project = await initializeProject(await fixture(t));
  const db = openDatabase(project.rootPath);
  db.prepare("DELETE FROM workflow_edges WHERE project_id = ?").run(project.id);
  db.prepare("DELETE FROM workflow_nodes WHERE project_id = ?").run(project.id);
  db.prepare("DELETE FROM workflow_meta WHERE project_id = ?").run(project.id);
  db.close();
  assert.equal(workflowState(project).nodes.length, 3);
  assert.equal(workflowState(project).edges.length, 2);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-store-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test("create, reopen and relocate a local project", async (t) => {
  const root = await fixture(t);
  const original = await initializeProject(path.join(root, "项目"), { name: "六月霜" });
  assert.equal((await openProject(original.rootPath)).id, original.id);
  assert.deepEqual((await fs.readdir(original.rootPath)).sort(), [DATABASE_FILE, PROJECT_FILE].sort());
  const moved = path.join(root, "搬迁项目");
  await fs.rename(original.rootPath, moved);
  const restored = await openProject(moved);
  assert.equal(restored.id, original.id);
  assert.equal(restored.rootPath, await fs.realpath(moved));
});

test("never overwrite an existing folder", async (t) => {
  const root = await fixture(t);
  await fs.writeFile(path.join(root, "keep.txt"), "keep");
  await assert.rejects(initializeProject(root), /已有内容/);
  assert.equal(await fs.readFile(path.join(root, "keep.txt"), "utf8"), "keep");
  await assert.rejects(initializeProject("/"), /根目录/);
});

test("opens an existing folder without reorganizing its contents", async (t) => {
  const root = await fixture(t);
  await fs.mkdir(path.join(root, "自定义资料", "参考"), { recursive: true });
  await fs.writeFile(path.join(root, "自定义资料", "参考", "角色.txt"), "已有内容");
  const project = await openProject(root, { initialize: true });
  assert.equal(await fs.readFile(path.join(root, "自定义资料", "参考", "角色.txt"), "utf8"), "已有内容");
  assert.equal((await openProject(root, { initialize: true })).id, project.id);
  assert.deepEqual((await fs.readdir(root)).sort(), [DATABASE_FILE, PROJECT_FILE, "自定义资料"].sort());
  const conflicted = await fixture(t);
  await fs.writeFile(path.join(conflicted, DATABASE_FILE), "existing database");
  await assert.rejects(openProject(conflicted, { initialize: true }), /已存在项目数据/);
  assert.equal(await fs.readFile(path.join(conflicted, DATABASE_FILE), "utf8"), "existing database");
});

test("renames project metadata without renaming or replacing its folder", async (t) => {
  const root = await fixture(t);
  const project = await initializeProject(path.join(root, "stable-folder"), { name: "旧名称" });
  const renamed = await renameProject(project, "新名称");
  assert.equal(renamed.name, "新名称");
  assert.equal((await openProject(project.rootPath)).name, "新名称");
  assert.equal(renamed.rootPath, project.rootPath);
  for (const invalid of ["", "x".repeat(81), "bad\nname"]) await assert.rejects(renameProject(renamed, invalid));
});

test("missing database is not silently recreated", async (t) => {
  const root = await fixture(t);
  await initializeProject(root);
  await fs.rename(path.join(root, DATABASE_FILE), path.join(root, "backup.db"));
  await assert.rejects(openProject(root), /数据库缺失/);
  await assert.rejects(fs.stat(path.join(root, DATABASE_FILE)), { code: "ENOENT" });
});

test("reject outdated and mismatched manifests", async (t) => {
  const root = await fixture(t);
  await initializeProject(root);
  const file = path.join(root, PROJECT_FILE);
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  for (const value of [null, { ...manifest, schemaVersion: 999 }, { ...manifest, id: "other" }]) {
    await fs.writeFile(file, JSON.stringify(value));
    await assert.rejects(openProject(root));
  }
});

test("reject database and SQLite sidecar symlinks without touching their targets", async (t) => {
  const root = await fixture(t);
  const project = path.join(root, "project");
  await initializeProject(project);
  const outside = path.join(root, "outside");
  await fs.writeFile(outside, "do not modify");
  for (const name of [`${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`, DATABASE_FILE]) {
    const target = path.join(project, name);
    if (name === DATABASE_FILE) await fs.rename(target, target + ".backup");
    await fs.symlink(outside, target);
    await assert.rejects(openProject(project), /不能使用链接/);
    assert.equal(await fs.readFile(outside, "utf8"), "do not modify");
    await fs.unlink(target);
  }
});

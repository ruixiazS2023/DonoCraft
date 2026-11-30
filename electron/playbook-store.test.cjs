const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { initializeProject, createShot, openDatabase } = require("./project-store.cjs");
const { readWorkspace, writeWorkspace } = require("./workspace-store.cjs");
const { createAsset, snapshotOf, continuityState } = require("./continuity-store.cjs");
const {
  applyItem,
  applyTemplate,
  inspectItem,
  listItems,
  readSettings,
  savePreset,
  saveRecipe,
  saveSettings,
} = require("./playbook-store.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-playbook-test-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const shot = createShot(project, { title: "第一镜" });
  const second = createShot(project, { title: "第二镜" });
  const state = readWorkspace(project);
  const config = { id: `${shot.id}:video`, shotId: shot.id, name: "视频配置", kind: "video", prompt: "原始镜头", model: "seedance-test", aspectRatio: "16:9", durationSeconds: 8, seed: "42", parentJobId: null, changeNote: "", revision: 0 };
  writeWorkspace(project, { ...state, activeShotId: shot.id, activeConfigId: config.id, configs: { [config.id]: config }, configSelections: { [shot.id]: config.id }, descriptions: { [shot.id]: "第一镜描述", [second.id]: "第二镜描述" } });
  return { project, shot, second, config };
}

function provider(kind = "video") {
  return { id: `provider-${kind}`, displayName: "测试服务", model: "seedance-test", sourceType: "generated", executionLocation: "remote", realGeneration: true, sendsAssets: true, kinds: [kind], cost: { mode: "unknown", amount: null, currency: null } };
}

function insertSuccess(project, shot, input, { withArtifact = true } = {}) {
  const jobId = randomUUID();
  const artifactId = randomUUID();
  const now = new Date().toISOString();
  const bytes = Buffer.from("managed-artifact");
  const relative = `.donocraft/test/${artifactId}.mp4`;
  const db = openDatabase(project.rootPath);
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO generation_jobs
        (id, project_id, shot_id, status, provider, model, source_type, execution_location, provider_status, progress,
         idempotency_key, input_json, input_hash, result_json, attempts, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, 'succeeded', 'provider-video', 'seedance-test', 'generated', 'remote', 'succeeded', 1, ?, ?, ?, ?, 1, ?, ?, ?)`)
        .run(jobId, project.id, shot.id, jobId, JSON.stringify({ ...input, shotId: shot.id }), "hash", JSON.stringify({ state: "succeeded", artifactId }), now, now, now);
      if (withArtifact) db.prepare(`INSERT INTO generation_artifacts
        (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, created_at)
        VALUES (?, ?, ?, ?, 'video', 'generated', ?, 'video/mp4', 1920, 1080, 8, ?, ?, '{}', ?)`)
        .run(artifactId, project.id, shot.id, jobId, relative, bytes.length, createHash("sha256").update(bytes).digest("hex"), now);
    })();
  } finally { db.close(); }
  return { jobId, artifactId };
}

test("保存项目设定、镜头覆盖并保持来源优先级", async (t) => {
  const { project, shot } = await fixture(t);
  const initial = readSettings(project, shot.id);
  const values = { visualStyle: "写实电影感", colorPalette: "冷色", mood: "压抑", cameraLanguage: "慢推", continuityRules: "服装保持一致" };
  const saved = saveSettings(project, { scope: "project", expectedRevision: initial.project.revision, values });
  assert.equal(saved.project.revision, 1);
  const shotValues = { ...values, mood: "紧张" };
  const overrode = saveSettings(project, { scope: "shot", shotId: shot.id, expectedRevision: 0, values: shotValues });
  assert.equal(overrode.shot.revision, 1);
  const effective = readSettings(project, shot.id);
  assert.equal(effective.effective.values.mood, "紧张");
  assert.equal(effective.effective.sources.mood, "shot");
  assert.equal(effective.effective.sources.cameraLanguage, "shot");
  assert.throws(() => saveSettings(project, { scope: "project", expectedRevision: 0, values }), /其他操作/);
  assert.throws(() => saveSettings(project, { scope: "shot", shotId: "foreign", expectedRevision: 0, values }), /无效|不属于/);
});

test("模板和提示词预设应用到当前配置并保留工作区冲突检查", async (t) => {
  const { project, shot, config } = await fixture(t);
  const before = readWorkspace(project);
  const templateResult = applyTemplate(project, { templateId: "suspense-story", targetShotId: shot.id, configId: config.id, workspaceRevision: before.revision, configRevision: config.revision, settingsRevision: 0 });
  assert.equal(templateResult.template.id, "suspense-story");
  assert.equal(templateResult.settings.project.revision, 1);
  assert.match(readWorkspace(project).configs[config.id].prompt, /悬疑/);
  const current = readWorkspace(project);
  const preset = savePreset(project, { name: "悬疑视频预设", description: "首版", shotId: shot.id, configId: config.id, workspaceRevision: current.revision });
  assert.equal(preset.kind, "preset");
  const secondConfig = { id: `${shot.id}:video:second`, ...config, id: `${shot.id}:video:second`, name: "第二配置", revision: 0 };
  const next = writeWorkspace(project, { ...current, configs: { ...current.configs, [secondConfig.id]: secondConfig }, activeConfigId: secondConfig.id });
  const applied = applyItem(project, { itemId: preset.id, targetShotId: shot.id, configId: secondConfig.id, workspaceRevision: next.revision, configRevision: secondConfig.revision }, provider());
  assert.equal(applied.check.canApply, true);
  assert.equal(readWorkspace(project).configs[secondConfig.id].prompt, preset.payload.config.prompt);
  assert.throws(() => applyItem(project, { itemId: preset.id, targetShotId: shot.id, configId: secondConfig.id, workspaceRevision: next.revision, configRevision: secondConfig.revision }, provider()), /已变化/);
});

test("成功版本配方保存真实来源，应用时复制设定和精确引用并检查失效", async (t) => {
  const { project, shot, second, config } = await fixture(t);
  const asset = createAsset(project, shot.id, { type: "character", name: "主角", continuityNote: "深色外套" });
  const settings = readSettings(project, shot.id);
  const state = continuityState(project, shot.id);
  const input = { kind: "video", shot: shot.shotNumber, shotId: shot.id, script: "第一镜", prompt: "成功版本提示词", model: "seedance-test", aspectRatio: "16:9", durationSeconds: 8, seed: 42, parentJobId: null, changeNote: "", assetRefs: snapshotOf(state.references), settingSnapshot: { version: 1, projectRevision: settings.project.revision, shotRevision: settings.shot.revision, values: settings.effective.values, sources: settings.effective.sources } };
  const source = insertSuccess(project, shot, input);
  const recipe = saveRecipe(project, { name: "首镜成功配方", description: "真实版本来源", jobId: source.jobId });
  assert.equal(recipe.kind, "recipe");
  assert.equal(recipe.sourceJobId, source.jobId);
  assert.equal(recipe.payload.assetRefs[0].versionId, asset.latestVersion.id);
  const targetState = readWorkspace(project);
  const targetConfig = { id: `${second.id}:video`, shotId: second.id, name: "目标配置", kind: "video", prompt: "目标", model: "", aspectRatio: "1:1", durationSeconds: 4, seed: "", parentJobId: null, changeNote: "", revision: 0 };
  const targetWorkspace = writeWorkspace(project, { ...targetState, activeShotId: second.id, activeConfigId: targetConfig.id, configs: { ...targetState.configs, [targetConfig.id]: targetConfig }, configSelections: { ...targetState.configSelections, [second.id]: targetConfig.id } });
  const check = inspectItem(project, recipe.id, second.id, provider());
  assert.equal(check.canApply, true);
  const applied = applyItem(project, { itemId: recipe.id, targetShotId: second.id, configId: targetConfig.id, workspaceRevision: targetWorkspace.revision, configRevision: targetConfig.revision }, provider());
  assert.equal(applied.settings.effective.values.visualStyle, "");
  assert.equal(continuityState(project, second.id).references[0].versionId, asset.latestVersion.id);
  assert.equal(readWorkspace(project).configs[targetConfig.id].playbookSource.itemId, recipe.id);
  const db = openDatabase(project.rootPath);
  try { db.prepare("DELETE FROM asset_versions WHERE id = ?").run(asset.latestVersion.id); } finally { db.close(); }
  const stale = inspectItem(project, recipe.id, second.id, provider());
  assert.equal(stale.canApply, false);
  assert.ok(stale.issues.some((issue) => issue.code.startsWith("reference-missing")));
});

test("缺少实际成功产物时不能保存成功配方，且项目资料彼此隔离", async (t) => {
  const { project, shot } = await fixture(t);
  const otherRoot = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-playbook-other-"));
  t.after(() => fs.rm(otherRoot, { recursive: true, force: true }));
  const other = await initializeProject(otherRoot);
  const otherShot = createShot(other, { title: "外部" });
  const source = insertSuccess(project, shot, { kind: "video", shot: shot.shotNumber, shotId: shot.id, script: "x", prompt: "x", model: "seedance-test", aspectRatio: "16:9", durationSeconds: 8, seed: null, parentJobId: null, changeNote: "", assetRefs: [] }, { withArtifact: false });
  assert.throws(() => saveRecipe(project, { name: "无产物", jobId: source.jobId }), /受管理产物/);
  assert.throws(() => readSettings(other, shot.id), /不属于/);
  assert.deepEqual(listItems(other), []);
  assert.equal(otherShot.title, "外部");
});

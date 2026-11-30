const { randomUUID } = require("node:crypto");
const { openDatabase } = require("./project-store.cjs");
const { readWorkspace, validateWorkspace } = require("./workspace-store.cjs");

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const ID_PATTERN = /^[\w:-]{1,128}$/;
const SETTING_KEYS = ["visualStyle", "colorPalette", "mood", "cameraLanguage", "continuityRules"];
const SETTING_LABELS = { visualStyle: "视觉风格", colorPalette: "色彩", mood: "情绪", cameraLanguage: "镜头语言", continuityRules: "连续性规则" };
const REFERENCE_USAGES = ["general", "subject", "identity", "scene", "composition", "style"];
const EMPTY_SETTINGS = Object.freeze(Object.fromEntries(SETTING_KEYS.map((key) => [key, ""])));

const BUILT_IN_TEMPLATES = Object.freeze([
  {
    id: "suspense-story",
    name: "悬疑叙事",
    description: "克制低照度、缓慢推进和明确的视觉悬念。",
    settings: { visualStyle: "写实电影感，克制构图", colorPalette: "低饱和冷色，局部暖光", mood: "压抑、悬疑、逐步揭示", cameraLanguage: "稳定慢推，关键处保留停顿", continuityRules: "人物服装、主光方向和关键道具位置保持一致" },
    config: { prompt: "写实悬疑短片，低照度环境，克制运镜，主体动作清晰，保留关键视觉悬念", model: "", aspectRatio: "16:9", durationSeconds: 8, seed: "" },
  },
  {
    id: "product-focus",
    name: "产品质感",
    description: "干净背景、可检查材质和稳定的产品运动。",
    settings: { visualStyle: "高端商业产品摄影，真实材质", colorPalette: "中性背景，产品品牌色作为重点", mood: "精确、克制、可信", cameraLanguage: "平稳环绕或缓慢推进，避免剧烈抖动", continuityRules: "产品结构、标识、颜色与材质必须保持一致" },
    config: { prompt: "商业产品短片，产品完整清晰，真实材质与反射，干净背景，稳定缓慢运镜", model: "", aspectRatio: "16:9", durationSeconds: 6, seed: "" },
  },
  {
    id: "character-portrait",
    name: "人物短片",
    description: "以人物身份和表演为中心，减少无关环境变化。",
    settings: { visualStyle: "自然写实人像，细腻肤色与服装纹理", colorPalette: "自然肤色，环境色不过度偏移", mood: "亲近、专注、具有叙事感", cameraLanguage: "中近景为主，轻微跟随人物动作", continuityRules: "人物身份、发型、服装和年龄特征保持一致" },
    config: { prompt: "写实人物短片，身份特征稳定，表演自然，中近景构图，环境变化克制", model: "", aspectRatio: "9:16", durationSeconds: 6, seed: "" },
  },
]);

function cleanText(value, label, max, { required = false } = {}) {
  if (typeof value !== "string" || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error(`${label}无效`);
  const result = value.trim();
  if (required && !result) throw new Error(`${label}不能为空`);
  return result;
}

function assertId(value, label, uuid = false) {
  if (typeof value !== "string" || !(uuid ? UUID_PATTERN : ID_PATTERN).test(value)) throw new Error(`${label}无效`);
  return value;
}

function normalizeSettings(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("创作设定无效");
  if (Object.keys(value).some((key) => !SETTING_KEYS.includes(key))) throw new Error("创作设定包含未知字段");
  return Object.fromEntries(SETTING_KEYS.map((key) => [key, cleanText(value[key] || "", "创作设定", key === "continuityRules" ? 2000 : 1000)]));
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function getShot(db, projectId, shotId) {
  assertId(shotId, "镜头编号", true);
  const shot = db.prepare("SELECT id, shot_number AS shotNumber, title, status FROM shots WHERE id = ? AND project_id = ?").get(shotId, projectId);
  if (!shot) throw new Error("镜头不存在或不属于当前项目");
  return shot;
}

function settingRow(db, projectId, shotId = null) {
  const row = shotId
    ? db.prepare("SELECT revision, payload_json AS payload, updated_at AS updatedAt FROM shot_settings WHERE project_id = ? AND shot_id = ?").get(projectId, shotId)
    : db.prepare("SELECT revision, payload_json AS payload, updated_at AS updatedAt FROM project_settings WHERE project_id = ?").get(projectId);
  return row ? { revision: row.revision, values: normalizeSettings(parseJson(row.payload, {})), updatedAt: row.updatedAt } : { revision: 0, values: { ...EMPTY_SETTINGS }, updatedAt: null };
}

function settingsStateInDatabase(db, projectId, shotId = null) {
  const project = settingRow(db, projectId);
  const shot = shotId ? settingRow(db, projectId, shotId) : { revision: 0, values: { ...EMPTY_SETTINGS }, updatedAt: null };
  const values = {};
  const sources = {};
  for (const key of SETTING_KEYS) {
    values[key] = shot.values[key] || project.values[key] || "";
    sources[key] = shot.values[key] ? "shot" : project.values[key] ? "project" : "unset";
  }
  return { project, shot: shotId ? { ...shot, shotId } : null, effective: { values, sources } };
}

function withDatabase(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id)) throw new Error("项目身份不匹配");
    return operation(db);
  } finally { db.close(); }
}

function readSettings(project, shotId = null) {
  return withDatabase(project, (db) => {
    if (shotId) getShot(db, project.id, shotId);
    return { ...settingsStateInDatabase(db, project.id, shotId), templates: BUILT_IN_TEMPLATES };
  });
}

function writeSettingRow(db, projectId, scope, shotId, expectedRevision, values, now) {
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("设定版本无效");
  const table = scope === "project" ? "project_settings" : "shot_settings";
  const where = scope === "project" ? "project_id = ?" : "project_id = ? AND shot_id = ?";
  const parameters = scope === "project" ? [projectId] : [projectId, shotId];
  const current = db.prepare(`SELECT revision FROM ${table} WHERE ${where}`).get(...parameters);
  if ((current?.revision || 0) !== expectedRevision) throw new Error("创作设定已在其他操作中修改，请重新载入");
  const revision = expectedRevision + 1;
  if (scope === "project") {
    db.prepare(`INSERT INTO project_settings (project_id, revision, payload_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET revision = excluded.revision, payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
      .run(projectId, revision, JSON.stringify(values), now);
  } else {
    db.prepare(`INSERT INTO shot_settings (project_id, shot_id, revision, payload_json, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, shot_id) DO UPDATE SET revision = excluded.revision, payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
      .run(projectId, shotId, revision, JSON.stringify(values), now);
  }
  return revision;
}

function saveSettings(project, input) {
  const scope = input?.scope;
  if (!["project", "shot"].includes(scope)) throw new Error("设定范围无效");
  const values = normalizeSettings(input?.values);
  return withDatabase(project, (db) => db.transaction(() => {
    const shotId = scope === "shot" ? getShot(db, project.id, input?.shotId).id : null;
    const now = new Date().toISOString();
    writeSettingRow(db, project.id, scope, shotId, input?.expectedRevision, values, now);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
    return settingsStateInDatabase(db, project.id, shotId || null);
  })());
}

function captureEffectiveSettings(project, shotId = null) {
  return withDatabase(project, (db) => {
    if (shotId) getShot(db, project.id, shotId);
    const state = settingsStateInDatabase(db, project.id, shotId);
    return { version: 1, projectRevision: state.project.revision, shotRevision: state.shot?.revision || 0, values: state.effective.values, sources: state.effective.sources };
  });
}

function normalizeConfig(value) {
  const kind = value?.kind;
  const prompt = cleanText(value?.prompt || "", "提示词", 4000, { required: true });
  const model = cleanText(value?.model || "", "模型", 120);
  const aspectRatio = value?.aspectRatio;
  const durationSeconds = value?.durationSeconds;
  const seed = value?.seed == null || value.seed === "" ? "" : String(value.seed);
  if (!["image", "video"].includes(kind) || !["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"].includes(aspectRatio) ||
      !Number.isInteger(durationSeconds) || durationSeconds < 2 || durationSeconds > 30 ||
      (seed && (!/^\d+$/.test(seed) || Number(seed) > 2147483647))) throw new Error("生成预设无效");
  return { kind, prompt, model, aspectRatio, durationSeconds, seed };
}

function normalizeSettingsSnapshot(value) {
  if (!value || value.version !== 1 || !Number.isSafeInteger(value.projectRevision) || value.projectRevision < 0 ||
      !Number.isSafeInteger(value.shotRevision) || value.shotRevision < 0) {
    return { version: 1, projectRevision: 0, shotRevision: 0, values: { ...EMPTY_SETTINGS }, sources: Object.fromEntries(SETTING_KEYS.map((key) => [key, "unset"])) };
  }
  const values = normalizeSettings(value.values);
  const sources = {};
  for (const key of SETTING_KEYS) {
    if (!["project", "shot", "unset"].includes(value.sources?.[key])) throw new Error("配方设定来源无效");
    sources[key] = value.sources[key];
  }
  return { version: 1, projectRevision: value.projectRevision, shotRevision: value.shotRevision, values, sources };
}

function normalizeReferenceSnapshot(value) {
  if (!Array.isArray(value) || value.length > 20) throw new Error("配方参考版本无效");
  const seen = new Set();
  return value.map((reference) => {
    assertId(reference?.assetId, "资产编号", true);
    assertId(reference?.versionId, "资产版本编号", true);
    const image = reference.image == null ? null : reference.image;
    const validImage = image === null || (typeof image === "object" && ["png", "jpeg", "webp"].includes(image.format) &&
      image.mimeType === ({ png: "image/png", jpeg: "image/jpeg", webp: "image/webp" })[image.format] &&
      Number.isInteger(image.width) && image.width > 0 && image.width <= 16384 && Number.isInteger(image.height) && image.height > 0 &&
      image.height <= 16384 && image.width * image.height <= 100_000_000 && Number.isSafeInteger(image.sizeBytes) &&
      image.sizeBytes > 0 && image.sizeBytes <= 25 * 1024 * 1024 && /^[\da-f]{64}$/i.test(image.sha256 || ""));
    if (seen.has(reference.assetId) || !REFERENCE_USAGES.includes(reference.usage || "general") ||
        !["character", "scene", "prop", "effect", "reference"].includes(reference.type) ||
        !Number.isInteger(reference.version) || reference.version < 1 || reference.version > 1000 ||
        typeof reference.locked !== "boolean" || !validImage) throw new Error("配方参考版本无效");
    seen.add(reference.assetId);
    return {
      assetId: reference.assetId,
      versionId: reference.versionId,
      usage: reference.usage || "general",
      type: cleanText(reference.type || "", "资产类型", 20, { required: true }),
      name: cleanText(reference.name || "", "资产名称", 80, { required: true }),
      version: reference.version,
      continuityNote: cleanText(reference.continuityNote || "", "连续性说明", 1000),
      locked: Boolean(reference.locked),
      image: image ? { format: image.format, mimeType: image.mimeType, width: image.width, height: image.height,
        sizeBytes: image.sizeBytes, sha256: image.sha256.toLowerCase() } : null,
    };
  });
}

function itemFromRow(row) {
  const payload = parseJson(row.payloadJson, null);
  if (!payload || !["preset", "recipe"].includes(row.kind)) throw new Error("配方资料损坏");
  return { id: row.id, kind: row.kind, name: row.name, description: row.description, payload,
    sourceJobId: row.sourceJobId, sourceArtifactId: row.sourceArtifactId, createdAt: row.createdAt, updatedAt: row.updatedAt };
}

function listItems(project) {
  return withDatabase(project, (db) => db.prepare(`SELECT id, kind, name, description, payload_json AS payloadJson,
    source_job_id AS sourceJobId, source_artifact_id AS sourceArtifactId, created_at AS createdAt, updated_at AS updatedAt
    FROM playbook_items WHERE project_id = ? ORDER BY CASE kind WHEN 'recipe' THEN 0 ELSE 1 END, updated_at DESC`)
    .all(project.id).map(itemFromRow));
}

function sourceConfig(project, input) {
  const shotId = assertId(input?.shotId, "镜头编号", true);
  const configId = assertId(input?.configId, "配置编号");
  if (!Number.isSafeInteger(input?.workspaceRevision) || input.workspaceRevision < 0) throw new Error("工作区版本无效");
  const workspace = readWorkspace(project);
  const config = workspace.configs[configId];
  if (workspace.revision !== input.workspaceRevision || !config || config.shotId !== shotId) throw new Error("生成配置已变化，请重新保存后再创建预设");
  return normalizeConfig(config);
}

function insertItem(db, project, kind, input, payload, source = {}) {
  const name = cleanText(input?.name || "", kind === "recipe" ? "配方名称" : "预设名称", 80, { required: true });
  const description = cleanText(input?.description || "", "说明", 500);
  const count = db.prepare("SELECT count(*) AS value FROM playbook_items WHERE project_id = ?").get(project.id).value;
  if (count >= 100) throw new Error("单个项目最多保存 100 个预设和配方");
  if (db.prepare("SELECT 1 FROM playbook_items WHERE project_id = ? AND kind = ? AND lower(name) = lower(?)").get(project.id, kind, name)) throw new Error("同类型名称已存在");
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO playbook_items
    (id, project_id, kind, name, description, payload_json, source_job_id, source_artifact_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, project.id, kind, name, description, JSON.stringify(payload), source.jobId || null, source.artifactId || null, now, now);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
  return itemFromRow({ id, kind, name, description, payloadJson: JSON.stringify(payload), sourceJobId: source.jobId || null, sourceArtifactId: source.artifactId || null, createdAt: now, updatedAt: now });
}

function savePreset(project, input) {
  const config = sourceConfig(project, input);
  return withDatabase(project, (db) => db.transaction(() => insertItem(db, project, "preset", input, { version: 1, config }))());
}

function saveRecipe(project, input) {
  assertId(input?.jobId, "成功版本编号", true);
  return withDatabase(project, (db) => db.transaction(() => {
    const row = db.prepare(`SELECT jobs.id AS jobId, jobs.shot_id AS shotId, jobs.provider, jobs.model,
      jobs.input_json AS inputJson, jobs.created_at AS createdAt, artifacts.id AS artifactId
      FROM generation_jobs jobs JOIN generation_artifacts artifacts
        ON artifacts.job_id = jobs.id AND artifacts.project_id = jobs.project_id
      WHERE jobs.id = ? AND jobs.project_id = ? AND jobs.status = 'succeeded' AND jobs.source_type = 'generated'
        AND artifacts.source_type = 'generated' ORDER BY artifacts.created_at LIMIT 1`).get(input.jobId, project.id);
    if (!row) throw new Error("只有带受管理产物的真实成功版本可以保存配方");
    const jobInput = parseJson(row.inputJson, null);
    if (!jobInput || jobInput.shotId !== row.shotId) throw new Error("成功版本输入快照无效");
    const shot = getShot(db, project.id, row.shotId);
    const config = normalizeConfig({ ...jobInput, model: row.model || jobInput.model || "" });
    const settings = normalizeSettingsSnapshot(jobInput.settingSnapshot);
    const assetRefs = normalizeReferenceSnapshot(jobInput.assetRefs || []);
    return insertItem(db, project, "recipe", input, { version: 1, config, settings, assetRefs,
      source: { jobId: row.jobId, artifactId: row.artifactId, provider: row.provider, model: row.model || "", shotId: row.shotId, shotNumber: shot.shotNumber, shotTitle: shot.title, createdAt: row.createdAt } },
    { jobId: row.jobId, artifactId: row.artifactId });
  })());
}

function itemInDatabase(db, projectId, itemId) {
  assertId(itemId, "预设或配方编号", true);
  const row = db.prepare(`SELECT id, kind, name, description, payload_json AS payloadJson,
    source_job_id AS sourceJobId, source_artifact_id AS sourceArtifactId, created_at AS createdAt, updated_at AS updatedAt
    FROM playbook_items WHERE id = ? AND project_id = ?`).get(itemId, projectId);
  if (!row) throw new Error("预设或配方不存在或不属于当前项目");
  return itemFromRow(row);
}

function checkItemInDatabase(db, project, item, targetShotId, providerForKind) {
  const shot = getShot(db, project.id, targetShotId);
  const issues = [];
  const add = (severity, code, title, detail) => issues.push({ severity, code, title, detail });
  const config = normalizeConfig(item.payload.config);
  const provider = typeof providerForKind === "function" ? providerForKind(config.kind) : providerForKind;
  if (!provider?.kinds?.includes(config.kind)) add("error", "provider-unsupported", "当前服务不支持此生成类型", `请先配置支持${config.kind === "image" ? "图片" : "视频"}生成的服务。`);
  if (item.kind === "recipe") {
    if (item.payload.source?.provider && provider?.id !== item.payload.source.provider) add("warning", "provider-changed", "生成服务与来源版本不同", "配方会保留来源模型与输入，但不同服务不保证得到相同结果。");
    const references = normalizeReferenceSnapshot(item.payload.assetRefs || []);
    for (const reference of references) {
      const found = db.prepare(`SELECT 1 FROM assets a JOIN asset_versions v ON v.asset_id = a.id
        WHERE a.id = ? AND a.project_id = ? AND v.id = ?`).get(reference.assetId, project.id, reference.versionId);
      if (!found) add("error", `reference-missing:${reference.assetId}`, `${reference.name} 的参考版本不可用`, "配方不会自动改绑其他版本，请恢复该精确版本或选择另一配方。");
    }
    if (references.some((reference) => reference.image) && provider && !provider.sendsAssets) add("warning", "provider-does-not-send-assets", "当前服务不会发送参考图片", "配方会绑定参考版本，但本次服务可能只使用文字说明。");
  }
  return { item, target: shot, config, provider, issues, canApply: !issues.some((issue) => issue.severity === "error") };
}

function inspectItem(project, itemId, targetShotId, providerForKind) {
  return withDatabase(project, (db) => checkItemInDatabase(db, project, itemInDatabase(db, project.id, itemId), targetShotId, providerForKind));
}

function applyItem(project, input, providerForKind) {
  return withDatabase(project, (db) => db.transaction(() => {
    const item = itemInDatabase(db, project.id, input?.itemId);
    const check = checkItemInDatabase(db, project, item, input?.targetShotId, providerForKind);
    if (!check.canApply) throw new Error(check.issues.find((issue) => issue.severity === "error").detail);
    assertId(input?.configId, "配置编号");
    if (!Number.isSafeInteger(input?.workspaceRevision) || !Number.isSafeInteger(input?.configRevision)) throw new Error("工作区版本无效");
    const shots = new Set(db.prepare("SELECT id FROM shots WHERE project_id = ?").all(project.id).map((row) => row.id));
    const saved = db.prepare("SELECT revision, payload_json AS payload FROM workspace_state WHERE project_id = ?").get(project.id);
    if (!saved) throw new Error("请先保存当前工作区再应用预设或配方");
    const workspace = validateWorkspace(parseJson(saved.payload, null), shots);
    const current = workspace.configs[input.configId];
    if (workspace.revision !== input.workspaceRevision || !current || current.shotId !== check.target.id || current.revision !== input.configRevision) throw new Error("生成配置已变化，请重新检查后应用");
    if (current.kind !== check.config.kind) throw new Error("预设或配方的生成类型与当前配置不一致");
    workspace.configs[current.id] = { ...current, ...check.config, seed: check.config.seed, parentJobId: null, changeNote: "",
      playbookSource: { itemId: item.id, kind: item.kind, sourceJobId: item.sourceJobId }, revision: current.revision + 1 };
    const now = new Date().toISOString();
    if (item.kind === "recipe") {
      const references = normalizeReferenceSnapshot(item.payload.assetRefs || []);
      db.prepare("DELETE FROM shot_asset_refs WHERE project_id = ? AND shot_id = ?").run(project.id, check.target.id);
      const insert = db.prepare(`INSERT INTO shot_asset_refs
        (project_id, shot_id, asset_id, asset_version_id, usage, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`);
      for (const reference of references) insert.run(project.id, check.target.id, reference.assetId, reference.versionId, reference.usage, now, now);
      const settings = normalizeSettingsSnapshot(item.payload.settings).values;
      const currentSetting = settingRow(db, project.id, check.target.id);
      writeSettingRow(db, project.id, "shot", check.target.id, currentSetting.revision, settings, now);
      db.prepare("UPDATE shots SET status = 'changes_requested', updated_at = ? WHERE id = ? AND project_id = ? AND status = 'approved'").run(now, check.target.id, project.id);
    }
    workspace.revision += 1;
    const validated = validateWorkspace(workspace, shots);
    const updated = db.prepare(`UPDATE workspace_state SET revision = ?, payload_json = ?, updated_at = ? WHERE project_id = ? AND revision = ?`)
      .run(validated.revision, JSON.stringify(validated), now, project.id, saved.revision);
    if (updated.changes !== 1) throw new Error("工作区已在其他操作中修改，请重新应用");
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
    return { item, check, workspace: validated, settings: settingsStateInDatabase(db, project.id, check.target.id) };
  })());
}

function applyTemplate(project, input) {
  const template = BUILT_IN_TEMPLATES.find((item) => item.id === input?.templateId);
  if (!template) throw new Error("起步模板不存在");
  return withDatabase(project, (db) => db.transaction(() => {
    const target = getShot(db, project.id, input?.targetShotId);
    assertId(input?.configId, "配置编号");
    if (!Number.isSafeInteger(input?.workspaceRevision) || !Number.isSafeInteger(input?.configRevision) || !Number.isSafeInteger(input?.settingsRevision)) throw new Error("模板版本无效");
    const shots = new Set(db.prepare("SELECT id FROM shots WHERE project_id = ?").all(project.id).map((row) => row.id));
    const saved = db.prepare("SELECT revision, payload_json AS payload FROM workspace_state WHERE project_id = ?").get(project.id);
    if (!saved) throw new Error("请先保存当前工作区再应用模板");
    const workspace = validateWorkspace(parseJson(saved.payload, null), shots);
    const config = workspace.configs[input.configId];
    const currentSettings = settingRow(db, project.id);
    if (workspace.revision !== input.workspaceRevision || !config || config.shotId !== target.id || config.revision !== input.configRevision || currentSettings.revision !== input.settingsRevision) throw new Error("模板目标已变化，请重新载入后应用");
    const templateConfig = normalizeConfig({ ...template.config, kind: config.kind });
    workspace.configs[config.id] = { ...config, ...templateConfig, parentJobId: null, changeNote: "", playbookSource: null, revision: config.revision + 1 };
    workspace.revision += 1;
    const now = new Date().toISOString();
    writeSettingRow(db, project.id, "project", null, currentSettings.revision, normalizeSettings(template.settings), now);
    const validated = validateWorkspace(workspace, shots);
    const updated = db.prepare("UPDATE workspace_state SET revision = ?, payload_json = ?, updated_at = ? WHERE project_id = ? AND revision = ?")
      .run(validated.revision, JSON.stringify(validated), now, project.id, saved.revision);
    if (updated.changes !== 1) throw new Error("工作区已在其他操作中修改，请重新应用模板");
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
    return { template, workspace: validated, settings: settingsStateInDatabase(db, project.id, target.id) };
  })());
}

module.exports = {
  BUILT_IN_TEMPLATES,
  SETTING_KEYS,
  SETTING_LABELS,
  applyItem,
  applyTemplate,
  captureEffectiveSettings,
  inspectItem,
  listItems,
  normalizeSettingsSnapshot,
  readSettings,
  savePreset,
  saveRecipe,
  saveSettings,
};

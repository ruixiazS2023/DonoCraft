const { randomUUID, createHash } = require('node:crypto');
const { openDatabase, readDraftInDb, listShotsInDb, saveWorkflowInDb, workflowStateInDb } = require('./project-store.cjs');
const { undoCanvasInDb } = require('./canvas-store.cjs');
const { retireAdoption } = require('./memory-store.cjs');

const idPattern = /^[\w:-]{1,128}$/;
const text = (value, max = 4000) => {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) throw new Error('工作区字段格式无效');
  return value;
};
const id = (value) => { if (typeof value !== 'string' || !idPattern.test(value)) throw new Error('工作区对象编号无效'); return value; };
const choice = (value, values) => { if (!values.includes(value)) throw new Error('工作区选项无效'); return value; };
const number = (value, min, max) => { if (!Number.isFinite(value) || value < min || value > max) throw new Error('工作区数值无效'); return value; };

function emptyWorkspace() {
  return { version: 1, revision: 0, script: '', fileName: '', scriptRanges: {}, scriptEntities: {}, descriptions: {}, reviewNotes: {}, configs: {},
    activeShotId: '', activeConfigId: '', module: 'production', view: 'shot', resourceTab: 'shots',
    search: '', shotFilter: 'all', previews: {}, comparisons: {}, playheads: {},
    selectedNodeId: '', scope: 'all', viewports: {}, focus: false, resourcesOpen: true,
    inspectorOpen: true, versionsOpen: true, configSelections: {}, panelSizes: { resources: 232, inspector: 304, versions: 136 }, shotOrder: [], currentCut: null, cutTrims: {}, cutChecks: {}, cutAudio: {}, storyboardNotes: {} };
}

function validateWorkspace(input, shotIds, { allowMissingReferences = false } = {}) {
  if (!input || input.version !== 1 || !Number.isSafeInteger(input.revision) || input.revision < 0 || JSON.stringify(input).length > 3_000_000) throw new Error('工作区数据格式无效');
  const output = emptyWorkspace();
  output.revision = input.revision;
  output.scriptEntities = require('./agent-production-store.cjs').validateEntities(input.scriptEntities || {}, shotIds, allowMissingReferences);
  if (input.shotOrder) {
    if (!Array.isArray(input.shotOrder) || input.shotOrder.length > 999 || new Set(input.shotOrder).size !== input.shotOrder.length) throw new Error('镜头顺序无效');
    output.shotOrder = input.shotOrder.map((value) => {
      id(value);
      if (!allowMissingReferences && !shotIds.has(value)) throw new Error('排序镜头不属于当前项目');
      return value;
    });
  }
  if (input.currentCut != null) {
    if (!Array.isArray(input.currentCut) || input.currentCut.length > 100 || new Set(input.currentCut).size !== input.currentCut.length) throw new Error('当前成片镜头清单无效（最多 100 镜头）');
    output.currentCut = input.currentCut.map(value => {
      id(value);
      if (!allowMissingReferences && !shotIds.has(value)) throw new Error('成片镜头不属于当前项目');
      return value;
    });
  }
  if (input.cutTrims != null && (typeof input.cutTrims !== 'object' || Array.isArray(input.cutTrims))) throw new Error('裁切记录格式无效');
  for (const [artifactId, trim] of Object.entries(input.cutTrims || {})) {
    id(artifactId);
    if (!trim || ['__proto__', 'constructor', 'prototype'].includes(artifactId)) throw new Error('裁切版本无效');
    const shotId = id(trim.shotId);
    if (!allowMissingReferences && !shotIds.has(shotId)) throw new Error('裁切镜头不属于当前项目');
    const startSeconds = number(trim.startSeconds, 0, 86400), endSeconds = number(trim.endSeconds, 0, 86400);
    require('../shared/clip-range.cjs').clipRange(endSeconds, null, { startSeconds, endSeconds });
    output.cutTrims[artifactId] = { shotId, startSeconds, endSeconds };
    if (Object.keys(output.cutTrims).length > 3000) throw new Error('裁切记录过多');
  }
  if (input.storyboardNotes != null && (typeof input.storyboardNotes !== 'object' || Array.isArray(input.storyboardNotes))) throw new Error('故事板标注格式无效');
  const boards = Object.entries(input.storyboardNotes || {});
  if (boards.length > 999) throw new Error('故事板标注过多');
  for (const [shotId, notes] of boards) {
    id(shotId);
    if (['__proto__', 'constructor', 'prototype'].includes(shotId) || !notes || typeof notes !== 'object' || Array.isArray(notes)) throw new Error('故事板标注无效');
    if (!allowMissingReferences && !shotIds.has(shotId)) throw new Error('故事板标注镜头不属于当前项目');
    output.storyboardNotes[shotId] = Object.fromEntries(Object.entries({ framing: 80, camera: 200, action: 1200, dialogue: 1200, connection: 600 }).map(([field, max]) => [field, text(notes[field] ?? '', max)]));
  }
  if (input.cutAudio != null && (typeof input.cutAudio !== 'object' || Array.isArray(input.cutAudio))) throw new Error('配音位置记录格式无效');
  const placements = Object.entries(input.cutAudio || {});
  if (placements.length > 3000) throw new Error('配音位置记录过多');
  for (const [key, value] of placements) {
    if (!value || typeof value !== 'object') throw new Error('配音位置无效');
    const shotId = id(value.shotId), videoArtifactId = id(value.videoArtifactId), audioArtifactId = id(value.audioArtifactId);
    if (key !== `${videoArtifactId}:${audioArtifactId}` || videoArtifactId === audioArtifactId) throw new Error('配音版本组合无效');
    if (!allowMissingReferences && !shotIds.has(shotId)) throw new Error('配音位置不属于当前项目');
    output.cutAudio[key] = { shotId, videoArtifactId, audioArtifactId, startSeconds: number(value.startSeconds, 0, 86400), offsetSeconds: number(value.offsetSeconds, 0, 86400) };
  }
  if (input.panelSizes) output.panelSizes = { resources: number(input.panelSizes.resources, 0, 360), inspector: number(input.panelSizes.inspector, 0, 520), versions: number(input.panelSizes.versions, 104, 260) };
  if (input.cutChecks != null && (typeof input.cutChecks !== 'object' || Array.isArray(input.cutChecks))) throw new Error('相邻检查记录格式无效');
  const checks = Object.entries(input.cutChecks || {});
  if (checks.length > 1000) throw new Error('相邻检查记录过多');
  for (const [key, check] of checks) {
    if (!check || typeof check !== 'object') throw new Error('相邻检查记录无效');
    const leftShotId = id(check.leftShotId), rightShotId = id(check.rightShotId);
    if (key !== `${leftShotId}:${rightShotId}` || leftShotId === rightShotId || typeof check.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(check.fingerprint)) throw new Error('相邻检查镜头或版本标识无效');
    if (!allowMissingReferences && (!shotIds.has(leftShotId) || !shotIds.has(rightShotId))) throw new Error('相邻检查镜头不属于当前项目');
    output.cutChecks[key] = { leftShotId, rightShotId, fingerprint: check.fingerprint, status: choice(check.status, ['pending', 'checked', 'needs_changes']), note: text(check.note, 2000) };
  }
  for (const field of ['script', 'fileName', 'search']) output[field] = text(input[field], field === 'script' ? 200000 : 255);
  for (const [shotId, range] of Object.entries(input.scriptRanges || {})) {
    id(shotId);
    if (!allowMissingReferences && !shotIds.has(shotId)) throw new Error('剧本关联镜头不属于当前项目');
    if (!range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) || range.start < 0 || range.end <= range.start || range.end > output.script.length) throw new Error('剧本关联范围无效');
    output.scriptRanges[shotId] = { start: range.start, end: range.end };
  }
  for (const field of ['activeShotId', 'activeConfigId', 'selectedNodeId']) output[field] = input[field] === '' ? '' : id(input[field]);
  if (!allowMissingReferences && output.activeShotId && !shotIds.has(output.activeShotId)) throw new Error('当前镜头不属于项目');
  output.module = input.module === 'overview' ? 'production' : choice(input.module, ['production', 'review', 'delivery']);
  output.view = choice(input.view, ['shot', 'canvas']);
  output.resourceTab = choice(input.resourceTab, ['shots', 'assets', 'script']);
  output.shotFilter = choice(input.shotFilter, ['all', 'draft', 'review', 'approved', 'changes_requested']);
  output.scope = choice(input.scope, ['all', 'shot']);
  for (const field of ['focus', 'resourcesOpen', 'inspectorOpen', 'versionsOpen']) {
    if (typeof input[field] !== 'boolean') throw new Error('布局状态无效');
    output[field] = input[field];
  }
  for (const field of ['descriptions', 'reviewNotes', 'configs', 'previews', 'comparisons', 'playheads', 'viewports', 'configSelections']) {
    const entries = Object.entries(input[field] || {});
    if (entries.length > 3000) throw new Error('工作区对象过多');
    for (const [key, value] of entries) {
      id(key);
      if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('对象编号无效');
      if (field === 'descriptions' || field === 'reviewNotes') {
        if (!allowMissingReferences && !shotIds.has(key)) throw new Error('镜头不属于当前项目');
        output[field][key] = text(value, 4000);
      } else if (field === 'configs') {
        if (!value || (!allowMissingReferences && !shotIds.has(value.shotId)) || value.id !== key) throw new Error('配置不属于当前镜头');
        const playbookSource = value.playbookSource == null ? null : value.playbookSource;
        if (playbookSource && (!playbookSource || typeof playbookSource !== 'object' ||
            !['preset', 'recipe'].includes(playbookSource.kind) || !/^[\da-f-]{36}$/i.test(playbookSource.itemId || '') ||
            (playbookSource.sourceJobId !== null && !/^[\da-f-]{36}$/i.test(playbookSource.sourceJobId || '')))) throw new Error('配方来源无效');
        output.configs[key] = { id: key, shotId: id(value.shotId), name: text(value.name, 80),
          kind: choice(value.kind, ['image', 'video', 'audio']), prompt: text(value.prompt),
          model: text(value.model || '', 120),
          aspectRatio: choice(value.aspectRatio, ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive']),
          durationSeconds: number(value.durationSeconds, 2, 30), seed: text(value.seed, 10),
          parentJobId: value.parentJobId ? id(value.parentJobId) : null, changeNote: text(value.changeNote, 2000),
          playbookSource: playbookSource ? { itemId: playbookSource.itemId, kind: playbookSource.kind, sourceJobId: playbookSource.sourceJobId } : null,
          revision: number(value.revision, 0, Number.MAX_SAFE_INTEGER),
          ...require('../shared/creation-options.cjs').normalizeCreationOptions(value) };
        if (value.seed && (!/^\d+$/.test(value.seed) || Number(value.seed) > 2147483647)) throw new Error('种子需要为 0 至 2147483647');
        if (!Number.isInteger(value.durationSeconds) || !Number.isSafeInteger(value.revision)) throw new Error('配置数值无效');
      } else if (field === 'playheads') output[field][key] = number(value, 0, 86400);
      else if (field === 'viewports') output[field][key] = { x: number(value.x, -1000000, 1000000), y: number(value.y, -1000000, 1000000), zoom: number(value.zoom, .05, 10) };
      else output[field][key] = value ? id(value) : '';
    }
  }
  if (!allowMissingReferences && output.activeConfigId && output.configs[output.activeConfigId]?.shotId !== output.activeShotId) throw new Error('当前配置不存在或不属于当前镜头');
  for (const [shotId, configId] of Object.entries(output.configSelections)) {
    if (!allowMissingReferences && (!shotIds.has(shotId) || output.configs[configId]?.shotId !== shotId)) throw new Error('镜头配置选择无效');
  }
  return output;
}

function withWorkspace(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(project.id)) throw new Error('项目身份不匹配');
    db.exec(`CREATE TABLE IF NOT EXISTS workspace_state (
      project_id TEXT PRIMARY KEY REFERENCES projects(id), revision INTEGER NOT NULL,
      payload_json TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    return operation(db);
  } finally { db.close(); }
}

// Caller owns the validated connection/transaction; never open nested databases.
function readWorkspaceInDb(db, project, shots = listShotsInDb(db, project)) {
  const row = db.prepare('SELECT payload_json FROM workspace_state WHERE project_id = ?').get(project.id);
  // Keep missing references visible until the user reviews the recovery action.
  if (row) return validateWorkspace(JSON.parse(row.payload_json), new Set(shots.map(shot => shot.id)), { allowMissingReferences: true });
  const workspace = emptyWorkspace(), draft = readDraftInDb(db, project);
  workspace.script = draft?.script || '';
  workspace.fileName = draft?.fileName || '';
  workspace.activeShotId = shots.find(shot => shot.shotNumber === draft?.selectedShot)?.id || shots[0]?.id || '';
  return workspace;
}

function readWorkspace(project) {
  return withWorkspace(project, db => readWorkspaceInDb(db, project));
}

function writeWorkspace(project, input) {
  return saveWorkspace(project, input).workspace;
}

const SHOT_KEYED = ['storyboardNotes', 'descriptions', 'reviewNotes', 'scriptRanges', 'previews', 'comparisons', 'configSelections'];
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

// Three-way merge of a window's unsaved edits (local, made from base) with what was saved since (remote, e.g.
// an Agent turn). Each field, and each entry of keyed fields, takes the side that changed it; when both changed
// the same thing the local edit is kept and counted as a conflict. References to shots that no longer exist are
// dropped, so the result validates against the project's current shots.
function mergeWorkspace(base, local, remote, shotIds) {
  let conflicts = 0;
  const pick = (b, l, r) => {
    if (same(l, b)) return r;
    if (same(r, b) || same(l, r)) return l;
    conflicts += 1;
    return l;
  };
  const merged = { ...remote };
  for (const field of Object.keys(emptyWorkspace())) {
    if (field === 'version' || field === 'revision') continue;
    const b = base[field], l = local[field], r = remote[field];
    const keyed = b && l && r && typeof r === 'object' && !Array.isArray(r) && field !== 'panelSizes';
    if (!keyed) { merged[field] = pick(b, l, r); continue; }
    merged[field] = {};
    for (const key of new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)])) {
      const value = pick(b[key], l[key], r[key]);
      if (value !== undefined) merged[field][key] = value;
    }
  }
  for (const field of SHOT_KEYED) for (const key of Object.keys(merged[field])) if (!shotIds.has(key)) delete merged[field][key];
  for (const entity of Object.values(merged.scriptEntities)) entity.shotIds = entity.shotIds.filter(id => shotIds.has(id));
  for (const [key, config] of Object.entries(merged.configs)) if (!shotIds.has(config.shotId)) delete merged.configs[key];
  for (const [shotId, configId] of Object.entries(merged.configSelections)) if (merged.configs[configId]?.shotId !== shotId) delete merged.configSelections[shotId];
  for (const [shotId, range] of Object.entries(merged.scriptRanges)) if (range.end > merged.script.length) delete merged.scriptRanges[shotId];
  const order = merged.shotOrder.filter((shotId) => shotIds.has(shotId));
  merged.shotOrder = [...new Set([...order, ...remote.shotOrder.filter((shotId) => shotIds.has(shotId))])];
  merged.cutAudio = Object.fromEntries(Object.entries(merged.cutAudio).filter(([, value]) => shotIds.has(value.shotId)));
  merged.cutTrims = Object.fromEntries(Object.entries(merged.cutTrims).filter(([, trim]) => shotIds.has(trim.shotId)));
  merged.cutChecks = Object.fromEntries(Object.entries(merged.cutChecks).filter(([, check]) => shotIds.has(check.leftShotId) && shotIds.has(check.rightShotId)));
  if (merged.currentCut) merged.currentCut = merged.currentCut.filter(shotId => shotIds.has(shotId));
  if (!shotIds.has(merged.activeShotId)) merged.activeShotId = shotIds.has(remote.activeShotId) ? remote.activeShotId : '';
  if (merged.configs[merged.activeConfigId]?.shotId !== merged.activeShotId) merged.activeConfigId = merged.configSelections[merged.activeShotId] || '';
  merged.revision = remote.revision;
  return { workspace: merged, conflicts };
}

// Saves a window's workspace. When something else saved since the window last synced (base), the window's
// edits are merged onto the saved state instead of being rejected; without a base a stale save is refused.
function saveWorkspace(project, input, base = null, canvas = null) {
  return withWorkspace(project, (db) => db.transaction(() => {
    const shots = new Set(db.prepare('SELECT id FROM shots WHERE project_id = ?').all(project.id).map((shot) => shot.id));
    const row = db.prepare('SELECT revision, payload_json FROM workspace_state WHERE project_id = ?').get(project.id);
    const stored = row?.revision || 0;
    let candidate = input;
    let conflicts = 0;
    const merged = Boolean(row) && input?.revision !== stored && base?.revision === input?.revision && input.revision < stored;
    if (merged) {
      const remote = validateWorkspace(JSON.parse(row.payload_json), shots, { allowMissingReferences: true });
      const from = validateWorkspace(base, shots, { allowMissingReferences: true });
      ({ workspace: candidate, conflicts } = mergeWorkspace(from, validateWorkspace(input, shots, { allowMissingReferences: true }), remote, shots));
    }
    const workspace = validateWorkspace(candidate, shots);
    for (const [artifactId, trim] of Object.entries(workspace.cutTrims)) {
      const artifact = db.prepare("SELECT duration FROM generation_artifacts WHERE id = ? AND project_id = ? AND shot_id = ? AND kind = 'video'").get(artifactId, project.id, trim.shotId);
      if (!artifact) throw new Error('裁切视频版本已失效或不属于当前镜头');
      require('../shared/clip-range.cjs').clipRange(artifact.duration, null, trim);
    }
    for (const value of Object.values(workspace.cutAudio)) {
      const find = db.prepare('SELECT kind, duration FROM generation_artifacts WHERE id = ? AND project_id = ? AND shot_id = ?');
      const video = find.get(value.videoArtifactId, project.id, value.shotId), audio = find.get(value.audioArtifactId, project.id, value.shotId);
      if (video?.kind !== 'video' || audio?.kind !== 'audio' || value.startSeconds >= video.duration) throw new Error('配音位置的版本已失效或不属于当前镜头');
    }
    if (stored !== workspace.revision) throw new Error('工作区已在其他窗口修改，请重新载入后再保存');
    if (canvas) {
      if (!canvas.base) throw new Error('画布保存缺少基线');
      saveWorkflowInDb(db, project, canvas.workflow, canvas.base);
    }
    workspace.revision += 1;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO workspace_state VALUES (?, ?, ?, ?) ON CONFLICT(project_id)
      DO UPDATE SET revision = excluded.revision, payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
      .run(project.id, workspace.revision, JSON.stringify(workspace), now);
    db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);
    const previousConfigs = row ? JSON.parse(row.payload_json).configs || {} : {};
    const changedShots = new Set(Object.values(workspace.configs).filter(config => previousConfigs[config.id]?.durationSeconds !== config.durationSeconds).map(config => config.shotId));
    for (const shot of db.prepare('SELECT id, title FROM shots WHERE project_id = ?').all(project.id)) if (changedShots.has(shot.id)) {
      require('./canvas-store.cjs').syncShotNodeLabelsInDb(db, project, shot, workspace);
    }
    return { workspace, merged, conflicts, workflow: workflowStateInDb(db, project.id) };
  })());
}

function renameShot(project, shotId, title) {
  id(shotId); text(title, 120);
  if (!title.trim() || /[\r\n\t]/.test(title)) throw new Error('请输入有效镜头名称');
  return withWorkspace(project, (db) => db.transaction(() => {
    const result = db.prepare('UPDATE shots SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?')
      .run(title.trim(), new Date().toISOString(), shotId, project.id);
    if (!result.changes) throw new Error('镜头不属于当前项目');
    const shot = { id: shotId, title: title.trim() };
    require('./canvas-store.cjs').syncShotNodeLabelsInDb(db, project, shot, loadForWrite(db, project).workspace);
    return listShotsInDb(db, project).find((shot) => shot.id === shotId);
  })());
}

function clearShotAdoption(project, shotId) {
  id(shotId);
  return withWorkspace(project, (db) => db.transaction(() => {
    const shot = db.prepare('SELECT shot_number FROM shots WHERE id = ? AND project_id = ?').get(shotId, project.id);
    if (!shot) throw new Error('镜头不属于当前项目');
    db.prepare("UPDATE generation_artifacts SET selected_at = NULL WHERE project_id = ? AND shot_id = ? AND kind = 'video'").run(project.id, shotId);
    db.prepare("UPDATE generation_jobs SET selected_at = NULL WHERE project_id = ? AND json_extract(input_json, '$.kind') = 'video' AND json_extract(input_json, '$.shot') = ?").run(project.id, shot.shot_number);
    db.prepare("UPDATE shots SET status = 'review', updated_at = ? WHERE id = ? AND project_id = ?").run(new Date().toISOString(), shotId, project.id);
    retireAdoption(db, project.id, shotId, 'video');
  })());
}

const SHOT_FIELDS = ['title', 'description'];
const CONFIG_FIELDS = ['prompt', 'aspectRatio', 'durationSeconds'];
const FIELD_LABELS = { title: '标题', description: '描述', prompt: '提示词', aspectRatio: '画幅', durationSeconds: '时长', scriptRange: '对应剧本段落' };
const QUOTE_LIMIT = 4000;
// A shot's quote of its passage in the script, as the Agent gives it; null leaves the passage as it is.
const quoteOf = (value) => value == null ? null : text(value, QUOTE_LIMIT);

// One shot as the Agent writes it; every field is checked the same way the workspace checks its own.
function agentShotFields(input, { partial = false } = {}) {
  const output = {};
  for (const [field, check] of [
    ['title', (value) => { const title = text(value, 120).trim(); if (!title || /[\r\n\t]/.test(title)) throw new Error('镜头标题无效'); return title; }],
    ['description', (value) => text(value, 4000).trim()],
    ['prompt', (value) => { const prompt = text(value, 4000).trim(); if (!prompt) throw new Error('提示词不能为空'); return prompt; }],
    ['aspectRatio', (value) => choice(value, ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive'])],
    ['durationSeconds', (value) => { number(value, 2, 30); if (!Number.isInteger(value)) throw new Error('时长需要为 2—30 的整数秒'); return value; }],
  ]) {
    if (input?.[field] == null) { if (partial) continue; throw new Error(`镜头${FIELD_LABELS[field]}缺失`); }
    output[field] = check(input[field]);
  }
  return output;
}

// The saved workspace inside a write transaction, with the project's shots as the database has them.
function loadForWrite(db, project) {
  const shots = db.prepare('SELECT id, shot_number AS shotNumber, title FROM shots WHERE project_id = ? ORDER BY shot_number').all(project.id);
  const workspace = readWorkspaceInDb(db, project, shots);
  return { shots, workspace };
}

// The Agent's writes bump the revision like any save, so an open window reloads before it saves again.
function saveForWrite(db, project, workspace, now) {
  workspace.revision += 1;
  const shotIds = new Set(db.prepare('SELECT id FROM shots WHERE project_id = ?').all(project.id).map((shot) => shot.id));
  const saved = validateWorkspace(workspace, shotIds, { allowMissingReferences: true });
  db.prepare(`INSERT INTO workspace_state VALUES (?, ?, ?, ?) ON CONFLICT(project_id)
    DO UPDATE SET revision = excluded.revision, payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
    .run(project.id, saved.revision, JSON.stringify(saved), now);
  db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, project.id);
  return saved;
}

// The video config a shot generates from: the selected one, else its first video config.
function shotVideoConfig(workspace, shotId) {
  const selected = workspace.configs[workspace.configSelections[shotId]];
  if (selected?.shotId === shotId && selected.kind === 'video') return selected;
  return Object.values(workspace.configs).find((config) => config.shotId === shotId && config.kind === 'video') || null;
}

const newConfig = (shotId, fields) => ({ id: `agent:${randomUUID()}:video`, shotId, name: 'Agent 视频方案', kind: 'video', prompt: fields.prompt,
  model: '', aspectRatio: fields.aspectRatio, durationSeconds: fields.durationSeconds, seed: '', parentJobId: null, changeNote: '', playbookSource: null, revision: 0 });

// Appends shots with a video config each; a shot that quotes its passage of the script is linked to it.
// record(db, changes) runs in the same transaction, so the Agent's record of what it wrote can never disagree
// with the workspace.
function createAgentShots(project, shots, record = () => {}) {
  if (!Array.isArray(shots) || !shots.length || shots.length > 12) throw new Error('一次可以创建 1—12 个镜头');
  const fields = shots.map((shot) => agentShotFields(shot));
  const quotes = shots.map((shot) => quoteOf(shot.scriptQuote));
  return withWorkspace(project, (db) => db.transaction(() => {
    const { shots: existing, workspace } = loadForWrite(db, project);
    if (existing.length + fields.length > 999) throw new Error('镜头数量已达到上限');
    const now = new Date().toISOString();
    const created = fields.map((shot, index) => {
      const shotId = randomUUID();
      const shotNumber = `S${String(existing.length + index + 1).padStart(2, '0')}`;
      db.prepare("INSERT INTO shots (id, project_id, shot_number, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?)")
        .run(shotId, project.id, shotNumber, shot.title, now, now);
      const config = newConfig(shotId, shot);
      const range = quotes[index] === null ? null : quoteRange(workspace.script, quotes[index], `第 ${index + 1} 个镜头`);
      workspace.descriptions[shotId] = shot.description;
      workspace.configs[config.id] = config;
      workspace.configSelections[shotId] = config.id;
      workspace.shotOrder.push(shotId);
      if (range) workspace.scriptRanges[shotId] = range;
      return { type: 'created', shotId, shotNumber, configId: config.id, after: range ? { ...shot, scriptRange: range } : shot };
    });
    workspace.activeShotId = created[0].shotId;
    workspace.activeConfigId = created[0].configId;
    const saved = saveForWrite(db, project, workspace, now);
    record(db, created);
    return { workspace: saved, changes: created };
  })());
}

// Changes the given fields of one shot, and links it to the passage of the script it quotes. A shot without a
// video config gets one when a config field is set. Returns null when nothing actually changed.
function updateAgentShot(project, shotId, changes, record = () => {}) {
  id(shotId);
  const fields = agentShotFields(changes, { partial: true });
  const quote = quoteOf(changes?.scriptQuote);
  if (!Object.keys(fields).length && quote === null) throw new Error('没有要修改的字段');
  return withWorkspace(project, (db) => db.transaction(() => {
    const { shots, workspace } = loadForWrite(db, project);
    const shot = shots.find((item) => item.id === shotId);
    if (!shot) throw new Error('镜头不存在或不属于当前项目');
    let config = shotVideoConfig(workspace, shotId);
    const touchesConfig = CONFIG_FIELDS.some((field) => field in fields);
    const createdConfig = touchesConfig && !config;
    if (createdConfig) {
      config = newConfig(shotId, { prompt: fields.prompt || workspace.descriptions[shotId] || shot.title, aspectRatio: fields.aspectRatio || '16:9', durationSeconds: fields.durationSeconds || 5 });
      workspace.configs[config.id] = config;
      workspace.configSelections[shotId] = config.id;
    }
    const current = { title: shot.title, description: workspace.descriptions[shotId] || '', ...(config ? Object.fromEntries(CONFIG_FIELDS.map((field) => [field, config[field]])) : {}) };
    const before = {};
    const after = {};
    for (const [field, value] of Object.entries(fields)) {
      if (current[field] === value && !(createdConfig && CONFIG_FIELDS.includes(field))) continue;
      before[field] = createdConfig && CONFIG_FIELDS.includes(field) ? null : current[field];
      after[field] = value;
    }
    const range = quote === null ? null : quoteRange(workspace.script, quote, shot.shotNumber);
    if (range && !same(workspace.scriptRanges[shotId] ?? null, range)) {
      before.scriptRange = workspace.scriptRanges[shotId] ?? null;
      after.scriptRange = range;
      workspace.scriptRanges[shotId] = range;
    }
    if (!Object.keys(after).length) return null;
    const now = new Date().toISOString();
    if ('title' in after) db.prepare('UPDATE shots SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(after.title, now, shotId, project.id);
    if ('description' in after) workspace.descriptions[shotId] = after.description;
    if (CONFIG_FIELDS.some((field) => field in after)) {
      for (const field of CONFIG_FIELDS) if (field in after) config[field] = after[field];
      if (!createdConfig) config.revision += 1;
    }
    const saved = saveForWrite(db, project, workspace, now);
    const change = { type: 'updated', shotId, shotNumber: shot.shotNumber, configId: config?.id || null, createdConfig, before, after };
    const canvas = require('./canvas-store.cjs').syncShotNodeLabelsInDb(db, project, { ...shot, title: after.title || shot.title }, saved);
    record(db, canvas ? [change, canvas] : [change]);
    return { workspace: saved, change };
  })());
}

// Reverts what one Agent turn wrote to the shots and the script, newest first, only while every touched field
// (and the script) still holds what the turn wrote. Anything changed since, or a created shot that already has
// generations or later shots after it, stops the whole undo so nothing is half reverted. record(db) runs in the
// same transaction.
function undoAgentChanges(project, changes, record = () => {}) {
  if (!Array.isArray(changes) || !changes.length) throw new Error('这一轮没有可撤销的修改');
  return withWorkspace(project, (db) => db.transaction(() => {
    const { shots, workspace } = loadForWrite(db, project);
    const byId = new Map(shots.map((shot) => [shot.id, shot]));
    const valueOf = (shotId, config, field) => field === 'title' ? byId.get(shotId)?.title
      : field === 'description' ? workspace.descriptions[shotId] || '' : config?.[field];
    const refuse = (shot, reason) => { throw new Error(`没有撤销：${shot}${reason}`); };
    const created = new Set(changes.filter((change) => change.type === 'created').map((change) => change.shotId));
    const latest = shots.slice().sort((a, b) => b.shotNumber.localeCompare(a.shotNumber)).slice(0, created.size);
    const now = new Date().toISOString();
    // Checked and reverted newest first, so a shot the turn created and then edited is compared step by step.
    // A refusal throws, which rolls the transaction back; the in-memory workspace is discarded with it.
    for (const change of changes.slice().reverse()) {
      if (change.type === 'script') { undoScriptChange(workspace, change, byId); continue; }
      if (change.type === 'canvas') { undoCanvasInDb(db, project, change); continue; }
      if (change.type === 'production') { require('./agent-production-store.cjs').undoProductionInDb(db, project, workspace, change); continue; }
      const shot = byId.get(change.shotId);
      if (!shot) refuse(change.shotNumber, ' 已被删除');
      const config = workspace.configs[change.configId];
      for (const [field, value] of Object.entries(change.after)) {
        // A created shot's passage goes with the shot, wherever it was linked since.
        if (field === 'scriptRange') {
          if (change.type === 'updated' && !same(workspace.scriptRanges[change.shotId] ?? null, value)) refuse(shot.shotNumber, `的${FIELD_LABELS[field]}之后又被修改过`);
          continue;
        }
        const configField = CONFIG_FIELDS.includes(field);
        if ((configField && !config) || valueOf(change.shotId, config, field) !== value) refuse(shot.shotNumber, `的${FIELD_LABELS[field]}之后又被修改过`);
      }
      if (change.type === 'created') {
        if (db.prepare("SELECT 1 FROM generation_jobs WHERE project_id = ? AND (shot_id = ? OR json_extract(input_json, '$.shot') = ?) LIMIT 1").get(project.id, shot.id, shot.shotNumber)) refuse(shot.shotNumber, ' 已经有生成版本');
        if (!latest.some((item) => item.id === shot.id)) refuse(shot.shotNumber, ' 之后又新建了镜头');
        db.prepare('DELETE FROM shots WHERE id = ? AND project_id = ?').run(change.shotId, project.id);
        byId.delete(change.shotId);
        for (const field of ['storyboardNotes', 'descriptions', 'reviewNotes', 'previews', 'comparisons', 'playheads', 'scriptRanges', 'configSelections']) delete workspace[field][change.shotId];
        for (const item of Object.values(workspace.configs)) if (item.shotId === change.shotId) delete workspace.configs[item.id];
        for (const entity of Object.values(workspace.scriptEntities)) entity.shotIds = entity.shotIds.filter(id => id !== change.shotId);
        workspace.cutAudio = Object.fromEntries(Object.entries(workspace.cutAudio).filter(([, value]) => value.shotId !== change.shotId));
        workspace.cutTrims = Object.fromEntries(Object.entries(workspace.cutTrims).filter(([, trim]) => trim.shotId !== change.shotId));
        workspace.cutChecks = Object.fromEntries(Object.entries(workspace.cutChecks).filter(([, check]) => check.leftShotId !== change.shotId && check.rightShotId !== change.shotId));
        if (workspace.currentCut) workspace.currentCut = workspace.currentCut.filter(item => item !== change.shotId);
        workspace.shotOrder = workspace.shotOrder.filter((item) => item !== change.shotId);
        continue;
      }
      if ('title' in change.before) {
        db.prepare('UPDATE shots SET title = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(change.before.title, now, change.shotId, project.id);
        shot.title = change.before.title;
      }
      if ('description' in change.before) workspace.descriptions[change.shotId] = change.before.description;
      if ('scriptRange' in change.before) {
        if (change.before.scriptRange) workspace.scriptRanges[change.shotId] = change.before.scriptRange;
        else delete workspace.scriptRanges[change.shotId];
      }
      if (change.createdConfig) {
        delete workspace.configs[change.configId];
        if (workspace.configSelections[change.shotId] === change.configId) delete workspace.configSelections[change.shotId];
      } else if (CONFIG_FIELDS.some((field) => field in change.before)) {
        for (const field of CONFIG_FIELDS) if (field in change.before) config[field] = change.before[field];
        config.revision += 1;
      }
    }
    if (!workspace.configs[workspace.activeConfigId]) workspace.activeConfigId = '';
    if (created.has(workspace.activeShotId)) {
      workspace.activeShotId = workspace.shotOrder.find((shotId) => !created.has(shotId)) || '';
      workspace.activeConfigId = workspace.configSelections[workspace.activeShotId] || '';
    }
    const saved = saveForWrite(db, project, workspace, now);
    record(db);
    return { workspace: saved };
  })());
}

const SCRIPT_LIMIT = 200000;
const SCRIPT_EDIT_LIMIT = 20;
const SCRIPT_CONTEXT = 12;
const scriptHash = (script) => createHash('sha256').update(script).digest('hex');
const HIGH_SURROGATE = (code) => code >= 0xd800 && code <= 0xdbff;
const LOW_SURROGATE = (code) => code >= 0xdc00 && code <= 0xdfff;

// Where text occurs in the script when it occurs exactly once: its start; -1 when missing, -2 when repeated.
function onlyOccurrence(script, find) {
  const start = script.indexOf(find);
  if (start < 0) return -1;
  return script.indexOf(find, start + 1) >= 0 ? -2 : start;
}

// The passage a shot's quote names: the only occurrence of the quote, without the blank space around it.
function quoteRange(script, quote, label) {
  const find = quote.trim();
  if (!find) throw new Error(`${label}的对应原文是空的；没有对应段落时填 null`);
  const start = onlyOccurrence(script, find);
  if (start === -1) throw new Error(`${label}的对应原文在剧本里没有找到，先用 script_read 核对原文，一字不差地给出；没有对应段落时填 null`);
  if (start === -2) throw new Error(`${label}的对应原文在剧本里出现了不止一次，请多带一些前后文让它只出现一次`);
  return { start, end: start + find.length };
}

// Where the script edit is found: the only occurrence of its original text. Returns the smallest replacement
// that does the same, so an insertion reads as one and other shots' passages move as little as possible.
function locateEdit(script, { find, replace }, number) {
  let start;
  if (!find) {
    if (script.trim()) throw new Error(`第 ${number} 处没有给出原文；剧本不是空的，要写明改哪一段`);
    start = 0;
    find = script;
  } else {
    start = onlyOccurrence(script, find);
    if (start === -1) throw new Error(`第 ${number} 处的原文在剧本里没有找到，先用 script_read 核对原文，一字不差地给出`);
    if (start === -2) throw new Error(`第 ${number} 处的原文在剧本里出现了不止一次，请多带一些前后文让它只出现一次`);
  }
  const span = { from: start, to: start + find.length };
  let prefix = 0;
  while (prefix < find.length && prefix < replace.length && find[prefix] === replace[prefix]) prefix += 1;
  if (prefix && HIGH_SURROGATE(find.charCodeAt(prefix - 1))) prefix -= 1;
  let suffix = 0;
  while (suffix < find.length - prefix && suffix < replace.length - prefix && find[find.length - 1 - suffix] === replace[replace.length - 1 - suffix]) suffix += 1;
  if (suffix && LOW_SURROGATE(find.charCodeAt(find.length - suffix))) suffix -= 1;
  return { span, edit: { start: start + prefix, before: find.slice(prefix, find.length - suffix), after: replace.slice(prefix, replace.length - suffix) } };
}

// Where a position of the old script lands after the edits (sorted, in old positions). A passage's start inside
// a replaced span moves to the replacement's start and its end to the replacement's end, so the passage keeps
// the rewritten text; text inserted exactly at a passage's edge belongs to neither side.
function shiftPosition(position, edits, side) {
  let offset = 0;
  for (const edit of edits) {
    const end = edit.start + edit.before.length;
    if (end <= position && (side === 'start' || edit.start < position)) { offset += edit.after.length - edit.before.length; continue; }
    if (edit.start >= position) break;
    return edit.start + offset + (side === 'end' ? edit.after.length : 0);
  }
  return position + offset;
}

// Rewrites the script where the Agent says, each edit by the only occurrence of its original text; an empty
// script takes a first draft. expected is the script the turn last saw: if it changed since (the user is editing
// it), nothing is written. Other shots' passages move with the text. Returns null when nothing changed.
function editAgentScript(project, input, record = () => {}, expected = null) {
  if (!Array.isArray(input) || !input.length || input.length > SCRIPT_EDIT_LIMIT) throw new Error(`一次可以改 1—${SCRIPT_EDIT_LIMIT} 处剧本`);
  const requested = input.map((item) => ({ find: text(item?.find, SCRIPT_LIMIT), replace: text(item?.replace, SCRIPT_LIMIT) }));
  return withWorkspace(project, (db) => db.transaction(() => {
    const { workspace } = loadForWrite(db, project);
    const script = workspace.script;
    if (expected !== null && script !== expected) throw new Error('剧本在这一轮开始后被改过（可能你正在编辑），这次没有改剧本；请看一下剧本再告诉我怎么改');
    if (requested.filter((item) => !item.find).length > 1) throw new Error('空剧本只能写一份初稿');
    const located = requested.map((item, index) => locateEdit(script, item, index + 1)).sort((a, b) => a.span.from - b.span.from);
    for (let index = 1; index < located.length; index += 1) {
      if (located[index].span.from < located[index - 1].span.to) throw new Error('要改的几处原文互相重叠，请合并成一处');
    }
    const edits = located.map((item) => item.edit).filter((edit) => edit.before !== edit.after);
    if (!edits.length) return null;
    let next = '';
    let cursor = 0;
    const placed = edits.map((edit) => {
      next += script.slice(cursor, edit.start);
      const at = next.length;
      next += edit.after;
      cursor = edit.start + edit.before.length;
      return at;
    });
    next += script.slice(cursor);
    if (next.length > SCRIPT_LIMIT) throw new Error(`改完的剧本超过 ${SCRIPT_LIMIT} 字`);
    const ranges = {};
    for (const [shotId, range] of Object.entries(workspace.scriptRanges)) {
      const start = shiftPosition(range.start, edits, 'start');
      const end = shiftPosition(range.end, edits, 'end');
      const after = end > start ? { start, end } : null;
      if (after && after.start === range.start && after.end === range.end) continue;
      ranges[shotId] = { before: range, after };
      if (after) workspace.scriptRanges[shotId] = after;
      else delete workspace.scriptRanges[shotId];
    }
    workspace.script = next;
    const now = new Date().toISOString();
    const saved = saveForWrite(db, project, workspace, now);
    // A few characters around each edit in the new script, so the change reads in place; for display only.
    const shown = edits.map((edit, index) => ({ ...edit, lead: next.slice(Math.max(0, placed[index] - SCRIPT_CONTEXT), placed[index]),
      trail: next.slice(placed[index] + edit.after.length, placed[index] + edit.after.length + SCRIPT_CONTEXT) }));
    const change = { type: 'script', edits: shown, ranges, lengthBefore: script.length, lengthAfter: next.length, scriptHash: scriptHash(next) };
    record(db, [change]);
    return { workspace: saved, change };
  })());
}

// Puts the script back as it was before one script change, only if it is still exactly what the change wrote.
// Passages the change moved go back unless the user relinked them since.
function undoScriptChange(workspace, change, shots) {
  if (scriptHash(workspace.script) !== change.scriptHash) throw new Error('没有撤销：剧本之后又被修改过');
  let script = workspace.script;
  let offset = 0;
  const placed = change.edits.map((edit) => {
    const start = edit.start + offset;
    offset += edit.after.length - edit.before.length;
    return { ...edit, start };
  });
  for (const edit of placed.reverse()) script = script.slice(0, edit.start) + edit.before + script.slice(edit.start + edit.after.length);
  workspace.script = script;
  for (const [shotId, { before, after }] of Object.entries(change.ranges)) {
    if (!shots.has(shotId) || !same(workspace.scriptRanges[shotId] ?? null, after)) continue;
    if (before) workspace.scriptRanges[shotId] = before;
    else delete workspace.scriptRanges[shotId];
  }
  for (const [shotId, range] of Object.entries(workspace.scriptRanges)) if (range.end > script.length) delete workspace.scriptRanges[shotId];
}

module.exports = { emptyWorkspace, readWorkspace, writeWorkspace, saveWorkspace, mergeWorkspace, renameShot, validateWorkspace, clearShotAdoption, shotVideoConfig, createAgentShots, updateAgentShot, editAgentScript, undoAgentChanges, withWorkspace, loadForWrite, saveForWrite, quoteRange };

// MemoryStore: structured project memory with a source, a time and an optional expiry for every item.
// Entities stay the source of truth; a memory records a fact the Agent learned or was told to remember, which
// version was adopted and which generation failed, so a later task can cite it. Everything is written
// automatically; the user only corrects it by undoing or deleting. A new item under the same key supersedes
// the old one instead of overwriting it. Deleted or expired items are removed and never returned. Every query
// is scoped to one project.
const { randomUUID } = require('node:crypto');
const { openDatabase } = require('./project-store.cjs');

const TYPES = ['fact', 'decision', 'experience'];
const TYPE_ORDER = { fact: 0, decision: 1, experience: 2 };
const TEXT_LIMIT = 200;
const FAILURE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const KIND_LABELS = { video: '视频', image: '图片', audio: '配音' };

function memoryText(value) {
  if (typeof value !== 'string' || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) throw new Error('记忆内容无效');
  const text = value.trim().replace(/\s+/g, ' ');
  if (!text) throw new Error('记忆内容不能为空');
  if (text.length > TEXT_LIMIT) throw new Error(`记忆内容最多 ${TEXT_LIMIT} 字`);
  return text;
}

function memoryId(value) {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new Error('记忆编号无效');
  return value;
}

function withMemory(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(project.id)) throw new Error('项目数据库不匹配');
    return operation(db);
  } finally { db.close(); }
}

function purgeExpired(db, projectId, now) {
  db.prepare('DELETE FROM memory_items WHERE project_id = ? AND expires_at IS NOT NULL AND expires_at <= ?').run(projectId, now);
}

function mapItem(db, row) {
  const value = JSON.parse(row.value_json);
  return {
    id: row.id, type: row.type, status: row.status, key: row.key, text: value.text, data: value.data || {},
    source: { type: row.source_type, id: row.source_id }, confidence: row.confidence, supersedesId: row.supersedes_id,
    expiresAt: row.expires_at, createdAt: row.created_at, updatedAt: row.updated_at,
    links: db.prepare('SELECT entity_type AS entityType, entity_id AS entityId, relation FROM memory_links WHERE memory_id = ? ORDER BY created_at, rowid')
      .all(row.id),
  };
}

// Writes an active item. Same key and same text only refreshes the time; a different text supersedes the
// active item under that key and points back to it.
function writeMemory(db, projectId, { type, key, text, data = {}, sourceType, sourceId = null, links = [], confidence = 1, expiresAt = null }) {
  if (!TYPES.includes(type)) throw new Error('记忆类型无效');
  const content = memoryText(text);
  const now = new Date().toISOString();
  const current = db.prepare("SELECT * FROM memory_items WHERE project_id = ? AND key = ? AND status = 'active'").get(projectId, key);
  if (current && JSON.parse(current.value_json).text === content) {
    db.prepare('UPDATE memory_items SET updated_at = ?, expires_at = ?, source_type = ?, source_id = ? WHERE id = ?')
      .run(now, expiresAt, sourceType, sourceId, current.id);
    return current.id;
  }
  if (current) db.prepare("UPDATE memory_items SET status = 'superseded', updated_at = ? WHERE id = ?").run(now, current.id);
  const id = randomUUID();
  db.prepare(`INSERT INTO memory_items (id, project_id, type, status, key, value_json, source_type, source_id, confidence, supersedes_id, expires_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, projectId, type, 'active', key, JSON.stringify({ text: content, data }), sourceType, sourceId, confidence, current?.id || null, expiresAt, now, now);
  const link = db.prepare('INSERT OR IGNORE INTO memory_links (memory_id, entity_type, entity_id, relation, created_at) VALUES (?, ?, ?, ?, ?)');
  for (const item of links) link.run(id, item.entityType, item.entityId, item.relation, now);
  return id;
}

// What the Agent may use: active, unexpired items, facts first, then decisions, then failure experience.
function retrieveMemories(db, projectId, { limit = 20 } = {}) {
  const now = new Date().toISOString();
  return db.prepare(`SELECT * FROM memory_items WHERE project_id = ? AND status = 'active' AND (expires_at IS NULL OR expires_at > ?)
    ORDER BY updated_at DESC, rowid DESC`).all(projectId, now)
    .map((row) => mapItem(db, row))
    .sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type])
    .slice(0, limit);
}

function retrieveProjectMemories(project, options) {
  return withMemory(project, (db) => retrieveMemories(db, project.id, options));
}

// For the memory view: active items plus the versions they replaced.
function listMemories(project) {
  return withMemory(project, (db) => db.transaction(() => {
    purgeExpired(db, project.id, new Date().toISOString());
    return db.prepare('SELECT * FROM memory_items WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT 200')
      .all(project.id).map((row) => mapItem(db, row));
  })());
}

// Removes the item together with the versions it replaced, so nothing under that key can come back.
function deleteMemory(project, id) {
  return withMemory(project, (db) => db.transaction(() => {
    const row = db.prepare('SELECT key FROM memory_items WHERE id = ? AND project_id = ?').get(memoryId(id), project.id);
    if (!row) throw new Error('记忆不存在或不属于当前项目');
    db.prepare('DELETE FROM memory_items WHERE project_id = ? AND key = ?').run(project.id, row.key);
  })());
}

function clearProjectMemory(project) {
  return withMemory(project, db => db.transaction(() => {
    db.prepare('DELETE FROM memory_items WHERE project_id = ?').run(project.id);
    db.prepare('DELETE FROM agent_messages WHERE project_id = ?').run(project.id);
    db.prepare('DELETE FROM agent_thread_summaries WHERE project_id = ?').run(project.id);
  })());
}

// A project fact from the conversation. via: 'remember' when the user asked for it, 'learned' when the planner
// picked it up. replacesId points at an active fact it corrects; it then takes over that key. Returns null
// when the same fact is already remembered.
function learnFact(db, projectId, { text, runId, via, replacesId = null }) {
  const content = memoryText(text);
  const facts = db.prepare("SELECT id, key, value_json FROM memory_items WHERE project_id = ? AND type = 'fact' AND status = 'active'").all(projectId);
  const same = facts.find((row) => JSON.parse(row.value_json).text === content);
  if (same) return { id: same.id, existing: true };
  const replaced = replacesId ? facts.find((row) => row.id === replacesId) : null;
  const id = writeMemory(db, projectId, { type: 'fact', key: replaced?.key || `fact:${randomUUID()}`, text: content, data: { via },
    sourceType: 'agent_run', sourceId: runId, links: [{ entityType: 'agent_run', entityId: runId, relation: via === 'remember' ? 'told_in' : 'learned_in' }] });
  return { id, existing: false };
}

// Undo of something just remembered: the item goes and the fact it replaced comes back.
function undoMemory(project, id) {
  return withMemory(project, (db) => db.transaction(() => {
    const row = db.prepare("SELECT * FROM memory_items WHERE id = ? AND project_id = ? AND type = 'fact' AND status = 'active'").get(memoryId(id), project.id);
    if (!row) throw new Error('这条记忆已删除或已被替换');
    db.prepare('DELETE FROM memory_items WHERE id = ?').run(row.id);
    if (row.supersedes_id) db.prepare("UPDATE memory_items SET status = 'active', updated_at = ? WHERE id = ? AND project_id = ? AND status = 'superseded'")
      .run(new Date().toISOString(), row.supersedes_id, project.id);
    return { sourceId: row.source_id };
  })());
}

// Adoption decision for one shot and media kind. Runs inside the adoption transaction.
function recordAdoption(db, projectId, { shotId, kind, jobId = null, artifactId = null, demo = false }) {
  const shot = db.prepare('SELECT shot_number AS shotNumber FROM shots WHERE id = ? AND project_id = ?').get(shotId, projectId);
  if (!shot) return null;
  let version = null;
  if (jobId) {
    const job = db.prepare('SELECT created_at FROM generation_jobs WHERE id = ? AND project_id = ?').get(jobId, projectId);
    version = job && db.prepare(`SELECT count(*) AS count FROM generation_jobs WHERE project_id = ? AND json_extract(input_json, '$.kind') = ?
      AND json_extract(input_json, '$.shot') = ? AND created_at <= ?`).get(projectId, kind, shot.shotNumber, job.created_at).count;
  }
  const label = KIND_LABELS[kind] || kind;
  const text = version ? `${shot.shotNumber} ${label}${demo ? '选定' : '采用'}第 ${version} 版${demo ? '（演示记录）' : ''}` : `${shot.shotNumber} ${label}采用导入素材`;
  const links = [{ entityType: 'shot', entityId: shotId, relation: 'about' }];
  if (jobId) links.push({ entityType: 'job', entityId: jobId, relation: 'adopted' });
  if (artifactId) links.push({ entityType: 'artifact', entityId: artifactId, relation: 'adopted' });
  return writeMemory(db, projectId, { type: 'decision', key: `adopted:${shotId}:${kind}`, text,
    data: { shotId, shotNumber: shot.shotNumber, kind, jobId, artifactId, version }, sourceType: 'adoption', sourceId: artifactId || jobId, links });
}

function retireAdoption(db, projectId, shotId, kind) {
  db.prepare("UPDATE memory_items SET status = 'superseded', updated_at = ? WHERE project_id = ? AND key = ? AND status = 'active'")
    .run(new Date().toISOString(), projectId, `adopted:${shotId}:${kind}`);
}

// Failure experience: only the error code, model and shot, never the provider's message. It expires and is
// for reference, not a permanent ban on the model.
function recordFailure(db, projectId, { jobId, provider, model, kind, shotId = null, shotNumber = '', errorCode }) {
  const code = errorCode || 'unknown';
  const label = KIND_LABELS[kind] || kind;
  const text = `模型 ${model || provider} 生成${shotNumber ? ` ${shotNumber} ` : ''}${label}失败（错误类型 ${code}）`;
  const links = [{ entityType: 'job', entityId: jobId, relation: 'failed' }];
  if (shotId) links.push({ entityType: 'shot', entityId: shotId, relation: 'about' });
  return writeMemory(db, projectId, { type: 'experience', key: `failure:${provider}:${model}:${code}`, text,
    data: { provider, model, kind, shotId, shotNumber, errorCode: code, jobId }, sourceType: 'job_failure', sourceId: jobId, links,
    confidence: 0.5, expiresAt: new Date(Date.now() + FAILURE_TTL_MS).toISOString() });
}

module.exports = {
  TEXT_LIMIT, clearProjectMemory, writeMemory, retrieveMemories, retrieveProjectMemories, listMemories, deleteMemory, learnFact, undoMemory,
  recordAdoption, retireAdoption, recordFailure, memoryText,
};

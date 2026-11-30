// Formal extension content lives in the project DB, so normal project backup/restore retains it.
const { openDatabase } = require('./project-store.cjs');
const { createHash } = require('node:crypto');
function withDb(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    return operation(db);
  } finally {
    db.close();
  }
}
function validate(value) {
  const text = JSON.stringify(value);
  if (!text || Buffer.byteLength(text) > 256 * 1024) throw new Error('扩展内容必须是 256KB 以内的 JSON');
  return text;
}
function listContent(project) {
  return withDb(project, (db) =>
    db
      .prepare(
        'SELECT id, plugin_id AS pluginId, type_id AS typeId, type_version AS typeVersion, title, preview, updated_at AS updatedAt FROM plugin_content WHERE project_id = ? ORDER BY updated_at DESC',
      )
      .all(project.id),
  );
}
function readContent(project, id) {
  return withDb(project, (db) => {
    const row = db
      .prepare('SELECT *, payload_json AS payload FROM plugin_content WHERE project_id = ? AND id = ?')
      .get(project.id, id);
    return row ? { ...row, payload: JSON.parse(row.payload) } : null;
  });
}
function writeContent(project, { id, pluginId, typeId, typeVersion, title, payload, preview }) {
  if (
    typeof id !== 'string' ||
    id.length > 240 ||
    typeof pluginId !== 'string' ||
    !typeId ||
    typeId.length > 160 ||
    !Number.isInteger(typeVersion) ||
    typeVersion < 1 ||
    typeof title !== 'string' ||
    title.length > 160
  )
    throw new Error('扩展内容元数据无效');
  const text = validate(payload);
  return withDb(project, (db) => {
    const existing = db.prepare('SELECT plugin_id FROM plugin_content WHERE project_id=? AND id=?').get(project.id, id);
    if (existing && existing.plugin_id !== pluginId) throw new Error('内容不属于这个插件');
    db.prepare(
      `INSERT INTO plugin_content(project_id,id,plugin_id,type_id,type_version,title,payload_json,preview,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET type_version=excluded.type_version,title=excluded.title,payload_json=excluded.payload_json,preview=excluded.preview,updated_at=excluded.updated_at`,
    ).run(
      project.id,
      id,
      pluginId,
      typeId,
      typeVersion,
      title,
      text,
      String(preview || JSON.stringify(payload)).slice(0, 2000),
      new Date().toISOString(),
    );
    return { id };
  });
}
const viewContentId = (pluginId, name, documentId) =>
  'view-' + createHash('sha256').update(`${pluginId}/${name}/${documentId}`).digest('hex');
module.exports = { listContent, readContent, writeContent, viewContentId };

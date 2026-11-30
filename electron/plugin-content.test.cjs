const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { initializeProject, openDatabase } = require('./project-store.cjs');
const { listContent, readContent, writeContent } = require('./plugin-content.cjs');
test('formal extension payload/type survive DB backup and an absent plugin without coercion', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-content-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, 'project'));
  const payload = { nodes: [{ id: '林夏', x: 13 }], edges: [['林夏', '老周']], unknown: { retain: '原始载荷' } };
  writeContent(project, {
    id: 'roles',
    pluginId: 'local.studio',
    typeId: 'local.studio/roles',
    typeVersion: 4,
    title: '角色关系',
    payload,
    preview: '林夏 ↔ 老周',
  });
  const db = openDatabase(project.rootPath);
  const file = path.join(root, 'backup.db');
  await db.backup(file);
  db.close();
  const Database = require('better-sqlite3');
  assert.deepEqual(readContent(project, 'roles').payload, payload);
  assert.equal(listContent(project)[0].typeVersion, 4);
  assert.throws(
    () =>
      writeContent(project, {
        id: 'roles',
        pluginId: 'local.other',
        typeId: 'other',
        typeVersion: 1,
        title: '覆盖',
        payload: {},
      }),
    /不属于/,
  );
  const backup = new Database(file, { readonly: true });
  const restored = JSON.parse(
    backup.prepare('SELECT payload_json FROM plugin_content WHERE project_id=? AND id=?').get(project.id, 'roles')
      .payload_json,
  );
  backup.close();
  assert.deepEqual(restored, payload);
});

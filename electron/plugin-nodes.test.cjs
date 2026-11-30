const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { initializeProject, saveWorkflow, workflowState, openDatabase } = require('./project-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginNodes } = require('./plugin-nodes.cjs');
const { studioSource } = require('./plugin-studio.cjs');
const { connectionError } = require('../shared/workflow-definitions.cjs');
test('declared node ports/config are namespaced, retained without plugin and cannot execute a forged definition', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-nodes-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = { ...(await initializeProject(path.join(root, 'project'))), sessionId: 'a' },
    host = new PluginHost({
      store: new PluginStore(path.join(root, 'packages')),
      sandbox: {
        async run(e, input) {
          return { text: input.input.map((i) => i.text).join('\n'), report: 'test' };
        },
      },
    });
  host.open(project);
  const src = studioSource();
  await host.draft(src.manifest, src.files);
  host.manage('install', 'a', src.manifest.id, src.manifest.version);
  const service = new PluginNodes({ host });
  const check = service.catalog('a')[0];
  const script = { id: 'script', type: 'media', position: { x: 0, y: 0 }, data: { kind: 'script' } },
    node = {
      id: 'check',
      type: 'media',
      position: { x: 300, y: 0 },
      data: { kind: 'extension', extension: check.extension, extensionConfig: check.extension.defaults },
    };
  const edge = { id: 'link', source: 'script', target: 'check' };
  assert.equal(connectionError([script, node], [], edge), null);
  assert.ok(connectionError([{ ...script, data: { kind: 'video' } }, node], [], edge));
  saveWorkflow(project, { nodes: [script, node], edges: [edge] });
  assert.deepEqual(workflowState(project).nodes[1].data.extension, check.extension);
  assert.throws(() => service.validate({ ...check.extension, title: '伪造' }, check.extension.defaults), /定义已变化/);
  assert.throws(() => service.validate(check.extension, { focus: 4 }), /string/);
  host.manage('disable', 'a', src.manifest.id);
  assert.throws(() => service.resolve(check.extension), /缺失/);
  assert.deepEqual(workflowState(project).nodes[1].data.extensionConfig, check.extension.defaults);
  host.close();
});
test('unknown persisted node types retain opaque payload across load/save rather than become script', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-unknown-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  let graph = workflowState(project);
  const db = openDatabase(root);
  db.prepare('UPDATE workflow_nodes SET node_type=?,config_json=? WHERE id=?').run(
    'retired_type',
    JSON.stringify({ label: '原始作品', opaque: { characters: ['林夏', '老周'] } }),
    graph.nodes[0].id,
  );
  db.close();
  graph = workflowState(project);
  assert.equal(graph.nodes[0].data.kind, 'extension');
  assert.equal(graph.nodes[0].data.unknownType, 'retired_type');
  const payload = graph.nodes[0].data.unknownPayload;
  saveWorkflow(project, graph);
  assert.deepEqual(workflowState(project).nodes[0].data.unknownPayload, payload);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { initializeProject, workflowState, saveWorkflow, openDatabase } = require('./project-store.cjs');
const { createAgentShots, undoAgentChanges } = require('./workspace-store.cjs');
const { editAgentCanvas } = require('./canvas-store.cjs');
const { defaultSize } = require('../shared/canvas-layout.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-canvas-agent-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return initializeProject(path.join(root, 'project'));
}

const add = (id, kind, shot = null) => ({ action: 'add_node', id, kind, shot, label: id, meta: '', x: 300, y: 240 });
const overlaps = (first, second) => first.position.x < second.position.x + defaultSize.width &&
  first.position.x + defaultSize.width > second.position.x &&
  first.position.y < second.position.y + defaultSize.height &&
  first.position.y + defaultSize.height > second.position.y;

test('批量整理超过十二个节点只写位置，原参数连线保留，可撤销且拒绝非法位置', async t => {
  const project = await fixture(t);
  for (let i = 0; i < 15; i++) editAgentCanvas(project, { operations: [add(`extra-${i}`, 'image')] });
  const before = workflowState(project);
  const layout = require('../shared/canvas-layout.cjs').arrangeCanvas(before.nodes);
  const operation = { action: 'arrange', positions: layout.positions };
  const change = editAgentCanvas(project, { operations: [operation] });
  assert.deepEqual(change.after.edges, before.edges);
  assert.deepEqual(change.after.nodes.map(node => node.data), before.nodes.map(node => node.data));
  assert.deepEqual(change.after.nodes.map(node => node.position), layout.nodes.map(node => node.position));
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
  for (const positions of [[{ id: 'missing', x: 0, y: 0 }], [layout.positions[0], layout.positions[0]], [{ ...layout.positions[0], x: Infinity }]]) {
    assert.throws(() => editAgentCanvas(project, { operations: [{ action: 'arrange', positions }] }));
    assert.deepEqual(workflowState(project), before);
  }
});

test('已有连线不让整批操作失败，重复连接不新增或写入', async t => {
  const project = await fixture(t), before = workflowState(project);
  const edge = before.edges[0], connect = { action: 'connect', source: edge.source, target: edge.target };
  assert.equal(editAgentCanvas(project, { operations: [connect] }), null);
  const change = editAgentCanvas(project, { operations: [connect, add('more-video', 'video'),
    { action: 'connect', source: edge.source, target: 'more-video' }, { action: 'connect', source: edge.source, target: 'more-video' }] });
  assert.equal(change.after.edges.length, before.edges.length + 1);
  assert.equal(change.summary.length, 2);
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
});

test('Agent repeated additions and moves avoid existing nodes and undo restores exact coordinates', async t => {
  const project = await fixture(t);
  const before = workflowState(project);
  const change = editAgentCanvas(project, { operations: [add('new-image', 'image'), add('new-video', 'video'), add('new-audio', 'audio')] });
  const free = (a, b) => a.x + defaultSize.width + 40 <= b.x || b.x + defaultSize.width + 40 <= a.x
    || a.y + defaultSize.height + 40 <= b.y || b.y + defaultSize.height + 40 <= a.y;
  const added = change.after.nodes.filter(node => node.id.startsWith('new-'));
  for (const node of added) for (const other of change.after.nodes) if (other.id !== node.id) assert.ok(free(node.position, other.position));
  assert.deepEqual(change.after.nodes.filter(node => !node.id.startsWith('new-')), before.nodes);
  const moved = editAgentCanvas(project, { operations: [{ action: 'update_node', id: 'new-image', shot: null,
    unbindShot: false, label: null, meta: null, x: added[1].position.x, y: added[1].position.y }] });
  const next = moved.after.nodes.find(node => node.id === 'new-image');
  assert.ok(free(next.position, added[1].position));
  undoAgentChanges(project, [moved]);
  assert.deepEqual(workflowState(project), change.after);
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
});

test('Agent edits a graph in one batch, binds a shot and its config, and undo restores it', async (t) => {
  const project = await fixture(t);
  const [shot] = createAgentShots(project, [{ title: '站台', description: '雨夜', prompt: '站台镜头', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null }]).changes;
  const before = workflowState(project);
  const source = before.nodes.find((node) => node.data.kind === 'image');
  const change = editAgentCanvas(project, { operations: [add('agent-video-1', 'video', shot.shotNumber),
    { action: 'connect', source: source.id, target: 'agent-video-1' }] });
  const node = change.after.nodes.find((item) => item.id === 'agent-video-1');
  assert.equal(node.shotId, shot.shotId);
  assert.ok(node.data.configId, 'the video node uses the shot video config');
  assert.equal(change.after.edges.some((edge) => edge.source === source.id && edge.target === node.id), true);
  assert.deepEqual(workflowState(project), change.after);
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
});

test('Agent places colliding additions into free positions without moving existing nodes', async (t) => {
  const project = await fixture(t);
  const before = workflowState(project);
  const requested = before.nodes[0].position;
  const operations = ['agent-collision-1', 'agent-collision-2', 'agent-collision-3'].map(id => ({
    ...add(id, 'image'), x: requested.x, y: requested.y,
  }));
  const change = editAgentCanvas(project, { operations });
  const added = operations.map(operation => change.after.nodes.find(node => node.id === operation.id));
  assert.ok(added.every(Boolean));
  for (const existing of before.nodes) {
    assert.deepEqual(change.after.nodes.find(node => node.id === existing.id)?.position, existing.position);
  }
  for (let index = 0; index < added.length; index += 1) {
    for (const existing of change.after.nodes) {
      if (existing.id === added[index].id) continue;
      assert.equal(overlaps(added[index], existing), false, `${added[index].id} overlaps ${existing.id}`);
    }
  }
  assert.equal(change.summary.filter(item => item.includes('自动避开已有节点')).length, 3);
});

test('repeated Agent additions remain separated across separate edits', async (t) => {
  const project = await fixture(t);
  const requested = workflowState(project).nodes[0].position;
  const first = editAgentCanvas(project, { operations: [{ ...add('agent-repeat-1', 'video'), ...requested }] });
  const second = editAgentCanvas(project, { operations: [{ ...add('agent-repeat-2', 'video'), ...requested }] });
  const nodes = second.after.nodes.filter(node => ['agent-repeat-1', 'agent-repeat-2'].includes(node.id));
  assert.equal(nodes.length, 2);
  assert.equal(overlaps(nodes[0], nodes[1]), false);
  assert.notDeepEqual(nodes[0].position, requested);
  assert.notDeepEqual(nodes[1].position, requested);
  assert.ok(first.after.nodes.some(node => node.id === 'agent-repeat-1'));
});

test('Agent refuses invalid connections and foreign shots without writing a partial batch', async (t) => {
  const project = await fixture(t);
  const other = await initializeProject(path.join(path.dirname(project.rootPath), 'other'));
  const [foreign] = createAgentShots(other, [{ title: '别的项目', description: '其他', prompt: '其他', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null }]).changes;
  const before = workflowState(project);
  assert.throws(() => editAgentCanvas(project, { operations: [add('foreign-video', 'video', foreign.shotId)] }), /不属于当前项目/);
  assert.throws(() => editAgentCanvas(project, { operations: [add('review-extra', 'review'),
    { action: 'connect', source: 'review-extra', target: before.nodes[0].id }] }), /不能这样连接/);
  assert.deepEqual(workflowState(project), before);
});

test('Agent can bind an existing project image asset to a canvas image node', async (t) => {
  const project = await fixture(t);
  const assetId = '4fbd4f10-7bcf-4ac5-a17a-f38b8adf1b9a';
  const versionId = 'c4b5d9d4-7d4a-47b5-a6fd-0f660cd30c5a';
  const db = openDatabase(project.rootPath);
  const now = new Date().toISOString();
  db.prepare('INSERT INTO assets (id, project_id, asset_type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(assetId, project.id, 'reference', '首帧', now, now);
  db.prepare('INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(versionId, assetId, 1, '.donocraft/references/first.png', JSON.stringify({ referenceImage: {
      format: 'png', mimeType: 'image/png', width: 16, height: 16, sizeBytes: 1, sha256: 'a'.repeat(64),
    } }), now);
  db.close();
  const before = workflowState(project);
  const image = before.nodes.find((node) => node.data.kind === 'image');
  const change = editAgentCanvas(project, { operations: [{ action: 'update_node', id: image.id, shot: null,
    referenceVersionId: versionId, unbindShot: false, label: null, meta: null, x: null, y: null }] });
  const bound = change.after.nodes.find((node) => node.id === image.id);
  assert.equal(bound.data.referenceVersionId, versionId);
  assert.equal(bound.data.configId, null);
  assert.equal(bound.data.status, '素材');
  const renamed = editAgentCanvas(project, { operations: [{ action: 'update_node', id: image.id, shot: null,
    referenceVersionId: null, unbindShot: false, label: '首帧素材', meta: null, x: null, y: null }] });
  assert.equal(renamed.after.nodes.find((node) => node.id === image.id).data.referenceVersionId, versionId);
  undoAgentChanges(project, [renamed]);
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
  assert.throws(() => editAgentCanvas(project, { operations: [{ action: 'update_node', id: image.id, shot: null,
    referenceVersionId: '3a5d7f9d-b758-4d8f-bc9d-0e3c8f3f0cb1', unbindShot: false, label: null, meta: null, x: null, y: null }] }), /图片素材不属于当前项目或已失效/);
});

test('a stale canvas save or undo cannot overwrite a later edit', async (t) => {
  const project = await fixture(t);
  const before = workflowState(project);
  const change = editAgentCanvas(project, { operations: [add('agent-image-1', 'image')] });
  assert.throws(() => saveWorkflow(project, before, before), /画布已在其他地方修改/);
  const later = structuredClone(change.after);
  later.nodes.find((item) => item.id === 'agent-image-1').position.x = 400;
  saveWorkflow(project, later, change.after);
  assert.throws(() => undoAgentChanges(project, [change]), /画布在这轮修改后又被改过/);
  assert.deepEqual(workflowState(project), later);
});

test('manual saves and Agent edits enforce the same typed ports and preserve the last graph on failure', async t => {
  const project = await fixture(t);
  editAgentCanvas(project, { operations: [add('script-1', 'script'), { action: 'connect', source: 'script-1', target: 'image-1' }] });
  const before = workflowState(project);
  const node = kind => before.nodes.find(node => node.data.kind === kind);
  const connect = (source, target, fields = {}) => ({ id: 'test-edge', source: node(source).id, target: node(target).id, ...fields });
  const { definitionFor, connectionError } = require('../shared/workflow-definitions.cjs');
  assert.equal(definitionFor(node('script').data).input, null);
  assert.equal(definitionFor(node('review').data).output, null);
  for (const [source, target] of [['script', 'image'], ['script', 'video'], ['image', 'video'], ['image', 'review'], ['video', 'review']]) {
    assert.equal(connectionError(before.nodes, [], connect(source, target)), null);
  }
  for (const invalid of [connect('video', 'image'), connect('review', 'video'), connect('image', 'script'),
    connect('script', 'video', { sourceHandle: 'image:out' }), connect('script', 'video', { targetHandle: 123 })]) {
    assert.ok(connectionError(before.nodes, [], invalid));
    assert.throws(() => saveWorkflow(project, { nodes: before.nodes, edges: [invalid] }));
    assert.deepEqual(workflowState(project), before);
  }
  const repeated = before.edges.map((edge, index) => ({ ...edge, id: `repeat-${index}` }));
  assert.throws(() => saveWorkflow(project, { nodes: before.nodes, edges: [...before.edges, ...repeated] }), /已经连接/);
  assert.throws(() => editAgentCanvas(project, { operations: [add('second-script', 'script'),
    { action: 'connect', source: 'second-script', target: node('image').id }] }), /只能连接一个剧本/);
  assert.deepEqual(workflowState(project), before);
});

test('the desktop package includes the shared node definitions used by all graph entry points', () => {
  const packaging = require('../packaging/electron-builder.cjs');
  for (const file of ['shared/workflow-definitions.cjs', 'shared/canvas-layout.cjs'])
    assert.ok(packaging.files.some(pattern => !pattern.startsWith('!') && path.matchesGlob(file, pattern)));
  assert.doesNotThrow(() => require('../shared/workflow-definitions.cjs'));
});

test('撤销忽略连线重插造成的存储顺序差异，仍拒绝真实位置和连线修改', async t => {
  const project = await fixture(t), before = workflowState(project);
  const node = before.nodes[0];
  const change = editAgentCanvas(project, { operations: [{ action:'arrange',positions:[{id:node.id,x:node.position.x+50,y:node.position.y}] }] });
  const db = openDatabase(project.rootPath);
  try {
    const rows = db.prepare('SELECT * FROM workflow_edges WHERE project_id=?').all(project.id);
    db.transaction(() => {
      db.prepare('DELETE FROM workflow_edges WHERE project_id=?').run(project.id);
      const columns=Object.keys(rows[0]), insert=db.prepare(`INSERT INTO workflow_edges (${columns.join(',')}) VALUES (${columns.map(()=>'?').join(',')})`);
      rows.reverse().forEach(row=>insert.run(...columns.map(key=>row[key])));
    })();
  } finally { db.close(); }
  assert.notDeepEqual(workflowState(project).edges,change.after.edges,'reinserted edges have a different row order');
  undoAgentChanges(project,[change]);
  assert.deepEqual(workflowState(project).nodes,before.nodes);
  const again=editAgentCanvas(project,{operations:[{action:'arrange',positions:[{id:node.id,x:node.position.x+50,y:node.position.y}]}]});
  const current=workflowState(project);
  saveWorkflow(project,{...current,nodes:current.nodes.map(item=>item.id===node.id?{...item,position:{...item.position,x:item.position.x+1}}:item)});
  assert.throws(()=>undoAgentChanges(project,[again]),/画布在这轮修改后又被改过/);
  saveWorkflow(project,again.after);
  const image=current.nodes.find(item=>item.data.kind==='image'),review=current.nodes.find(item=>item.data.kind==='review');
  saveWorkflow(project,{...again.after,edges:again.after.edges.map(edge=>edge.target===review.id?{...edge,source:image.id,sourceHandle:'image:out'}:edge)});
  assert.throws(()=>undoAgentChanges(project,[again]),/画布在这轮修改后又被改过/);
});

test('独立普通图片保存完整草稿且可撤销，不要求虚构资料，也不吞掉错误目标', async t => {
  const project = await fixture(t);
  const draft = { prompt: '国漫动画电影风格，天文台中的林遥', model: 'wan2.7-image',
    connectionId: 'wan-connection', aspectRatio: '16:9', durationSeconds: 8, candidateCount: 1 };
  const before = workflowState(project);
  const change = editAgentCanvas(project, { operations: [add('plain-image', 'image'), { action: 'configure_asset', id: 'plain-image', draft }] });
  const node = workflowState(project).nodes.find(node => node.id === 'plain-image');
  assert.equal(node.shotId, null);
  assert.equal(node.data.configId, null);
  assert.deepEqual(node.data.generationDraft, draft);
  assert.match(change.summary.at(-1), /配置项目图片/);
  undoAgentChanges(project, [change]);
  assert.deepEqual(workflowState(project), before);
  assert.throws(() => editAgentCanvas(project, { operations: [add('bad', 'video'), { action: 'configure_asset', id: 'bad', draft }] }), /镜头节点应修改对应生成配置/);
  assert.deepEqual(workflowState(project), before);
  assert.throws(() => editAgentCanvas(project, { operations: [add('bad', 'image'), { action: 'configure_asset', id: 'bad', draft: { ...draft, assetTarget: { entityId: 'missing', view: 'front' } } }] }), /普通项目图片无需绑定/);
  assert.deepEqual(workflowState(project), before);
});

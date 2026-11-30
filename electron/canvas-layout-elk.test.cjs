const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arrangeCanvasElk } = require('../shared/canvas-layout-elk.cjs');
const { defaultSize } = require('../shared/canvas-layout.cjs');
const { initializeProject, workflowState, saveWorkflow } = require('./project-store.cjs');
const { previewCanvasLayout } = require('./canvas-layout.cjs');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const node = (id, kind, shotId = null) => ({ id, shotId, position: { x: 20, y: 20 }, data: { kind } });
test('ELK keeps regions/story order and data, separates measured candidates and does not drift on partial layout', async () => {
  const nodes = [node('obstacle', 'image'), node('ref', 'image', 'new'), node('frame', 'image', 'new'),
    node('v1', 'video', 'new'), node('v2', 'video', 'new'), node('a', 'audio', 'next'), node('old', 'video', 'old'), node('review', 'review')];
  nodes[1].data.referenceVersionId = 'ref';
  const before = structuredClone(nodes), sizes = { ref: { width: 700, height: 360 }, v2: { width: 400, height: 930 } };
  const options = { currentShotIds: ['new', 'next'], shotOrder: ['old', 'next', 'new'], sizes,
    edges: [{ source: 'ref', target: 'frame' }, { source: 'frame', target: 'v1' }, { source: 'frame', target: 'v2' }] };
  const layout = await arrangeCanvasElk(nodes, options), get = id => layout.nodes.find(n => n.id === id);
  assert.deepEqual(nodes, before);
  assert.deepEqual(layout.nodes.map(n => n.data), nodes.map(n => n.data));
  assert.ok(get('ref').position.x < get('frame').position.x && get('frame').position.x < get('v1').position.x);
  assert.ok(get('a').position.x > Math.max(...['ref', 'frame', 'v1', 'v2'].map(id => get(id).position.x + (sizes[id] || defaultSize).width)));
  assert.ok(get('old').position.x > get('v2').position.x + sizes.v2.width);
  assert.ok(get('review').position.x > get('old').position.x + defaultSize.width);
  for (const a of layout.nodes) for (const b of layout.nodes) {
    if (a.id === b.id) continue;
    const sa = sizes[a.id] || defaultSize, sb = sizes[b.id] || defaultSize;
    assert.ok(a.position.x + sa.width <= b.position.x || b.position.x + sb.width <= a.position.x
      || a.position.y + sa.height <= b.position.y || b.position.y + sb.height <= a.position.y, `${a.id} / ${b.id}`);
  }
  assert.deepEqual((await arrangeCanvasElk(layout.nodes, options)).positions, layout.positions);
  const partial = await arrangeCanvasElk(nodes, { nodeIds: ['frame', 'v1', 'v2'], sizes });
  assert.strictEqual(partial.nodes[0], nodes[0]);
  assert.deepEqual((await arrangeCanvasElk(partial.nodes, { nodeIds: ['frame', 'v1', 'v2'], sizes })).positions, partial.positions);
  await assert.rejects(arrangeCanvasElk(nodes, { sizes: { ref: { width: Infinity, height: 10 } } }), /无效/);
});
test('IPC layout is read-only and rejects a graph changed during asynchronous calculation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-elk-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root), before = workflowState(project);
  const result = await previewCanvasLayout(project, { base: before, nodeIds: null, sizes: {} });
  assert.equal(result.engine, 'elk'); assert.deepEqual(workflowState(project), before);
  const pending = previewCanvasLayout(project, { base: before, nodeIds: null, sizes: {} });
  const changed = structuredClone(before); changed.nodes[0].position.x += 1;
  saveWorkflow(project, changed);
  await assert.rejects(pending, /已变化/);
  assert.deepEqual(workflowState(project), changed);
  await assert.rejects(previewCanvasLayout(project, { base: before, nodeIds: null, sizes: {} }), /已变化/);
});
test('same-kind reference/generation chains follow their edges from left to right', async () => {
  const nodes = [node('a', 'image', 's'), node('b', 'image', 's'), node('v', 'video', 's')];
  nodes[0].data.referenceVersionId = 'local-reference';
  const result = await arrangeCanvasElk(nodes,
    { edges: [{ source: 'a', target: 'b' }, { source: 'b', target: 'v' }] });
  const a = result.nodes[0], b = result.nodes[1];
  assert.ok(a.position.x + defaultSize.width <= b.position.x);
  assert.ok(b.position.x + defaultSize.width <= result.nodes[2].position.x);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { initializeProject, workflowState } = require('./project-store.cjs');
const { canvasSnapshot, toCanvasInput, previewCanvasCommand, applyCanvasCommand, undoCanvasCommand } = require('./plugin-command.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-plugin-command-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return initializeProject(path.join(root, 'project'));
}

test('canvas commands receive a bounded snapshot and preview moves without writing', async (t) => {
  const project = await fixture(t);
  const before = workflowState(project);
  const snapshot = canvasSnapshot(project);
  assert.deepEqual(snapshot.nodes[0], { id: 'image-1', kind: 'image', label: '图片生成', x: 60, y: 110, shotId: null });
  assert.deepEqual(snapshot.edges, [{ source: 'image-1', target: 'video-1' }, { source: 'video-1', target: 'review-1' }]);

  const proposal = previewCanvasCommand(project, { operations: [{ action: 'move_node', id: 'image-1', x: 10, y: 20 }] });
  assert.deepEqual(workflowState(project), before);
  assert.equal(proposal.after.nodes.find((node) => node.id === 'image-1').position.x, 10);
  assert.match(proposal.summary[0], /调整节点/);
});

test('canvas command application is atomic, version checked and undoable', async (t) => {
  const project = await fixture(t);
  const before = workflowState(project);
  const proposal = previewCanvasCommand(project, { operations: [
    { action: 'move_node', id: 'image-1', x: 10, y: 20 },
    { action: 'move_node', id: 'video-1', x: 40, y: 50 },
  ] });
  const change = applyCanvasCommand(project, proposal);
  assert.deepEqual(workflowState(project), proposal.after);
  undoCanvasCommand(project, change);
  assert.deepEqual(workflowState(project), before);
  assert.throws(() => toCanvasInput(project, { operations: [{ action: 'move_node', id: 'missing', x: 0, y: 0 }] }), /没有节点/);

  const stale = previewCanvasCommand(project, { operations: [{ action: 'move_node', id: 'image-1', x: 80, y: 90 }] });
  const later = applyCanvasCommand(project, stale);
  assert.throws(() => applyCanvasCommand(project, stale), /画布在提出修改后又被改过/);
  undoCanvasCommand(project, later);
});

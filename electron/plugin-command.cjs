// Host-owned command support. A canvas command can only return bounded move operations; the host previews and
// applies those operations through the same transactional canvas store used by Agent proposals.
const { z } = require('zod');
const { openDatabase, workflowState } = require('./project-store.cjs');
const { editAgentCanvas, undoCanvasInDb } = require('./canvas-store.cjs');

const nodeId = z.string().regex(/^[\w:-]{1,128}$/);
const position = z.number().finite().min(-1000000).max(1000000);
const canvasCommandOutput = z.object({
  operations: z.array(z.object({ action: z.literal('move_node'), id: nodeId, x: position, y: position }).strict()).min(1).max(100),
  note: z.string().trim().max(400).optional(),
}).strict();

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function canvasSnapshot(project) {
  const graph = workflowState(project);
  return {
    nodes: graph.nodes.map((node) => ({ id: node.id, kind: node.data.kind, label: node.data.label,
      x: node.position.x, y: node.position.y, shotId: node.shotId || null })),
    edges: graph.edges.map((edge) => ({ source: edge.source, target: edge.target })),
  };
}

function toCanvasInput(project, output) {
  const parsed = canvasCommandOutput.parse(output);
  const graph = workflowState(project);
  const seen = new Set();
  const operations = parsed.operations.map((operation) => {
    if (seen.has(operation.id)) throw new Error(`画布节点 ${operation.id} 在命令中重复`);
    seen.add(operation.id);
    const node = graph.nodes.find((item) => item.id === operation.id);
    if (!node) throw new Error(`画布上没有节点 ${operation.id}`);
    return {
      action: 'update_node', id: operation.id, shot: null, referenceVersionId: null, unbindShot: false,
      label: null, meta: null, x: operation.x, y: operation.y,
    };
  });
  return { operations, note: parsed.note || null };
}

function previewCanvasCommand(project, output, expected = null) {
  const before = workflowState(project);
  if (expected && !same(before, expected)) throw new Error('画布在命令运行前后发生了变化，请重新预览');
  const input = toCanvasInput(project, output);
  let captured = null;
  const dryRun = new Error('plugin command dry run');
  try {
    editAgentCanvas(project, input, (_db, changes) => { captured = changes; throw dryRun; }, before);
  } catch (error) {
    if (error !== dryRun) throw error;
  }
  if (!captured?.length) return null;
  return { input, before, after: captured[0].after, summary: captured[0].summary, note: input.note };
}

function applyCanvasCommand(project, proposal) {
  return editAgentCanvas(project, proposal.input, () => {}, proposal.before);
}

function undoCanvasCommand(project, change) {
  const db = openDatabase(project.rootPath);
  try {
    return db.transaction(() => undoCanvasInDb(db, project, change))();
  } finally {
    db.close();
  }
}

module.exports = { canvasSnapshot, canvasCommandOutput, toCanvasInput, previewCanvasCommand, applyCanvasCommand, undoCanvasCommand };

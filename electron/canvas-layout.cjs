const { z } = require('zod');
const { workflowState, listShots, openDatabase } = require('./project-store.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
const { canvasSizes } = require('../shared/canvas-layout.cjs');
const { arrangeCanvasElk } = require('./canvas-layout-runner.cjs');

function canvasAssetTypes(project, nodes) {
  const db = openDatabase(project.rootPath);
  try {
    const versions = new Map(db.prepare(`SELECT v.id, a.asset_type AS type FROM asset_versions v
      JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ?`).all(project.id).map(row => [row.id, row.type]));
    return Object.fromEntries(nodes.filter(node => versions.has(node.data.referenceVersionId)).map(node => [node.id, versions.get(node.data.referenceVersionId)]));
  } finally { db.close(); }
}

async function previewCanvasLayout(project, input) {
  const { nodeIds } = z.object({ nodeIds: z.array(z.string().regex(/^[\w:-]{1,128}$/)).min(1).max(100).nullable() }).parse(input);
  const graph = workflowState(project), workspace = readWorkspace(project);
  // base is only compared, never accepted as project content or engine input.
  if (JSON.stringify(input.base) !== JSON.stringify(graph)) throw new Error('画布已变化，请保存后重新整理');
  const sizes = canvasSizes(graph.nodes, input.sizes);
  const shotOrder = [...workspace.shotOrder, ...listShots(project).map(shot => shot.id).filter(id => !workspace.shotOrder.includes(id))];
  const layout = await arrangeCanvasElk(graph.nodes, { nodeIds, shotOrder, sizes, edges: graph.edges,
    entities: workspace.scriptEntities, assetTypes: canvasAssetTypes(project, graph.nodes) });
  if (JSON.stringify(workflowState(project)) !== JSON.stringify(graph) || JSON.stringify(readWorkspace(project).shotOrder) !== JSON.stringify(workspace.shotOrder)) {
    throw new Error('整理期间画布或镜头顺序已变化，请重新整理');
  }
  return layout;
}

module.exports = { canvasAssetTypes, previewCanvasLayout };

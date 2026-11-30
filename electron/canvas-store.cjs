const crypto = require('node:crypto');
const { z } = require('zod');
const { openDatabase, workflowState, workflowStateInDb, saveWorkflowInDb } = require('./project-store.cjs');
const { definitions, definitionFor, connectionError } = require('../shared/workflow-definitions.cjs');
const { findCanvasSlot } = require('../shared/canvas-layout.cjs');
const { shotNodeLabel } = require('../shared/shot-node-label.cjs');

const nodeId = z.string().regex(/^[\w:-]{1,128}$/);
const kind = z.enum(Object.keys(definitions));
const position = z.number().finite().min(-1000000).max(1000000);
const shot = z.string().min(1).max(64).nullable();
const mediaArtifactId = z.string().uuid().nullable().optional();
const referenceVersionId = z.string().uuid().nullable().optional();
const canvasEditInput = z.object({ operations: z.array(z.discriminatedUnion('action', [
  z.object({ action: z.literal('add_node'), id: nodeId, kind, shot, referenceVersionId, mediaArtifactId, label: z.string().trim().min(1).max(160), meta: z.string().max(400), x: position, y: position }),
  z.object({ action: z.literal('update_node'), id: nodeId, shot, referenceVersionId, unbindShot: z.boolean(), label: z.string().trim().min(1).max(160).nullable(), meta: z.string().max(400).nullable(), x: position.nullable(), y: position.nullable() }),
  z.object({ action: z.literal('remove_node'), id: nodeId }),
  z.object({ action: z.literal('connect'), source: nodeId, target: nodeId }),
  z.object({ action: z.literal('disconnect'), source: nodeId, target: nodeId }),
  z.object({ action: z.literal('configure_asset'), id: nodeId, draft: require('./project-store.cjs').generationDraftSchema }),
  z.object({ action: z.literal('arrange'), positions: z.array(z.object({ id: nodeId, x: position, y: position })).min(1).max(100) }),
])).min(1).max(12) });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function planCanvas(db, project, before, operations) {
  const graph = structuredClone(before);
  const shots = db.prepare('SELECT id, shot_number AS number FROM shots WHERE project_id = ?').all(project.id);
  const saved = db.prepare('SELECT payload_json AS payload FROM workspace_state WHERE project_id = ?').get(project.id);
  const workspace = saved ? JSON.parse(saved.payload) : {};
  const selected = workspace.configSelections || {};
  const configs = workspace.configs || {};
  const summary = [];
  const resolveShot = (ref) => {
    const row = shots.find((item) => item.id === ref || item.number.toLowerCase() === ref.toLowerCase());
    if (!row) throw new Error(`画布镜头 ${ref} 不属于当前项目`);
    return row;
  };
  const configFor = (shotId, nodeKind) => {
    if (!shotId || !['image', 'video', 'audio'].includes(nodeKind)) return null;
    const chosen = configs[selected[shotId]];
    if (chosen?.shotId === shotId && chosen.kind === nodeKind) return chosen.id;
    return Object.values(configs).find((item) => item.shotId === shotId && item.kind === nodeKind)?.id || null;
  };
  const getNode = (id) => {
    const node = graph.nodes.find((item) => item.id === id);
    if (!node) throw new Error(`画布上没有节点 ${id}`);
    return node;
  };
  for (const op of operations) {
    if (op.action === 'arrange') {
      if (new Set(op.positions.map(point => point.id)).size !== op.positions.length) throw new Error('整理节点不能重复');
      for (const point of op.positions) getNode(point.id).position = { x: point.x, y: point.y };
      summary.push(`按制作关系整理 ${op.positions.length} 个节点（仅位置）`);
    } else if (op.action === 'add_node') {
      if (graph.nodes.some((item) => item.id === op.id)) throw new Error(`画布节点 ${op.id} 已存在`);
      if (op.referenceVersionId && op.kind !== 'image') throw new Error('只有图片节点可以绑定图片素材');
      if (op.mediaArtifactId && op.kind !== 'video') throw new Error('只有视频节点可以绑定视频素材');
      if (op.referenceVersionId && op.mediaArtifactId) throw new Error('一个节点只能引用一种素材');
      const shotId = op.shot ? resolveShot(op.shot).id : null;
      const placement = findCanvasSlot(graph.nodes, { x: op.x, y: op.y });
      const adjusted = placement.x !== op.x || placement.y !== op.y;
      graph.nodes.push({ id: op.id, type: 'media', shotId, position: placement, data: {
        kind: op.kind, kindLabel: definitions[op.kind].label, label: op.label, meta: op.meta,
        ...(op.referenceVersionId ? { referenceVersionId: op.referenceVersionId } : {}),
        ...(op.mediaArtifactId ? { mediaArtifactId: op.mediaArtifactId } : {}),
        configId: op.referenceVersionId || op.mediaArtifactId ? null : configFor(shotId, op.kind), status: op.referenceVersionId || op.mediaArtifactId ? '素材' : '待配置', tone: definitions[op.kind].tone,
      } });
      summary.push(`新增${definitions[op.kind].label}节点「${op.label}」${adjusted ? '（已自动避开已有节点）' : ''}`);
    } else if (op.action === 'update_node') {
      const node = getNode(op.id);
      if (op.referenceVersionId) {
        if (node.data.kind !== 'image') throw new Error('只有图片节点可以绑定图片素材');
        node.data.referenceVersionId = op.referenceVersionId;
        node.data.configId = null;
        delete node.data.generationDraft;
        node.data.status = '素材';
      }
      if (op.unbindShot && op.shot) throw new Error('解除镜头绑定时不能同时指定新镜头');
      const nextShotId = op.unbindShot ? null : op.shot ? resolveShot(op.shot).id : node.shotId;
      if (nextShotId !== node.shotId || op.shot) {
        node.shotId = nextShotId;
        node.data.configId = node.data.referenceVersionId || node.data.mediaArtifactId ? null : configFor(nextShotId, node.data.kind);
      }
      if (op.label !== null) node.data.label = op.label;
      if (op.meta !== null) node.data.meta = op.meta;
      if (op.x !== null || op.y !== null) node.position = findCanvasSlot(graph.nodes.filter(item => item.id !== node.id), {
        x: op.x ?? node.position.x, y: op.y ?? node.position.y,
      });
      summary.push(`调整节点「${node.data.label}」`);
    } else if (op.action === 'configure_asset') {
      const node = getNode(op.id);
      if (node.data.kind !== 'image' || node.data.referenceVersionId || node.shotId) throw Object.assign(new Error(
        '请选择未绑定镜头的图片生成节点；镜头节点应修改对应生成配置，已有图片素材需另建图片生成节点'), { code: 'invalid_arguments' });
      const entity = op.draft.assetTarget ? workspace.scriptEntities?.[op.draft.assetTarget.entityId] : null;
      if (op.draft.assetTarget && !entity) throw Object.assign(new Error('资产对应资料不存在，请先核对项目资料；普通项目图片无需绑定角色或场景'), { code: 'invalid_arguments' });
      node.shotId = null;
      node.data.configId = null;
      node.data.generationDraft = op.draft;
      node.data.status = '待生成';
      summary.push(entity ? `配置资产「${entity.name} · ${require('../shared/production-assets.cjs').assetViews[op.draft.assetTarget.view]}」` : `配置项目图片「${node.data.label}」`);
    } else if (op.action === 'remove_node') {
      getNode(op.id);
      if (db.prepare('SELECT 1 FROM generation_jobs WHERE project_id = ? AND node_id = ? LIMIT 1').get(project.id, op.id)) {
        throw new Error(`画布节点 ${op.id} 已有关联生成任务，不能移除`);
      }
      graph.nodes = graph.nodes.filter((item) => item.id !== op.id);
      graph.edges = graph.edges.filter((edge) => edge.source !== op.id && edge.target !== op.id);
      summary.push(`移除节点 ${op.id}`);
    } else if (op.action === 'connect') {
      const source = getNode(op.source);
      const target = getNode(op.target);
      if (graph.edges.some(edge => edge.source === source.id && edge.target === target.id)) continue;
      const error = connectionError(graph.nodes, graph.edges, op);
      if (error) throw new Error(error);
      graph.edges.push({ id: `agent:${crypto.randomUUID()}`, source: source.id, target: target.id,
        sourceHandle: definitionFor(source.data).output.id, targetHandle: definitionFor(target.data).input.id });
      summary.push(`连接 ${source.data.label} → ${target.data.label}`);
    } else {
      const beforeCount = graph.edges.length;
      graph.edges = graph.edges.filter((edge) => edge.source !== op.source || edge.target !== op.target);
      if (graph.edges.length === beforeCount) throw new Error('这两个节点没有连接');
      summary.push(`断开 ${op.source} → ${op.target}`);
    }
  }
  return { graph, summary };
}

function editAgentCanvas(project, input, record = () => {}, expected = null, proposedBefore = null) {
  const { operations } = canvasEditInput.parse(input);
  workflowState(project);
  // The workspace table is created lazily; a new project may not have opened the editor yet.
  require('./workspace-store.cjs').readWorkspace(project);
  const db = openDatabase(project.rootPath);
  try {
    return db.transaction(() => {
      if (!db.prepare('SELECT 1 FROM projects WHERE id = ?').get(project.id)) throw new Error('项目身份不匹配');
      const saved = workflowStateInDb(db, project.id);
      if (expected && !same(saved, expected)) throw new Error('画布在提出修改后又被改过');
      // Held writes build on the previous frozen proposal inside a rolled-back transaction.
      const before = proposedBefore || saved;
      const { graph, summary } = planCanvas(db, project, before, operations);
      if (same(before, graph)) return null;
      const after = saveWorkflowInDb(db, project, graph);
      const change = { type: 'canvas', before, after, summary };
      record(db, [change]);
      return change;
    })();
  } finally { db.close(); }
}

function undoCanvasInDb(db, project, change) {
  // Later reference edits and their undo can reinsert identical edges in a
  // different storage order. Compare edge identities/content, not row order;
  // keep node order and every node/edge field strict.
  const comparable = graph => ({ ...graph, edges: graph.edges.slice().sort((a, b) => a.id.localeCompare(b.id)) });
  if (!same(comparable(workflowStateInDb(db, project.id)), comparable(change.after))) throw new Error('画布在这轮修改后又被改过');
  const original = new Set(change.before.nodes.map((node) => node.id));
  for (const node of change.after.nodes) {
    if (original.has(node.id)) continue;
    if (db.prepare('SELECT 1 FROM generation_jobs WHERE project_id = ? AND node_id = ? LIMIT 1').get(project.id, node.id)
      || db.prepare(`SELECT 1 FROM workflow_run_nodes rn JOIN workflow_runs r ON r.id = rn.run_id
        WHERE r.project_id = ? AND rn.node_id = ? LIMIT 1`).get(project.id, node.id)) {
      throw new Error(`画布节点 ${node.id} 已有流程或生成记录，不能撤销`);
    }
  }
  saveWorkflowInDb(db, project, change.before);
}

function syncShotNodeLabelsInDb(db, project, shot, workspace) {
  const before = workflowStateInDb(db, project.id), next = structuredClone(before);
  for (const node of next.nodes) if (node.shotId === shot.id) {
    node.data.label = shotNodeLabel(node, shot, workspace.configs[node.data.configId]);
  }
  if (same(before, next)) return null;
  return { type: 'canvas', before, after: saveWorkflowInDb(db, project, next), summary: [`同步「${shot.title}」的制作节点标题`] };
}

module.exports = { canvasEditInput, planCanvas, editAgentCanvas, undoCanvasInDb, syncShotNodeLabelsInDb };

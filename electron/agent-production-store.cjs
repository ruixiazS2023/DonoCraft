const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');
const { isDeepStrictEqual } = require('node:util');
const { inspectImageBuffer } = require('./asset-reference-library.cjs');

const objectId = z.string().regex(/^[\w:-]{1,128}$/).refine(value => !['__proto__', 'constructor', 'prototype'].includes(value), '资料编号无效');
const clean = (max) => z.string().max(max).refine(value => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value));
const attachmentPath = z.string().regex(/^attachments\/[0-9a-f-]{36}\/[^/\\\x00-\x1f]{1,200}$/);
const usage = z.enum(['general', 'subject', 'identity', 'scene', 'composition', 'style']);
const referenceImageSchema = z.object({ assetId: z.uuid(), versionId: z.uuid(), view: require('../shared/production-assets.cjs').assetTargetSchema.shape.view });
const entitySchema = z.object({ id: objectId, type: z.enum(['character', 'scene', 'prop']), name: clean(80).min(1),
  description: clean(1000), sourceQuote: clean(4000).min(1), shotIds: z.array(objectId).max(100),
  reference: z.object({ assetId: z.uuid(), versionId: z.uuid() }).nullable(), referenceImages: z.array(referenceImageSchema).max(7)
    .refine(refs => new Set(refs.map(ref => ref.view)).size === refs.length, '同一视图只能采用一个版本').default([]) });
const configInput = z.object({ action: z.literal('config'), shotId: objectId, kind: z.enum(['image', 'video', 'audio']), prompt: clean(4000).min(1),
  canvasNodeId: objectId.nullable().optional().describe('画布制作时必填：已有目标节点填其 id；null 自动复用该镜头唯一同类生成节点，没有则新增。省略仅保存方案，不关联画布。'),
  model: clean(120), aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive']), durationSeconds: z.number().int().min(2).max(30),
  seed: z.string().regex(/^(?:\d{1,10})?$/).refine(value => !value || Number(value) <= 2147483647), ...require('../shared/creation-options.cjs').creationOptions.shape });
const entitiesInput = z.object({ action: z.literal('entities'), entities: z.array(entitySchema.omit({ reference: true, referenceImages: true })).min(1).max(20) });
const referenceInput = z.object({ action: z.literal('reference'), shotId: objectId, attachment: attachmentPath, usage, entityId: objectId.nullable() });
const entityReferenceInput = z.object({ action: z.literal('entity_reference'), entityId: objectId, assetId: z.uuid(), versionId: z.uuid(),
  view: require('../shared/production-assets.cjs').assetTargetSchema.shape.view.optional() });
const cutInput = z.object({ action: z.literal('cut'), shotIds: z.array(objectId).max(100).refine(ids => new Set(ids).size === ids.length, '成片镜头不能重复') });
const editInput = z.discriminatedUnion('action', [configInput, entitiesInput, referenceInput, entityReferenceInput, cutInput]);
const same = isDeepStrictEqual;
const labels = { character: '角色', scene: '场景', prop: '道具' };

function connectConfigReferences(db, project, graph, targetId, config, expected, previousConfig = null) {
  if (!['image', 'video'].includes(config.kind) || config.referenceVersionIds === undefined) return { graph, summary: [], bindings: null };
  const { planCanvas } = require('./canvas-store.cjs');
  const { definitionFor, connectionError } = require('../shared/workflow-definitions.cjs');
  const before = structuredClone(graph), summary = [], bindings = { nodes: [], edges: before.edges.filter(edge => edge.target === targetId) };
  if (expected && !same(bindings.edges, expected.edges)) throw new Error('参考连线在提出修改后又被改过');
  for (const approved of expected?.nodes || []) {
    const current = before.nodes.find(node => node.id === approved.id) || null;
    if (!same(current, approved.before) && !same(current, approved.after)) throw new Error('参考素材节点在提出修改后又被改过');
  }
  const next = structuredClone(graph), target = next.nodes.find(node => node.id === targetId);
  const selectedEdges = new Set();
  // Explicit references and their visible inputs are saved in the same transaction.
  for (const requestedId of config.referenceVersionIds) {
    const versionId = require('./asset-reference-library.cjs').resolveGeneratedImageVersion(db, project.id, requestedId)?.versionId || requestedId;
    const asset = db.prepare(`SELECT a.name FROM asset_versions v JOIN assets a ON a.id = v.asset_id
      WHERE a.project_id = ? AND v.id = ? AND json_extract(v.metadata_json, '$.referenceImage') IS NOT NULL`).get(project.id, versionId);
    if (!asset) throw new Error('参考图版本不属于当前项目或缺少图片');
    let source = next.nodes.find(node => node.id !== targetId && node.data.referenceVersionId === versionId);
    if (!source) {
      const adopted = db.prepare(`SELECT j.node_id AS nodeId FROM generation_artifacts a JOIN generation_jobs j ON j.id = a.job_id
        WHERE a.project_id = ? AND a.kind = 'image' AND j.selected_at IS NOT NULL
          AND json_extract(a.metadata_json, '$.continuityAsset.versionId') = ? ORDER BY j.selected_at DESC`).all(project.id, versionId);
      source = adopted.map(row => next.nodes.find(node => node.id === row.nodeId && node.id !== targetId
        && node.data.kind === 'image' && !node.shotId && !node.data.referenceVersionId
        && !next.edges.some(edge => edge.target === node.id)
        && next.edges.filter(edge => edge.source === node.id).every(edge =>
          definitionFor(next.nodes.find(target => target.id === edge.target)?.data)?.input?.accepts.includes('reference-image')))).find(Boolean);
      if (source) {
        source.data.referenceVersionId = versionId;
        source.data.configId = null;
        delete source.data.generationDraft;
        source.data.status = '素材';
        summary.push(`复用已采用素材「${source.data.label}」`);
      } else {
        const id = `reference:${versionId}`;
        const planned = planCanvas(db, project, next, [{ action: 'add_node', id, kind: 'image', shot: null,
          referenceVersionId: versionId, label: asset.name.slice(0, 160), meta: '', x: target.position.x - 400, y: target.position.y }]);
        next.nodes = planned.graph.nodes;
        source = next.nodes.find(node => node.id === id);
        summary.push(...planned.summary);
      }
    }
    if (!bindings.nodes.some(node => node.id === source.id)) {
      const original = before.nodes.find(node => node.id === source.id) || null;
      bindings.nodes.push({ id: source.id, before: original, after: structuredClone(source) });
    }
    const id = `reference:${createHash('sha256').update(`${targetId}:${versionId}`).digest('hex').slice(0, 32)}`;
    selectedEdges.add(id);
    if (next.edges.some(edge => edge.source === source.id && edge.target === targetId)) continue;
    const edge = { id, source: source.id, target: targetId,
      sourceHandle: definitionFor(source.data).output.id, targetHandle: definitionFor(target.data).input.id };
    const error = connectionError(next.nodes, next.edges, edge);
    if (error) throw new Error(error);
    next.edges.push(edge);
    summary.push(`连接 ${source.data.label} → ${target.data.label}`);
  }
  // Remove links owned by this configuration. Older versions only recognized the
  // `reference:` id prefix, but a prior canvas_edit could create the same
  // reference relation with an `agent:` id. Use the previous frozen reference
  // versions to identify those stale configuration links while preserving
  // unrelated hand-made inputs.
  const previousVersions = new Set(previousConfig?.referenceVersionIds || []);
  const selectedVersions = new Set(config.referenceVersionIds || []);
  next.edges = next.edges.filter(edge => {
    if (edge.target !== targetId) return true;
    if (edge.id.startsWith('reference:')) return selectedEdges.has(edge.id);
    const source = next.nodes.find(node => node.id === edge.source);
    const versionId = source?.data?.referenceVersionId;
    return !versionId || !previousVersions.has(versionId) || selectedVersions.has(versionId);
  });
  bindings.afterEdges = next.edges.filter(edge => edge.target === targetId);
  if (!same(before.edges, next.edges) && !summary.length) summary.push('更新节点参考连线');
  return { graph: next, summary, bindings };
}

function validateEntities(input, shotIds, allowMissing = false) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 200) throw new Error('剧本资料格式无效');
  const output = {};
  for (const [key, value] of Object.entries(input)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('剧本资料编号无效');
    const entity = entitySchema.parse(value);
    if (key !== entity.id || (!allowMissing && entity.shotIds.some(id => !shotIds.has(id)))) throw new Error('剧本资料关联无效');
    output[key] = entity;
  }
  return output;
}

function references(db, projectId, shotId) {
  return db.prepare('SELECT asset_id AS assetId, asset_version_id AS versionId, usage FROM shot_asset_refs WHERE project_id = ? AND shot_id = ? ORDER BY asset_id').all(projectId, shotId);
}
function restoreReferences(db, projectId, shotId, rows) {
  const now = new Date().toISOString();
  db.prepare('DELETE FROM shot_asset_refs WHERE project_id = ? AND shot_id = ?').run(projectId, shotId);
  for (const ref of rows) db.prepare('INSERT INTO shot_asset_refs (project_id, shot_id, asset_id, asset_version_id, usage, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(projectId, shotId, ref.assetId, ref.versionId, ref.usage, now, now);
}

// Attachments are already copied into the project. Register their checked bytes as an immutable reference version.
function attachmentReference(db, project, relative, entity, expectedRef = null) {
  const root = fs.realpathSync(project.rootPath);
  const file = path.join(root, relative);
  const real = fs.realpathSync(file);
  if (real !== file || !real.startsWith(root + path.sep)) throw new Error('参考图路径不安全');
  const stat = fs.statSync(real);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 10 * 1024 * 1024) throw new Error('参考图文件无效');
  const buffer = fs.readFileSync(real);
  const image = { ...inspectImageBuffer(buffer, path.extname(real)), sizeBytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') };
  const existing = db.prepare(`SELECT v.id AS versionId, a.id AS assetId FROM asset_versions v JOIN assets a ON a.id = v.asset_id
    WHERE a.project_id = ? AND v.relative_path = ? AND json_extract(v.metadata_json, '$.referenceImage.sha256') = ?`).get(project.id, relative, image.sha256);
  if (existing) return { ...existing, created: false };
  const assetId = expectedRef?.assetId || randomUUID(), versionId = expectedRef?.versionId || randomUUID(), now = new Date().toISOString();
  const name = `${entity?.name || path.basename(relative, path.extname(relative)).slice(0, 65)} · ${assetId.slice(0, 8)}`;
  db.prepare('INSERT INTO assets (id, project_id, asset_type, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(assetId, project.id, entity?.type || 'reference', name, now, now);
  db.prepare('INSERT INTO asset_versions (id, asset_id, version, relative_path, metadata_json, created_at) VALUES (?, ?, 1, ?, ?, ?)')
    .run(versionId, assetId, relative, JSON.stringify({ referenceImage: image, continuityNote: entity?.description || '' }), now);
  return { assetId, versionId, created: true };
}

function editProduction(project, raw, record = () => {}, expected = null) {
  const input = editInput.parse(raw);
  const { withWorkspace, loadForWrite, saveForWrite, quoteRange } = require('./workspace-store.cjs');
  return withWorkspace(project, db => db.transaction(() => {
    const { workspace, shots } = loadForWrite(db, project);
    const shotIds = new Set(shots.map(shot => shot.id));
    const entries = [], refs = [], createdAssets = [], summary = [];
    let canvasChange = null, canvasNode = null, canvasReferences = null;
    const put = (field, key, value) => {
      const before = workspace[field][key] ?? null;
      if (same(before, value)) return;
      entries.push({ field, key, before: structuredClone(before), after: structuredClone(value) });
      workspace[field][key] = value;
    };
    const bind = (shotId, ref, referenceUsage) => {
      if (!shotIds.has(shotId)) throw new Error('关联镜头不属于当前项目');
      const before = references(db, project.id, shotId);
      const after = [...before.filter(item => item.assetId !== ref.assetId), { assetId: ref.assetId, versionId: ref.versionId, usage: referenceUsage }].sort((a, b) => a.assetId.localeCompare(b.assetId));
      if (after.length > 12) throw new Error('每镜最多绑定 12 张参考图');
      if (!same(before, after)) { refs.push({ shotId, before, after }); restoreReferences(db, project.id, shotId, after); }
    };
    const unbind = (entity, shotId) => {
      const ref = entity.reference;
      if (!ref || Object.values(workspace.scriptEntities).some(other => other.id !== entity.id && other.shotIds.includes(shotId) && other.reference?.assetId === ref.assetId)) return;
      const before = references(db, project.id, shotId), after = before.filter(item => item.assetId !== ref.assetId || item.versionId !== ref.versionId);
      if (!same(before, after)) { refs.push({ shotId, before, after }); restoreReferences(db, project.id, shotId, after); }
    };
    if (input.action === 'cut') {
      if (input.shotIds.some(id => !shotIds.has(id))) throw new Error('成片镜头不属于当前项目');
      // Keep the excluded shots and their relative order; membership never deletes media.
      const order = [...new Set([...workspace.shotOrder, ...shots.map(shot => shot.id)])];
      const nextOrder = [...input.shotIds, ...order.filter(id => !input.shotIds.includes(id))];
      for (const [field, after] of [['currentCut', input.shotIds], ['shotOrder', nextOrder]]) {
        if (same(workspace[field], after)) continue;
        entries.push({ field, key: '', before: structuredClone(workspace[field]), after: structuredClone(after) });
        workspace[field] = structuredClone(after);
      }
      summary.push(`成片清单（${input.shotIds.length}镜）：${input.shotIds.map(id => shots.find(shot => shot.id === id).title).join(' → ') || '空清单'}`);
    } else if (input.action === 'config') {
      if(input.referenceVideoArtifactId){if(input.kind!=='video'||input.videoInputMode!=='video')throw new Error('输入视频仅用于视频生视频');require('./video-reference.cjs').videoReferenceSnapshot(project,input.referenceVideoArtifactId);}
      for (const id of input.additionalVideoArtifactIds || []) { if(input.kind !== 'video' || input.videoInputMode !== 'video')throw new Error('额外视频参考需要视频输入模式'); require('./video-reference.cjs').videoReferenceSnapshot(project,id); }
      for (const id of [...(input.referenceAudioArtifactId ? [input.referenceAudioArtifactId] : []), ...(input.additionalAudioArtifactIds || [])]) { if(input.kind !== 'video')throw new Error('声音参考仅用于视频生成');require('./audio-library.cjs').audioReferenceSnapshot(project,id); }
      if (!shotIds.has(input.shotId)) throw new Error('镜头不属于当前项目');
      if (input.kind === 'audio' && input.voiceProfileId) require('./audio-library.cjs').voiceSnapshot(project, input.voiceProfileId);
      const { workflowStateInDb, saveWorkflowInDb } = require('./project-store.cjs');
      const graph = input.canvasNodeId !== undefined ? workflowStateInDb(db, project.id) : null;
      const candidates = graph?.nodes.filter(node => node.shotId === input.shotId && node.data.kind === input.kind
        && !node.data.referenceVersionId && !node.data.mediaArtifactId && !node.data.generationDraft) || [];
      if (graph && !input.canvasNodeId && candidates.length > 1) throw new Error('这个镜头有多个同类生成节点，请指定 canvasNodeId');
      const node = graph ? input.canvasNodeId ? graph.nodes.find(node => node.id === input.canvasNodeId) : candidates[0] : null;
      if (input.canvasNodeId && !candidates.includes(node)) throw new Error('请选择该镜头对应类型的生成节点，不能配置素材或资产节点');
      if (expected?.canvasNode && !same(node || null, expected.canvasNode.before)) throw new Error('生成节点在提出修改后又被改过');
      const selected = workspace.configs[workspace.configSelections[input.shotId]];
      const config = node?.data.configId ? workspace.configs[node.data.configId]
        : selected?.kind === input.kind ? selected : Object.values(workspace.configs).find(item => item.shotId === input.shotId && item.kind === input.kind);
      if (config && (config.shotId !== input.shotId || config.kind !== input.kind)) throw new Error('节点关联的生成方案与镜头或类型不匹配');
      const { action, canvasNodeId, ...fields } = input;
      const kindLabel = { image: '图片', video: '视频', audio: '配音' }[input.kind];
      const value = { ...(config || { id: expected?.entries.find(entry => entry.field === 'configs')?.key || `agent:${randomUUID()}:${input.kind}`, name: `Agent ${kindLabel}方案`, parentJobId: null, changeNote: '', playbookSource: null, revision: -1 }), ...fields };
      if (!config || !Object.keys(fields).every(key => same(config[key], fields[key]))) {
        value.revision += 1;
        put('configs', value.id, value);
        summary.push(`${shots.find(shot => shot.id === input.shotId).title} · ${kindLabel}方案`);
      }
      if (graph) {
        let next = structuredClone(graph);
        const id = node?.id || expected?.canvasNode?.after.id || `agent:${randomUUID()}:${input.kind}`;
        if (node) next.nodes.find(item => item.id === id).data.configId = value.id;
        else {
          // Reuse the same placement rules as hand-made and Agent canvas nodes.
          saveForWrite(db, project, workspace, new Date().toISOString());
          next = require('./canvas-store.cjs').planCanvas(db, project, graph, [{ action: 'add_node', id, kind: input.kind,
            shot: input.shotId, label: `${shots.find(shot => shot.id === input.shotId).title}｜${kindLabel}`, meta: '', x: 0, y: 0 }]).graph;
        }
        const target = next.nodes.find(item => item.id === id);
        target.data.label = require('../shared/shot-node-label.cjs').shotNodeLabel(target, shots.find(shot => shot.id === input.shotId), value);
        const linked = connectConfigReferences(db, project, next, id, value, expected?.canvasReferences, config);
        next = linked.graph;
        canvasReferences = linked.bindings;
        summary.push(...linked.summary);
        const after = same(next, graph) ? graph : saveWorkflowInDb(db, project, next);
        canvasNode = { before: node ? structuredClone(node) : null, after: after.nodes.find(item => item.id === id) };
        if (!same(after, graph)) canvasChange = { type: 'canvas', before: graph, after,
          summary: [`${node ? '关联' : '新增并配置'}${kindLabel}节点「${canvasNode.after.data.label}」`, ...linked.summary] };
      }
    } else if (input.action === 'entities') {
      if (new Set(input.entities.map(entity => entity.id)).size !== input.entities.length) throw new Error('资料编号不能重复');
      for (const value of input.entities) {
        quoteRange(workspace.script, value.sourceQuote, value.name);
        if (value.shotIds.some(id => !shotIds.has(id))) throw new Error('资料关联镜头不属于项目');
        const before = workspace.scriptEntities[value.id];
        const entity = { ...value, shotIds: [...new Set(value.shotIds)], reference: before?.reference || null, referenceImages: before?.referenceImages || [] };
        put('scriptEntities', entity.id, entity);
        if (before) for (const id of before.shotIds.filter(id => !entity.shotIds.includes(id))) unbind(before, id);
        if (entity.reference) for (const id of entity.shotIds) bind(id, entity.reference, entity.type === 'character' ? 'identity' : entity.type === 'scene' ? 'scene' : 'subject');
        summary.push(`${labels[entity.type]} · ${entity.name}`);
      }
    } else if (input.action === 'entity_reference') {
      const entity = workspace.scriptEntities[input.entityId];
      if (!entity) throw new Error('剧本资料已不存在');
      const asset = db.prepare("SELECT v.id FROM asset_versions v JOIN assets a ON a.id = v.asset_id WHERE a.project_id = ? AND a.id = ? AND v.id = ? AND json_extract(v.metadata_json, '$.referenceImage') IS NOT NULL").get(project.id, input.assetId, input.versionId);
      if (!asset) throw new Error('参考图版本不属于当前项目');
      const ref = { assetId: input.assetId, versionId: input.versionId };
      const view = input.view || (entity.type === 'character' ? 'front' : entity.type === 'scene' ? 'scene' : 'detail');
      const primary = !entity.reference || ['front', 'scene', 'detail'].includes(view);
      if (primary && entity.reference?.assetId !== ref.assetId) for (const id of entity.shotIds) unbind(entity, id);
      put('scriptEntities', entity.id, { ...entity, reference: primary ? ref : entity.reference,
        referenceImages: [...(entity.referenceImages || []).filter(item => item.view !== view), { ...ref, view }] });
      if (primary) for (const id of entity.shotIds) bind(id, ref, entity.type === 'character' ? 'identity' : entity.type === 'scene' ? 'scene' : 'subject');
      summary.push(`关联资料参考图 · ${entity.name}`);
    } else {
      const entity = input.entityId ? workspace.scriptEntities[input.entityId] : null;
      if (input.entityId && !entity) throw new Error('剧本资料不存在');
      const expectedRef = expected?.createdAssets.length ? expected.references.flatMap(ref => ref.after).find(ref => expected.createdAssets.includes(ref.assetId)) : null;
      const ref = attachmentReference(db, project, input.attachment, entity, expectedRef);
      if (ref.created) createdAssets.push(ref.assetId);
      if (entity?.reference?.assetId !== ref.assetId && entity?.reference) for (const id of entity.shotIds) unbind(entity, id);
      if (entity) {
        const view = entity.type === 'character' ? 'front' : entity.type === 'scene' ? 'scene' : 'detail';
        const imageRef = { assetId: ref.assetId, versionId: ref.versionId };
        put('scriptEntities', entity.id, { ...entity, reference: imageRef,
          referenceImages: [...(entity.referenceImages || []).filter(item => item.view !== view), { ...imageRef, view }],
          shotIds: [...new Set([...entity.shotIds, input.shotId])] });
      }
      for (const id of entity ? [...new Set([...entity.shotIds, input.shotId])] : [input.shotId]) bind(id, ref, input.usage);
      summary.push(`绑定参考图 · ${entity?.name || path.basename(input.attachment)}`);
    }
    if (!entries.length && !refs.length && !canvasChange) return null;
    const change = { type: 'production', summary, entries, references: refs, createdAssets, ...(canvasNode ? { canvasNode } : {}), ...(canvasReferences ? { canvasReferences } : {}) };
    const baseline = ({ after, ...entry }) => entry.field === 'configs' && entry.before
      ? { ...entry, before: { ...entry.before, revision: 0 } } : entry;
    if (expected && !same({ entries: entries.map(baseline), references: refs.map(({ after, ...ref }) => ref) },
      { entries: expected.entries.map(baseline), references: expected.references.map(({ after, ...ref }) => ref) })) throw new Error('制作资料在提出修改后又被改过');
    saveForWrite(db, project, workspace, new Date().toISOString());
    record(db, canvasChange ? [change, canvasChange] : [change]);
    return change;
  })());
}

function adoptEntityImageInDb(db, project, target, ref) {
  const { loadForWrite, saveForWrite } = require('./workspace-store.cjs');
  const { workspace } = loadForWrite(db, project);
  const entity = workspace.scriptEntities[target.entityId];
  if (!entity || entity.name !== target.name || entity.description !== target.description || entity.type !== target.type) {
    throw new Error('角色或场景设定已变化，请重新核对后生成');
  }
  const primary = !entity.reference || ['front', 'scene', 'detail'].includes(target.view);
  workspace.scriptEntities[entity.id] = { ...entity, reference: primary ? ref : entity.reference,
    referenceImages: [...(entity.referenceImages || []).filter(item => item.view !== target.view), { ...ref, view: target.view }] };
  const now = new Date().toISOString();
  if (primary) for (const shotId of entity.shotIds) {
    const before = references(db, project.id, shotId);
    const shared = Object.values(workspace.scriptEntities).some(other => other.id !== entity.id && other.shotIds.includes(shotId) && other.reference?.assetId === entity.reference?.assetId);
    const after = before.filter(item => item.assetId !== ref.assetId && (shared || item.assetId !== entity.reference?.assetId));
    after.push({ ...ref, usage: entity.type === 'character' ? 'identity' : entity.type === 'scene' ? 'scene' : 'subject' });
    if (after.length > 12) throw new Error('每镜最多绑定 12 张参考图');
    restoreReferences(db, project.id, shotId, after);
  }
  db.prepare('UPDATE asset_versions SET is_locked = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE asset_id = ?').run(ref.versionId, ref.assetId);
  saveForWrite(db, project, workspace, now);
}

function undoProductionInDb(db, project, workspace, change) {
  for (const entry of change.entries.slice().reverse()) {
    const whole = ['currentCut', 'shotOrder'].includes(entry.field);
    const current = whole ? workspace[entry.field] : workspace[entry.field][entry.key] ?? null;
    const comparable = value => entry.field === 'configs' && value ? { ...value, revision: 0 } : value;
    if (!same(comparable(current), comparable(entry.after))) throw new Error('制作资料在这轮修改后又被改过，不能撤销');
    if (whole) workspace[entry.field] = structuredClone(entry.before);
    else if (entry.before === null) delete workspace[entry.field][entry.key];
    else workspace[entry.field][entry.key] = entry.field === 'configs' ? { ...entry.before, revision: current.revision + 1 } : entry.before;
  }
  for (const ref of change.references.slice().reverse()) {
    if (!same(references(db, project.id, ref.shotId), ref.after)) throw new Error('镜头参考图在这轮修改后又被改过');
    restoreReferences(db, project.id, ref.shotId, ref.before);
  }
  // A generated input pins its reference version. Keep registered assets if a later job or entity uses them.
  for (const assetId of change.createdAssets) {
    if (!db.prepare('SELECT 1 FROM shot_asset_refs WHERE asset_id = ? LIMIT 1').get(assetId)
      && !Object.values(workspace.scriptEntities).some(entity => entity.reference?.assetId === assetId || entity.referenceImages?.some(ref => ref.assetId === assetId))
      && !db.prepare('SELECT 1 FROM generation_jobs WHERE project_id = ? AND input_json LIKE ? LIMIT 1').get(project.id, `%${assetId}%`)) {
      db.prepare('DELETE FROM asset_versions WHERE asset_id = ?').run(assetId);
      db.prepare('DELETE FROM assets WHERE id = ? AND project_id = ?').run(assetId, project.id);
    }
  }
}

module.exports = { configInput, entitiesInput, referenceInput, editInput, editProduction, validateEntities, undoProductionInDb, adoptEntityImageInDb };

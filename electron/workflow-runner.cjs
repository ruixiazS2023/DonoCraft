const { operationError } = require('./operation-error.cjs');
const { randomUUID, createHash } = require("node:crypto");
const { openDatabase, workflowState } = require("./project-store.cjs");
const { readWorkspace } = require("./workspace-store.cjs");
const { listShots } = require("./project-store.cjs");
const { continuityState, snapshotOf, assetDetail } = require("./continuity-store.cjs");
const { captureEffectiveSettings } = require("./playbook-store.cjs");
const { definitionFor, validateGraph } = require('../shared/workflow-definitions.cjs');
const { validateReferenceRoles, candidateProviderInfo } = require('../shared/creation-options.cjs');
const { resolveGeneratedImageVersion } = require('./asset-reference-library.cjs');

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const ACTIVE = new Set(["queued", "running", "waiting_review"]);
const RETRYABLE_RUNS = new Set(["failed", "stopped", "changes_requested"]);
const JOB_ACTIVE = new Set(["queued", "running", "reconciling"]);
const { isActiveJob, isLocallyStopped } = require('../shared/job-state.cjs');
const NODE_ID_PATTERN = /^[\w:-]{1,128}$/;

function now() { return new Date().toISOString(); }
function parseJson(value, fallback = null) { try { return JSON.parse(value); } catch { return fallback; } }
function safeRunId(value) { if (!UUID_PATTERN.test(value || "")) throw new Error("流程 Run 编号无效"); return value; }
function safeNodeId(value) { if (typeof value !== "string" || !NODE_ID_PATTERN.test(value)) throw new Error("流程节点编号无效"); return value; }
function safeScope(value) {
  if (!value || !["all", "shot", "node"].includes(value.scope)) throw new Error("流程运行范围无效");
  if (value.scope === "shot" && !UUID_PATTERN.test(value.shotId || "")) throw new Error("当前镜头无效");
  const confirmed = Number.isInteger(value.confirmedGenerations) && value.confirmedGenerations >= 0 ? value.confirmedGenerations : null;
  return { scope: value.scope, shotId: value.scope === "shot" ? value.shotId : null,
    ...(value.scope === 'node' ? { nodeId: safeNodeId(value.nodeId) } : {}), confirmedGenerations: confirmed };
}

function frozenEdge(edge, nodeMap) {
  const source = nodeMap.get(edge.source);
  const target = nodeMap.get(edge.target);
  const output = definitionFor(source.data).output;
  const sourcePort = output.id;
  const targetPort = definitionFor(target.data).input.id;
  return {
    id: edge.id, source: edge.source, target: edge.target, sourcePort, targetPort,
    dataType: output.type,
    mediaKind: ['image', 'video', 'audio'].includes(output.type) ? output.type : null,
  };
}

function publicOutput(row) {
  return row ? {
    artifactId: row.artifactId, jobId: row.jobId, kind: row.kind, mimeType: row.mimeType,
    width: row.width, height: row.height, duration: row.duration, sizeBytes: row.sizeBytes, sha256: row.sha256,
  } : null;
}

function inputSignature(input, persistedProviderId = null) {
  const providerId = input?.providerId || persistedProviderId || null;
  // Upstream media and roles are compared separately; this signature covers node configuration.
  const value = require('./job-queue.cjs').normalizeInput({ ...input, mediaInputs: [], ...(providerId ? { providerId } : {}) }, { validateFrames: false });
  const { candidateIndex, configRevision, ...fields } = value;
  if (candidateIndex !== undefined && value.seed !== null) fields.seed = (value.seed - candidateIndex + 2147483648) % 2147483648;
  return JSON.stringify({ ...fields, script: value.scriptRange ? value.script.slice(value.scriptRange.start, value.scriptRange.end) : value.script,
    scriptRange: null, assetRefs: value.assetRefs.map(({ locked, ...ref }) => ref) });
}

class WorkflowRunner {
  constructor(project, queue, { intervalMs = 450, paused = false, assertCreate = () => {} } = {}) {
    this.project = project;
    this.extensions = null; this.extensionActive = new Map();
    this.assertCreate = assertCreate;
    this.queue = queue;
    this.stopped = paused;
    this.error = null;
    this.timer = setInterval(() => this.tick(), intervalMs);
    this.tick();
  }

  setQueue(queue) { this.queue = queue; }

  withDb(operation) {
    const db = openDatabase(this.project.rootPath);
    try { return operation(db); } finally { db.close(); }
  }

  frozenInput(node, workspace, shots) {
    if(node.data.kind==='extension'){
      if(!this.extensions)throw new Error('扩展执行器尚未连接');
      const config=this.extensions.validate(node.data.extension,node.data.extensionConfig);
      return {kind:'extension',extension:node.data.extension,config};
    }
    if (node.data.referenceVersionId) return null;
    if (node.data.mediaArtifactId) {
      const artifact = this.withDb(db => db.prepare(`SELECT a.id AS artifactId, a.job_id AS jobId, a.kind, a.mime_type AS mimeType,
        a.width, a.height, a.duration, a.size_bytes AS sizeBytes, a.sha256
        FROM generation_artifacts a JOIN media_items m ON m.artifact_id = a.id AND m.project_id = a.project_id
        WHERE a.id = ? AND a.project_id = ? AND a.kind = 'video' AND a.source_type = 'imported' AND m.status = 'ready'`)
        .get(node.data.mediaArtifactId, this.project.id));
      if (!artifact) throw new Error('视频素材尚未就绪或已失效');
      return { sourceOutput: publicOutput(artifact) };
    }
    if (node.data.kind === "script") {
      if (!workspace.script.trim()) throw new Error("缺少剧本输入");
      return { script: workspace.script, workspaceRevision: workspace.revision };
    }
    if (node.data.kind === "review") return null;
    const draft = node.data.generationDraft;
    if (!node.shotId && node.data.kind === 'image' && draft) {
      const entity = draft.assetTarget ? workspace.scriptEntities[draft.assetTarget.entityId] : null;
      if ((draft.assetTarget && !entity) || !draft.prompt.trim()) throw new Error('项目图片缺少资料或提示词');
      const provider = this.queue.connectionInfo('image', draft);
      const versionIds = [...new Set([...(draft.referenceVersionIds || []),
        ...(entity?.reference && ['side', 'back', 'expression', 'outfit'].includes(draft.assetTarget.view) ? [entity.reference.versionId] : [])])];
      const refs = versionIds.map(versionId => {
        const owner = this.withDb(db => db.prepare('SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE v.id = ? AND a.project_id = ?').get(versionId, this.project.id));
        if (!owner) throw new Error('项目资产参考图已失效');
        const detail = assetDetail(this.project, owner.id), version = detail.versions.find(item => item.id === versionId);
        if (!version?.image) throw new Error('项目资产参考缺少图片');
        return { assetId: owner.id, versionId, name: detail.asset.name, type: detail.asset.type, version: version.version,
          continuityNote: version.continuityNote, locked: version.locked, image: version.image, usage: 'identity', role: 'reference_image' };
      });
      return { scope: 'project', shot: 'PROJECT', shotId: null, nodeId: node.id, kind: 'image', name: node.data.label,
        script: entity ? entity.description || entity.sourceQuote || draft.prompt : draft.prompt, prompt: draft.prompt, model: draft.model || provider.model,
        aspectRatio: draft.aspectRatio, durationSeconds: draft.durationSeconds, seed: null, assetRefs: refs, mediaInputs: [],
        referenceRoles: draft.referenceRoles || {}, providerId: provider.id, settingSnapshot: captureEffectiveSettings(this.project),
        ...(entity ? { assetTarget: { ...draft.assetTarget, type: entity.type, name: entity.name, description: entity.description } } : {}) };
    }
    if (!node.shotId) throw new Error("生成节点未绑定镜头");
    const shot = shots.find((item) => item.id === node.shotId);
    const config = node.data.configId && workspace.configs[node.data.configId];
    if (!shot || !config || config.shotId !== shot.id || config.kind !== node.data.kind) throw new Error("生成节点配置缺失或已失效");
    if ((config.referenceAudioArtifactId || config.additionalAudioArtifactIds?.length || config.additionalVideoArtifactIds?.length) && config.kind !== 'video') throw new Error('声音参考仅用于视频生成');
    const provider = this.queue.connectionInfo(node.data.kind, config);
    if (node.data.kind === 'audio') return {
      nodeId: node.id, configId: config.id, configRevision: config.revision, kind: 'audio',
      shot: shot.shotNumber, shotId: shot.id, script: workspace.script || shot.title,
      prompt: config.prompt, model: config.model || provider.model, aspectRatio: config.aspectRatio,
      durationSeconds: config.durationSeconds, seed: null, parentJobId: config.parentJobId,
      changeNote: config.changeNote, assetRefs: [], mediaInputs: [], providerId: provider.id,
      voice: require('./audio-library.cjs').voiceSnapshot(this.project, config.voiceProfileId),
      audioOffsetSeconds: config.audioOffsetSeconds || 0, settingSnapshot: captureEffectiveSettings(this.project, shot.id),
    };
    const additionalVideoReferences = (config.additionalVideoArtifactIds || []).map(id => require('./video-reference.cjs').videoReferenceSnapshot(this.project,id));
    const additionalAudioReferences = (config.additionalAudioArtifactIds || []).map(id => require('./audio-library.cjs').audioReferenceSnapshot(this.project,id));
    if (additionalVideoReferences.length && config.videoInputMode !== 'video') throw new Error('额外视频参考需要视频输入模式');
    const videoReference = config.kind === 'video' && config.videoInputMode === 'video' && config.referenceVideoArtifactId ? require('./video-reference.cjs').videoReferenceSnapshot(this.project, config.referenceVideoArtifactId) : null;
    if (config.videoInputMode === 'video' && !videoReference) throw new Error('请选择输入视频');
    const continuity = continuityState(this.project, shot.id, node.data.kind, { requiresImage: provider.kinds.includes("image") });
    if (continuity.summary.errors > 0) throw new Error("连续性检查未通过");
    const roles = config.referenceRoles || {};
    // Providers such as MiniMax H3 accept a first/last frame *instead of* character,
    // scene, or other reference images. An explicit frame in the node is the user's
    // complete input selection, so do not silently merge the shot's continuity refs.
    const hasExplicitFrame = Object.values(roles).some(role => ['first_frame', 'last_frame'].includes(role));
    const refs = hasExplicitFrame || ['text', 'first_frame', 'last_frame', 'first_last_frame'].includes(config.videoInputMode) ? [] : snapshotOf(continuity.references);
    const resolvedRoles = {};
    for (const configuredVersionId of config.referenceVersionIds || []) {
      const resolved = this.withDb(db => resolveGeneratedImageVersion(db, this.project.id, configuredVersionId));
      const versionId = resolved?.versionId || configuredVersionId;
      if (roles[configuredVersionId]) resolvedRoles[versionId] = roles[configuredVersionId];
      const owner = this.withDb(db => db.prepare('SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE v.id = ? AND a.project_id = ?').get(versionId, this.project.id));
      if (!owner) throw new Error('引用资产已失效');
      const detail = assetDetail(this.project, owner.id);
      const version = detail.versions.find(item => item.id === versionId);
      if (!version?.image) throw new Error('引用资产缺少图片');
      const previous = refs.findIndex(item => hasExplicitFrame ? item.versionId === versionId : item.assetId === owner.id);
      if (previous >= 0) refs.splice(previous, 1);
      refs.push({ assetId: owner.id, versionId,
        type: detail.asset.type, name: detail.asset.name, version: version.version, usage: 'general',
        continuityNote: version.continuityNote, locked: version.locked, image: version.image });
    }
    return {
      ...require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(config),
      nodeId: node.id, configId: config.id, configRevision: config.revision, kind: config.kind,
      shot: shot.shotNumber, shotId: shot.id, script: workspace.script || workspace.descriptions[shot.id] || shot.title,
      scriptRange: workspace.scriptRanges[shot.id] || null, prompt: config.prompt, model: config.model || provider.model,
      aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds,
      ...(videoReference ? { videoReference } : {}), ...(additionalVideoReferences.length ? {additionalVideoReferences} : {}), ...(additionalAudioReferences.length ? {additionalAudioReferences} : {}),
      resolution: config.resolution || provider.resolution || null,
      seed: config.seed === "" ? null : Number(config.seed), parentJobId: config.parentJobId,
      changeNote: config.changeNote, assetRefs: refs.map(ref => ({ ...ref, ...(resolvedRoles[ref.versionId] || roles[ref.versionId] ? { role: resolvedRoles[ref.versionId] || roles[ref.versionId] } : {}) })),
      referenceRoles: { ...roles, ...resolvedRoles }, mediaInputs: [], providerId: provider.id,
      ...(config.kind === 'video' && config.videoInputMode ? { videoInputMode: config.videoInputMode } : {}),
      ...(config.referenceAudioArtifactId ? { audioReference: require('./audio-library.cjs').audioReferenceSnapshot(this.project, config.referenceAudioArtifactId) } : {}),
      settingSnapshot: captureEffectiveSettings(this.project, shot.id), playbookSource: config.playbookSource || null,
    };
  }

  preview(input, workflow = workflowState(this.project), { checkBudget = true } = {}) {
    const scope = safeScope(input || {});
    const workspace = readWorkspace(this.project);
    const shots = listShots(this.project);
    if (scope.shotId && !shots.some((shot) => shot.id === scope.shotId)) throw new Error("当前镜头不属于项目");
    const target = scope.scope === 'node' ? workflow.nodes.find(node => node.id === scope.nodeId) : null;
    if (scope.scope === 'node' && (!target || target.data.referenceVersionId || target.data.mediaArtifactId || !['image', 'video', 'audio', 'extension'].includes(target.data.kind))) {
      throw new Error('请选择一个生成节点');
    }
    // A bound source video does not need the empty image placeholder in a new canvas.
    // Keep every real/configured or explicitly requested image dependency.
    const inputEdges = workflow.edges.filter(edge => {
      const source = workflow.nodes.find(node => node.id === edge.source), destination = workflow.nodes.find(node => node.id === edge.target);
      const config = workspace.configs[destination?.data.configId];
      return !(destination?.data.kind === 'video' && config?.videoInputMode === 'video' && config.referenceVideoArtifactId
        && source?.data.kind === 'image' && !source.shotId && !source.data.configId && !source.data.referenceVersionId
        && !source.data.mediaArtifactId && !source.data.generationDraft && !config.referenceRoles?.[source.id]);
    });
    const selected = new Set(workflow.nodes.filter((node) => scope.scope === 'node' ? node.id === scope.nodeId : scope.scope === "all" || node.shotId === scope.shotId).map((node) => node.id));
    if (target) for (const edge of inputEdges) if (edge.target === target.id) selected.add(edge.source);
    if (scope.scope === "shot") {
      let changed = true;
      while (changed) {
        changed = false;
        for (const edge of inputEdges) if (selected.has(edge.target) && !selected.has(edge.source)) { selected.add(edge.source); changed = true; }
      }
    }
    const nodes = workflow.nodes.filter((node) => selected.has(node.id));
    if (!nodes.length) throw new Error("流程范围内没有节点");
    const nodeMap = new Map(nodes.map((node) => [node.id, node]));
    const selectedEdges = inputEdges.filter((edge) => selected.has(edge.source) && selected.has(edge.target) && (!target || edge.target === target.id));
    validateGraph(nodes, selectedEdges);
    const edges = selectedEdges.map((edge) => frozenEdge(edge, nodeMap));
    // A node run consumes the immediate sources as frozen inputs, without rerunning their generators.
    const reusedOutputs = new Map();
    if (target) for (const node of nodes) {
      if (node.id === target.id || node.data.referenceVersionId || node.data.mediaArtifactId || node.data.kind === 'script') continue;
      if(node.data.kind==='extension'){
        const previous=this.withDb(db=>db.prepare("SELECT n.output_json,n.node_snapshot_json,n.input_snapshot_json FROM workflow_run_nodes n JOIN workflow_runs r ON r.id=n.run_id WHERE r.project_id=? AND n.node_id=? AND n.status='succeeded' ORDER BY n.updated_at DESC LIMIT 1").get(this.project.id,node.id));
        const frozen=parseJson(previous?.input_snapshot_json,{});
        if(!previous?.output_json||JSON.stringify(frozen.extension)!==JSON.stringify(node.data.extension)||JSON.stringify(frozen.config)!==JSON.stringify(node.data.extensionConfig))throw new Error('上游扩展节点尚无匹配配置的完成产物，请先运行上游');
        reusedOutputs.set(node.id,parseJson(previous.output_json));continue;
      }
      const config = workspace.configs[node.data.configId];
      const projectAsset = !node.shotId && node.data.kind === 'image' && node.data.generationDraft;
      const currentInput = this.frozenInput(node, workspace, shots);
      const output = this.withDb(db => {
        const job = db.prepare(`SELECT jobs.id, jobs.provider AS providerId, jobs.status, jobs.selected_at AS selectedAt, json_extract(jobs.input_json, '$.kind') AS kind,
          jobs.shot_id AS shotId, json_extract(jobs.input_json, '$.configId') AS configId,
          json_extract(jobs.input_json, '$.configRevision') AS configRevision, jobs.input_json AS inputJson
          FROM generation_jobs jobs WHERE jobs.project_id = ? AND (jobs.node_id = ? OR EXISTS
          (SELECT 1 FROM workflow_run_nodes source WHERE source.job_id = jobs.id AND source.node_id = ?))
          ORDER BY jobs.selected_at IS NOT NULL DESC, jobs.created_at DESC, jobs.rowid DESC LIMIT 1`).get(this.project.id, node.id, node.id);
        if (!job || job.status !== 'succeeded' || !job.selectedAt || (!projectAsset && (!config || config.kind !== node.data.kind || config.shotId !== node.shotId || job.configId !== config.id || job.configRevision !== config.revision)) ||
            job.kind !== node.data.kind || job.shotId !== node.shotId) {
          throw new Error(`上游“${node.data.label}”尚无当前配置的已完成图片，请先运行该节点`);
        }
        const previousInput = parseJson(job.inputJson, {});
        if (inputSignature(previousInput, job.providerId) !== inputSignature(currentInput)) {
          throw new Error(`上游“${node.data.label}”的剧本、参考资料或项目设定已变化，请先运行该节点`);
        }
        return this.outputForJob(db, job.id);
      });
      if (!output || output.kind !== 'image') throw new Error('上游图片产物缺失，请先运行上游节点');
      reusedOutputs.set(node.id, output);
    }
    const frozenNodes = nodes.map((node) => ({
      id: node.id, kind: node.data.kind, shotId: node.shotId || null, configId: node.data.configId || null,
      label: node.data.label, kindLabel: node.data.kindLabel,
      ...(node.data.extension?{extension:node.data.extension,extensionConfig:node.data.extensionConfig}:{}),
      candidateCount: workspace.configs[node.data.configId]?.candidateCount || node.data.generationDraft?.candidateCount || 1,
      ...(node.data.referenceVersionId ? { referenceVersionId: node.data.referenceVersionId } : {}),
      ...(node.data.mediaArtifactId ? { mediaArtifactId: node.data.mediaArtifactId } : {}),
      ...(reusedOutputs.has(node.id) ? { reused: true } : {}),
    }));
    const inputs = new Map(nodes.map((node) => [node.id, reusedOutputs.has(node.id)
      ? { reusedOutput: reusedOutputs.get(node.id) } : this.frozenInput(node, workspace, shots)]));
    if (target && typeof inputs.get(target.id)?.script === 'string' && !inputs.get(target.id).script.trim()) {
      inputs.get(target.id).script = workspace.descriptions[target.shotId] || shots.find(shot => shot.id === target.shotId).title;
    }
    for (const node of nodes) {
      if (!node.data.referenceVersionId) continue;
      const owner = this.withDb(db => db.prepare("SELECT a.id FROM assets a JOIN asset_versions v ON v.asset_id = a.id WHERE v.id = ? AND a.project_id = ?").get(node.data.referenceVersionId, this.project.id));
      if (!owner) throw new Error("画布图片素材已失效");
      const detail = assetDetail(this.project, owner.id);
      const version = detail.versions.find(item => item.id === node.data.referenceVersionId);
      if (!version?.image) throw new Error("画布图片素材已失效");
      const reference = { assetId: owner.id, versionId: version.id, usage: "general", type: detail.asset.type, name: detail.asset.name,
        version: version.version, continuityNote: version.continuityNote, locked: version.locked, image: version.image };
      inputs.set(node.id, { reference });
      for (const edge of edges.filter(item => item.source === node.id)) {
        const targetInput = inputs.get(edge.target);
        if (!targetInput?.assetRefs) throw new Error("图片素材只能连接到生成节点");
        const role = targetInput.referenceRoles[node.id] || targetInput.referenceRoles[reference.versionId] || 'reference_image';
        targetInput.referenceRoles[node.id] = role;
        const existing = targetInput.assetRefs.find(item => item.versionId === reference.versionId);
        if (existing) existing.role = role;
        else targetInput.assetRefs.push({ ...reference, role });
        if (targetInput.assetRefs.length > 30) throw new Error("生成节点最多接受 30 张参考图");
      }
    }
    for (const [id, input] of inputs) if (input?.assetRefs) {
      const upstream = edges.filter(edge => edge.target === id && edge.mediaKind === 'image' && !nodeMap.get(edge.source).data.referenceVersionId);
      const roleInputs = upstream.map(edge => {
        const role = input.referenceRoles[edge.source] || (input.kind === 'video' && input.videoInputMode !== 'video' &&
          edges.filter(item => item.target === id && item.mediaKind === 'image').length === 1 ? 'first_frame' : 'reference_image');
        input.referenceRoles[edge.source] = role;
        const reused = reusedOutputs.get(edge.source);
        if (reused) input.mediaInputs.push({ ...reused, sourceNodeId: edge.source, sourcePort: edge.sourcePort, targetPort: edge.targetPort, role });
        return { role };
      });
      if (input.kind === 'video' && upstream.some(edge => !reusedOutputs.has(edge.source))) {
        input.pendingImageRoles = upstream.filter(edge => !reusedOutputs.has(edge.source)).map(edge => input.referenceRoles[edge.source]);
      }
      validateReferenceRoles({ ...input, mediaInputs: roleInputs });
    }
    const generations = frozenNodes.filter((node) => !node.referenceVersionId && !node.mediaArtifactId && !node.reused && ["image", "video", "audio"].includes(node.kind))
      .reduce((total, node) => total + node.candidateCount, 0);
    if (generations > 20) throw new Error('本次流程最多提交 20 个生成任务');
    const snapshot = { version: 1, workspaceRevision: workspace.revision, nodes: frozenNodes, edges };
    const costs = frozenNodes.filter(node => !node.referenceVersionId && !node.mediaArtifactId && !node.reused && ['image', 'video', 'audio'].includes(node.kind))
      .map(node => [node.id, candidateProviderInfo(this.queue, node.kind, inputs.get(node.id), node.candidateCount).cost]);
    if (checkBudget) this.queue.assertBudget?.(costs.map(([, cost]) => cost));
    // The workspace revision also tracks navigation; only the script text is a generation input.
    const fingerprintInputs = [...inputs].map(([id, input]) => [id, nodeMap.get(id).data.kind === 'script' ? { script: input.script } : input]);
    const fingerprint = createHash('sha256').update(JSON.stringify({ nodes: frozenNodes, edges, inputs: fingerprintInputs, costs })).digest('hex');
    return { scope, snapshot, inputs, generations, fingerprint };
  }

  create(input, { record = () => {} } = {}) {
    this.assertCreate();
    const prepared = this.checkedPreview(input);
    return this.createPrepared(prepared, record);
  }

  checkedPreview(input) {
    const prepared = this.preview(input);
    const { scope, snapshot, inputs, generations, fingerprint } = prepared;
    for (const node of snapshot.nodes) if (inputs.get(node.id)?.kind === 'video') {
      require('./video-pricing.cjs').assertCostWithinBudget(candidateProviderInfo(this.queue, node.kind, inputs.get(node.id), node.candidateCount).cost);
    }
    if (scope.confirmedGenerations !== generations) throw new Error(`流程范围内有 ${generations} 个生成任务，与确认的数量不一致；请重新确认`);
    if (scope.scope === 'node' && !input.fingerprint) throw new Error('单节点运行需要先准备并确认费用');
    if (input.fingerprint && input.fingerprint !== fingerprint) throw new Error('画布、配置或参考资料在准备后已变化，请重新确认');
    return prepared;
  }

  // Merge only explicitly confirmed node scopes. Do not expand to the whole live canvas.
  createBatch(preparedInputs, { record = () => {} } = {}) {
    if (!Array.isArray(preparedInputs) || preparedInputs.length < 2 || preparedInputs.length > 20
      || preparedInputs.some(input => input.scope !== 'node')) throw new Error('批量确认只支持 2 至 20 个单节点流程');
    const previews = preparedInputs.map(input => this.checkedPreview(input));
    const nodes = new Map(), edges = new Map(), inputs = new Map();
    let generations = 0;
    for (const preview of previews) {
      generations += preview.generations;
      for (const node of preview.snapshot.nodes) {
        if (nodes.has(node.id) && (JSON.stringify(nodes.get(node.id)) !== JSON.stringify(node)
          || JSON.stringify(inputs.get(node.id)) !== JSON.stringify(preview.inputs.get(node.id)))) {
          throw new Error('批量任务包含重复或相互依赖的生成节点，请分别确认');
        }
        if (nodes.has(node.id) && !node.referenceVersionId && !node.mediaArtifactId && !node.reused
          && ['image', 'video', 'audio'].includes(node.kind)) throw new Error('批量任务包含重复生成节点');
        nodes.set(node.id, node);
        inputs.set(node.id, preview.inputs.get(node.id));
      }
      for (const edge of preview.snapshot.edges) edges.set(edge.id, edge);
    }
    if (generations > 20) throw new Error('本次流程最多提交 20 个生成任务');
    const snapshot = { ...previews[0].snapshot, nodes: [...nodes.values()], edges: [...edges.values()],
      independentNodeIds: previews.map(preview => preview.scope.nodeId) };
    this.withDb(db => {
      const { readQueueSettings, reservations, assertReservations } = require('./queue-settings.cjs');
      const reserved = reservations(db, this.project.id);
      for (const node of snapshot.nodes.filter(node => !node.referenceVersionId && !node.mediaArtifactId && !node.reused
        && ['image', 'video', 'audio'].includes(node.kind))) {
        const cost = candidateProviderInfo(this.queue, node.kind, inputs.get(node.id), node.candidateCount).cost;
        require('./video-pricing.cjs').assertCostWithinBudget(cost);
        if (cost.mode === 'unknown') reserved.unknownCount++;
        else if (cost.mode === 'estimated') {
          const amount = reserved.amounts.find(item => item.currency === cost.currency);
          if (amount) amount.amount += cost.amount;
          else reserved.amounts.push({ currency: cost.currency, amount: cost.amount });
        }
      }
      assertReservations(readQueueSettings(db, this.project.id), reserved);
    });
    return this.createPrepared({ scope: { scope: 'all', shotId: null }, snapshot, inputs, independentNodes: true }, record);
  }

  createPrepared({ scope, snapshot, inputs, independentNodes = false }, record) {
    this.queue.assertBudget?.(snapshot.nodes.filter(node => !node.referenceVersionId && !node.mediaArtifactId && !node.reused && ['image', 'video', 'audio'].includes(node.kind))
      .map(node => candidateProviderInfo(this.queue, node.kind, inputs.get(node.id), node.candidateCount).cost));
    const id = randomUUID();
    const timestamp = now();
    this.withDb((db) => db.transaction(() => {
      const writeNodes = snapshot.nodes.filter(node => !node.referenceVersionId && !node.mediaArtifactId && !node.reused).map(node => node.id);
      const activeRuns = db.prepare(`SELECT snapshot_json FROM workflow_runs WHERE project_id = ? AND status IN ('queued', 'running', 'waiting_review')`).all(this.project.id);
      if (activeRuns.some(run => (scope.scope !== 'node' && !independentNodes) || JSON.parse(run.snapshot_json).nodes.some(node =>
        !node.referenceVersionId && !node.mediaArtifactId && !node.reused && writeNodes.includes(node.id)))) {
        throw new Error("目标节点已有流程在运行或等待审核；请停止该流程或选择独立节点");
      }
      const detached = db.prepare(`SELECT input_json FROM generation_jobs WHERE project_id = ? AND workflow_run_id IS NOT NULL
        AND status IN ('queued', 'running', 'reconciling')`).all(this.project.id);
      if (detached.some(job => writeNodes.includes(JSON.parse(job.input_json).nodeId))) {
        throw new Error("目标节点仍有生成任务或远端结果待核对；可选择其他独立节点，勿重复提交该节点");
      }
      db.prepare(`INSERT INTO workflow_runs
        (id, project_id, scope, shot_id, status, snapshot_json, workspace_revision, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
        .run(id, this.project.id, scope.scope, scope.shotId, JSON.stringify(snapshot), snapshot.workspaceRevision, timestamp, timestamp);
      const insert = db.prepare(`INSERT INTO workflow_run_nodes
        (run_id, node_id, node_snapshot_json, input_snapshot_json, status, output_artifact_id, output_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      snapshot.nodes.forEach((node) => {
        const frozen = inputs.get(node.id);
        const output = frozen?.reusedOutput || frozen?.sourceOutput;
        insert.run(id, node.id, JSON.stringify(node), frozen ? JSON.stringify(frozen) : null,
          output ? 'succeeded' : 'pending', output?.artifactId || null, output ? JSON.stringify(output) : null, timestamp);
      });
      record(db, id);
    })());
    this.tick();
    return this.get(id);
  }

  isBusy() {
    return this.withDb(db => Boolean(db.prepare("SELECT 1 FROM workflow_runs WHERE project_id = ? AND status IN ('queued', 'running') LIMIT 1").get(this.project.id)));
  }

  list() {
    return this.withDb((db) => db.prepare(`SELECT id, scope, shot_id AS shotId, status, workspace_revision AS workspaceRevision,
      error_message AS error, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt
      FROM workflow_runs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30`).all(this.project.id).map((run) => ({
      ...run,
      error: run.error || (ACTIVE.has(run.status) ? this.error : null),
      nodes: db.prepare(`SELECT run_id AS runId, node_id AS nodeId, node_snapshot_json AS nodeSnapshotJson,
        input_snapshot_json AS inputSnapshotJson, output_json AS outputJson, status, job_id AS jobId,
        attempt_count AS attemptCount, review_decision AS reviewDecision, review_note AS reviewNote,
        error_message AS error, started_at AS startedAt, completed_at AS completedAt, updated_at AS updatedAt
        FROM workflow_run_nodes WHERE run_id = ? ORDER BY rowid`).all(run.id).map((row) => {
          const node = parseJson(row.nodeSnapshotJson, {});
          const frozenInput = parseJson(row.inputSnapshotJson, null);
          return {
            runId: row.runId, nodeId: row.nodeId, kind: node.kind || null, label: node.label || node.kindLabel || row.nodeId,
            shotId: node.shotId || null, reused: Boolean(node.reused), review:this.isReview(node), status: row.status, jobId: row.jobId, attemptCount: row.attemptCount,
            inputFrozen: Boolean(frozenInput), mediaInputs: Array.isArray(frozenInput?.mediaInputs) ? frozenInput.mediaInputs : [],
            output: parseJson(row.outputJson, null), reviewDecision: row.reviewDecision, reviewNote: row.reviewNote,
            error: row.error, startedAt: row.startedAt, completedAt: row.completedAt, updatedAt: row.updatedAt,
          };
        }),
    })));
  }

  get(id) {
    safeRunId(id);
    const run = this.list().find((item) => item.id === id);
    if (!run) throw new Error("流程运行记录不存在");
    return run;
  }

  changedInputs(id, nodeIds) {
    if (!nodeIds.length) return [];
    const snapshot = this.snapshotFor(id);
    const savedIds = new Set(nodeIds);
    for (let pass = 0; pass < snapshot.nodes.length; pass++) for (const edge of snapshot.edges) if (savedIds.has(edge.target)) savedIds.add(edge.source);
    const live = workflowState(this.project);
    const runScope = this.get(id).scope;
    const targetId = snapshot.nodes.find(node => !node.reused && !node.referenceVersionId && !node.mediaArtifactId && ['image', 'video', 'audio'].includes(node.kind))?.id;
    const independentTargets = snapshot.independentNodeIds ? new Set(snapshot.independentNodeIds)
      : runScope === 'node' ? new Set([targetId]) : null;
    const relevantEdge = edge => savedIds.has(edge.target) && (!independentTargets || independentTargets.has(edge.target));
    const originalEdges = snapshot.edges.filter(relevantEdge);
    const graph = { nodes: live.nodes.filter(node => savedIds.has(node.id)),
      edges: live.edges.filter(relevantEdge) };
    const edgeKeys = edges => edges.map(edge => `${edge.source}:${edge.target}:${edge.sourceHandle || edge.sourcePort}:${edge.targetHandle || edge.targetPort}`).sort().join('|');
    if (graph.nodes.length !== snapshot.nodes.filter(node => savedIds.has(node.id)).length || edgeKeys(graph.edges) !== edgeKeys(originalEdges)) return ['画布连接已变化'];
    let current;
    try { current = this.preview({ scope: 'all' }, graph, { checkBudget: false }); }
    catch (error) { return [error.message]; }
    return this.withDb(db => nodeIds.flatMap(nodeId => {
      const original = parseJson(db.prepare('SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id = ? AND node_id = ?').get(id, nodeId)?.input_snapshot_json);
      const latest = current.inputs.get(nodeId);
      if (original?.sourceOutput) return JSON.stringify(original.sourceOutput) === JSON.stringify(latest?.sourceOutput) ? [] : ['视频素材已变化'];
      if(original?.reusedOutput&&snapshot.nodes.find(n=>n.id===nodeId)?.kind==='extension'){const frozen=snapshot.nodes.find(n=>n.id===nodeId);return JSON.stringify(frozen.extension)===JSON.stringify(latest?.extension)&&JSON.stringify(frozen.extensionConfig)===JSON.stringify(latest?.config)?[]:['上游扩展配置已变化'];}
      if (original?.reusedOutput) {
        const source = db.prepare('SELECT input_json, provider, selected_at, status FROM generation_jobs WHERE id = ? AND project_id = ?').get(original.reusedOutput.jobId, this.project.id);
        if (!source?.selected_at || source.status !== 'succeeded' || !latest?.kind || inputSignature(parseJson(source.input_json, {}), source.provider) !== inputSignature(latest)) {
          return [`上游「${snapshot.nodes.find(node => node.id === nodeId)?.label || nodeId}」的采用版本或输入已变化`];
        }
        return [];
      }
      if(original?.kind==='extension')return JSON.stringify({extension:original.extension,config:original.config})===JSON.stringify({extension:latest?.extension,config:latest?.config})?[]:['扩展节点定义或配置已变化'];
      if (!original?.kind || !latest?.kind || !['image','video','audio'].includes(original.kind)) return [];
      const upstream = snapshot.edges.filter(edge => edge.target === nodeId && edge.mediaKind === 'image');
      const rolesChanged = upstream.some(edge => {
        const previousRole = original.referenceRoles?.[edge.source] || original.mediaInputs?.find(media => media.sourceNodeId === edge.source)?.role;
        return previousRole && previousRole !== latest.referenceRoles?.[edge.source];
      });
      const scriptHash=createHash('sha256').update(readWorkspace(this.project).script).digest('hex');
      const authorizedScript=db.prepare('SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id=? AND status=\'succeeded\'').all(id).some(row=>{const operationId=parseJson(row.input_snapshot_json,{})?.operationId;if(!operationId)return false;const run=db.prepare('SELECT output_json FROM agent_runs WHERE id=? AND project_id=? AND status=\'completed\'').get(operationId,this.project.id);const output=parseJson(run?.output_json,{});return !output.undone&&(output.changes||[]).some(change=>change.type==='script'&&change.scriptHash===scriptHash);});
      const expected=authorizedScript?{...original,script:latest.script}:original;
      return inputSignature(expected) === inputSignature(latest) && !rolesChanged ? [] : [`${snapshot.nodes.find(node => node.id === nodeId)?.label || nodeId}的提示词、设定或参考图已变化`];
    }));
  }

  productionState() {
    const workspace = readWorkspace(this.project), graph = workflowState(this.project);
    const jobs = this.queue.list();
    const assets = Object.values(workspace.scriptEntities).map(entity => {
      const start = workspace.script.indexOf(entity.sourceQuote);
      return { id: entity.id, name: entity.name, type: entity.type, shots: entity.shotIds,
        adoptedViews: (entity.referenceImages || []).map(ref => ({ view: ref.view, versionId: ref.versionId })),
        primaryVersionId: entity.reference?.versionId || null,
        needsReference: !entity.reference, sourceChanged: start < 0 || workspace.script.indexOf(entity.sourceQuote, start + 1) >= 0 };
    });
    const nodes = graph.nodes.filter(node => !node.data.referenceVersionId && !node.data.mediaArtifactId && ['image', 'video', 'audio'].includes(node.data.kind)).map(node => {
      const job = jobs.find(job => job.nodeId === node.id && job.selected) || jobs.find(job => job.nodeId === node.id);
      let changes = [];
      if (job?.workflowRunId && job.status === 'succeeded') {
        try { changes = this.changedInputs(job.workflowRunId, [node.id]); } catch (error) { changes = [error.message]; }
        const selectedSources = this.withDb(db => db.prepare('SELECT input_json FROM generation_jobs WHERE id = ? AND project_id = ?').get(job.id, this.project.id));
        const previous = parseJson(selectedSources?.input_json, {});
        for (const media of previous.mediaInputs || []) {
          const chosen = jobs.find(job => job.nodeId === media.sourceNodeId && job.selected);
          if (chosen && chosen.artifactId !== media.artifactId) changes.push('上游图片已更换采用版本');
        }
      }
      return { nodeId: node.id, label: node.data.label, kind: node.data.kind, jobId: job?.id || null,
        adopted: Boolean(job?.selected), status: job?.status || 'unconfigured', needsUpdate: changes.length > 0, changes };
    });
    for (let pass = 0; pass < nodes.length; pass++) for (const edge of graph.edges) {
      const source = nodes.find(node => node.nodeId === edge.source), target = nodes.find(node => node.nodeId === edge.target);
      if (source?.needsUpdate && target?.jobId && !target.needsUpdate) {
        target.needsUpdate = true;
        target.changes.push(`上游「${source.label}」需要更新`);
      }
    }
    return { assets, nodes, waiting: this.list().filter(run => run.status === 'waiting_review').map(run => ({ runId: run.id,
      nodes: run.nodes.filter(node => node.status === 'waiting_review').map(node => ({ nodeId: node.nodeId, label: node.label, kind: node.kind })) })) };
  }

  cancel(id) {
    safeRunId(id);
    for(const active of this.extensionActive.values())if(active.runId===id)active.controller.abort();
    this.withDb((db) => db.transaction(() => {
      const run = db.prepare(`SELECT status FROM workflow_runs WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!run || !ACTIVE.has(run.status)) throw new Error("当前流程不能停止");
      const timestamp = now();
      db.prepare(`UPDATE workflow_runs SET status = 'stopped', error_message = ?, completed_at = ?, updated_at = ?
        WHERE id = ? AND project_id = ?`).run("流程已停止；已提交的生成任务会独立继续", timestamp, timestamp, id, this.project.id);
      db.prepare(`UPDATE workflow_run_nodes SET status = CASE
          WHEN job_id IS NOT NULL AND status IN ('queued', 'running') THEN 'detached'
          WHEN status IN ('pending', 'waiting_review') OR (job_id IS NULL AND status = 'running') THEN 'stopped' ELSE status END,
        error_message = CASE
          WHEN job_id IS NOT NULL AND status IN ('queued', 'running') THEN '流程已停止；生成任务独立继续，请在任务面板核对'
          WHEN status IN ('pending', 'waiting_review') THEN '流程已停止' ELSE error_message END,
        completed_at = CASE WHEN status IN ('pending', 'waiting_review') THEN ? ELSE completed_at END,
        updated_at = ? WHERE run_id = ?`).run(timestamp, timestamp, id);
    })());
  }

  retry(id) {
    safeRunId(id);
    const unsafe=this.withDb(db=>db.prepare("SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id=? AND status IN ('failed','stopped','detached')").all(id).some(row=>{const value=parseJson(row.input_snapshot_json,{});return value.operationId&&value.extension?.execution.kind!=='tool';}));
    if(unsafe)throw new Error('扩展写入步骤已有操作记录，请先核对插件任务及作品；不会自动重复执行，请明确新建运行');
    const jobs = this.queue.list();
    const changed = this.changedInputs(id, this.get(id).nodes.filter(node =>
      ['pending', 'failed', 'changes_requested', 'stopped'].includes(node.status) ||
      (node.status === 'detached' && !JOB_ACTIVE.has(jobs.find(job => job.id === node.jobId)?.status))
    ).map(node => node.nodeId));
    if (changed.length) throw new Error(`${changed.join('；')}；请按当前方案重新准备确认，不会重试旧输入`);
    if (this.snapshotFor(id).nodes.some(node => node.candidateCount > 1)) throw new Error('多候选失败后请核对每个任务，重试单个失败任务或新建运行；不会自动重复提交候选');
    this.queue.batch(db => {
      const run = db.prepare(`SELECT status FROM workflow_runs WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!run || !RETRYABLE_RUNS.has(run.status)) throw new Error("当前流程不能重试");
      const linked = db.prepare(`SELECT nodes.node_id AS nodeId, nodes.status, nodes.job_id AS jobId,
        jobs.status AS jobStatus, jobs.retryable
        FROM workflow_run_nodes nodes LEFT JOIN generation_jobs jobs ON jobs.id = nodes.job_id AND jobs.project_id = ?
        WHERE nodes.run_id = ? AND nodes.job_id IS NOT NULL AND nodes.status IN ('failed', 'detached', 'stopped')`).all(this.project.id, id);
      if (linked.some((item) => JOB_ACTIVE.has(item.jobStatus))) throw new Error("已提交的生成任务仍在执行；请等待完成，或先在任务面板取消");
      const snapshot = this.snapshotFor(id);
      for (const item of linked.filter(entry => entry.jobStatus === 'succeeded')) {
        if (snapshot.nodes.find(node => node.id === item.nodeId)?.kind === 'image') {
          db.prepare(`UPDATE workflow_run_nodes SET status = 'waiting_review', error_message = NULL, updated_at = ?
            WHERE run_id = ? AND node_id = ?`).run(now(), id, item.nodeId);
        } else this.storeSucceededJob(db, id, item.nodeId, item.jobId, ['failed', 'detached', 'stopped']);
      }
      const retryJobs = linked.filter(item => ['failed', 'cancelled'].includes(item.jobStatus));
      if (retryJobs.some(item => !item.retryable)) throw new Error("原生成任务不可重试；请新建一次流程运行");
      if (linked.some((item) => !item.jobStatus)) throw new Error("流程关联的生成任务已丢失");
      for (const item of retryJobs) this.queue.retry(item.jobId, { workflowRunId: id, workflowNodeId: item.nodeId });
      const timestamp = now();
      db.prepare(`UPDATE workflow_run_nodes SET status = CASE
          WHEN status IN ('failed', 'stopped', 'changes_requested') AND job_id IS NULL THEN 'pending' ELSE status END,
        error_message = CASE WHEN status IN ('failed', 'stopped', 'changes_requested') AND job_id IS NULL THEN NULL ELSE error_message END,
        review_decision = CASE WHEN status = 'changes_requested' THEN NULL ELSE review_decision END,
        completed_at = CASE WHEN status IN ('failed', 'stopped', 'changes_requested') AND job_id IS NULL THEN NULL ELSE completed_at END,
        updated_at = ? WHERE run_id = ?`).run(timestamp, id);
      db.prepare(`UPDATE workflow_runs SET status = 'queued', error_message = NULL, completed_at = NULL, updated_at = ?
        WHERE id = ? AND project_id = ?`).run(timestamp, id, this.project.id);
    });
    this.tick();
  }

  review(id, nodeId, input) {
    safeRunId(id); safeNodeId(nodeId);
    const decision = input?.decision;
    const note = typeof input?.note === "string" ? input.note.trim() : "";
    if (!["approved", "changes_requested"].includes(decision) || note.length > 1000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(note) || (decision === "changes_requested" && !note)) {
      throw new Error("审核决策无效；退回时需说明修改要求");
    }
    const timestamp = now();
    if(decision==='changes_requested')for(const active of this.extensionActive.values())if(active.runId===id)active.controller.abort();
    if (!this.isReview(this.snapshotFor(id).nodes.find(node => node.id === nodeId))) throw new Error('请先选定一个候选产物');
    this.withDb((db) => db.transaction(() => {
      const node = db.prepare(`SELECT nodes.status, runs.status AS runStatus FROM workflow_run_nodes nodes
        JOIN workflow_runs runs ON runs.id = nodes.run_id
        WHERE nodes.run_id = ? AND nodes.node_id = ? AND runs.project_id = ?`).get(id, nodeId, this.project.id);
      if (!node || node.status !== "waiting_review" || node.runStatus !== "waiting_review") throw new Error("当前节点不在等待审核");
      db.prepare(`UPDATE workflow_run_nodes SET status = ?, review_decision = ?, review_note = ?, error_message = ?,
        completed_at = ?, updated_at = ? WHERE run_id = ? AND node_id = ? AND status = 'waiting_review'`)
        .run(decision === "approved" ? "succeeded" : "changes_requested", decision, note || null,
          decision === "approved" ? null : note, timestamp, timestamp, id, nodeId);
      db.prepare(`UPDATE workflow_runs SET status = ?, error_message = ?, completed_at = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND status = 'waiting_review'`)
        .run(decision === "approved" ? "running" : "changes_requested", decision === "approved" ? null : note,
          decision === "approved" ? null : timestamp, timestamp, id, this.project.id);
      if (decision === 'changes_requested') db.prepare(`UPDATE workflow_run_nodes SET status = 'detached', error_message = ?, updated_at = ?
        WHERE run_id = ? AND status IN ('queued', 'running')`)
        .run('其他分支被退回；生成任务独立继续，请在任务面板核对', timestamp, id);
    })());
    this.tick();
    return this.get(id);
  }

  tick() {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      const runs = this.list().filter((run) => ACTIVE.has(run.status));
      if (this.queue.pendingOutcomes?.size || this.queue.journalBlocked) {
        this.error = this.queue.error || '原任务结果正在恢复保存，流程暂缓推进；不会重复生成';
        return;
      }
      for (const run of runs) this.advance(run);
      this.error = null;
    } catch (error) { this.error = operationError(error, '流程推进暂时失败，原任务保留；正在重试本地核对'); }
    finally { this.ticking = false; }
  }

  snapshotFor(runId) {
    return this.withDb((db) => {
      const row = db.prepare(`SELECT snapshot_json AS snapshotJson FROM workflow_runs WHERE id = ? AND project_id = ?`).get(runId, this.project.id);
      const snapshot = parseJson(row?.snapshotJson, null);
      if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.edges)) throw new Error("流程冻结快照无效");
      return snapshot;
    });
  }

  mediaInputs(runId, nodeId, snapshot) {
    const mediaEdges = snapshot.edges.filter((edge) => edge.target === nodeId && edge.mediaKind === "image");
    if (!mediaEdges.length) return [];
    return this.withDb((db) => mediaEdges.map((edge) => {
      const row = db.prepare(`SELECT status, output_json AS outputJson FROM workflow_run_nodes
        WHERE run_id = ? AND node_id = ?`).get(runId, edge.source);
      const output = parseJson(row?.outputJson, null);
      if (row?.status !== "succeeded" || !output || output.kind !== "image") throw new Error("上游图片产物缺失或类型不匹配");
      const input = parseJson(db.prepare('SELECT input_snapshot_json AS input FROM workflow_run_nodes WHERE run_id = ? AND node_id = ?').get(runId, nodeId)?.input, {});
      return { ...output, sourceNodeId: edge.source, sourcePort: edge.sourcePort, targetPort: edge.targetPort,
        ...(input.referenceRoles?.[edge.source] ? { role: input.referenceRoles[edge.source] } : {}) };
    }));
  }

  scriptInput(runId, nodeId, snapshot, fallback) {
    const edge = snapshot.edges.find(item => item.target === nodeId && item.dataType === 'text');
    if (!edge) return fallback;
    return this.withDb(db => {
      const row = db.prepare('SELECT status, output_json AS outputJson FROM workflow_run_nodes WHERE run_id = ? AND node_id = ?').get(runId, edge.source);
      const output = parseJson(row?.outputJson, null);
      if (row?.status !== 'succeeded' || output?.kind !== 'text' || typeof output.text !== 'string' || !output.text.trim()) {
        throw new Error('上游剧本产物缺失或类型不匹配');
      }
      return output.text;
    });
  }

  ensureReviewInputs(runId, nodeId, snapshot) {
    const mediaEdges = snapshot.edges.filter((edge) => edge.target === nodeId && edge.mediaKind);
    return this.withDb((db) => {
      const mediaInputs = [];
      for (const edge of mediaEdges) {
        const row = db.prepare(`SELECT status, output_json AS outputJson FROM workflow_run_nodes WHERE run_id = ? AND node_id = ?`).get(runId, edge.source);
        const output = parseJson(row?.outputJson, null);
        if (row?.status !== "succeeded" || !output || output.kind !== edge.mediaKind) throw new Error("审核节点缺少上游真实媒体产物");
        mediaInputs.push({ ...output, sourceNodeId: edge.source, sourcePort: edge.sourcePort, targetPort: edge.targetPort });
      }
      return mediaInputs;
    });
  }

  advance(run) {
    const snapshot = this.snapshotFor(run.id);
    // Re-read after each static layer so dependencies settle without recursive scheduler calls.
    for (let pass = 0; pass <= snapshot.nodes.length; pass++) {
      run = this.get(run.id);
      if (!ACTIVE.has(run.status)) return;
      for (const item of run.nodes.filter(node => ['queued', 'running'].includes(node.status))) {
        if(item.kind==='extension'){this.recoverExtension(run.id,item,snapshot);continue;}
        this.syncJob(run.id, item, snapshot);
        if (!ACTIVE.has(this.get(run.id).status)) return;
      }
      run = this.get(run.id);
      const failed = run.nodes.find(node => node.status === 'failed');
      if (failed) return this.finish(run.id, 'failed', failed.error || '流程节点执行失败');
      if (run.nodes.every(node => node.status === 'succeeded')) return this.finish(run.id, 'succeeded', null);
      const ready = run.nodes.filter(item => item.status === 'pending' && snapshot.edges.filter(edge => edge.target === item.nodeId)
        .every(edge => run.nodes.find(dependency => dependency.nodeId === edge.source)?.status === 'succeeded'));
      if (!ready.length) {
        this.withDb(db => db.prepare(`UPDATE workflow_runs SET status = ?, updated_at = ? WHERE id = ? AND project_id = ?`)
          .run(run.nodes.some(node => node.status === 'waiting_review') ? 'waiting_review' : 'running', now(), run.id, this.project.id));
        return;
      }
      try { this.assertCreate(); } catch { return; }
      const entries = [];
      let preparingNodeId = ready[0].nodeId;
      try {
        for (const candidate of ready) {
          preparingNodeId = candidate.nodeId;
          const node = snapshot.nodes.find(item => item.id === candidate.nodeId);
          if (!node) throw new Error('冻结节点快照缺失');
          if (node.referenceVersionId) { this.completeNode(run.id, candidate.nodeId); continue; }
          const baseInput = this.withDb(db => parseJson(db.prepare(`SELECT input_snapshot_json AS inputJson FROM workflow_run_nodes
            WHERE run_id = ? AND node_id = ? AND status = 'pending'`).get(run.id, candidate.nodeId)?.inputJson));
          if(node.kind==='extension'){if(this.extensions)this.startExtension(run.id,candidate.nodeId,node,baseInput,snapshot);continue;}
          if (node.kind === 'script') {
            if (typeof baseInput?.script !== 'string' || !baseInput.script.trim()) throw new Error('节点冻结剧本缺失');
            this.completeNode(run.id, candidate.nodeId, { kind: 'text', text: baseInput.script, workspaceRevision: baseInput.workspaceRevision });
            continue;
          }
          if (node.kind === 'review') {
            const mediaInputs = this.ensureReviewInputs(run.id, candidate.nodeId, snapshot);
            const timestamp = now();
            this.withDb(db => db.transaction(() => {
              db.prepare(`UPDATE workflow_run_nodes SET status = 'waiting_review', input_snapshot_json = ?, error_message = NULL,
                started_at = coalesce(started_at, ?), updated_at = ? WHERE run_id = ? AND node_id = ? AND status = 'pending'`)
                .run(JSON.stringify({ kind: 'review', workspaceRevision: snapshot.workspaceRevision, mediaInputs }), timestamp, timestamp, run.id, candidate.nodeId);
              db.prepare(`UPDATE workflow_runs SET status = 'waiting_review', error_message = NULL, updated_at = ?
                WHERE id = ? AND project_id = ?`).run(timestamp, run.id, this.project.id);
            })());
            continue;
          }
          if (!baseInput) throw new Error('节点冻结输入缺失');
          const ancestors = new Set([candidate.nodeId]);
          for (let index = 0; index < snapshot.nodes.length; index++) for (const edge of snapshot.edges) if (ancestors.has(edge.target)) ancestors.add(edge.source);
          const changed = this.changedInputs(run.id, [...ancestors]);
          if (changed.length) throw new Error(`${changed.join('；')}；请重新准备确认，不会继续提交旧输入`);
          if (baseInput.providerId !== this.queue.connectionInfo(node.kind, baseInput).id) throw new Error('流程冻结的 Provider 已变更；请新建一次运行');
          const input = { ...baseInput, ...(snapshot.edges.some(edge=>edge.target===candidate.nodeId&&edge.dataType==='text'&&snapshot.nodes.find(n=>n.id===edge.source)?.kind==='extension')?{scriptRange:null}:{}), script: this.scriptInput(run.id, candidate.nodeId, snapshot, baseInput.script),
            mediaInputs: this.mediaInputs(run.id, candidate.nodeId, snapshot) };
          for (let index = 0; index < node.candidateCount; index++) entries.push({
            input: { ...input, ...(node.candidateCount > 1 ? { candidateIndex: index,
              seed: input.seed == null ? null : (input.seed + index) % 2147483648 } : {}) },
            context: { workflowRunId: run.id, candidate: node.candidateCount > 1 },
          });
        }
        if (entries.length) { this.queue.enqueueBatch(entries); return; }
        if(this.extensionActive.size)return;
      } catch (error) { return this.failNode(run.id, preparingNodeId, error instanceof Error ? error.message : '节点准备失败'); }
    }
  }

  isReview(node){return node?.kind==='review'||node?.extension?.execution.kind==='review';}
  extensionInputs(runId,nodeId,snapshot){return this.withDb(db=>snapshot.edges.filter(e=>e.target===nodeId).map(edge=>{
    const row=db.prepare('SELECT status,output_json FROM workflow_run_nodes WHERE run_id=? AND node_id=?').get(runId,edge.source);
    if(row?.status!=='succeeded'||!row.output_json)throw new Error('扩展步骤上游产物缺失');return parseJson(row.output_json);
  }));}
  recoverExtension(runId,item,snapshot){
    const key=`${runId}/${item.nodeId}`;if(this.extensionActive.has(key)||!this.extensions)return;
    const input=this.withDb(db=>parseJson(db.prepare('SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id=? AND node_id=?').get(runId,item.nodeId)?.input_snapshot_json));
    if(input?.operationId){
      let operation;try{operation=new (require('./agent-run-store.cjs').AgentRunStore)(this.project).get(input.operationId);}catch{}
      if(operation?.status==='running')return;
      if(operation?.status==='completed'&&!operation.output?.undone){this.storeExtensionOutput(runId,item.nodeId,snapshot.nodes.find(n=>n.id===item.nodeId),operation.output.result);return;}
      return this.failNode(runId,item.nodeId,'扩展操作已中断，请核对已写内容和插件任务；不会自动重放写入');
    }
    if(input?.extension?.execution.kind==='tool'){this.withDb(db=>db.prepare("UPDATE workflow_run_nodes SET status='pending' WHERE run_id=? AND node_id=? AND status='running'").run(runId,item.nodeId));return;}
    this.failNode(runId,item.nodeId,'扩展操作状态待核对；请明确新建任务，不自动重复执行');
  }
  storeExtensionOutput(runId,nodeId,node,value){
    const type=node.extension.output?.type;
    if(type&&type!=='text'&&type!=='json')throw new Error('扩展步骤当前只产生 text/json；媒体仍由 JobQueue 生成');
    const output=type==='text'?{kind:'text',text:typeof value==='string'?value:typeof value?.text==='string'?value.text:JSON.stringify(value),workspaceRevision:readWorkspace(this.project).revision}:{kind:'json',value};
    if(Buffer.byteLength(JSON.stringify(output))>64000)throw new Error('扩展输出超过 64KB');
    this.withDb(db=>db.transaction(()=>{
      const current=db.prepare('SELECT n.status,r.status AS runStatus FROM workflow_run_nodes n JOIN workflow_runs r ON r.id=n.run_id WHERE n.run_id=? AND n.node_id=? AND r.project_id=?').get(runId,nodeId,this.project.id);
      if(!current||!ACTIVE.has(current.runStatus)||!['running','pending'].includes(current.status))return;
      db.prepare("UPDATE workflow_run_nodes SET status='succeeded',output_json=?,completed_at=?,updated_at=? WHERE run_id=? AND node_id=?").run(JSON.stringify(output),now(),now(),runId,nodeId);
      if(output.kind==='text'){const input=parseJson(db.prepare('SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id=? AND node_id=?').get(runId,nodeId)?.input_snapshot_json,{});db.prepare('UPDATE workflow_run_nodes SET input_snapshot_json=? WHERE run_id=? AND node_id=?').run(JSON.stringify({...input,materializedText:output}),runId,nodeId);}
      // Use the same DB transaction for the report and the step checkpoint.
      db.prepare(`INSERT INTO plugin_content(project_id,id,plugin_id,type_id,type_version,title,payload_json,preview,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(project_id,id) DO UPDATE SET payload_json=excluded.payload_json,preview=excluded.preview,updated_at=excluded.updated_at`).run(this.project.id,`workflow-${runId}-${nodeId}`,node.extension.pluginId,`${node.extension.pluginId}/node/${node.extension.name}`,node.extension.typeVersion,node.label,JSON.stringify(output),JSON.stringify(output).slice(0,2000),now());
    })());this.tick();
  }
  startExtension(runId,nodeId,node,input,snapshot){
    const key=`${runId}/${nodeId}`;if(this.extensionActive.size)return;
    if(!input?.extension)throw new Error('扩展节点定义缺失');
    this.extensions.validate(input.extension,input.config);
    const upstream=this.extensionInputs(runId,nodeId,snapshot);
    if(this.isReview(node)){
      const output=upstream[0]||{kind:'text',text:'',workspaceRevision:snapshot.workspaceRevision};
      if(node.extension.output?.type!==output.kind)throw new Error('审核输出端口必须匹配输入类型');
      this.withDb(db=>db.transaction(()=>{
        db.prepare("UPDATE workflow_run_nodes SET status='waiting_review',input_snapshot_json=?,output_json=?,started_at=coalesce(started_at,?),updated_at=? WHERE run_id=? AND node_id=? AND status='pending'").run(JSON.stringify({...input,materializedText:output}),JSON.stringify(output),now(),now(),runId,nodeId);
        db.prepare("UPDATE workflow_runs SET status='waiting_review',updated_at=? WHERE id=? AND project_id=?").run(now(),runId,this.project.id);
      })());return;
    }
    const controller=new AbortController(),active={controller,runId};this.extensionActive.set(key,active);
    this.withDb(db=>db.prepare("UPDATE workflow_run_nodes SET status='running',attempt_count=attempt_count+1,started_at=coalesce(started_at,?),updated_at=? WHERE run_id=? AND node_id=? AND status='pending'").run(now(),now(),runId,nodeId));
    const recordOperation=operationId=>this.withDb(db=>db.prepare("UPDATE workflow_run_nodes SET input_snapshot_json=? WHERE run_id=? AND node_id=? AND status='running'").run(JSON.stringify({...input,operationId}),runId,nodeId));
    active.promise=Promise.resolve().then(()=>this.extensions.execute(input.extension,input.config,upstream,{signal:controller.signal,recordOperation})).then(value=>{if(!controller.signal.aborted)this.storeExtensionOutput(runId,nodeId,node,value);}).catch(error=>{if(!controller.signal.aborted)this.failNode(runId,nodeId,error.message);}).finally(()=>{this.extensionActive.delete(key);this.tick();});
  }
  outputForJob(db, jobId) {
    const artifacts = db.prepare(`SELECT id AS artifactId, job_id AS jobId, kind, mime_type AS mimeType,
      width, height, duration, size_bytes AS sizeBytes, sha256 FROM generation_artifacts
      WHERE project_id = ? AND job_id = ? AND source_type = 'generated' ORDER BY created_at`).all(this.project.id, jobId);
    if (artifacts.length > 1) throw new Error("生成任务返回了多个产物，无法确定流程输出");
    return publicOutput(artifacts[0] || null);
  }

  storeSucceededJob(db, runId, nodeId, jobId, expectedStatuses = ["queued", "running"]) {
    const output = this.outputForJob(db, jobId);
    const snapshot = parseJson(db.prepare(`SELECT snapshot_json AS snapshotJson FROM workflow_runs WHERE id = ? AND project_id = ?`).get(runId, this.project.id)?.snapshotJson, null);
    const node = snapshot?.nodes?.find((item) => item.id === nodeId);
    if (!node || !["image", "video", "audio"].includes(node.kind)) throw new Error("生成任务的冻结节点类型无效");
    if (!output || output.kind !== node.kind) throw new Error("生成任务已完成，但未登记匹配的真实媒体产物");
    const timestamp = now();
    const placeholders = expectedStatuses.map(() => "?").join(", ");
    db.prepare(`UPDATE workflow_run_nodes SET status = 'succeeded', output_artifact_id = ?, output_json = ?,
      error_message = NULL, completed_at = ?, updated_at = ?
      WHERE run_id = ? AND node_id = ? AND job_id = ? AND status IN (${placeholders})`)
      .run(output?.artifactId || null, output ? JSON.stringify(output) : null, timestamp, timestamp,
        runId, nodeId, jobId, ...expectedStatuses);
  }

  syncJob(runId, item, snapshot) {
    if (!item.jobId) return this.failNode(runId, item.nodeId, "流程节点缺少生成任务");
    try {
      const node = snapshot.nodes.find(node => node.id === item.nodeId);
      if (node.candidateCount > 1 || node.kind === 'image') {
        const jobs = this.queue.list().filter(job => job.workflowRunId === runId && job.nodeId === item.nodeId);
        if (jobs.some(isActiveJob)) return this.updateNode(runId, item.nodeId, 'running');
        if (jobs.some(isLocallyStopped)) return this.failNode(runId, item.nodeId, '本地等待已停止；远端结果及费用待核对，不会自动重试');
        if (!jobs.some(job => job.status === 'succeeded' && job.artifactId)) return this.failNode(runId, item.nodeId, '所有候选均未生成有效产物');
        this.withDb(db => db.transaction(() => {
          db.prepare("UPDATE workflow_run_nodes SET status = 'waiting_review', error_message = NULL, updated_at = ? WHERE run_id = ? AND node_id = ? AND status IN ('queued', 'running')").run(now(), runId, item.nodeId);
          db.prepare("UPDATE workflow_runs SET status = 'waiting_review', updated_at = ? WHERE id = ? AND project_id = ?").run(now(), runId, this.project.id);
        })());
        return;
      }
      const job = this.withDb((db) => db.prepare(`SELECT status, provider_status AS providerStatus, error_message AS error FROM generation_jobs
        WHERE id = ? AND project_id = ? AND workflow_run_id = ?`).get(item.jobId, this.project.id, runId));
      if (!job) return this.failNode(runId, item.nodeId, "生成任务已丢失或归属已变化");
      if (isLocallyStopped(job)) return this.failNode(runId, item.nodeId, job.error);
      if (job.status === "succeeded") {
        this.withDb((db) => db.transaction(() => this.storeSucceededJob(db, runId, item.nodeId, item.jobId))());
        this.tick();
      } else if (["failed", "cancelled"].includes(job.status)) this.failNode(runId, item.nodeId, job.error || "生成任务失败");
      else if (["running", "reconciling"].includes(job.status)) this.updateNode(runId, item.nodeId, "running", job.status === "reconciling" ? job.error || "远端任务待核对" : null);
    } catch (error) { this.failNode(runId, item.nodeId, error instanceof Error ? error.message : "生成任务同步失败"); }
  }

  chooseCandidate(runId, nodeId, jobId) {
    const run = this.get(runId);
    const node = run.nodes.find(node => node.nodeId === nodeId);
    const job = this.queue.list().find(job => job.id === jobId && job.workflowRunId === runId && job.nodeId === nodeId);
    if (run.status !== 'waiting_review' || node?.status !== 'waiting_review' || !job || job.status !== 'succeeded' || !job.artifactId ||
        node.kind === 'review') throw new Error('候选尚未就绪或不属于当前节点');
    const pending = run.nodes.filter(node => node.status === 'pending' && ['image', 'video', 'audio'].includes(node.kind));
    const changed = pending.length ? this.changedInputs(runId, [nodeId, ...pending.map(node => node.nodeId)]) : [];
    if (changed.length) throw new Error(`${changed.join('；')}；请停止旧流程，重新准备当前阶段`);
    this.queue.select(jobId);
    this.withDb(db => db.transaction(() => {
      db.prepare('UPDATE workflow_run_nodes SET job_id = ?, input_snapshot_json = ? WHERE run_id = ? AND node_id = ?').run(jobId, JSON.stringify(this.queue.input(jobId)), runId, nodeId);
      this.storeSucceededJob(db, runId, nodeId, jobId, ['waiting_review']);
      db.prepare("UPDATE workflow_runs SET status = 'running', updated_at = ? WHERE id = ? AND project_id = ?").run(now(), runId, this.project.id);
    })());
    this.tick();
    return this.get(runId);
  }

  updateNode(runId, nodeId, status, error = null) {
    this.withDb((db) => db.prepare(`UPDATE workflow_run_nodes SET status = ?, error_message = ?, updated_at = ?
      WHERE run_id = ? AND node_id = ? AND status IN ('queued', 'running')`).run(status, error, now(), runId, nodeId));
  }

  completeNode(runId, nodeId, output = null) {
    const timestamp = now();
    this.withDb((db) => db.prepare(`UPDATE workflow_run_nodes SET status = 'succeeded', error_message = NULL, output_json = ?,
      started_at = coalesce(started_at, ?), completed_at = ?, updated_at = ?
      WHERE run_id = ? AND node_id = ? AND status = 'pending'`).run(output ? JSON.stringify(output) : null, timestamp, timestamp, timestamp, runId, nodeId));
    this.tick();
  }

  failNode(runId, nodeId, error) {
    for(const active of this.extensionActive.values())if(active.runId===runId)active.controller.abort();
    const timestamp = now();
    this.withDb((db) => db.transaction(() => {
      db.prepare(`UPDATE workflow_run_nodes SET status = 'failed', error_message = ?, completed_at = ?, updated_at = ?
        WHERE run_id = ? AND node_id = ? AND status IN ('pending', 'queued', 'running')`).run(error, timestamp, timestamp, runId, nodeId);
      db.prepare(`UPDATE workflow_runs SET status = 'failed', error_message = ?, completed_at = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND status IN ('queued', 'running', 'waiting_review')`).run(error, timestamp, timestamp, runId, this.project.id);
      db.prepare(`UPDATE workflow_run_nodes SET status = 'detached', error_message = ?, updated_at = ?
        WHERE run_id = ? AND node_id <> ? AND status IN ('queued', 'running')`)
        .run('其他分支失败；生成任务独立继续，请在任务面板核对', timestamp, runId, nodeId);
    })());
  }

  finish(runId, status, error) {
    const timestamp = now();
    this.withDb((db) => db.prepare(`UPDATE workflow_runs SET status = ?, error_message = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ? AND status IN ('queued', 'running', 'waiting_review')`).run(status, error, timestamp, timestamp, runId, this.project.id));
  }

  stop() { for(const active of this.extensionActive.values())active.controller.abort(); this.stopped = true; clearInterval(this.timer); }
}

module.exports = { WorkflowRunner };

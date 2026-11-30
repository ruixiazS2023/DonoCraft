// ToolRegistry: what the conversation Agent can do. The model decides which tools to call and in what order;
// each tool checks its own input and does one bounded thing. Every definition declares:
//   title   — what the user sees the call as ("正在新建镜头");
//   version — bumped when the tool's arguments or meaning change;
//   effect  — read: reads the project only; write: writes shots, the script or memory directly, recorded on the turn so the
//             user can undo, or saves a plugin draft (never the project) that only the user's click installs; paid: never spends anything itself, it prepares a confirmation card and only the
//             user's click submits;
//             stop: stops a generation already submitted; it spends nothing and cannot be taken back;
//             note: counts something on this machine only, never the project; nothing to undo;
//   undo    — how a call is taken back: 'turn' (undo the turn's changes), 'memory' (undo one item), 'card'
//             (void the card), 'plugin' (reject the draft) or null for reads, stops and notes;
//   cost    — 'none', or 'confirm' when spending waits for the user;
//   unavailable(args) — optional; why this call cannot run in this project right now, or null.
// agent-tool-contract.cjs checks every definition against these rules, core and plugin tools alike.
// Write and paid calls are idempotent within a turn: the same call again, with nothing written in between,
// replays the first result instead of creating the objects or the card twice. Tools return plain data for the model; results say completed, waiting (for
// the user), unknown (remote state) or failed.
const { z } = require('zod');
const { TOOL_DESCRIPTIONS, PARAMETER_DESCRIPTIONS, TOOL_RESULT_NOTES } = require('./prompts/index.cjs');
const { listShots, openDatabase } = require('./project-store.cjs');
const { readWorkspace, shotVideoConfig } = require('./workspace-store.cjs');
const { canvasEditInput } = require('./canvas-store.cjs');
const { definitionFor } = require('../shared/workflow-definitions.cjs');
const { shotNodeLabel } = require('../shared/shot-node-label.cjs');
const { readSettings, SETTING_KEYS, SETTING_LABELS } = require('./playbook-store.cjs');

const SCRIPT_READ_LIMIT = 6000;
const SCRIPT_EDIT_LIMIT = 20;
const OVERVIEW_LIMIT = 60;
const JOB_LIMIT = 10;
const PREPARE_LIMIT = 3;

const { canvasAssetTypes } = require('./canvas-layout.cjs');
const ACTIVE_JOBS = new Set(['queued', 'running', 'reconciling']);
const JOB_ENDED = { succeeded: '生成完成', failed: '失败', cancelled: '取消' };
const COMPARED = [{ field: 'prompt', name: '提示词' }, { field: 'model', name: '模型' }, { field: 'aspectRatio', name: '画幅' },
  { field: 'durationSeconds', name: '时长' }, { field: 'seed', name: '种子' }];
const CHECK_LIMIT = 30;
const clip = (value, max) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text; };

// Strict tool schemas: every field is required, optional ones are nullable.
const shotFields = {
  title: z.string().min(1).max(120).describe(PARAMETER_DESCRIPTIONS['shotFields.title']),
  description: z.string().min(1).max(4000).describe(PARAMETER_DESCRIPTIONS['shotFields.description']),
  prompt: z.string().min(1).max(4000).describe(PARAMETER_DESCRIPTIONS['shotFields.prompt']),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive']),
  durationSeconds: z.number().int().min(2).max(30).describe(PARAMETER_DESCRIPTIONS['shotFields.durationSeconds']),
};
const shotRef = z.string().min(1).max(64).describe(PARAMETER_DESCRIPTIONS['shotRef']);
const scriptQuote = z.string().max(4000).nullable()
  .describe(PARAMETER_DESCRIPTIONS['scriptQuote']);

// A shot by id or by number; "s1" and "S01" both mean S01.
function resolveShot(project, ref) {
  const shots = listShots(project);
  const number = /^s?(\d{1,3})$/i.exec(String(ref).trim());
  const shot = number ? shots.find((item) => item.shotNumber === `S${number[1].padStart(2, '0')}`) : shots.find((item) => item.id === ref);
  if (!shot) throw Object.assign(new Error(`没有找到镜头 ${ref}`), { code: 'tool_not_found' });
  return shot;
}

const jobSummary = (job) => ({ id: job.id, status: job.status, createdAt: job.createdAt, parentJobId: job.parentJobId || null,
  kind: job.kind, model: job.model, canRecover: Boolean(job.canRecover), lastFailure: job.lastFailure || null, voiceName: job.voice?.name || null, prompt: clip(job.prompt, 200),
  changeNote: job.changeNote ? clip(job.changeNote, 200) : null, selected: Boolean(job.selected), error: job.error ? clip(job.error, 200) : null });
const shotJobs = (host, shot) => host.jobs().filter((job) => job.kind === 'video' && (job.shotId ? job.shotId === shot.id : job.shot === shot.shotNumber));

// How b relates to a: made from it directly, descended through other versions, the other way round, or unrelated.
function lineage(versions, a, b) {
  const byId = new Map(versions.map((job) => [job.id, job]));
  const steps = (from, to) => {
    let count = 0;
    for (let job = from; job && count <= versions.length; job = byId.get(job.parentJobId)) { if (job.id === to.id) return count; count += 1; }
    return -1;
  };
  const down = steps(b, a);
  if (down === 1) return 'b_from_a';
  if (down > 1) return 'b_descends_from_a';
  const up = steps(a, b);
  if (up === 1) return 'a_from_b';
  if (up > 1) return 'a_descends_from_b';
  return 'unrelated';
}

// Deterministic gaps between shots' written plans: mixed aspect ratios, missing plans, prompts or descriptions,
// and durations far from the rest. Judging style or wording against the settings is left to the model.
function continuityFindings(rows) {
  const findings = [];
  const add = (kind, shots, detail) => { if (shots.length) findings.push({ kind, shots, detail }); };
  const planned = rows.filter((row) => row.video);
  const ratios = new Map();
  for (const row of planned) ratios.set(row.video.aspectRatio, [...(ratios.get(row.video.aspectRatio) || []), row.number]);
  if (ratios.size > 1) {
    const [common] = [...ratios.entries()].sort((a, b) => b[1].length - a[1].length);
    for (const [ratio, shots] of ratios) if (ratio !== common[0]) add('aspect_ratio', shots, `画幅是 ${ratio}，多数镜头是 ${common[0]}`);
  }
  add('missing_video', rows.filter((row) => !row.video).map((row) => row.number), '没有视频方案');
  add('missing_prompt', planned.filter((row) => !row.video.prompt).map((row) => row.number), '视频方案没有提示词');
  add('missing_description', rows.filter((row) => !row.description).map((row) => row.number), '没有镜头描述');
  if (planned.length >= 3) {
    const sorted = planned.map((row) => row.video.durationSeconds).sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    for (const row of planned) {
      const seconds = row.video.durationSeconds;
      if (seconds >= median * 2 || seconds * 2 <= median) add('duration', [row.number], `时长 ${seconds} 秒，多数镜头在 ${median} 秒左右`);
    }
  }
  return findings;
}

// host: { project, jobs(), createShots(shots), updateShot(shotId, changes), editScript(edits), prepareGeneration(input), cancelJob(jobId), remember(item),
//         preparedCount(), userMemory (whether user preferences can be written), holdsWrites (writes are proposed
//         for the user to apply instead of written; results and labels say so),
//         explicitMemory (whether the user's message asked for something to be remembered),
//         noteNeed(category) (counts a kind of request on this machine; absent when counting is unavailable),
//         draftPlugin(manifest, files) (saves a plugin draft and tests it on the sample project; absent when plugins are unavailable) }
function createAgentTools(host) {
  const { project } = host;
  const held = Boolean(host.holdsWrites);
  // What a write result tells the model when the write is only proposed.
  const proposed = held ? { pending: true, note: TOOL_RESULT_NOTES['proposed'] } : {};
  const tools = [
    {
      name: 'camera_movements_read', title: '查看运镜辅助', version: 1, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.camera_movements_read,
      parameters: z.object({ language: z.enum(['zh-CN', 'en']) }),
      label: () => '查看了可用运镜描述',
      execute({ language }) { return { status: 'completed', data: {
        movements: require('../shared/camera-movements.cjs').cameraMovements.map(item => ({ id: item.id,
          name: language === 'en' ? item.en : item.name, prompt: language === 'en' ? item.english : item.prompt })),
        note: '只返回与界面相同的运镜描述，没有修改或生成。按叙事选一种，读取当前提示词后通过 generation_configure 保存；实际运镜效果取决于模型。',
      } }; },
    },
    {
      name: 'conversation_read', title: '回看对话', version: 2, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.conversation_read,
      parameters: z.object({ messageId: z.number().int().positive().nullable(), start: z.number().int().min(0).max(1000000), beforeId: z.number().int().positive().nullable().default(null) }),
      label: () => '回看了当前对话的原回复',
      unavailable: () => host.threadId ? null : '当前没有可回看的对话',
      execute(input) { return { status: 'completed', data: require('./agent-conversation.cjs').readConversation(project, host.threadId, input) }; },
    },
    {
      name: 'voices_read', title: '查看固定音色', version: 1, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.voices_read, parameters: z.object({}), label: () => '查看了项目固定音色',
      execute() { return { status: 'completed', data: require('./audio-library.cjs').listVoices(project) }; },
    },
    {
      name: 'generation_configure', title: '配置生成', version: 5, effect: 'write', undo: 'turn', cost: 'none',
      description: `${TOOL_DESCRIPTIONS.generation_configure}\n${TOOL_DESCRIPTIONS.generation_configure_canvas}`,
      parameters: require('./agent-production-store.cjs').configInput.omit({ action: true, shotId: true }).extend({ shot: shotRef }),
      label: ({ shot, kind }) => `${held ? '提出配置' : '已配置'}「${resolveShot(project, shot).title}」的${{ image: '首帧', video: '视频', audio: '配音' }[kind]}`,
      execute({ shot, ...fields }) { const change = host.editProduction({ action: 'config', shotId: resolveShot(project, shot).id, ...fields });
        const node = change?.canvasNode?.after || (fields.canvasNodeId !== undefined ? host.canvas().nodes.find(node =>
          fields.canvasNodeId ? node.id === fields.canvasNodeId : node.shotId === resolveShot(project, shot).id && node.data.kind === fields.kind
            && !node.data.referenceVersionId && !node.data.mediaArtifactId && !node.data.generationDraft) : null);
        const configuration = node ? change?.entries.find(entry => entry.field === 'configs' && entry.key === node.data.configId)?.after
          || readWorkspace(project).configs[node.data.configId] : null;
        // A pending proposal has not been written yet, so inspect its planned graph;
        // an applied edit must be reported from the persisted graph, never from the
        // expected bindings captured before the transaction.
        const graph = node ? host.canvas() : null;
        const proposedEdges = change?.canvasReferences?.afterEdges || null;
        const proposedNodes = change?.canvasReferences?.nodes || [];
        const connections = (proposedEdges
          ? proposedEdges.map(edge => ({ edge, source: proposedNodes.find(source => source.id === edge.source)?.after || graph?.nodes.find(source => source.id === edge.source) }))
          : graph?.edges.filter(edge => edge.target === node.id).map(edge => ({ edge, source: graph.nodes.find(source => source.id === edge.source) })) || [])
          .filter(({ edge }) => edge.target === node.id)
          .map(({ edge, source }) => ({ source: edge.source, target: node.id, versionId: source?.data?.referenceVersionId }))
          .filter(link => link.versionId);
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), summary: change?.summary || [],
          referenceConnections: connections,
          node: node ? { id: node.id, label: node.data.label, configId: node.data.configId, configuration } : null } }; },
    },
    {
      name: 'cut_set', title: '设置成片清单', version: 1, effect: 'write', undo: 'turn', cost: 'none',
      description: TOOL_DESCRIPTIONS.cut_set,
      parameters: z.object({ shots: z.array(shotRef).max(100) }),
      label: ({ shots }) => `${held ? '提出' : '已设置'}成片清单：${shots.slice(0, 3).map(ref => resolveShot(project, ref).title).join(' → ') || '空清单'}${shots.length > 3 ? `等 ${shots.length} 镜` : ''}`,
      execute({ shots }) {
        const selected = shots.map(ref => resolveShot(project, ref));
        const change = host.editProduction({ action: 'cut', shotIds: selected.map(shot => shot.id) });
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), summary: change?.summary || [],
          currentCut: selected.map(shot => ({ id: shot.id, title: shot.title })),
          shotOrder: change?.entries.find(entry => entry.field === 'shotOrder')?.after || readWorkspace(project).shotOrder,
          note: held ? TOOL_RESULT_NOTES.proposed : '已保存范围和顺序；范围外镜头、历史版本和素材保留。方案时长不代表已有视频时长。' } };
      },
    },
    {
      name: 'generation_services_read', title: '查看生成配置', version: 3, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.generation_services_read,
      parameters: z.object({}), label: () => '查看了可用生成配置',
      execute() { return { status: 'completed', data: host.generationServices?.() || [] }; },
    },
    {
      name: 'script_entities_read', title: '查看剧本资料', version: 1, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.script_entities_read,
      parameters: z.object({}), label: () => '查看了角色、场景和道具',
      execute() { const ws = readWorkspace(project); return { status: 'completed', data: Object.values(ws.scriptEntities).map(entity => {
        const start = ws.script.indexOf(entity.sourceQuote);
        return { ...entity, sourceRange: start >= 0 && ws.script.indexOf(entity.sourceQuote, start + 1) < 0 ? { start, end: start + entity.sourceQuote.length } : null };
      }) }; },
    },
    {
      name: 'script_entities_write', title: '整理剧本资料', version: 1, effect: 'write', undo: 'turn', cost: 'none',
      description: TOOL_DESCRIPTIONS.script_entities_write,
      parameters: z.object({ entities: z.array(z.object({ id: z.string().regex(/^[\w:-]{1,128}$/), type: z.enum(['character', 'scene', 'prop']),
        name: z.string().min(1).max(80), description: z.string().max(1000), sourceQuote: z.string().min(1).max(4000), shots: z.array(shotRef).max(100) })).min(1).max(20) }),
      label: () => held ? '提出剧本资料' : '已整理剧本资料',
      execute({ entities }) { const change = host.editProduction({ action: 'entities', entities: entities.map(({ shots, ...entity }) => ({ ...entity, shotIds: shots.map(shot => resolveShot(project, shot).id) })) });
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), summary: change?.summary || [] } }; },
    },
    {
      name: 'reference_bind', title: '绑定参考图', version: 1, effect: 'write', undo: 'turn', cost: 'none',
      description: TOOL_DESCRIPTIONS.reference_bind,
      parameters: require('./agent-production-store.cjs').referenceInput.omit({ action: true, shotId: true }).extend({ shot: shotRef }),
      label: () => held ? '提出绑定参考图' : '已绑定参考图',
      execute({ shot, ...fields }) { if (!host.attachmentPaths.has(fields.attachment)) throw new Error('只能绑定本轮已读取的图片附件');
        const change = host.editProduction({ action: 'reference', shotId: resolveShot(project, shot).id, ...fields });
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), summary: change?.summary || [] } }; },
    },
    {
      name: 'asset_reference_bind', title: '关联项目资产', version: 1, effect: 'write', undo: 'turn', cost: 'none',
      description: TOOL_DESCRIPTIONS.asset_reference_bind,
      parameters: z.object({ entityId: z.string().regex(/^[\w:-]{1,128}$/), assetId: z.string().uuid(), versionId: z.string().uuid(),
        view: require('../shared/production-assets.cjs').assetTargetSchema.shape.view }),
      label: () => held ? '提出资产关联' : '已关联资料与项目资产',
      execute(fields) {
        const change = host.editProduction({ action: 'entity_reference', ...fields });
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), summary: change?.summary || [] } };
      },
    },
    {
      name: 'video_export_prepare', title: '准备成片导出', version: 1, effect: 'prepare', undo: 'card', cost: 'none',
      description: TOOL_DESCRIPTIONS.video_export_prepare,
      parameters: z.object({ shots: z.array(shotRef).min(1).max(100).nullable(), aspectRatio: z.enum(['16:9', '9:16', '1:1']),
        resolution: z.enum(['720p', '1080p']), includeAudio: z.boolean(), includeDubbing: z.boolean().optional() }),
      unavailable: () => host.prepareVideoExport ? null : '本地成片导出不可用',
      label: () => '成片导出已准备，等待确认',
      execute({ shots, ...options }) {
        if (host.preparedCount() >= PREPARE_LIMIT) throw new Error('本轮确认卡已达到上限');
        const shotIds = shots ? shots.map(shot => resolveShot(project, shot).id) : readWorkspace(project).currentCut;
        if (!shotIds?.length) throw new Error('请先在导出清单中确定当前成片镜头；不会自动包含历史镜头');
        const card = host.prepareVideoExport({ ...options, shotIds, ...(shots ? {} : { scope: 'current' }) });
        const preview = card.input.preview;
        return { status: 'waiting', data: { cardId: card.id, shots: preview.clips.map(clip => clip.number),
          duration: preview.duration, width: preview.width, height: preview.height, note: '等待确认及选择保存位置，尚未导出；没有模型费用' } };
      },
    },
    {
      name: 'video_export_status', title: '查看成片进度', version: 1, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.video_export_status, parameters: z.object({}),
      unavailable: () => host.videoExportStatus ? null : '本地成片导出不可用',
      label: () => '查看了本地成片进度',
      execute() { return { status: 'completed', data: host.videoExportStatus() }; },
    },
    {
      name: 'canvas_prepare', title: '准备画布流程', version: 2, effect: 'paid', undo: 'card', cost: 'confirm',
      description: TOOL_DESCRIPTIONS.canvas_prepare,
      parameters: z.object({ shot: shotRef.nullable(), nodeId: z.string().regex(/^[\w:-]{1,128}$/).nullable().optional() }), label: () => '画布流程已准备，等待确认',
      execute({ shot, nodeId }) { if (host.preparedCount() >= PREPARE_LIMIT) throw new Error('本轮确认卡已达到上限');
        if (shot && nodeId) throw new Error('镜头范围和单节点范围不能同时指定');
        const card = host.prepareWorkflow({ scope: nodeId ? 'node' : shot ? 'shot' : 'all', nodeId, shotId: shot ? resolveShot(project, shot).id : null });
        return { status: 'waiting', data: { cardId: card.id, generations: card.input.workflow.generations,
          jobs: card.input.workflow.jobs.map(({ prompt, provider, ...job }) => ({ ...job,
            provider: { id: provider.id, displayName: provider.displayName, model: provider.model, cost: provider.cost } })),
          note: TOOL_RESULT_NOTES['canvas_prepare.data'] } }; },
    },
    {
      name: 'project_overview',
      title: '查看项目',
      version: 5,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.project_overview,
      parameters: z.object({}),
      label: () => '查看了项目现状',
      execute() {
        const workspace = readWorkspace(project);
        const jobs = host.jobs();
        const shots = listShots(project);
        const db = openDatabase(project.rootPath);
        let adopted, videoInputs, videoInputCount;
        try {
          adopted = new Map(db.prepare(`SELECT a.shot_id AS shotId, a.id, a.source_type AS sourceType, a.duration, m.status, j.input_json AS inputJson
            FROM generation_artifacts a LEFT JOIN media_items m ON m.artifact_id = a.id AND m.project_id = a.project_id
            LEFT JOIN generation_jobs j ON j.id = a.job_id AND j.project_id = a.project_id
            WHERE a.project_id = ? AND a.kind = 'video' AND a.selected_at IS NOT NULL`).all(project.id).map(({ inputJson, ...item }) => {
              const requested = JSON.parse(inputJson || '{}').durationSeconds;
              const requestedDurationSeconds = item.sourceType === 'generated' && Number.isFinite(requested) && requested > 0 ? requested : null;
              const range = require('../shared/clip-range.cjs').clipRange(item.duration, requestedDurationSeconds, workspace.cutTrims[item.id]);
              return [item.shotId, { ...item, requestedDurationSeconds, ...range }];
            }));
          videoInputCount = db.prepare("SELECT count(*) AS total FROM generation_artifacts WHERE project_id = ? AND kind = 'video'").get(project.id).total;
          videoInputs=db.prepare(`SELECT a.id AS artifactId, m.name, a.duration, a.width, a.height, a.size_bytes AS sizeBytes, a.mime_type AS mimeType, a.source_type AS sourceType FROM generation_artifacts a JOIN media_items m ON m.artifact_id=a.id AND m.project_id=a.project_id WHERE a.project_id=? AND a.kind='video' AND a.source_type IN ('imported','generated') ORDER BY a.created_at DESC LIMIT 100`).all(project.id);
        } finally { db.close(); }
        return { status: 'completed', data: {
          targetResolution: host.targetResolution?.() || null,
          scriptCharacters: (workspace.script || '').trim().length,
          shotCount: shots.length,
          currentCut: workspace.currentCut,
          shotOrder: workspace.shotOrder,
          generationBudget: host.generationBudget?.() || null,
          videoInputs, videoInputCount, videoInputsTruncated: videoInputCount > videoInputs.length, audioInputs: require('./audio-library.cjs').listAudioReferences(project),
          shots: shots.slice(0, OVERVIEW_LIMIT).map((shot) => {
            const config = shotVideoConfig(workspace, shot.id);
            const versions = jobs.filter((job) => job.kind === 'video' && (job.shotId ? job.shotId === shot.id : job.shot === shot.shotNumber));
            return { id: shot.id, number: shot.shotNumber, title: shot.title, status: shot.status,
              description: clip(workspace.descriptions[shot.id], 200),
              hasStoryboardNotes: Boolean(workspace.storyboardNotes[shot.id]),
              video: config ? { prompt: clip(config.prompt, 200), aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds } : null,
              adoptedVideo: adopted.get(shot.id) || null,
              versions: versions.length, latest: versions[0] ? { id: versions[0].id, status: versions[0].status } : null };
          }),
        } };
      },
    },
    {
      name: 'script_read',
      title: '读剧本',
      version: 1,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.script_read(SCRIPT_READ_LIMIT),
      parameters: z.object({
        start: z.number().int().min(0).describe(PARAMETER_DESCRIPTIONS['script_read.start']),
        length: z.number().int().min(1).max(SCRIPT_READ_LIMIT),
      }),
      label: ({ start }) => `读了剧本（从第 ${start + 1} 字起）`,
      execute({ start, length }) {
        const script = (readWorkspace(project).script || '').trim();
        const end = Math.min(script.length, start + length);
        return { status: 'completed', data: { total: script.length, start, end, text: script.slice(start, end) } };
      },
    },
    {
      name: 'shot_read',
      title: '查看镜头',
      version: 2,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.shot_read,
      parameters: z.object({ shot: shotRef }),
      label: (_args, result) => `查看了「${result?.data?.title || '镜头'}」`,
      execute({ shot: ref }) {
        const shot = resolveShot(project, ref);
        const workspace = readWorkspace(project);
        const config = shotVideoConfig(workspace, shot.id);
        return { status: 'completed', data: { id: shot.id, number: shot.shotNumber, title: shot.title, status: shot.status,
          description: workspace.descriptions[shot.id] || '',
          storyboardNotes: workspace.storyboardNotes[shot.id] || null,
          entities: Object.values(workspace.scriptEntities).filter(entity => entity.shotIds.includes(shot.id)),
          configs: Object.values(workspace.configs).filter(config => config.shotId === shot.id),
          video: config ? { prompt: config.prompt, aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds, model: config.model || null } : null,
          versions: shotJobs(host, shot).slice(0, JOB_LIMIT).map(jobSummary) } };
      },
    },
    {
      name: 'canvas_read',
      title: '查看画布',
      version: 6,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.canvas_read,
      parameters: z.object({ shot: shotRef.nullable().optional(), purpose: z.enum(['layout', 'production']).optional() }),
      label: ({ shot }) => shot ? `查看了「${resolveShot(project, shot).title}」的画布` : '查看了制作画布',
      execute({ shot, purpose }) {
        const graph = host.canvas();
        const shotId = shot ? resolveShot(project, shot).id : null;
        const nodes = shotId ? graph.nodes.filter(node => node.shotId === shotId) : graph.nodes;
        const nodeIds = new Set(nodes.map(node => node.id));
        const workspace = readWorkspace(project);
        const projectShots = listShots(project);
        const sizes = host.canvasMeasurements?.() || {};
        if ((purpose || (shotId ? 'production' : 'layout')) === 'layout') {
          const assetTypes = canvasAssetTypes(project, nodes);
          return { status: 'completed', data: { purpose: 'layout',
            shots: projectShots.map(item => ({ id: item.id, number: item.shotNumber, title: item.title,
              durationSeconds: shotVideoConfig(workspace, item.id)?.durationSeconds || null })),
            nodes: nodes.map(node => ({ id: node.id, kind: node.data.kind,
              label: shotNodeLabel(node, projectShots.find(item => item.id === node.shotId), workspace.configs[node.data.configId]),
              shot: projectShots.find(item => item.id === node.shotId)?.shotNumber || null,
              assetType: workspace.scriptEntities[node.data.generationDraft?.assetTarget?.entityId]?.type || assetTypes[node.id] || null,
              sourceType: node.data.referenceVersionId ? 'local-image' : node.data.mediaArtifactId ? 'local-video' : 'generation',
              ...(node.data.referenceVersionId ? { referenceVersionId: node.data.referenceVersionId } : {}),
              ...(node.data.mediaArtifactId ? { mediaArtifactId: node.data.mediaArtifactId } : {}),
              ...(node.data.configId ? { configId: node.data.configId } : {}),
              ports: { input: definitionFor(node.data).input, output: definitionFor(node.data).output },
              x: node.position.x, y: node.position.y,
              size: sizes[node.id] || require('../shared/canvas-layout.cjs').defaultSize })),
            edges: graph.edges.filter(edge => !shotId || nodeIds.has(edge.source) || nodeIds.has(edge.target))
              .map(edge => ({ source: edge.source, target: edge.target, sourcePort: edge.sourceHandle, targetPort: edge.targetHandle,
                dataType: definitionFor(graph.nodes.find(node => node.id === edge.source).data).output.type })),
            note: '完整布局数据；不含长提示词、候选及运行历史。分区整理传 currentShots，一次处理公共素材、当前方案、旧镜头和审核。详情按镜头读取 production。',
          } };
        }
        const production = host.productionState ? host.productionState() : null;
        const shots = new Map(listShots(project).map((item) => [item.id, item.shotNumber]));
        const db = openDatabase(project.rootPath);
        let imageAssets;
        try {
          imageAssets = db.prepare(`SELECT a.id AS assetId, a.name, v.id AS versionId, v.version,
              g.id AS artifactId, g.shot_id AS sourceShotId, j.id AS jobId, j.node_id AS sourceNodeId,
              CASE WHEN g.id IS NULL THEN NULL WHEN j.selected_at IS NOT NULL THEN 1 ELSE 0 END AS selected
            FROM assets a JOIN asset_versions v ON v.asset_id = a.id
            LEFT JOIN generation_artifacts g ON g.project_id = a.project_id AND g.kind = 'image'
              AND json_extract(g.metadata_json, '$.continuityAsset.versionId') = v.id
            LEFT JOIN generation_jobs j ON j.id = g.job_id AND j.project_id = a.project_id
            WHERE a.project_id = ?
              AND json_extract(v.metadata_json, '$.referenceImage') IS NOT NULL
            ORDER BY v.created_at DESC, a.name COLLATE NOCASE, v.version DESC LIMIT 100`).all(project.id);
        } finally { db.close(); }
        return { status: 'completed', data: {
          nodes: nodes.map((node) => ({ id: node.id, kind: node.data.kind, label: node.data.label,
            meta: node.data.meta, shot: shots.get(node.shotId) || null, configId: node.data.configId,
            ...(shotId ? { config: workspace.configs[node.data.configId] || null } : {}),
            sourceType: node.data.referenceVersionId ? 'local-image' : node.data.mediaArtifactId ? 'local-video' : 'generation', referenceVersionId: node.data.referenceVersionId || null,
            mediaArtifactId: node.data.mediaArtifactId || null,
            generationDraft: node.data.generationDraft || null,
            ports: { input: definitionFor(node.data).input, output: definitionFor(node.data).output },
            x: node.position.x, y: node.position.y })),
          imageAssets,
          production: shotId && production ? { assets: production.assets.filter(asset => asset.shots.includes(shotId)),
            nodes: production.nodes.filter(node => nodeIds.has(node.nodeId)),
            waiting: production.waiting.map(run => ({ ...run, nodes: run.nodes.filter(node => nodeIds.has(node.nodeId)) })).filter(run => run.nodes.length) } : production,
          edges: graph.edges.filter(edge => !shotId || nodeIds.has(edge.source) || nodeIds.has(edge.target)).map(edge => ({ source: edge.source, target: edge.target,
            sourcePort: edge.sourceHandle, targetPort: edge.targetHandle,
            dataType: definitionFor(graph.nodes.find(node => node.id === edge.source).data).output.type })),
          runs: !shotId && host.workflowRuns ? host.workflowRuns().slice(0, 5) : [],
        } };
      },
    },
    {
      name: 'canvas_arrange', title: '整理制作画布', version: 2, effect: 'write', undo: 'turn', cost: 'none',
      description: TOOL_DESCRIPTIONS.canvas_arrange,
      parameters: z.object({ shots: z.array(shotRef).min(1).max(100).nullable(),
        nodeIds: z.array(z.string().regex(/^[\w:-]{1,128}$/)).min(1).max(100).nullable(),
        storyOrder: z.array(shotRef).min(1).max(100).nullable(),
        currentShots: z.array(shotRef).min(1).max(100).nullable().optional()
          .describe('当前方案镜头故事顺序；分区整理必须同时设置 shots=null、nodeIds=null，包含公共素材和审核') }),
      label: (_args, result) => result?.data?.changed ? `${held ? '提出整理' : '整理了'} ${result.data.nodeCount} 个节点` : '画布已排列整齐',
      async execute({ shots, nodeIds, storyOrder, currentShots }) {
        if (shots && nodeIds) throw new Error('镜头范围和节点范围只能选一种');
        if (currentShots && (shots || nodeIds)) throw new Error('新旧方案分区必须整理全图：请将 shots 和 nodeIds 设为 null，包含公共素材和共享审核');
        const graph = host.canvas();
        const workspace = readWorkspace(project);
        const projectShots = listShots(project);
        const requested = shots?.map(ref => resolveShot(project, ref).id);
        if (requested && new Set(requested).size !== requested.length) throw new Error('整理镜头不能重复');
        const scope = requested ? graph.nodes.filter(node => requested.includes(node.shotId)).map(node => node.id) : nodeIds;
        const order = storyOrder ? storyOrder.map(ref => resolveShot(project, ref).id)
          : [...(workspace.shotOrder || []), ...projectShots.map(shot => shot.id).filter(id => !(workspace.shotOrder || []).includes(id))];
        const currentShotIds = currentShots?.map(ref => resolveShot(project, ref).id) || null;
        const layout = await require('./canvas-layout-runner.cjs').arrangeCanvasElk(graph.nodes, { nodeIds: scope, shotOrder: order, currentShotIds, edges: graph.edges,
          sizes: host.canvasMeasurements?.() || {}, entities: workspace.scriptEntities, assetTypes: canvasAssetTypes(project, graph.nodes) });
        if (JSON.stringify(host.canvas()) !== JSON.stringify(graph)) throw new Error('整理期间画布已变化，请重新读取并整理');
        const change = layout.positions.length ? host.editCanvas({ operations: [{ action: 'arrange', positions: layout.positions }] }) : null;
        return { status: 'completed', data: { ...proposed, changed: Boolean(change), nodeCount: layout.positions.length,
          engine: layout.engine, measuredCount: layout.measuredCount, assetCount: layout.assetCount,
          regions: layout.regions.map(region => ({ label: region.label, nodeCount: region.nodeIds.length,
            shots: layout.shotOrder.filter(id => graph.nodes.some(node => node.shotId === id && region.nodeIds.includes(node.id)))
              .map(id => projectShots.find(item => item.id === id)?.title) })),
          shotOrder: layout.shotOrder.map(id => projectShots.find(shot => shot.id === id)?.shotNumber || id),
          summary: change?.summary || [], note: `${held ? '待用户应用；' : ''}只改变位置，镜头与导出顺序、参数、素材和连线保持原样。未测量节点使用保守尺寸。` } };
      },
    },
    {
      name: 'canvas_edit',
      title: '编辑画布',
      version: 4,
      effect: 'write',
      undo: 'turn',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.canvas_edit,
      parameters: canvasEditInput,
      label: (_args, result) => result?.data?.changed ? `${held ? '提出调整' : '调整了'}画布 ${result.data.summary.length} 处` : '画布没有需要修改的地方',
      execute(input) {
        const change = host.editCanvas(input);
        return { status: 'completed', data: change ? { ...proposed, changed: true, summary: change.summary } : { changed: false } };
      },
    },
    {
      name: 'storyboard_create',
      title: '新建镜头',
      version: 1,
      effect: 'write',
      undo: 'turn',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.storyboard_create,
      parameters: z.object({
        summary: z.string().min(1).max(500).describe(PARAMETER_DESCRIPTIONS['storyboard_create.summary']),
        shots: z.array(z.object({ ...shotFields, scriptQuote })).min(1).max(12),
      }),
      label: (_args, result) => `${held ? '提出新建' : '新建了'} ${result?.data?.shots?.length || 0} 个镜头：${(result?.data?.shots || []).map((shot) => `「${shot.title}」`).join('、')}`,
      execute({ shots }) {
        const changes = host.createShots(shots);
        // A proposed shot does not exist yet, so it has no id the model could use.
        return { status: 'completed', data: { ...proposed, shots: changes.map((change) => ({ ...(held ? {} : { id: change.shotId }), number: change.shotNumber, title: change.after.title,
          ...(change.after.scriptRange ? { scriptRange: change.after.scriptRange } : {}) })) } };
      },
    },
    {
      name: 'shot_update',
      title: '修改镜头',
      version: 1,
      effect: 'write',
      undo: 'turn',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.shot_update,
      parameters: z.object({
        shot: shotRef,
        title: shotFields.title.nullable(),
        description: shotFields.description.nullable(),
        prompt: shotFields.prompt.nullable(),
        aspectRatio: shotFields.aspectRatio.nullable(),
        durationSeconds: shotFields.durationSeconds.nullable(),
        scriptQuote,
      }),
      label: (_args, result) => result?.data?.changed ? `${held ? '提出修改' : '修改了'}「${result.data.title}」的${result.data.fields.join('、')}` : `「${result?.data?.title || '镜头'}」没有需要修改的地方`,
      execute({ shot: ref, ...changes }) {
        const shot = resolveShot(project, ref);
        const change = host.updateShot(shot.id, changes);
        const labels = { title: '标题', description: '描述', prompt: '提示词', aspectRatio: '画幅', durationSeconds: '时长', scriptRange: '对应剧本段落' };
        return { status: 'completed', data: { ...(change ? proposed : {}), number: shot.shotNumber, title: change?.after.title || shot.title, changed: Boolean(change), fields: change ? Object.keys(change.after).map((field) => labels[field]) : [] } };
      },
    },
    {
      name: 'script_edit',
      title: '改剧本',
      version: 1,
      effect: 'write',
      undo: 'turn',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.script_edit(SCRIPT_EDIT_LIMIT),
      parameters: z.object({
        edits: z.array(z.object({
          find: z.string().max(200000).describe(PARAMETER_DESCRIPTIONS['script_edit.edits.find']),
          replace: z.string().max(200000).describe(PARAMETER_DESCRIPTIONS['script_edit.edits.replace']),
        })).min(1).max(SCRIPT_EDIT_LIMIT),
      }),
      label: (_args, result) => result?.data?.changed ? `${held ? '提出改剧本' : '改了剧本'} ${result.data.edits} 处` : '剧本没有需要修改的地方',
      execute({ edits }) {
        const change = host.editScript(edits);
        return { status: 'completed', data: change
          ? { ...proposed, changed: true, edits: change.edits.length, characters: change.lengthAfter, movedShots: Object.keys(change.ranges).length }
          : { changed: false } };
      },
    },
    {
      name: 'script_import',
      title: '导入剧本',
      version: 1,
      effect: 'write',
      undo: 'turn',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.script_import,
      parameters: z.object({
        attachment: z.string().min(1).max(4096).describe(PARAMETER_DESCRIPTIONS['script_import.attachment']),
        replaceExisting: z.boolean().describe(PARAMETER_DESCRIPTIONS['script_import.replaceExisting']),
      }),
      label: (_args, result) => result?.data?.changed ? `${held ? '提出导入' : '导入了'}剧本「${result.data.name}」` : '项目剧本已经是这份内容',
      async execute({ attachment, replaceExisting }) {
        if (!host.textAttachmentPaths.has(attachment)) throw new Error('只能导入本轮或最近对话中的文本附件');
        const file = await host.readAttachmentText(attachment);
        const change = host.importScript({ attachment, replaceExisting, text: file.text, name: file.name });
        return { status: 'completed', data: change
          ? { ...proposed, changed: true, name: file.name, characters: change.lengthAfter, edits: change.edits.length }
          : { changed: false, name: file.name, characters: file.text.length } };
      },
    },
    {
      name: 'generation_prepare',
      title: '准备生成',
      version: 1,
      effect: 'paid',
      undo: 'card',
      cost: 'confirm',
      description: TOOL_DESCRIPTIONS.generation_prepare(PREPARE_LIMIT),
      parameters: z.object({
        shot: shotRef,
        kind: z.enum(['image', 'video', 'audio']).optional().nullable().describe(PARAMETER_DESCRIPTIONS['generation_prepare.kind']),
        parentJobId: z.string().max(64).nullable().describe(PARAMETER_DESCRIPTIONS['generation_prepare.parentJobId']),
        changeNote: z.string().max(2000).nullable().describe(PARAMETER_DESCRIPTIONS['generation_prepare.changeNote']),
      }),
      label: ({ shot }) => `准备生成「${resolveShot(project, shot).title}」，等你确认`,
      execute({ shot: ref, kind, parentJobId, changeNote }) {
        if (host.preparedCount() >= PREPARE_LIMIT) throw new Error(`这一轮已经准备了 ${PREPARE_LIMIT} 张确认卡，请等用户处理后再继续`);
        const shot = resolveShot(project, ref);
        const card = host.prepareGeneration({ shotId: shot.id, kind: kind || 'video', parentJobId, changeNote });
        return { status: 'waiting', data: { number: shot.shotNumber, cardId: card.id, cost: card.input.provider.cost,
          note: TOOL_RESULT_NOTES['generation_prepare.data'] } };
      },
    },
    {
      name: 'generation_status',
      title: '查看生成进度',
      version: 1,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.generation_status,
      parameters: z.object({ jobId: z.string().max(64).nullable(), shot: shotRef.nullable() }),
      label: () => '查看了生成进度',
      execute({ jobId, shot: ref }) {
        const jobs = host.jobs();
        if (jobId) {
          const job = jobs.find((item) => item.id === jobId);
          if (!job) throw new Error('没有找到这个版本');
          return { status: job.status === 'reconciling' ? 'unknown' : 'completed', data: { shot: job.shot, ...jobSummary(job),
            ...require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(job), audioReference: job.audioReference || null, resolution: job.resolution, prompt: job.prompt, aspectRatio: job.aspectRatio, durationSeconds: job.durationSeconds, seed: job.seed,
            connectionId: job.connectionId || null, videoProviderId: job.videoProviderId || null, videoInputMode: job.videoInputMode || null, videoReference: job.videoReference || null, additionalVideoReferences: job.additionalVideoReferences || [], additionalAudioReferences: job.additionalAudioReferences || [],
            references: (job.assetRefs || []).map(ref => ({ assetId: ref.assetId, versionId: ref.versionId, name: ref.name,
              version: ref.version, usage: ref.usage || 'general', role: ref.role || 'reference_image' })),
            upstreamMedia: (job.mediaInputs || []).map(media => ({ jobId: media.jobId, artifactId: media.artifactId, kind: media.kind, role: media.role || 'reference_image' })) } };
        }
        const list = ref ? shotJobs(host, resolveShot(project, ref)) : jobs.filter((job) => job.kind === 'video');
        return { status: 'completed', data: { versions: list.slice(0, JOB_LIMIT).map((job) => ({ shot: job.shot, ...jobSummary(job) })) } };
      },
    },
    {
      name: 'version_compare',
      title: '对比版本',
      version: 1,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.version_compare,
      parameters: z.object({
        shot: shotRef,
        a: z.string().max(64).nullable().describe(PARAMETER_DESCRIPTIONS['version_compare.a']),
        b: z.string().max(64).nullable().describe(PARAMETER_DESCRIPTIONS['version_compare.b']),
      }),
      label: ({ shot }) => `对比了「${resolveShot(project, shot).title}」的两个版本`,
      execute({ shot: ref, a, b }) {
        const shot = resolveShot(project, ref);
        const versions = shotJobs(host, shot);
        const find = (id) => { const job = versions.find((item) => item.id === id); if (!job) throw new Error(`${shot.shotNumber} 没有这个版本`); return job; };
        const newer = b ? find(b) : versions[0];
        if (!newer) throw new Error(`${shot.shotNumber} 还没有生成过版本`);
        const older = a ? find(a) : versions.find((job) => job.id === newer.parentJobId) || versions.find((job) => job.id !== newer.id && job.createdAt <= newer.createdAt);
        if (!older || older.id === newer.id) throw new Error(`${shot.shotNumber} 只有一个版本，没有可以对比的`);
        const number = (job) => versions.length - versions.indexOf(job);
        const side = (job) => ({ id: job.id, number: number(job), status: job.status, selected: Boolean(job.selected), createdAt: job.createdAt,
          changeNote: job.changeNote ? clip(job.changeNote, 400) : null });
        const differences = COMPARED.filter(({ field }) => (older[field] ?? null) !== (newer[field] ?? null)).map(({ field, name }) => ({ field: name,
          a: typeof older[field] === 'string' ? clip(older[field], 400) : older[field] ?? null, b: typeof newer[field] === 'string' ? clip(newer[field], 400) : newer[field] ?? null }));
        return { status: 'completed', data: { shot: shot.shotNumber, a: side(older), b: side(newer), lineage: lineage(versions, older, newer), differences } };
      },
    },
    {
      name: 'continuity_check',
      title: '检查连续性',
      version: 2,
      effect: 'read',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.continuity_check(CHECK_LIMIT),
      parameters: z.object({ shots: z.array(shotRef).min(1).max(CHECK_LIMIT).nullable() }),
      label: (_args, result) => {
        const data = result?.data;
        if (!data) return '检查了连续性';
        return data.findings.length ? `检查了 ${data.checked} 个镜头的连续性，发现 ${data.findings.length} 处需要留意` : `检查了 ${data.checked} 个镜头的连续性，参数上没有发现问题`;
      },
      execute({ shots: refs }) {
        const all = listShots(project);
        const picked = refs ? [...new Map(refs.map((ref) => resolveShot(project, ref)).map((shot) => [shot.id, shot])).values()]
          .sort((a, b) => all.findIndex((item) => item.id === a.id) - all.findIndex((item) => item.id === b.id)) : all;
        if (!picked.length) throw new Error('项目里还没有镜头');
        if (picked.length > CHECK_LIMIT) throw new Error(`镜头超过 ${CHECK_LIMIT} 个，请分批指定 shots 检查`);
        const workspace = readWorkspace(project);
        const rows = picked.map((shot) => {
          const config = shotVideoConfig(workspace, shot.id);
          return { number: shot.shotNumber, title: shot.title, description: clip(workspace.descriptions[shot.id], 160),
            video: config ? { prompt: clip(config.prompt, 160), aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds } : null };
        });
        const { project: settings } = readSettings(project);
        const values = Object.fromEntries(SETTING_KEYS.filter((key) => settings.values[key]).map((key) => [SETTING_LABELS[key], clip(settings.values[key], 400)]));
        const durations = rows.filter(row => row.video).map(row => row.video.durationSeconds);
        return { status: 'completed', data: { checked: rows.length, findings: continuityFindings(rows), shots: rows,
          timing: { plannedShots: durations.length, totalGenerationSeconds: durations.reduce((sum, value) => sum + value, 0),
            durations, uniformDuration: durations.length >= 3 && new Set(durations).size === 1 },
          settings: Object.keys(values).length ? { revision: settings.revision, values } : null,
          note: TOOL_RESULT_NOTES['continuity_check.data'] } };
      },
    },
    {
      name: 'generation_cancel',
      title: '取消生成',
      version: 1,
      effect: 'stop',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.generation_cancel,
      parameters: z.object({ jobId: z.string().min(1).max(64).describe(PARAMETER_DESCRIPTIONS['generation_cancel.jobId']) }),
      label: (_args, result) => result?.data?.localStopped ? `停止了 ${result.data.shot} 的本地等待，远端待核对`
        : result?.status === 'unknown' ? `已请求取消 ${result.data.shot}，远端还在确认` : `取消了 ${result?.data?.shot || ''} 的生成`,
      async execute({ jobId }) {
        const job = host.jobs().find((item) => item.id === jobId);
        if (!job) throw new Error('没有找到这个版本');
        if (!ACTIVE_JOBS.has(job.status)) throw new Error(`这个版本已经${JOB_ENDED[job.status] || '结束'}，不需要取消`);
        const after = await host.cancelJob(jobId);
        const cancelled = after?.status === 'cancelled';
        const localStopped = require('../shared/job-state.cjs').isLocallyStopped(after);
        return { status: cancelled ? 'completed' : 'unknown', data: { shot: job.shot, jobId, status: after?.status || job.status,
          localStopped, note: localStopped ? after.error : TOOL_RESULT_NOTES['generation_cancel.data'](cancelled) } };
      },
    },
    {
      name: 'memory_remember',
      title: '记住约定',
      version: 1,
      effect: 'write',
      undo: 'memory',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.memory_remember,
      parameters: z.object({
        scope: z.enum(['user', 'project']),
        text: z.string().min(1).max(200).describe(PARAMETER_DESCRIPTIONS['memory_remember.text']),
        replaces: z.string().max(8).nullable(),
      }),
      // Without an explicit request only a project item may be written, marked as inferred and never over what
      // the user said before: a preference follows the user into every project, so it needs their own words.
      unavailable: ({ scope, replaces }) => {
        if (scope === 'user' && !host.explicitMemory) return '用户这句话没有明确要求长期记住，个人偏好只在用户说“记住”“以后都”“我习惯”时记；这次的要求留在对话里即可';
        if (scope === 'user' && !host.userMemory) return '用户偏好存储不可用，这次只能记本项目的约定（scope 填 project）';
        if (replaces && !host.explicitMemory) return '用户没有明确要求时不能改写已有的记忆；需要改时先问用户';
        return null;
      },
      label: (_args, result) => result?.data?.existing ? '这条之前已经记住了'
        : `${result?.data?.via === 'learned' ? '从你的要求中记下（可撤销）' : '记下了'}：${result?.data?.text || ''}`,
      execute(args) {
        const item = host.remember(args);
        if (!item) throw new Error('这条没能记下来');
        return { status: 'completed', data: { text: item.text, existing: Boolean(item.existing), via: item.via || 'remember' } };
      },
    },
    {
      name: 'need_note',
      title: '记下需求类别',
      version: 1,
      effect: 'note',
      undo: null,
      cost: 'none',
      description: TOOL_DESCRIPTIONS.need_note,
      parameters: z.object({ category: z.string().min(2).max(16).describe(PARAMETER_DESCRIPTIONS['need_note.category']) }),
      unavailable: () => (host.noteNeed ? null : '需求计数不可用，这次不用记'),
      label: (_args, result) => `记下这类需求：${result?.data?.category || ''}（第 ${result?.data?.count || 1} 次）`,
      execute({ category }) {
        return { status: 'completed', data: host.noteNeed(category) };
      },
    },
    {
      name: 'plugin_read', title: '读取插件源码', label: ({ id, file }) => `读取插件 ${id}${file ? ` / ${file}` : ''}`,  version: 1, effect: 'read', undo: null, cost: 'none',
      description: '读取已有插件的 manifest、文件列表、测试错误和版本差异，或指定 file 读取单个源码文件，用于修改/修复后另存更高版本。id=template:screenwriter 可读取编剧工作室模板；id=local-task:latest 或 local-task:任务UUID 可读取当前项目已完成的本机构建文本产物（64KB以内），用于下一版插件资源；不会运行进程、读取宿主密钥或安装插件。',
      parameters: z.object({ id: z.string().min(1).max(80), version: z.string().nullable(), file: z.string().max(120).nullable() }),
      unavailable: () => host.readPlugin ? null : '插件源码不可用',
      async execute({ id, version, file }) {
        const source = await host.readPlugin(id, version);
        if (file !== null && !Object.hasOwn(source.files, file)) throw new Error('包内没有这个文件');
        return { status: 'completed', data: { manifest: source.manifest, files: Object.keys(source.files), test: source.test || null, preview: source.preview || null, changes: (source.changes || []).map(({ file, type }) => ({ file, type })), ...(file === null ? {} : { file, text: source.files[file] }) } };
      },
    },
    {
      name: 'plugin_draft',
      title: '起草插件',
      version: 1,
      effect: 'write',
      undo: 'plugin',
      cost: 'none',
      description: TOOL_DESCRIPTIONS.plugin_draft,
      parameters: z.object({
        manifest: z.string().min(2).max(40000).describe(PARAMETER_DESCRIPTIONS['plugin_draft.manifest']),
        files: z.string().min(2).max(300 * 1024).describe(PARAMETER_DESCRIPTIONS['plugin_draft.files']),
      }),
      unavailable: () => (host.draftPlugin ? null : '本地插件不可用，这次不能起草插件'),
      label: (_args, result) => {
        const plugin = result?.data;
        return `起草了插件「${plugin?.name || ''}」v${plugin?.version || ''}：测试 ${plugin?.passed ?? 0}/${plugin?.total ?? 0} 通过${plugin?.status === 'tested' ? '，等你安装' : ''}`;
      },
      async execute({ manifest, files }) {
        let value;
        try { value = JSON.parse(manifest); } catch { throw new Error('manifest 不是有效的 JSON 文本'); }
        const { plugin, examples } = await host.draftPlugin(value, JSON.parse(files));
        return { status: 'completed', data: {
          id: plugin.id, name: plugin.name, version: plugin.version, status: plugin.status, previous: plugin.previous,
          passed: plugin.test.passed, total: plugin.test.total, examples,
          note: TOOL_RESULT_NOTES['plugin_draft.data'](plugin.status === 'tested'),
        } };
      },
    },
  ];
  if (host.consultSpecialist) {
    for (const [role, title] of [['screenwriter', '编剧'], ['storyboard', '分镜']]) tools.push({
      name: `${role}_consult`, title: `请${title}做提案`, version: 1, effect: 'read', undo: null, cost: 'none',
      description: TOOL_DESCRIPTIONS.specialist(title),
      parameters: z.object({
        task: z.string().min(1).max(2000).describe(PARAMETER_DESCRIPTIONS['specialist.task']),
        scriptStart: z.number().int().min(0).max(200000).describe(PARAMETER_DESCRIPTIONS['specialist.scriptStart']),
        scriptLength: z.number().int().min(0).max(12000).describe(PARAMETER_DESCRIPTIONS['specialist.scriptLength']),
        shots: z.array(shotRef).max(8).nullable().describe(PARAMETER_DESCRIPTIONS['specialist.shots']),
        includeAttachments: z.boolean().describe(PARAMETER_DESCRIPTIONS['specialist.includeAttachments']),
      }),
      label: (_args, result) => `${title}${result?.data?.replayed ? '复用了已有提案' : '完成了提案'}，由主 Agent 核对`,
      execute: async args => ({ status: 'completed', data: await host.consultSpecialist(role, args) }),
    });
  }
  return tools;
}

class ToolUnavailableError extends Error {}

// Parses the arguments, runs the tool and returns its result. Throws on invalid input, an unavailable call or a
// failed tool; the caller turns that into a failed result the model can read. calls: the turn's completed write
// and paid calls by idempotency key; a repeat returns the recorded result marked replayed. A write that runs
// forgets the earlier results, since the same call may now mean something else (a shot changed back).
async function runTool(tool, args, calls = null) {
  const parsed = tool.parameters.parse(args ?? {});
  const reason = tool.unavailable?.(parsed) || null;
  if (reason) throw new ToolUnavailableError(reason);
  const key = tool.effect === 'read' ? null : idempotencyKey(tool, parsed);
  if (key && calls?.has(key)) return { ...calls.get(key), replayed: true };
  const output = await tool.execute(parsed);
  const result = { status: output?.status || 'completed', data: output?.data ?? null };
  if (tool.effect === 'write') calls?.clear();
  if (key) calls?.set(key, result);
  return result;
}

// Whether the user's own message asks for something to be kept long-term ("记住", "以后都", "我习惯"). Only
// then is a memory written as told; anything else the Agent keeps is its inference and is marked as such.
// "以后再说" is not one, so "以后" needs 都/一律/统一 after it.
const EXPLICIT_MEMORY = /记住|记下来|别忘了|(以后|今后|往后).{0,12}(都|一律|统一)|从今以后|从现在起|每次都|我习惯|我一般都|我通常|我总是/;
const explicitMemoryRequest = (message) => EXPLICIT_MEMORY.test(String(message || ''));

// Parsed arguments keep the schema's field order, so equal calls give equal keys.
const idempotencyKey = (tool, parsed) => `${tool.name}@${tool.version}:${JSON.stringify(parsed)}`;

// What each tool is, without its implementation: for the event log, tests and later the plugin loader.
const describeTool = ({ name, title, version, effect, undo, cost }) => ({ name, title, version, effect, undo, cost });

module.exports = { createAgentTools, runTool, describeTool, idempotencyKey, explicitMemoryRequest, ToolUnavailableError, resolveShot, PREPARE_LIMIT, SCRIPT_READ_LIMIT, SCRIPT_EDIT_LIMIT, CHECK_LIMIT };

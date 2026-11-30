const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require("node:crypto");
const { openDatabase } = require("./project-store.cjs");
const { normalizeSettingsSnapshot } = require("./playbook-store.cjs");
const { recordAdoption, recordFailure } = require("./memory-store.cjs");
const { assertCostWithinBudget } = require('./video-pricing.cjs');
const { promoteGeneratedImageArtifact } = require('./asset-reference-library.cjs');
const { queueSettingsSchema, readQueueSettings, reservations, assertReservations,
  reserveBudgetEntry, budgetBilling, seedBudgetJobs, cumulativeState, assertCumulativeBudget } = require('./queue-settings.cjs');
const {
  GenerationProviderError,
  assertSafeResult,
  createDemoProvider,
  normalizeProgressUpdate,
  normalizeProvider,
  publicProviderInfo,
  safeDiagnosticDetails,
  safeMessage,
} = require("./generation-provider.cjs");

const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const queues = new Set();
const providerCooldowns = new Map();
const { operationError, systemErrorCode } = require('./operation-error.cjs');
const { createQueueOutcomeStore } = require('./queue-outcome-store.cjs');
const { hasVolatileMediaResults, hasVolatileMediaResult, clearVolatileMediaResult } = require('./media-result-store.cjs');

function writeTargets(input) {
  const targets = [];
  if (input.nodeId) targets.push(`node:${input.nodeId}`);
  if (input.assetTarget) targets.push(`asset:${input.assetTarget.entityId}:${input.assetTarget.view}`);
  if (!targets.length) targets.push(`shot:${input.shotId || input.shot}:${input.kind}`);
  return targets;
}

function wakeQueues(except) {
  for (const queue of queues) if (queue !== except && !queue.stopped) queueMicrotask(() => queue.kick());
}

function normalizeAssetRefs(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50) throw new Error("资产版本引用无效");
  const seen = new Map();
  const versions = new Set();
  return value.map((item) => {
    const image = item?.image == null ? null : item.image;
    const imageMimes = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
    const validImage = image === null || (typeof image === "object" &&
      ["png", "jpeg", "webp"].includes(image.format) &&
      image.mimeType === imageMimes[image.format] &&
      Number.isInteger(image.width) && image.width > 0 && image.width <= 16384 &&
      Number.isInteger(image.height) && image.height > 0 && image.height <= 16384 &&
      image.width * image.height <= 100_000_000 &&
      Number.isSafeInteger(image.sizeBytes) && image.sizeBytes > 0 && image.sizeBytes <= 25 * 1024 * 1024 &&
      /^[\da-f]{64}$/i.test(image.sha256 || ""));
    if (!item || !UUID_PATTERN.test(item.assetId) || !UUID_PATTERN.test(item.versionId) ||
        !["character", "scene", "prop", "effect", "reference"].includes(item.type) ||
        (item.usage !== undefined && !["general", "subject", "identity", "scene", "composition", "style"].includes(item.usage)) ||
        typeof item.name !== "string" || !item.name.trim() || item.name.length > 80 ||
        !Number.isInteger(item.version) || item.version < 1 || item.version > 1000 ||
        typeof item.continuityNote !== "string" || item.continuityNote.length > 1000 ||
        typeof item.locked !== "boolean" || !validImage || versions.has(item.versionId) ||
        (seen.has(item.assetId) && !(['first_frame', 'last_frame'].includes(item.role) &&
          ['first_frame', 'last_frame'].includes(seen.get(item.assetId)) && item.role !== seen.get(item.assetId)))) {
      throw new Error("资产版本引用无效");
    }
    seen.set(item.assetId, item.role);
    versions.add(item.versionId);
    if (item.role !== undefined && !['reference_image', 'first_frame', 'last_frame'].includes(item.role)) throw new Error('参考图用途无效');
    return {
      assetId: item.assetId,
      versionId: item.versionId,
      usage: item.usage || "general",
      type: item.type,
      name: item.name.trim(),
      version: item.version,
      continuityNote: item.continuityNote.trim(),
      locked: item.locked,
      image: image ? {
        format: image.format, mimeType: image.mimeType, width: image.width, height: image.height,
        sizeBytes: image.sizeBytes, sha256: image.sha256.toLowerCase(),
      } : null,
      ...(item.role ? { role: item.role } : {}),
    };
  }).sort((left, right) => left.assetId.localeCompare(right.assetId) || left.versionId.localeCompare(right.versionId));
}

function normalizeMediaInputs(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 30) throw new Error("上游媒体输入无效");
  const seen = new Set();
  return value.map((item) => {
    if (!item || typeof item.sourceNodeId !== "string" || !/^[\w:-]{1,128}$/.test(item.sourceNodeId) ||
        !UUID_PATTERN.test(item.artifactId || "") || !UUID_PATTERN.test(item.jobId || "") || item.kind !== "image" ||
        !["image/png", "image/jpeg", "image/webp"].includes(item.mimeType) ||
        !Number.isInteger(item.width) || item.width < 1 || item.width > 16384 ||
        !Number.isInteger(item.height) || item.height < 1 || item.height > 16384 || item.width * item.height > 100_000_000 ||
        !Number.isSafeInteger(item.sizeBytes) || item.sizeBytes < 1 || item.sizeBytes > 50 * 1024 * 1024 ||
        !/^[\da-f]{64}$/i.test(item.sha256 || "") || typeof item.sourcePort !== "string" ||
        !/^[\w:-]{1,80}$/.test(item.sourcePort) || typeof item.targetPort !== "string" ||
        !/^[\w:-]{1,80}$/.test(item.targetPort) || seen.has(item.sourceNodeId)) {
      throw new Error("上游媒体输入无效");
    }
    seen.add(item.sourceNodeId);
    if (item.role !== undefined && !['reference_image', 'first_frame', 'last_frame'].includes(item.role)) throw new Error('上游图片用途无效');
    return {
      sourceNodeId: item.sourceNodeId, artifactId: item.artifactId, jobId: item.jobId, kind: "image",
      mimeType: item.mimeType, width: item.width, height: item.height, sizeBytes: item.sizeBytes,
      sha256: item.sha256.toLowerCase(), sourcePort: item.sourcePort, targetPort: item.targetPort,
      ...(item.role ? { role: item.role } : {}),
    };
  }).sort((left, right) => left.sourceNodeId.localeCompare(right.sourceNodeId));
}

function normalizeInput(input, { validateFrames = true } = {}) {
  const scope = input?.scope || "shot";
  const projectImage = scope === "project" && input?.kind === "image";
  if (!input || !["image", "video", "audio"].includes(input.kind) || !["shot", "project"].includes(scope) ||
      (scope === "project" && !projectImage) ||
      typeof input.shot !== "string" || (projectImage ? input.shot !== "PROJECT" : !/^S\d{1,6}$/.test(input.shot)) ||
      typeof input.script !== "string" || !input.script.trim() || input.script.length > 200000) {
    throw new Error("任务需要有效镜头、生成类型及最多20万字符的剧本");
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const model = typeof input.model === "string" ? input.model.trim() : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const aspectRatio = input.aspectRatio || "16:9";
  const durationSeconds = input.durationSeconds ?? 8;
  const resolution = input.resolution ?? null;
  if (resolution !== null && !['480p', '720p', '768p', '1080p', '2k', '4k'].includes(resolution)) throw new Error('视频分辨率无效');
  const seed = input.seed === "" || input.seed == null ? null : Number(input.seed);
  const shotId = input.shotId == null ? null : input.shotId;
  const parentJobId = input.parentJobId == null ? null : input.parentJobId;
  const changeNote = typeof input.changeNote === "string" ? input.changeNote.trim() : "";
  const nodeId = input.nodeId || null;
  const configId = input.configId || null;
  const configRevision = input.configRevision ?? null;
  const settingSnapshot = input.settingSnapshot == null ? null : normalizeSettingsSnapshot(input.settingSnapshot);
  const playbookSource = input.playbookSource == null ? null : input.playbookSource;
  const scriptRange = input.scriptRange == null ? null : input.scriptRange;
  if ([nodeId, configId].some((value) => value !== null && (typeof value !== 'string' || !/^[\w:-]{1,128}$/.test(value))) ||
      (configRevision !== null && (!Number.isSafeInteger(configRevision) || configRevision < 0))) throw new Error('生成来源无效');
  if (playbookSource && (typeof playbookSource !== "object" || !["preset", "recipe"].includes(playbookSource.kind) ||
      !UUID_PATTERN.test(playbookSource.itemId || "") || (playbookSource.sourceJobId !== null && !UUID_PATTERN.test(playbookSource.sourceJobId || "")))) {
    throw new Error("配方来源无效");
  }
  if (name.length > 120 || model.length > 120 || /[\u0000-\u001f\u007f]/.test(name + model) ||
      prompt.length > 4000 || !["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"].includes(aspectRatio) ||
      !Number.isInteger(durationSeconds) || durationSeconds < 2 || durationSeconds > 30 ||
      (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed > 2147483647)) ||
      (shotId !== null && (typeof shotId !== "string" || !UUID_PATTERN.test(shotId))) ||
      (parentJobId !== null && (typeof parentJobId !== "string" || !UUID_PATTERN.test(parentJobId))) ||
      changeNote.length > 2000 || (parentJobId !== null && !changeNote) || (parentJobId === null && changeNote) ||
      (scriptRange !== null && (!scriptRange || !Number.isSafeInteger(scriptRange.start) || !Number.isSafeInteger(scriptRange.end) || scriptRange.start < 0 || scriptRange.end <= scriptRange.start || scriptRange.end > input.script.length)) ||
      (projectImage && (shotId !== null || configId !== null || configRevision !== null || scriptRange !== null || parentJobId !== null || changeNote))) {
    throw new Error("生成配置无效");
  }
  const assetRefs = normalizeAssetRefs(input.assetRefs);
  const mediaInputs = normalizeMediaInputs(input.mediaInputs);
  const videoReference = input.videoReference == null ? null : require('./video-reference.cjs').videoReferenceSchema.parse(input.videoReference);
  const additionalVideoReferences = require('zod').z.array(require('./video-reference.cjs').videoReferenceSchema).max(9).parse(input.additionalVideoReferences || []);
  if ((videoReference || additionalVideoReferences.length) && input.kind !== 'video') throw new Error('输入视频仅用于视频生成');
  const voice = input.kind === 'audio' ? require('./audio-library.cjs').voiceSnapshotSchema.parse(input.voice) : null;
  const audioReference = input.audioReference ? require('./audio-library.cjs').audioReferenceSchema.parse(input.audioReference) : null;
  const additionalAudioReferences = require('zod').z.array(require('./audio-library.cjs').audioReferenceSchema).max(9).parse(input.additionalAudioReferences || []);
  require('../shared/video-reference-inputs.cjs').assertUniqueReferences({videoReference,additionalVideoReferences,audioReference,additionalAudioReferences});
  if ((audioReference || additionalAudioReferences.length) && input.kind !== 'video') throw new Error('声音参考仅用于视频生成');
  const audioOffsetSeconds = input.audioOffsetSeconds ?? 0;
  if (!Number.isFinite(audioOffsetSeconds) || audioOffsetSeconds < 0 || audioOffsetSeconds > 20) throw new Error('配音起点无效');
  if (input.kind === 'audio' && (!prompt || assetRefs.length)) throw new Error('配音需要台词文本，不能发送图片参考');
  if (input.candidateIndex !== undefined && (!Number.isInteger(input.candidateIndex) || input.candidateIndex < 0 || input.candidateIndex > 3)) throw new Error('候选编号无效');
  const videoInputMode = require('../shared/creation-options.cjs').creationOptions.shape.videoInputMode.parse(input.videoInputMode);
  if (videoInputMode === 'video' && !videoReference) throw new Error('请选择输入视频');
  if (validateFrames) require('../shared/creation-options.cjs').validateReferenceRoles({ kind: input.kind, assetRefs, mediaInputs, videoInputMode });
  if (projectImage && mediaInputs.length) throw new Error("项目图片只能引用已采用的项目资产");
  const assetTarget = input.assetTarget ? require('../shared/production-assets.cjs').assetSnapshotSchema.parse(input.assetTarget) : null;
  const providerId = input.providerId || (input.videoProviderId ? require('../shared/video-services.cjs').runtimeVideoProviderId(input.videoProviderId) : null);
  if (providerId && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(providerId)) throw new Error('生成服务编号无效');
  if (assetTarget && !projectImage) throw new Error('资产生成必须是项目图片任务');
  if (input.kind !== "video" && mediaInputs.length) throw new Error("只有视频任务可以接收上游图片");
  const controls = require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(input);
  if(input.kind !== 'video' && Object.keys(controls).length)throw new Error('视频生成控制只能用于视频节点');
  return { ...controls, scope, name, model, kind: input.kind, shot: input.shot, shotId, script: input.script, scriptRange: scriptRange ? { start: scriptRange.start, end: scriptRange.end } : null, prompt, aspectRatio, durationSeconds, seed, resolution,
    parentJobId, changeNote, assetRefs, mediaInputs, ...(videoReference ? { videoReference } : {}), ...(additionalVideoReferences.length ? {additionalVideoReferences} : {}), nodeId, configId, configRevision, settingSnapshot,
    ...(providerId ? { providerId } : {}),
    ...(videoInputMode ? { videoInputMode } : {}),
    playbookSource: playbookSource ? { itemId: playbookSource.itemId, kind: playbookSource.kind, sourceJobId: playbookSource.sourceJobId } : null,
    ...(input.candidateIndex === undefined ? {} : { candidateIndex: input.candidateIndex }),
    ...(voice ? { voice, audioOffsetSeconds } : {}), ...(audioReference ? { audioReference } : {}), ...(additionalAudioReferences.length ? {additionalAudioReferences} : {}), ...(assetTarget ? { assetTarget } : {}) };
}

const fingerprint = (input) => {
  const normalized = normalizeInput(input);
  const generationInput = {
    ...normalized,
    assetRefs: normalized.assetRefs.map(({ locked: _locked, ...reference }) => reference),
  };
  return createHash("sha256").update(JSON.stringify(generationInput)).digest("hex");
};

class JobQueue {
  constructor(project, { provider, providers, defaultVideoProviderId, defaultProviderIds = {}, allowDemoGeneration = true, assertCreate = () => {}, onChange = () => {} } = {}) {
    this.project = project;
    this.allowDemoGeneration = allowDemoGeneration;
    this.assertCreate = assertCreate;
    this.onChange = () => { try { onChange(); } catch {} };
    const fallback = createDemoProvider();
    this.providers = new Map([["image", fallback], ["video", fallback], ['audio', fallback]]);
    const configured = providers === undefined ? [normalizeProvider(provider)]
      : Array.isArray(providers) ? providers.map((item) => normalizeProvider(item)) : [];
    for (const candidate of configured) {
      for (const kind of candidate.kinds) this.providers.set(kind, candidate);
    }
    this.providersById = new Map([fallback, ...configured].map((item) => [item.id, item]));
    if (defaultVideoProviderId) this.providers.set('video', this.providersById.get(defaultVideoProviderId) || fallback);
    for (const kind of ['image', 'video', 'audio']) if (defaultProviderIds[kind]) this.providers.set(kind, this.providersById.get(defaultProviderIds[kind]) || fallback);
    this.active = new Map();
    this.cancelling = new Set();
    this.reconciliationAttempts = new Set();
    this.stopped = false;
    this.error = null;
    this.outcomeStore = createQueueOutcomeStore(project);
    this.pendingOutcomes = new Map();
    this.volatileOutcomes = new Set();
    this.journalBlocked = false;
    try { for (const value of this.outcomeStore.readAll()) this.pendingOutcomes.set(value.id, value); }
    catch (error) { this.journalBlocked = true; this.error = operationError(error, '任务恢复记录无法读取，已暂停新任务；请保留记录并检查磁盘'); }
    this.transactionDb = null;
    this.wakeTimer = null;
    this.withDb((db) => {
      db.transaction(() => {
        const now = new Date().toISOString();
        db.prepare(`UPDATE generation_jobs SET status = 'reconciling', provider_status = 'unknown', error_code = 'unknown',
          retryable = 0, error_message = ?, updated_at = ? WHERE project_id = ? AND execution_location = 'remote' AND status = 'running'`)
          .run("远端任务状态待核对，当前不会自动重复提交", now, project.id);
        db.prepare(`UPDATE generation_jobs SET status = 'failed', provider_status = 'interrupted', error_code = 'unknown',
          retryable = 1, error_message = ?, updated_at = ? WHERE project_id = ? AND execution_location = 'local' AND status = 'running'`)
          .run("应用运行被中断，请手动重试", now, project.id);
        const recovered = db.prepare(`SELECT jobs.id, artifacts.id AS artifactId
          FROM generation_jobs jobs JOIN generation_artifacts artifacts ON artifacts.job_id = jobs.id
          WHERE jobs.project_id = ? AND jobs.status = 'reconciling' AND artifacts.source_type = 'generated'
          ORDER BY artifacts.created_at`).all(project.id);
        for (const item of recovered) {
          db.prepare(`UPDATE generation_jobs SET status = 'succeeded', provider_status = 'succeeded', progress = 1,
            result_json = coalesce(result_json, ?), error_code = NULL, error_message = NULL, retryable = 0,
            completed_at = coalesce(completed_at, ?), updated_at = ? WHERE id = ? AND project_id = ? AND status = 'reconciling'`)
            .run(JSON.stringify({ state: "succeeded", artifactId: item.artifactId, recovered: true }), now, now, item.id, project.id);
        }
        for (const row of db.prepare('SELECT provider, until_ms FROM generation_provider_cooldowns WHERE project_id = ?').all(project.id)) {
          providerCooldowns.set(row.provider, Math.max(providerCooldowns.get(row.provider) || 0, row.until_ms));
        }
        seedBudgetJobs(db, project.id, readQueueSettings(db, project.id));
      })();
    });
  }

  refreshProviders(providers, defaultProviderIds) {
    const fallback = createDemoProvider(), configured = providers.map(normalizeProvider);
    this.providersById = new Map([fallback, ...configured].map(provider => [provider.id, provider]));
    this.providers = new Map(['image', 'video', 'audio'].map(kind => [kind, this.providersById.get(defaultProviderIds[kind]) || fallback]));
    this.onChange();
    this.kick();
    return this;
  }

  providerFor(kind, input) {
    if (!this.providers.has(kind)) throw new Error("生成类型无效");
    const selectedConnection = input?.connectionId ? [...this.providersById.values()].find(provider => provider.connectionId === input.connectionId && provider.kinds.includes(kind)) : null;
    if (input?.connectionId && !selectedConnection) throw new Error('所选配置尚未启用或密钥不可用，请打开模型设置');
    if (selectedConnection && input?.providerId && input.providerId !== selectedConnection.id) throw new Error('生成配置与服务不匹配');
    let videoId = null;
    if (!selectedConnection && !input?.providerId && kind === 'video' && input?.videoProviderId) {
      const supplierId = require('../shared/video-services.cjs').runtimeVideoProviderId(input.videoProviderId);
      const matches = [...this.providersById.values()].filter(provider => (provider.supplierId || provider.id) === supplierId && provider.kinds.includes(kind));
      const current = this.providers.get(kind);
      videoId = matches.find(provider => provider.id === current.id)?.id || (matches.length === 1 ? matches[0].id : supplierId);
    }
    const id = input?.providerId || selectedConnection?.id || videoId;
    if (id) {
      const provider = this.providersById.get(id);
      if (!provider?.kinds.includes(kind)) throw new Error('所选生成服务尚未配置或密钥不可用，请打开模型设置');
      return provider;
    }
    return this.providers.get(kind);
  }

  info(kind, input) {
    const caps = kind === 'video' ? require('../shared/video-services.cjs').videoCapabilities((this.providerFor(kind,input).supplierId || this.providerFor(kind,input).id).replace(/-video$/, ''), input?.model || this.providerFor(kind,input).model) : null;
    if (require('../shared/video-reference-inputs.cjs').videoReferencesFor(input).length && !caps?.videoInput) throw new Error('当前视频服务尚未接入视频输入');
    if (require('../shared/video-reference-inputs.cjs').audioReferencesFor(input).length && !caps?.audioReference) throw new Error('所选视频模型不支持声音参考');
    if (kind) return publicProviderInfo(this.providerFor(kind, input), input);
    const image = this.providerFor("image");
    const video = this.providerFor("video");
    const audio = this.providerFor('audio');
    if (image.id === video.id && image.model === video.model && audio.id === image.id) return publicProviderInfo(image);
    return {
      id: "capability-router",
      displayName: "按生成类型选择",
      model: `图片 ${image.model} / 视频 ${video.model} / 配音 ${audio.model}`,
      sourceType: image.realGeneration || video.realGeneration || audio.realGeneration ? "generated" : "demo",
      executionLocation: image.executionLocation === "remote" || video.executionLocation === "remote" || audio.executionLocation === 'remote' ? "remote" : "local",
      realGeneration: image.realGeneration || video.realGeneration || audio.realGeneration,
      sendsAssets: image.sendsAssets || video.sendsAssets,
      kinds: ["image", "video", "audio"],
      cost: { mode: [image, video, audio].every(provider => provider.cost.mode === 'none') ? "none" : "unknown", amount: null, currency: null },
    };
  }

  connectionInfo(kind, routing) {
    return publicProviderInfo(this.providerFor(kind, routing));
  }

  generationServices() {
    return [...this.providersById.values()].filter(provider => this.allowDemoGeneration || provider.sourceType !== 'demo').flatMap(provider => provider.kinds.map(kind => ({
      id: provider.id, connectionId: provider.connectionId || null, kind, name: provider.displayName,
      providerId: (provider.supplierId || provider.id).replace(/-(?:image|video|audio)$/, ''),
      protocol: provider.protocol || null, model: provider.model, models: provider.models || [provider.model],
      resolution: provider.resolution || null, default: this.providerFor(kind).id === provider.id,
      ...(kind === 'video' ? { modelCapabilities: (provider.models || [provider.model]).map(model => require('../shared/video-services.cjs').videoCapabilities((provider.supplierId || provider.id).replace(/-video$/, ''), model, provider.resolution)), videoInputModels: (provider.models || [provider.model]).filter(model => require('../shared/video-services.cjs').videoInputSupported((provider.supplierId || provider.id).replace(/-video$/, ''), model)) } : {}),
    })));
  }

  videoServices() {
    return [...this.providersById.values()].filter(provider => provider.kinds.includes('video') && (this.allowDemoGeneration || provider.sourceType !== 'demo')).map(provider => ({
      id: provider.id, providerId: provider.id === 'local-demo' ? provider.id : (provider.supplierId || provider.id).replace(/-video$/, ''),
      name: provider.displayName, model: provider.model, resolution: provider.resolution || null,
      default: this.providerFor('video').id === provider.id,
      connectionId: provider.connectionId || null,
      models: provider.models || require('../shared/video-services.cjs').videoServices[(provider.supplierId || provider.id).replace(/-video$/, '')]?.suggestions || [provider.model],
    }));
  }

  releaseUnknown(input) {
    if (!this.flushOutcomes()) throw new Error(this.error || '原任务结果尚未保存，请先恢复本地存储');
    if (hasVolatileMediaResult(this.project, input?.id)) throw new Error('原任务结果仍在内存中，请修复磁盘后使用“恢复原任务”，暂不能解除重提限制');
    if (!input || input.acceptDuplicateCharge !== true || typeof input.id !== 'string') throw new Error('需要明确接受远端结果未知及重复计费风险');
    this.withDb(db => {
      const timestamp = new Date().toISOString();
      const result = db.prepare(`UPDATE generation_jobs SET status = 'cancelled', provider_status = 'released_unknown',
        retryable = 0, error_message = '本地已停止；用户接受重复计费风险并解除重提限制，原远端结果及费用仍未知',
        completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'reconciling' AND provider_status = 'stopped_unknown'`)
        .run(timestamp, timestamp, input.id, this.project.id);
      if (!result.changes) throw new Error('只有已本地停止的未知任务可解除重提限制');
    });
    wakeQueues();
    return { released: true };
  }

  isBusy(kind) {
    return this.withDb((db) => Boolean(db.prepare(`SELECT 1 FROM generation_jobs
      WHERE project_id = ? AND status IN ('queued', 'running', 'reconciling')
      AND (? IS NULL OR json_extract(input_json, '$.kind') = ?) LIMIT 1`).get(this.project.id, kind || null, kind || null)));
  }

  isExecuting(kind) {
    if (!kind) return Boolean(this.active.size || this.cancelling.size);
    return [...this.active.values(), ...this.cancelling].some((item) => item.kind === kind);
  }

  mapRow(row) {
    const pending = this.pendingOutcomes.get(row.id);
    const { input_json, result_json, diagnostic_json, selected_at, retryable, hasReceipt: _hasReceipt, ...summary } = row;
    const source = normalizeInput(JSON.parse(input_json));
    return {
      ...summary,
      canRecover: !pending && row.status === 'reconciling' && Boolean(this.providersById.get(row.provider)?.reconcile) && Boolean(row.providerJobId ||
        (this.providersById.get(row.provider)?.reconcileWithoutTaskId && UUID_PATTERN.test(row.id) &&
          (fs.existsSync(path.join(this.project.rootPath, '.donocraft/media-results', `${row.id}.bin`)) || row.hasReceipt || hasVolatileMediaResult(this.project, row.id)))),
      recovering: Boolean(this.active.get(row.id)?.recovering),
      lastFailure: pending && (pending.failure || pending.warnings?.length) ? { ...(pending.failure || pending.warnings.at(-1)), at: pending.at, attempt: pending.attempt } : diagnostic_json ? JSON.parse(diagnostic_json) : null,
      ...source,
      model: row.model,
      shotId: row.shotId || source.shotId,
      retryable: Boolean(retryable),
      selected: Boolean(selected_at),
      demo: row.sourceType === "demo",
      realGeneration: row.sourceType === "generated",
      result: result_json ? JSON.parse(result_json) : null,
      costEstimate: JSON.parse(input_json).costEstimate || null,
    };
  }

  withDb(operation) {
    if (this.transactionDb) return operation(this.transactionDb);
    const db = openDatabase(this.project.rootPath);
    try {
      if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(this.project.id)) throw new Error("项目数据库不匹配");
      return operation(db);
    } finally { db.close(); }
  }

  settings() {
    return this.withDb(db => { const settings = readQueueSettings(db, this.project.id); return { ...settings, cumulative: cumulativeState(db, this.project.id, settings), reserved: reservations(db, this.project.id),
      providers: [...this.providersById.values()].map(provider => ({ id: provider.id, name: provider.displayName,
        concurrency: provider.maxConcurrency, pausedUntil: (providerCooldowns.get(provider.id) || 0) > Date.now()
          ? new Date(providerCooldowns.get(provider.id)).toISOString() : null })) }; });
  }

  saveSettings(input) {
    const parsed = queueSettingsSchema.parse(input);
    this.withDb(db => db.transaction(() => {
      const previous = readQueueSettings(db, this.project.id);
      const settings = { ...parsed, cumulativeBudgetStartedAt: previous.cumulativeBudgetStartedAt
        || (parsed.cumulativeBudget !== null ? new Date().toISOString() : null) };
      const before = cumulativeState(db, this.project.id, previous);
      if (settings.currency !== previous.currency && (before.total > 0 || before.unknownCount)) throw new Error('已有累计费用，不能更换预算币种');
      seedBudgetJobs(db, this.project.id, settings);
      assertReservations(settings, reservations(db, this.project.id));
      // Persist protection even when old remote fees are unknown. Submission stays
      // blocked by assertCumulativeBudget until those fees can be reconciled.
      if (cumulativeState(db, this.project.id, settings).exceeded) assertCumulativeBudget(db, this.project.id, settings);
      db.prepare(`INSERT INTO generation_queue_settings (project_id, payload_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
        .run(this.project.id, JSON.stringify(settings), new Date().toISOString());
    })());
    this.kick();
    return this.settings();
  }

  assertBudget(quotes) {
    this.withDb(db => assertCumulativeBudget(db, this.project.id, readQueueSettings(db, this.project.id), Array.isArray(quotes) ? quotes : [quotes]));
  }

  batch(operation) {
    if (this.transactionDb) throw new Error('任务批次不能嵌套');
    if (!this.flushOutcomes()) throw new Error(this.error || '原任务记录尚未保存，请先修复本地存储');
    const result = this.withDb(db => db.transaction(() => {
      if (this.transactionDb) throw new Error('任务批次不能嵌套');
      this.transactionDb = db;
      try { return operation(db); } finally { this.transactionDb = null; }
    })());
    this.kick();
    return result;
  }

  enqueueBatch(entries) {
    if (!Array.isArray(entries) || !entries.length || entries.length > 20) throw new Error('批量任务数量无效');
    return this.batch(() => entries.map(entry => this.enqueueDetailed(entry.input, entry.context)));
  }

  list(input) {
    const selected = input ? this.providerFor(input.kind, input) : null;
    const hash = input ? fingerprint({ ...input, providerId: selected.id, resolution: input.resolution || selected.resolution || null }) : null;
    return this.withDb((db) => db.prepare(`SELECT id, status, attempts, error_message AS error, error_code AS errorCode,
      created_at AS createdAt, updated_at AS updatedAt, input_json, result_json, selected_at,
      shot_id AS shotId, workflow_run_id AS workflowRunId, agent_run_id AS agentRunId, provider, model, source_type AS sourceType, execution_location AS executionLocation,
      provider_job_id AS providerJobId, provider_status AS providerStatus, progress, submitted_at AS submittedAt,
      completed_at AS completedAt, retryable,
      (SELECT json_object('code', d.code, 'message', d.message, 'details', json(d.details_json), 'at', d.created_at, 'attempt', d.attempt)
        FROM generation_job_diagnostics d WHERE d.project_id = generation_jobs.project_id AND d.job_id = generation_jobs.id ORDER BY d.id DESC LIMIT 1) AS diagnostic_json,
      EXISTS(SELECT 1 FROM generation_result_receipts r WHERE r.project_id = generation_jobs.project_id AND r.job_id = generation_jobs.id) AS hasReceipt,
      (SELECT count(*) FROM generation_artifacts artifacts WHERE artifacts.job_id = generation_jobs.id) AS artifactCount,
      (SELECT id FROM generation_artifacts artifacts WHERE artifacts.job_id = generation_jobs.id LIMIT 1) AS artifactId
      FROM generation_jobs WHERE project_id = ?
      AND (? IS NULL OR input_hash = ?) ORDER BY created_at DESC, rowid DESC`)
      .all(this.project.id, hash, hash).map((row) => this.mapRow(row)));
  }

  versions(kind, shot) {
    if (!["image", "video", 'audio'].includes(kind) || typeof shot !== "string" || (!(shot === "PROJECT" && kind === "image") && !/^S\d{1,6}$/.test(shot))) throw new Error("无效镜头");
    return this.withDb((db) => db.prepare(`SELECT id, status, attempts, error_message AS error, error_code AS errorCode,
      created_at AS createdAt, updated_at AS updatedAt, input_json, result_json, selected_at,
      shot_id AS shotId, workflow_run_id AS workflowRunId, agent_run_id AS agentRunId, provider, model, source_type AS sourceType, execution_location AS executionLocation,
      provider_job_id AS providerJobId, provider_status AS providerStatus, progress, submitted_at AS submittedAt,
      completed_at AS completedAt, retryable,
      (SELECT json_object('code', d.code, 'message', d.message, 'details', json(d.details_json), 'at', d.created_at, 'attempt', d.attempt)
        FROM generation_job_diagnostics d WHERE d.project_id = generation_jobs.project_id AND d.job_id = generation_jobs.id ORDER BY d.id DESC LIMIT 1) AS diagnostic_json,
      EXISTS(SELECT 1 FROM generation_result_receipts r WHERE r.project_id = generation_jobs.project_id AND r.job_id = generation_jobs.id) AS hasReceipt,
      (SELECT count(*) FROM generation_artifacts artifacts WHERE artifacts.job_id = generation_jobs.id) AS artifactCount,
      (SELECT id FROM generation_artifacts artifacts WHERE artifacts.job_id = generation_jobs.id LIMIT 1) AS artifactId
      FROM generation_jobs WHERE project_id = ? AND json_extract(input_json, '$.kind') = ?
      AND json_extract(input_json, '$.shot') = ? ORDER BY created_at DESC, rowid DESC`)
      .all(this.project.id, kind, shot).map((row) => this.mapRow(row)));
  }

  input(id) {
    return this.withDb((db) => {
      const row = db.prepare(`SELECT input_json FROM generation_jobs
        WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!row) throw new Error("任务不存在或不属于当前项目");
      return normalizeInput(JSON.parse(row.input_json));
    });
  }

  select(id) {
    return this.withDb((db) => db.transaction(() => {
      const job = db.prepare(`SELECT input_json, status, source_type, shot_id FROM generation_jobs WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!job || job.status !== "succeeded") throw new Error("只能选定已完成版本");
      const input = normalizeInput(JSON.parse(job.input_json));
      if (input.kind === 'video' && job.source_type === 'generated') {
        const artifacts = db.prepare('SELECT id FROM generation_artifacts WHERE job_id = ? AND project_id = ?').all(id, this.project.id);
        if (artifacts.length !== 1) throw new Error('请明确选择一个实际视频产物');
        require('./adopt-artifact.cjs').adoptArtifact(db, this.project.id, artifacts[0].id);
        return;
      }
      if (input.kind === 'image' && job.source_type === 'generated') {
        const artifacts = db.prepare('SELECT id FROM generation_artifacts WHERE job_id = ? AND project_id = ? AND kind = \'image\'').all(id, this.project.id);
        if (artifacts.length !== 1) throw new Error('图片缺少唯一生成产物');
        promoteGeneratedImageArtifact(db, this.project, artifacts[0].id);
      }
      if (input.assetTarget) {
        db.prepare(`UPDATE generation_jobs SET selected_at = NULL WHERE project_id = ?
          AND json_extract(input_json, '$.assetTarget.entityId') = ? AND json_extract(input_json, '$.assetTarget.view') = ?`)
          .run(this.project.id, input.assetTarget.entityId, input.assetTarget.view);
      } else if (input.scope === 'project' && input.nodeId) {
        db.prepare(`UPDATE generation_jobs SET selected_at = NULL WHERE project_id = ? AND json_extract(input_json, '$.nodeId') = ?
          AND json_extract(input_json, '$.assetTarget') IS NULL`).run(this.project.id, input.nodeId);
      } else db.prepare(`UPDATE generation_jobs SET selected_at = NULL WHERE project_id = ?
        AND json_extract(input_json, '$.kind') = ? AND json_extract(input_json, '$.shot') = ?
        AND json_extract(input_json, '$.assetTarget') IS NULL`).run(this.project.id, input.kind, input.shot);
      db.prepare(`UPDATE generation_jobs SET selected_at = ? WHERE id = ?`).run(new Date().toISOString(), id);
      const shotId = job.shot_id || db.prepare('SELECT id FROM shots WHERE project_id = ? AND shot_number = ?').get(this.project.id, input.shot)?.id;
      if (input.kind === 'audio') {
        db.prepare("UPDATE generation_artifacts SET selected_at = NULL WHERE project_id = ? AND shot_id = ? AND kind = 'audio'").run(this.project.id, shotId);
        const adopted = db.prepare("UPDATE generation_artifacts SET selected_at = ? WHERE project_id = ? AND job_id = ? AND kind = 'audio'").run(new Date().toISOString(), this.project.id, id);
        if (adopted.changes !== 1) throw new Error('配音缺少唯一音频产物');
      }
      if (shotId) recordAdoption(db, this.project.id, { shotId, kind: input.kind, jobId: id, demo: job.source_type === 'demo' });
    })());
  }

  enqueue(input, context) {
    return this.enqueueDetailed(input, context).id;
  }

  enqueueDetailed(input, context = {}) {
    this.assertCreate();
    const configuredProvider = this.providerFor(input?.kind, input);
    if (!this.allowDemoGeneration && configuredProvider.sourceType === 'demo') throw new Error('请先在设置中添加并启用模型服务，再开始生成');
    const normalized = normalizeInput({ ...input, providerId: configuredProvider.id, resolution: input?.resolution || configuredProvider.resolution || null });
    const agentRunId = context.agentRunId == null ? null : context.agentRunId;
    const workflowRunId = context.workflowRunId == null ? null : context.workflowRunId;
    if (agentRunId !== null && (typeof agentRunId !== "string" || !UUID_PATTERN.test(agentRunId))) throw new Error("Agent Run 编号无效");
    if (workflowRunId !== null && (typeof workflowRunId !== "string" || !UUID_PATTERN.test(workflowRunId))) throw new Error("流程 Run 编号无效");
    if (agentRunId && workflowRunId) throw new Error("任务来源不能同时属于 Agent 和流程");
    if (normalized.mediaInputs.length && !workflowRunId) throw new Error("上游媒体只能由当前流程 Run 传递");
    const provider = this.providerFor(normalized.kind, normalized);
    const model = normalized.model || provider.model;
    const costEstimate = this.info(normalized.kind, { ...normalized, model }).cost;
    assertCostWithinBudget(costEstimate);
    const hash = fingerprint(normalized);
    for (const ref of require('../shared/video-reference-inputs.cjs').audioReferencesFor(normalized)) if (JSON.stringify(ref) !== JSON.stringify(require('./audio-library.cjs').audioReferenceSnapshot(this.project, ref.artifactId))) throw new Error('声音参考已变化，请重新准备');
    for (const ref of require('../shared/video-reference-inputs.cjs').videoReferencesFor(normalized)) if (JSON.stringify(ref) !== JSON.stringify(require('./video-reference.cjs').videoReferenceSnapshot(this.project, ref.artifactId))) throw new Error('输入视频已变化，请重新准备');
    const id = this.withDb((db) => db.transaction(() => {
      if (agentRunId && !db.prepare("SELECT id FROM agent_runs WHERE id = ? AND project_id = ?").get(agentRunId, this.project.id)) throw new Error("Agent Run 不属于当前项目");
      if (workflowRunId) {
        if (!normalized.nodeId) throw new Error("流程生成任务缺少冻结节点");
        const runNode = db.prepare(`SELECT runs.status AS runStatus, runs.snapshot_json AS snapshotJson,
          nodes.status AS nodeStatus, nodes.node_snapshot_json AS nodeSnapshotJson
          FROM workflow_runs runs JOIN workflow_run_nodes nodes ON nodes.run_id = runs.id
          WHERE runs.id = ? AND runs.project_id = ? AND nodes.node_id = ?`)
          .get(workflowRunId, this.project.id, normalized.nodeId);
        if (!runNode || !["queued", "running", "waiting_review"].includes(runNode.runStatus) ||
            !(runNode.nodeStatus === 'pending' || (context.candidate && runNode.nodeStatus === 'queued'))) {
          throw new Error("流程 Run 或节点状态已变化");
        }
        let nodeSnapshot;
        let runSnapshot;
        try { nodeSnapshot = JSON.parse(runNode.nodeSnapshotJson); runSnapshot = JSON.parse(runNode.snapshotJson); }
        catch { throw new Error("流程冻结快照无效"); }
        if (!Array.isArray(runSnapshot?.edges)) throw new Error('流程冻结快照无效');
        if (nodeSnapshot?.id !== normalized.nodeId || nodeSnapshot?.kind !== normalized.kind ||
            (nodeSnapshot?.shotId || null) !== normalized.shotId) throw new Error("冻结节点与生成输入不匹配");
        if (context.candidate && (!nodeSnapshot.candidateCount || normalized.candidateIndex >= nodeSnapshot.candidateCount)) throw new Error('候选数量与冻结节点不匹配');
        for (const edge of runSnapshot.edges.filter(edge => edge.target === normalized.nodeId && edge.dataType === 'text')) {
          const source = db.prepare(`SELECT status, node_snapshot_json AS nodeJson, input_snapshot_json AS inputJson, output_json AS outputJson
            FROM workflow_run_nodes WHERE run_id = ? AND node_id = ?`).get(workflowRunId, edge.source);
          let output, frozen;
          try { output = JSON.parse(source?.outputJson); frozen = JSON.parse(source?.inputJson); }
          catch { throw new Error('上游剧本产物无效'); }
          const sourceNode=JSON.parse(source.nodeJson);
          const expected=sourceNode.kind==='extension'?(frozen.materializedText||frozen.reusedOutput):{text:frozen?.script,workspaceRevision:frozen?.workspaceRevision};
          if (source?.status !== 'succeeded' || output?.kind !== 'text' || output.text !== expected?.text ||
              output.workspaceRevision !== expected?.workspaceRevision || normalized.script !== output.text) {
            throw new Error('上游剧本与冻结输入不匹配');
          }
        }
        const expectedEdges = Array.isArray(runSnapshot?.edges) ? runSnapshot.edges
          .filter((edge) => edge.target === normalized.nodeId && edge.mediaKind === "image") : [];
        if (expectedEdges.length !== normalized.mediaInputs.length || expectedEdges.some((edge) =>
          !normalized.mediaInputs.some((media) => media.sourceNodeId === edge.source && media.sourcePort === edge.sourcePort && media.targetPort === edge.targetPort))) {
          throw new Error("上游媒体与冻结连接不匹配");
        }
        for (const media of normalized.mediaInputs) {
          const artifact = db.prepare(`SELECT artifacts.kind, artifacts.mime_type AS mimeType, artifacts.width, artifacts.height,
            artifacts.size_bytes AS sizeBytes, artifacts.sha256, artifacts.source_type AS sourceType,
            jobs.workflow_run_id AS workflowRunId, jobs.node_id AS jobNodeId, jobs.status AS jobStatus,
            source.status AS sourceStatus, source.output_artifact_id AS outputArtifactId,
            source.node_snapshot_json AS sourceSnapshotJson, source.input_snapshot_json AS sourceInputJson,
            source.output_json AS sourceOutputJson,
            origin.node_id AS originNodeId
            FROM generation_artifacts artifacts JOIN generation_jobs jobs ON jobs.id = artifacts.job_id
            JOIN workflow_run_nodes source ON source.run_id = ? AND source.node_id = ?
            LEFT JOIN workflow_run_nodes origin ON origin.run_id = jobs.workflow_run_id AND origin.job_id = jobs.id
            WHERE artifacts.id = ? AND artifacts.job_id = ? AND artifacts.project_id = ?`)
            .get(workflowRunId, media.sourceNodeId, media.artifactId, media.jobId, this.project.id);
          let reused = false;
          if (artifact && artifact.workflowRunId !== workflowRunId) {
            const frozen = JSON.parse(artifact.sourceInputJson || 'null');
            const sourceNode = JSON.parse(artifact.sourceSnapshotJson || 'null');
            const output = JSON.parse(artifact.sourceOutputJson || 'null');
            const { sourceNodeId: _source, sourcePort: _sourcePort, targetPort: _targetPort, role: _role, ...providedOutput } = media;
            reused = sourceNode?.reused === true && artifact.jobStatus === 'succeeded' &&
              (artifact.jobNodeId === media.sourceNodeId || artifact.originNodeId === media.sourceNodeId) &&
              JSON.stringify(frozen?.reusedOutput) === JSON.stringify(output) &&
              Object.entries(providedOutput).every(([key, value]) => output?.[key] === value);
          }
          if (!artifact || (artifact.workflowRunId !== workflowRunId && !reused) || artifact.sourceStatus !== "succeeded" ||
              artifact.outputArtifactId !== media.artifactId || artifact.sourceType !== "generated" || artifact.kind !== media.kind ||
              artifact.mimeType !== media.mimeType || artifact.width !== media.width || artifact.height !== media.height ||
              artifact.sizeBytes !== media.sizeBytes || artifact.sha256 !== media.sha256) {
            throw new Error("上游媒体已失效或不属于当前流程 Run");
          }
        }
      } else if (normalized.nodeId) {
        const node = db.prepare('SELECT shot_id AS shotId, node_type AS kind FROM workflow_nodes WHERE id = ? AND project_id = ?').get(normalized.nodeId, this.project.id);
        if (!node || node.shotId !== normalized.shotId || node.kind !== normalized.kind) throw new Error('节点与生成镜头不匹配');
      }
      if (normalized.parentJobId) {
        const parent = db.prepare(`SELECT status, provider, input_json FROM generation_jobs
          WHERE id = ? AND project_id = ?`).get(normalized.parentJobId, this.project.id);
        if (!parent || parent.status !== "succeeded" || parent.provider !== provider.id) {
          throw new Error("修改来源版本不存在或尚未完成");
        }
        const parentInput = normalizeInput(JSON.parse(parent.input_json));
        if (parentInput.kind !== normalized.kind || parentInput.shot !== normalized.shot) {
          throw new Error("修改来源版本必须属于同一镜头和生成类型");
        }
      }
      const pending = db.prepare(`SELECT id, workflow_run_id AS workflowRunId FROM generation_jobs WHERE project_id = ? AND input_hash = ?
        AND provider = ? AND status IN ('queued', 'running', 'reconciling') LIMIT 1`).get(this.project.id, hash, provider.id);
      if (pending) {
        if (workflowRunId !== pending.workflowRunId) throw new Error("相同输入已由其他任务执行，不会重复提交");
        return { id: pending.id, created: false };
      }
      const count = db.prepare(`SELECT count(*) AS n FROM generation_jobs WHERE project_id = ? AND status IN ('queued', 'running', 'reconciling')`).get(this.project.id).n;
      if (count >= 20) throw new Error("任务队列已满，请等待或取消已有任务");
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`INSERT INTO generation_jobs (id, project_id, shot_id, node_id, workflow_run_id, agent_run_id, status, provider, model, source_type,
        execution_location, provider_status, progress, idempotency_key, input_json, input_hash, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, 'pending', 0, ?, ?, ?, ?, ?)`)
        .run(id, this.project.id, normalized.shotId, workflowRunId ? null : normalized.nodeId, workflowRunId, agentRunId, provider.id, model, provider.sourceType,
          provider.executionLocation, id, JSON.stringify({ ...normalized, costEstimate }), hash, now, now);
      const settings = readQueueSettings(db, this.project.id);
      reserveBudgetEntry(db, this.project.id, id, 1, costEstimate, settings);
      assertReservations(settings, reservations(db, this.project.id));
      assertCumulativeBudget(db, this.project.id, settings);
      if (workflowRunId) {
        const linked = db.prepare(`UPDATE workflow_run_nodes SET status = 'queued', job_id = coalesce(job_id, ?), input_snapshot_json = ?,
          attempt_count = attempt_count + 1, error_message = NULL, started_at = coalesce(started_at, ?), completed_at = NULL, updated_at = ?
          WHERE run_id = ? AND node_id = ? AND (status = 'pending' OR (? = 1 AND status = 'queued'))`)
          .run(id, JSON.stringify(normalized), now, now, workflowRunId, normalized.nodeId, context.candidate ? 1 : 0);
        if (linked.changes !== 1) throw new Error("流程节点已经关联其他生成任务");
        db.prepare(`UPDATE workflow_runs SET status = CASE WHEN status = 'waiting_review' THEN status ELSE 'running' END,
          error_message = NULL, updated_at = ? WHERE id = ? AND project_id = ? AND status IN ('queued', 'running', 'waiting_review')`)
          .run(now, workflowRunId, this.project.id);
      }
      return { id, created: true };
    })());
    this.kick();
    return id;
  }

  async cancel(id) {
    const job = this.withDb((db) => db.transaction(() => {
      const current = db.prepare(`SELECT *, execution_location AS executionLocation, provider_job_id AS providerJobId FROM generation_jobs
        WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!current || !["queued", "running", "reconciling"].includes(current.status) || current.provider_status === 'stopped_unknown' || [...this.cancelling].some(item => item.id === id)) return null;
      const activeProvider = this.providersById.get(current.provider);
      if (!activeProvider) throw new Error("任务使用的 Provider 已变更");
      const now = new Date().toISOString();
      if (current.executionLocation === "remote" && current.status !== "queued") {
        const canCancelRemote = Boolean(current.providerJobId && activeProvider.cancel && !hasVolatileMediaResult(this.project, id));
        db.prepare(`UPDATE generation_jobs SET status = 'reconciling', provider_status = 'unknown', error_code = 'unknown',
          error_message = ?, retryable = 0, updated_at = ? WHERE id = ? AND project_id = ? AND provider = ?`)
          .run(canCancelRemote ? "正在请求取消远端任务；如未确认取消，将继续保留为待核对"
            : hasVolatileMediaResult(this.project, id) ? '本地等待已停止；原结果仍在内存，请保持应用开启，修复磁盘后恢复原任务'
              : "本地等待已停止；供应商未提供可用的取消接口或任务编号，远端结果及费用仍待核对，不会自动重试", now, id, this.project.id, current.provider);
        if (!canCancelRemote) db.prepare("UPDATE generation_jobs SET provider_status = 'stopped_unknown' WHERE id = ? AND project_id = ?").run(id, this.project.id);
      } else {
        db.prepare(`UPDATE generation_jobs SET status = 'cancelled', provider_status = 'cancelled', error_code = 'cancelled',
          retryable = 1, completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ? AND provider = ? AND status = ?`)
          .run(now, now, id, this.project.id, current.provider, current.status);
        if (current.status === 'queued') db.prepare(`UPDATE generation_budget_entries SET state = 'released'
          WHERE project_id = ? AND job_id = ? AND state = 'reserved'`).run(this.project.id, id);
      }
      return current;
    })());
    if (!job) return;
    const provider = this.providersById.get(job.provider);
    this.active.get(id)?.controller.abort();
    if (job.executionLocation === "remote" && job.status !== "queued" && job.providerJobId && provider.cancel && !hasVolatileMediaResult(this.project, id)) {
      const cancellation = { id, provider: provider.id, kind: normalizeInput(JSON.parse(job.input_json)).kind };
      this.cancelling.add(cancellation);
      const controller = new AbortController();
      let timeout;
      try {
        await Promise.race([provider.cancel(normalizeInput(JSON.parse(job.input_json)), {
          signal: controller.signal,
          project: { id: this.project.id, rootPath: this.project.rootPath },
          job: { id, attempt: job.attempts, model: job.model, providerJobId: job.providerJobId },
        }), new Promise((_resolve, reject) => { timeout = setTimeout(() => { controller.abort(); reject(new Error('取消确认超时')); }, 10000); })]);
        this.withDb((db) => db.prepare(`UPDATE generation_jobs SET status = 'cancelled', provider_status = 'cancelled',
          error_code = 'cancelled', error_message = NULL, retryable = 1, completed_at = ?, updated_at = ?
          WHERE id = ? AND project_id = ? AND provider = ? AND status = 'reconciling'`)
          .run(new Date().toISOString(), new Date().toISOString(), id, this.project.id, provider.id));
      } catch {
        this.withDb(db => db.prepare(`UPDATE generation_jobs SET provider_status = 'stopped_unknown', error_message = ?, updated_at = ?
          WHERE id = ? AND project_id = ? AND status = 'reconciling'`)
          .run('本地等待已停止；供应商尚未确认取消，远端结果及费用仍待核对，不会自动重试', new Date().toISOString(), id, this.project.id));
      } finally {
        clearTimeout(timeout);
        controller.abort();
        this.cancelling.delete(cancellation);
        if (this.stopped && !this.active.size && !this.cancelling.size) queues.delete(this);
      }
    }
    this.kick();
    wakeQueues();
    const current = this.list().find(item => item.id === id);
    return { status: current?.status || job.status, providerStatus: current?.providerStatus || null, message: current?.error || '任务已取消' };
  }

  recover(id) {
    if (!this.flushOutcomes()) throw new Error(this.error || '原任务结果尚未保存，请先恢复本地存储');
    if (!UUID_PATTERN.test(id || '')) throw new Error('无效任务编号');
    if (this.stopped) throw new Error('任务队列正在退出，请重新打开项目');
    if (this.active.has(id) || [...this.cancelling].some(item => item.id === id)) throw new Error('原任务正在处理，请等待完成');
    const job = this.list().find(item => item.id === id);
    if (!job?.canRecover) throw new Error('缺少原任务或结果记录，无法恢复；请核对原模型连接和控制台');
    this.withDb(db => db.prepare("UPDATE generation_jobs SET provider_status = 'unknown', updated_at = ? WHERE id = ? AND project_id = ? AND status = 'reconciling'")
      .run(new Date().toISOString(), id, this.project.id));
    this.reconciliationAttempts.delete(id);
    this.error = null;
    this.onChange();
    this.kick();
  }

  retry(id, context = {}) {
    if (!this.flushOutcomes()) throw new Error(this.error || '原任务结果尚未保存，请先恢复本地存储');
    this.assertCreate();
    const workflowRunId = context.workflowRunId == null ? null : context.workflowRunId;
    const workflowNodeId = context.workflowNodeId == null ? null : context.workflowNodeId;
    if (workflowRunId !== null && (!UUID_PATTERN.test(workflowRunId) || typeof workflowNodeId !== "string" || !/^[\w:-]{1,128}$/.test(workflowNodeId))) {
      throw new Error("流程重试来源无效");
    }
    this.withDb((db) => db.transaction(() => {
      const job = db.prepare(`SELECT * FROM generation_jobs WHERE id = ? AND project_id = ?`).get(id, this.project.id);
      if (!job || !["failed", "cancelled"].includes(job.status) || !job.retryable) throw new Error("当前任务不能直接重试");
      if (workflowRunId) {
        const owner = db.prepare(`SELECT runs.status AS runStatus, nodes.status AS nodeStatus, nodes.job_id AS jobId
          FROM workflow_runs runs JOIN workflow_run_nodes nodes ON nodes.run_id = runs.id
          WHERE runs.id = ? AND runs.project_id = ? AND nodes.node_id = ?`)
          .get(workflowRunId, this.project.id, workflowNodeId);
        if (!owner || !["failed", "stopped", "cancelled", ...(this.transactionDb ? ['queued'] : [])].includes(owner.runStatus) || owner.jobId !== id || job.workflow_run_id !== workflowRunId ||
            !["failed", "detached", "stopped", "cancelled"].includes(owner.nodeStatus)) throw new Error("流程重试归属或状态已变化");
      }
      const input = normalizeInput(JSON.parse(job.input_json));
      const provider = this.providerFor(input.kind, { providerId: job.provider });
      if (!this.allowDemoGeneration && provider.sourceType === 'demo') throw new GenerationProviderError('input', '请先在设置中添加并启用模型服务，再开始生成', { retryable: false });
      if (job.provider !== provider.id) throw new Error("任务使用的服务商已变更，请创建新版本");
      const costEstimate = this.info(input.kind, { ...input, providerId: job.provider, model: job.model }).cost;
      assertCostWithinBudget(costEstimate);
      const pending = db.prepare(`SELECT id FROM generation_jobs WHERE project_id = ? AND input_hash = ? AND provider = ?
        AND status IN ('queued', 'running', 'reconciling')`).get(this.project.id, job.input_hash, provider.id);
      if (pending) throw new Error("相同输入已有任务正在执行");
      if (db.prepare(`SELECT count(*) AS n FROM generation_jobs WHERE project_id = ? AND status IN ('queued', 'running', 'reconciling')`).get(this.project.id).n >= 20) throw new Error("任务队列已满");
      db.prepare(`UPDATE generation_jobs SET status = 'queued', provider_job_id = NULL, provider_status = 'pending', progress = 0,
        submitted_at = NULL, completed_at = NULL, error_code = NULL, error_message = NULL, result_json = NULL, input_json = ?, updated_at = ?
        WHERE id = ? AND project_id = ? AND provider = ?`)
        .run(JSON.stringify({ ...input, costEstimate }), new Date().toISOString(), id, this.project.id, provider.id);
      const settings = readQueueSettings(db, this.project.id);
      reserveBudgetEntry(db, this.project.id, id, job.attempts + 1, costEstimate, settings);
      assertReservations(settings, reservations(db, this.project.id));
      assertCumulativeBudget(db, this.project.id, settings);
      if (workflowRunId) {
        const timestamp = new Date().toISOString();
        db.prepare(`UPDATE workflow_run_nodes SET status = CASE
            WHEN node_id = ? THEN 'queued'
            WHEN job_id IS NULL AND status IN ('failed', 'stopped', 'cancelled', 'changes_requested') THEN 'pending'
            ELSE status END,
          error_message = CASE WHEN node_id = ? OR (job_id IS NULL AND status IN ('failed', 'stopped', 'cancelled', 'changes_requested')) THEN NULL ELSE error_message END,
          review_decision = CASE WHEN status = 'changes_requested' THEN NULL ELSE review_decision END,
          attempt_count = CASE WHEN node_id = ? THEN attempt_count + 1 ELSE attempt_count END,
          completed_at = CASE WHEN node_id = ? OR (job_id IS NULL AND status IN ('failed', 'stopped', 'cancelled', 'changes_requested')) THEN NULL ELSE completed_at END,
          updated_at = ? WHERE run_id = ?`).run(workflowNodeId, workflowNodeId, workflowNodeId, workflowNodeId, timestamp, workflowRunId);
        db.prepare(`UPDATE workflow_runs SET status = 'queued', error_message = NULL, completed_at = NULL, updated_at = ?
          WHERE id = ? AND project_id = ?`).run(timestamp, workflowRunId, this.project.id);
      }
    })());
    this.kick();
  }

  kick() {
    if (this.stopped || this.transactionDb || this.journalBlocked) return;
    if (!this.flushOutcomes()) return;
    queues.add(this);
    clearTimeout(this.wakeTimer);
    this.wakeTimer = null;
    try {
      while (true) {
        // Include unresolved remote jobs and aborted requests that have not actually returned.
        const occupied = new Map();
        for (const queue of queues) {
          if (!queue.stopped) queue.withDb(db => {
            for (const row of db.prepare(`SELECT * FROM generation_jobs WHERE project_id = ? AND status IN ('running', 'reconciling')`).all(queue.project.id)) {
              occupied.set(`${queue.project.rootPath}:${row.id}`, { root: queue.project.rootPath, provider: row.provider,
                targets: writeTargets(JSON.parse(row.input_json)), stopped: row.provider_status === 'stopped_unknown' });
            }
          });
          for (const item of [...queue.active.values(), ...queue.cancelling]) {
            const key = `${queue.project.rootPath}:${item.id}`;
            if (occupied.has(key)) occupied.get(key).stopped = false;
            else occupied.set(key, { root: queue.project.rootPath, provider: item.provider, targets: item.targets || [] });
          }
        }
        let wakeAt = Infinity;
        const job = this.withDb(db => db.transaction(() => {
          const settings = readQueueSettings(db, this.project.id);
          const local = [...occupied.values()].filter(item => item.root === this.project.rootPath);
          const rows = db.prepare(`SELECT * FROM generation_jobs WHERE project_id = ? AND status IN ('queued', 'reconciling')
            ORDER BY CASE status WHEN 'reconciling' THEN 0 ELSE 1 END, rowid`).all(this.project.id);
          const earlierTargets = new Set();
          for (const row of rows) {
            const provider = this.providersById.get(row.provider);
            const targets = writeTargets(JSON.parse(row.input_json));
            const ordered = targets.some(target => earlierTargets.has(target));
            targets.forEach(target => earlierTargets.add(target));
            if (!provider || this.active.has(row.id) || [...this.cancelling].some(item => item.id === row.id)) continue;
            const recovering = row.status === 'reconciling';
            if (!recovering && hasVolatileMediaResults()) continue;
            if (recovering && (row.provider_status === 'stopped_unknown' || (!row.provider_job_id && !provider.reconcileWithoutTaskId) || !provider.reconcile || this.reconciliationAttempts.has(row.id))) continue;
            if (recovering && (this.active.size >= settings.concurrency || [...queues].flatMap(queue =>
              [...queue.active.values(), ...queue.cancelling]).filter(item => item.provider === provider.id && item.id !== row.id).length >= provider.maxConcurrency)) continue;
            const cooldown = providerCooldowns.get(provider.id) || 0;
            if (cooldown > Date.now()) { wakeAt = Math.min(wakeAt, cooldown); continue; }
            if (!recovering && (ordered || local.filter(item => !item.stopped).length >= settings.concurrency ||
                local.some(item => item.targets.some(target => targets.includes(target))) ||
                [...occupied.values()].filter(item => !item.stopped && item.provider === provider.id).length >= provider.maxConcurrency)) continue;
            if (recovering) { this.reconciliationAttempts.add(row.id); return { ...row, recovering: true }; }
            this.assertCreate();
            assertReservations(settings, reservations(db, this.project.id));
            assertCumulativeBudget(db, this.project.id, settings);
            const now = new Date().toISOString();
            db.prepare(`UPDATE generation_jobs SET status = 'running', provider_status = 'submitting', progress = 0,
              attempts = attempts + 1, submitted_at = coalesce(submitted_at, ?), updated_at = ? WHERE id = ?`)
              .run(now, now, row.id);
            db.prepare(`UPDATE generation_budget_entries SET state = 'charged' WHERE project_id = ? AND job_id = ? AND attempt = ? AND state = 'reserved'`)
              .run(this.project.id, row.id, row.attempts + 1);
            return { ...row, attempts: row.attempts + 1 };
          }
          return null;
        })());
        this.error = null;
        if (!job) {
          if (hasVolatileMediaResults()) this.error = '部分原媒体结果仍只在内存中，已暂停新生成；请保持应用开启，修复磁盘后恢复原任务';
          if (wakeAt < Infinity) this.wakeTimer = setTimeout(() => this.kick(), Math.max(1, wakeAt - Date.now()));
          this.wakeTimer?.unref();
          return;
        }
        const provider = this.providersById.get(job.provider);
        const input = normalizeInput(JSON.parse(job.input_json));
        const controller = new AbortController();
        this.active.set(job.id, { id: job.id, kind: input.kind, provider: provider.id, targets: writeTargets(input), controller, recovering: Boolean(job.recovering) });
        void this.execute(job, controller, provider, input);
      }
    } catch (error) {
      this.error = ['cumulative_budget', 'license_required'].includes(error.code) ? error.message : "任务数据库暂时不可用，请检查磁盘后刷新任务";
    }
  }

  async execute(job, controller, provider, input) {
    let result = null;
    let failure = null;
    let reportedProgress = 0;
    const warnings = [];
    const expectedStatus = job.recovering ? "reconciling" : "running";
    let remoteTaskStarted = Boolean(job.provider_job_id);
    let observedTaskId = job.provider_job_id || null;
    let operationStarted = false;
    const report = async (value) => {
      const update = normalizeProgressUpdate(value);
      // Receipt of an ID is evidence even if the following DB transaction fails.
      if (update.providerJobId !== undefined) {
        if (observedTaskId && observedTaskId !== update.providerJobId) throw new GenerationProviderError('storage', '远端任务编号发生冲突，已阻止重复提交', { submissionUnknown: true });
        observedTaskId = update.providerJobId; remoteTaskStarted = true;
      }
      try { this.withDb((db) => db.transaction(() => {
        const current = db.prepare(`SELECT provider_job_id AS providerJobId FROM generation_jobs
          WHERE id = ? AND project_id = ? AND provider = ? AND status = ? AND attempts = ? AND provider_status IS NOT 'stopped_unknown'`)
          .get(job.id, this.project.id, provider.id, expectedStatus, job.attempts);
        if (!current) throw new GenerationProviderError('cancelled', '任务已经结束');
        if (current.providerJobId && update.providerJobId && current.providerJobId !== update.providerJobId) {
          throw new Error("Provider 任务编号不能在同一次执行中改变");
        }
        const fields = [];
        const values = [];
        if (update.providerJobId !== undefined) { fields.push("provider_job_id = ?"); values.push(update.providerJobId); }
        if (update.providerStatus !== undefined) { fields.push("provider_status = ?"); values.push(update.providerStatus); }
        if (update.progress !== undefined) { fields.push("progress = max(progress, ?)"); values.push(update.progress); }
        if (update.billing !== undefined) { fields.push("result_json = json_set(coalesce(result_json, '{}'), '$.billing', json(?))"); values.push(JSON.stringify(update.billing)); }
        fields.push("updated_at = ?"); values.push(new Date().toISOString());
        const changed = db.prepare(`UPDATE generation_jobs SET ${fields.join(", ")}
          WHERE id = ? AND project_id = ? AND provider = ? AND status = ? AND attempts = ? AND provider_status IS NOT 'stopped_unknown'`)
          .run(...values, job.id, this.project.id, provider.id, expectedStatus, job.attempts);
        if (!changed.changes) throw new GenerationProviderError('cancelled', '任务已经结束');
        budgetBilling(db, this.project.id, job.id, job.attempts, update.billing);
      })()); } catch (error) {
        if (error instanceof GenerationProviderError && error.code === 'cancelled') throw error;
        throw new GenerationProviderError('storage', operationError(error, '任务进度写盘失败，保留原任务等待恢复'), {
          submissionUnknown: provider.executionLocation === 'remote', details: { ...error?.details, systemCode: systemErrorCode(error), stage: 'register' },
        });
      }
      this.onChange();
      if (update.providerJobId !== undefined) remoteTaskStarted = true;
      if (update.progress !== undefined) reportedProgress = Math.max(reportedProgress, update.progress);
    };
    try {
      if (!job.recovering) this.assertCreate();
      if (!this.allowDemoGeneration && provider.sourceType === 'demo') throw new GenerationProviderError('input', '请先在设置中添加并启用模型服务，再开始生成', { retryable: false });
      const operation = job.recovering ? provider.reconcile : provider.run;
      operationStarted = true;
      result = assertSafeResult(await operation(input, {
        signal: controller.signal,
        report,
        recordDiagnostic: value => {
          const warning = { code: 'storage', message: safeMessage(value.message), details: safeDiagnosticDetails(value.details) };
          if (warnings.length < 6 && !warnings.some(item => JSON.stringify(item) === JSON.stringify(warning))) warnings.push(warning);
        },
        project: { id: this.project.id, rootPath: this.project.rootPath },
        job: { id: job.id, attempt: job.attempts, model: job.model, providerJobId: job.provider_job_id || null,
          costEstimate: JSON.parse(job.input_json).costEstimate || null },
      }));
    } catch (error) {
      failure = error instanceof GenerationProviderError ? error : new GenerationProviderError(
        controller.signal.aborted ? "cancelled" : "unknown",
        controller.signal.aborted ? "任务已取消" : operationError(error, `${provider.displayName}执行失败，原任务记录保留`),
        { retryable: !controller.signal.aborted && !(operationStarted && provider.executionLocation === 'remote'),
          submissionUnknown: operationStarted && provider.executionLocation === 'remote',
          details: { ...error?.details, systemCode: systemErrorCode(error), stage: job.recovering ? 'recover' : 'submit' } },
      );
      if (failure.code === 'rate_limit' && !this.stopped) {
        const until = Date.now() + (failure.retryAfterMs || 30_000);
        providerCooldowns.set(provider.id, Math.max(providerCooldowns.get(provider.id) || 0, until));
        try {
          this.withDb(db => db.prepare(`INSERT INTO generation_provider_cooldowns (project_id, provider, until_ms) VALUES (?, ?, ?)
            ON CONFLICT(project_id, provider) DO UPDATE SET until_ms = max(until_ms, excluded.until_ms)`)
            .run(this.project.id, provider.id, until));
        } catch { this.error = '供应商限流状态写盘失败，请检查磁盘'; }
      }
    }
    const reconciling = Boolean(failure && provider.executionLocation === 'remote' && !failure.remoteTerminal &&
      (job.recovering || remoteTaskStarted || failure.submissionUnknown || ['network', 'cancelled'].includes(failure.code)));
    const status = reconciling ? 'reconciling' : failure?.code === 'cancelled' ? 'cancelled' : failure ? 'failed' : 'succeeded';
    const outcome = { projectId: this.project.id, id: job.id, attempt: job.attempts, provider: provider.id,
      providerJobId: observedTaskId, status, progress: reconciling ? reportedProgress : failure ? 0 : 1,
      result, warnings, failure: failure ? { code: failure.code, message: failure.message, details: failure.details, retryable: failure.retryable } : null,
      at: new Date().toISOString() };
    // Write ahead, then commit. A failed journal does not block an independently
    // writable DB; if both fail the in-memory outcome remains available for retry.
    this.pendingOutcomes.set(job.id, outcome);
    try { this.outcomeStore.write(outcome); this.volatileOutcomes.delete(job.id); }
    catch (error) { this.volatileOutcomes.add(job.id); outcome.journalError = systemErrorCode(error) || 'QUEUE_JOURNAL_WRITE'; }
    this.active.delete(job.id);
    this.flushOutcomes();
    this.onChange();
    if (this.stopped && !this.active.size && !this.cancelling.size) queues.delete(this);
    if (!this.stopped && !this.error) this.kick();
    wakeQueues(this);
  }

  flushOutcomes() {
    if (this.journalBlocked) return false;
    // An enclosing workflow transaction may still roll back. Never delete an
    // independent recovery record until its own authoritative commit has ended.
    if (this.transactionDb) return this.pendingOutcomes.size === 0;
    for (const outcome of this.pendingOutcomes.values()) {
      let layer = 'queue_commit';
      try {
        const current = this.withDb(db => db.prepare('SELECT status, attempts, provider, provider_status AS providerStatus FROM generation_jobs WHERE id = ? AND project_id = ?').get(outcome.id, this.project.id));
        const matches = current && current.attempts === outcome.attempt && current.provider === outcome.provider;
        const allowed = matches && (['running', 'reconciling'].includes(current.status) || current.status === outcome.status) && current.providerStatus !== 'stopped_unknown';
        if (allowed) this.withDb(db => db.transaction(() => {
          const failure = outcome.failure;
          db.prepare(`UPDATE generation_jobs SET status = ?, provider_status = ?, provider_job_id = coalesce(provider_job_id, ?), progress = ?,
            result_json = CASE WHEN ? IS NULL THEN result_json ELSE json_patch(coalesce(result_json, '{}'), ?) END,
            error_code = ?, error_message = ?, retryable = ?, completed_at = ?, updated_at = ?
            WHERE id = ? AND project_id = ? AND attempts = ? AND provider = ? AND status IN ('running', 'reconciling', ?) AND provider_status IS NOT 'stopped_unknown'`)
            .run(outcome.status, outcome.status === 'reconciling' ? 'unknown' : outcome.status, outcome.providerJobId, outcome.progress,
              outcome.result === null ? null : JSON.stringify(outcome.result), outcome.result === null ? null : JSON.stringify(outcome.result),
              failure?.code || null, failure ? `${failure.message}${outcome.status === 'reconciling' ? '；远端任务不会自动重复提交' : ''}` : null,
              outcome.status !== 'reconciling' && failure?.retryable ? 1 : 0, outcome.status === 'reconciling' ? null : outcome.at, outcome.at,
              outcome.id, this.project.id, outcome.attempt, outcome.provider, outcome.status);
          budgetBilling(db, this.project.id, outcome.id, outcome.attempt, outcome.result?.billing);
        })());
        if (allowed && outcome.status === 'succeeded' && this.withDb(db => db.prepare('SELECT 1 FROM generation_artifacts WHERE project_id = ? AND job_id = ?').get(this.project.id, outcome.id))) clearVolatileMediaResult(this.project, outcome.id);
        // Diagnostic storage is a separate layer: its failure cannot roll back a
        // finished task. The journal is retained until this evidence is committed.
        layer = 'diagnostics';
        if (matches && (outcome.failure || outcome.warnings?.length)) this.withDb(db => {
          for (const failure of [...(outcome.warnings || []), ...(outcome.failure ? [outcome.failure] : [])]) {
          db.prepare(`INSERT INTO generation_job_diagnostics (project_id, job_id, attempt, code, message, details_json, created_at)
            SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM generation_job_diagnostics
              WHERE project_id = ? AND job_id = ? AND attempt = ? AND created_at = ? AND code = ? AND message = ? AND details_json = ?)`)
            .run(this.project.id, outcome.id, outcome.attempt, failure.code, failure.message, JSON.stringify(failure.details), outcome.at,
              this.project.id, outcome.id, outcome.attempt, outcome.at, failure.code, failure.message, JSON.stringify(failure.details));
          }
          const failure = outcome.failure;
          if (outcome.status === 'failed') try {
            const job = db.prepare('SELECT input_json, model, shot_id FROM generation_jobs WHERE id = ?').get(outcome.id);
            const input = JSON.parse(job.input_json);
            recordFailure(db, this.project.id, { jobId: outcome.id, provider: outcome.provider, model: job.model, kind: input.kind,
              shotId: job.shot_id || null, shotNumber: input.shot || '', errorCode: failure.code });
          } catch { /* Optional learning never invalidates the authoritative outcome/history. */ }
        });
        layer = 'queue_journal';
        this.outcomeStore.remove(outcome.id);
        this.pendingOutcomes.delete(outcome.id);
        this.volatileOutcomes.delete(outcome.id);
      } catch (error) {
        const warning = { code: 'storage', message: operationError(error, '本地任务记录保存曾失败，原任务和结果已保留'),
          details: { stage: 'register', causes: [{ layer, systemCode: systemErrorCode(error) || 'LOCAL_COMMIT_FAILED' }] } };
        outcome.warnings ||= [];
        if (outcome.warnings.length < 6 && !outcome.warnings.some(item => JSON.stringify(item) === JSON.stringify(warning))) outcome.warnings.push(warning);
        try { this.outcomeStore.write(outcome); this.volatileOutcomes.delete(outcome.id); }
        catch (journalError) { this.volatileOutcomes.add(outcome.id); outcome.journalError = systemErrorCode(journalError) || 'QUEUE_JOURNAL_WRITE'; }
        this.error = operationError(error, '任务状态或错误记录尚未保存，正在重试本地提交，不会重新生成');
        if (outcome.failure) this.error += `；原错误：${outcome.failure.message}`;
        if (outcome.journalError) this.error += `；备用记录写入失败（${outcome.journalError}），请保持应用开启`;
        clearTimeout(this.wakeTimer);
        if (!this.stopped) { this.wakeTimer = setTimeout(() => this.kick(), 1000); this.wakeTimer.unref(); }
        return false;
      }
    }
    this.error = null;
    return true;
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.wakeTimer);
    for (const item of this.active.values()) item.controller.abort();
    if (!this.active.size && !this.cancelling.size) queues.delete(this);
    wakeQueues();
  }
}

module.exports = { JobQueue, normalizeInput, normalizeMediaInputs, fingerprint };

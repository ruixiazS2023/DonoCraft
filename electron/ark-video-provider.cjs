const { createVideoResultHandler } = require('./video-result-handler.cjs');
const { createResponseDiagnostics } = require('./provider-response.cjs');
const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const os = require("node:os");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { defineProvider, GenerationProviderError, retryAfterMs } = require("./generation-provider.cjs");
const { normalizeApiKey, normalizeBaseUrl, normalizeVideoModel } = require("./provider-settings.cjs");
const { normalizeVideoBilling, estimateVideoCost, assertCostWithinBudget, videoUsageCost } = require('./video-pricing.cjs');

const MAX_API_BYTES = 2 * 1024 * 1024;
const MAX_REFERENCE_COUNT = 4;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const { assertPublicMediaUrl, isPrivateAddress } = require('./media-address.cjs');
const { downloadVideo } = require('./media-transfer.cjs');

const DEFAULT_MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024;
const PROCESSING = new Set(["created", "queued", "pending", "running", "processing", "in_progress"]);
const SUCCEEDED = new Set(["succeeded", "success", "completed", "done"]);
const FAILED = new Set(["failed", "error", "expired"]);
const CANCELLED = new Set(["cancelled", "canceled"]);

function providerErrorForStatus(status, headers) {
  if (status === 401 || status === 403) return new GenerationProviderError("auth", "方舟 API Key 无效或没有该模型权限", { retryable: false });
  if (status === 402) return new GenerationProviderError("quota", "方舟账户额度不足，请检查账户余额", { retryable: false });
  if (status === 429) return new GenerationProviderError("rate_limit", "方舟请求过于频繁，请稍后重试", { retryable: true, retryAfterMs: retryAfterMs(headers) });
  if (status >= 400 && status < 500) return new GenerationProviderError("input", "方舟拒绝了生成参数，请检查模型 ID 和生成设置", { retryable: false });
  return new GenerationProviderError("service", "方舟服务暂时不可用，请稍后重试", { retryable: true });
}

// Display only known codes, parameter names and correlation IDs, never upstream prose or request data.
function arkResponseError(status, payload, headers, terminal = false, apiKey = null) {
  const codes = {
    ModelNotOpen: ['auth', '方舟尚未开通所选模型，请在控制台开通后重试'],
    SetLimitExceeded: ['quota', '方舟模型已达到账户使用限额，请在模型开通页面检查安全体验模式和限额'],
    'InputImageSensitiveContentDetected.PrivacyInformation': ['input', '方舟检测到参考图可能包含真人人脸；请按官方可信肖像素材规则处理或更换符合要求的素材'],
    'InputVideoSensitiveContentDetected.PrivacyInformation': ['input', '方舟检测到输入视频可能包含真人人脸；请按官方可信肖像素材规则处理或更换符合要求的素材'],
    InputImageSensitiveContentDetected: ['input', '方舟参考图片未通过内容审核，请核对官方素材使用规则'],
    InputVideoSensitiveContentDetected: ['input', '方舟输入视频未通过内容审核，请核对官方素材使用规则'],
    InputTextSensitiveContentDetected: ['input', '方舟提示词未通过内容审核，请核对内容要求'],
    OutputVideoSensitiveContentDetected: ['input', '方舟生成视频未通过内容审核，请核对输入内容与素材要求'],
    'InvalidParameter.TaskTypeConstraint': ['input', '方舟任务类型与生成参数不兼容，请核对输入方式、比例和时长'],
    'InvalidParameter.TaskTypeMismatch': ['input', '方舟识别的任务类型与指定类型不一致，请核对输入素材和任务设置'],
    InvalidParameter: ['input', '方舟拒绝了生成参数，请核对所标参数及模型规格'],
  };
  const raw = payload?.error?.code || payload?.code;
  const known = typeof raw === 'string' ? Object.keys(codes).sort((a, b) => b.length - a.length).find(code => raw === code || raw.startsWith(code + '.')) : null;
  if (!status && !known && !raw) return null;
  const fallback = providerErrorForStatus(status || 500, headers);
  const [code, message] = known ? codes[known] : [fallback.code, fallback.message];
  const allowedParams = ['model', 'content', 'ratio', 'duration', 'resolution', 'seed', 'watermark', 'generate_audio', 'omni_reference_task_type'];
  const param = payload?.error?.param;
  const parameter = allowedParams.includes(param) ? `；参数 ${param}` : '';
  const value = payload?.request_id || headers?.get('x-request-id') || headers?.get('x-tt-logid');
  const requestId = typeof value === 'string' && /^(?:[0-9]{14,24}[0-9a-fA-F]{16,64}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/.test(value) ? `；请求 ${value}` : '';
  const detail = `${known ? `；${known}` : ''}${status ? `；HTTP ${status}` : ''}${parameter}${requestId}`;
  return createResponseDiagnostics(apiKey).withResponseDetails(new GenerationProviderError(code, message + detail, { retryable: known ? false : fallback.retryable,
    retryAfterMs: fallback?.retryAfterMs, remoteTerminal: terminal || Boolean(status && status < 500) }), status, payload, headers, terminal ? 'poll' : 'submit');
}

function scopedSignal(parent, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => { clearTimeout(timer); parent?.removeEventListener("abort", onAbort); },
  };
}

async function fetchBounded(fetchImpl, url, init, { signal, timeoutMs, submission = false } = {}) {
  const { requestFailure } = createResponseDiagnostics(init.headers.Authorization?.replace(/^Bearer /, ''));
  const scope = scopedSignal(signal, timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: scope.signal });
  } catch (error) {
    throw requestFailure(error, null, submission ? 'submit' : 'poll', submission
      ? '未收到方舟提交响应，请先核对原任务，避免重复计费'
      : scope.timedOut() ? '连接方舟超时，原任务保留等待核对' : '无法连接方舟服务，请检查网络', signal?.aborted);
  } finally {
    scope.dispose();
  }
}

async function readLimited(response, limit, { signal, timeoutMs = 30000 } = {}) {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) throw new GenerationProviderError("service", "方舟响应超过安全大小限制", { retryable: false });
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const scope = scopedSignal(signal, timeoutMs);
  const stopReading = () => { void reader.cancel().catch(() => {}); };
  scope.signal.addEventListener("abort", stopReading, { once: true });
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (scope.signal.aborted) throw new GenerationProviderError(signal?.aborted ? "cancelled" : "network",
        signal?.aborted ? "任务已取消" : "读取方舟响应超时", { retryable: !signal?.aborted });
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new GenerationProviderError("service", "方舟响应超过安全大小限制", { retryable: false });
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    scope.signal.removeEventListener("abort", stopReading);
    scope.dispose();
  }
  return Buffer.concat(chunks, total);
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

async function responseJson(response, options) {
  const bytes = await readLimited(response, MAX_API_BYTES, options);
  let value;
  try { value = JSON.parse(bytes.toString("utf8")); }
  catch { throw new GenerationProviderError("service", "方舟返回了无法识别的响应", { retryable: false }); }
  if (!plainObject(value)) throw new GenerationProviderError("service", "方舟返回了无法识别的任务结构", { retryable: false });
  return value;
}

function nestedValue(value, candidates) {
  for (const candidate of candidates) {
    let current = value;
    for (const key of candidate) current = current?.[key];
    if (current !== undefined && current !== null) return current;
  }
  return undefined;
}

function taskIdOf(value) {
  const id = nestedValue(value, [["id"], ["task_id"], ["taskId"], ["data", "id"], ["data", "task_id"], ["data", "taskId"]]);
  if (typeof id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(id.trim())) {
    throw new GenerationProviderError("service", "方舟响应缺少有效的任务编号", { retryable: false });
  }
  return id.trim();
}

function statusOf(value, fallback = "") {
  const status = nestedValue(value, [["status"], ["state"], ["data", "status"], ["data", "state"], ["content", "status"]]);
  const normalized = typeof status === "string" ? status.trim().toLowerCase().replace(/[ -]/g, "_") : fallback;
  if (!normalized || normalized.length > 40 || !/^[a-z_]+$/.test(normalized)) {
    throw new GenerationProviderError("service", "方舟响应缺少有效的任务状态", { retryable: false });
  }
  return normalized;
}

function progressOf(value, status) {
  if (SUCCEEDED.has(status)) return 0.95;
  const raw = Number(nestedValue(value, [["progress"], ["data", "progress"], ["content", "progress"]]));
  if (!Number.isFinite(raw) || raw < 0) return PROCESSING.has(status) ? 0.2 : 0;
  return Math.min(0.95, raw > 1 ? raw / 100 : raw);
}

function videoUrlOf(value, depth = 0, seen = new Set()) {
  if (!value || typeof value !== "object" || depth > 7 || seen.has(value)) return null;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (["video_url", "videoUrl", "download_url", "downloadUrl"].includes(key) && typeof child === "string") return child;
  }
  for (const child of Object.values(value)) {
    const found = videoUrlOf(child, depth + 1, seen);
    if (found) return found;
  }
  return null;
}




async function readReferences(input, readReference, readMediaInput, officialV3 = false, supportsFirstFrame = false, { maxCount = MAX_REFERENCE_COUNT, maxBytes = MAX_REFERENCE_BYTES, kind = 'video' } = {}) {
  const upstream = (input.mediaInputs || []).map((item) => ({
    id: item.artifactId,
    name: "上游图片",
    expected: item,
    read: readMediaInput,
    role: item.role || (supportsFirstFrame ? "first_frame" : "reference_image"),
  }));
  const continuityImages = input.assetRefs.filter((item) => item.image);
  const continuity = continuityImages.map((item) => ({
    id: item.versionId,
    name: `参考图“${item.name}”`,
    expected: item.image,
    read: readReference,
    role: item.role || (supportsFirstFrame && item.type === "reference" && !upstream.length && continuityImages.length === 1
      ? "first_frame" : "reference_image"),
  }));
  const candidates = [...upstream, ...continuity];
  if (candidates.length > maxCount) throw new GenerationProviderError('input', `当前${kind === 'image' ? '图片' : '视频'}适配最多支持 ${maxCount} 张参考图，请减少引用`, { retryable: false });
  const content = [];
  let total = 0;
  for (const reference of candidates) {
    let file;
    try {
      if (typeof reference.read !== "function") throw new Error();
      file = await reference.read(reference.id);
    } catch { throw new GenerationProviderError("input", `${reference.name}已失效，请重新准备流程`, { retryable: false }); }
    if (!file || file.sha256 !== reference.expected.sha256 || file.sizeBytes !== reference.expected.sizeBytes ||
        file.mimeType !== reference.expected.mimeType) {
      throw new GenerationProviderError("input", `${reference.name}已发生变化，已阻止发送`, { retryable: false });
    }
    total += file.sizeBytes;
    if (total > maxBytes) throw new GenerationProviderError("input", "发送的参考图总大小超过本次请求限制", { retryable: false });
    let handle;
    let bytes;
    try {
      handle = await fsp.open(file.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.sizeBytes) throw new Error();
      bytes = await handle.readFile();
    } catch {
      throw new GenerationProviderError("input", `${reference.name}已发生变化，已阻止发送`, { retryable: false });
    } finally {
      await handle?.close().catch(() => {});
    }
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new GenerationProviderError("input", `${reference.name}已发生变化，已阻止发送`, { retryable: false });
    }
    content.push({ type: "image_url", image_url: { url: `data:${file.mimeType};base64,${bytes.toString("base64")}` },
      role: reference.role });
  }
  return content;
}

function promptFor(input) {
  const primary = input.prompt.trim() || input.script.trim().slice(0, 4000);
  const notes = input.assetRefs.map((item) => `${item.usage || "general"} · ${item.type}:${item.name} V${item.version} ${item.continuityNote}`.trim()).join("\n");
  const settings = input.settingSnapshot?.values || {};
  const settingLines = [["视觉风格", settings.visualStyle], ["色彩", settings.colorPalette], ["氛围", settings.mood],
    ["镜头语言", settings.cameraLanguage], ["保持约束", settings.continuityRules]]
    .filter(([, value]) => value).map(([label, value]) => `${label}：${value}`).join("\n");
  const change = input.changeNote ? `\n\n修改要求：\n${input.changeNote}` : "";
  return `${primary}${settingLines ? `\n\n项目创作设定（按本次快照执行）：\n${settingLines}` : ""}${notes ? `\n\n连续性要求：\n${notes}` : ""}${change}`.slice(0, 12000);
}

function createArkVideoProvider({ baseUrl, apiKey, model, displayName, billing, fetchImpl = globalThis.fetch,
  readReference, readMediaInput, readVideoReference, uploadVideoReference, readAudioReference, registerArtifact, findArtifact, resolveHost = require('./media-host-resolver.cjs').createMediaHostResolver(fetchImpl),
  sleep = delay, pollIntervalMs = 2000, maxPollMs = 30 * 60 * 1000, requestTimeoutMs = 30000,
  downloadTimeoutMs = 5 * 60 * 1000, maxVideoBytes = DEFAULT_MAX_VIDEO_BYTES } = {}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const normalizedKey = normalizeApiKey(apiKey);
  const { withResponseDetails, requestFailure } = createResponseDiagnostics(normalizedKey);
  const normalizedModel = normalizeVideoModel(model);
  const videoBilling = normalizeVideoBilling(billing);
  if (!['480p','720p','1080p','4k'].includes(videoBilling.resolution) || videoBilling.unit === 'task') throw new Error('方舟视频请使用支持的分辨率和每秒或Token计价');
  const estimateCost = input => {
    try { require('../shared/video-services.cjs').validateArkVideoInput(input, input.model || normalizedModel, input.resolution || videoBilling.resolution); }
    catch (error) { throw new GenerationProviderError('input', error.message); }
    if(input.videoInputMode === 'video' || input.videoReference) {
      const taskModel=input.model || normalizedModel;
      if(!input.videoReference || !/seedance-2-[05]|^sd-2-0$/.test(taskModel)) throw new GenerationProviderError('input','视频生视频需要输入视频及 Seedance 2.0/2.5 模型');
      if(/seedance-2-5/.test(taskModel) && (!input.videoTaskType || input.videoTaskType==='edit') && input.videoReference.duration < 4) throw new GenerationProviderError('input','Seedance 2.5 视频编辑输入至少需要四秒');
      if([...(input.assetRefs || []).filter(ref=>ref.image),...(input.mediaInputs || [])].some(ref=>ref.role && ref.role!=='reference_image')) throw new GenerationProviderError('input','视频生视频不能与首尾帧混用');
    }
    return estimateVideoCost({ baseUrl: normalizedBaseUrl, model: normalizedModel, billing: videoBilling }, input);
  };
  const base = new URL(normalizedBaseUrl);
  const guyscode = base.hostname === "api.guyscode.com";
  if (guyscode && base.pathname !== "/api/v3") {
    throw new Error("Guyscode Seedance Official V3 的 API 地址应以 /api/v3 结尾");
  }
  if (typeof fetchImpl !== "function" || typeof readReference !== "function" || typeof registerArtifact !== "function") {
    throw new Error("方舟视频 Provider 依赖无效");
  }
  const apiUrl = (suffix = "") => `${normalizedBaseUrl}/contents/generations/tasks${suffix}`;
  const apiRequest = async (method, suffix, body, signal, submission = false, idempotencyKey = null) => {
    const response = await fetchBounded(fetchImpl, apiUrl(suffix), {
      method,
      redirect: "manual",
      headers: { Authorization: `Bearer ${normalizedKey}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}),
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }, { signal, timeoutMs: requestTimeoutMs, submission });
    if (response.status >= 300 && response.status < 400) throw new GenerationProviderError("service", "方舟 API 不允许重定向", { retryable: false });
    if (!response.ok) {
      let rejected;try { rejected = await responseJson(response, { signal, timeoutMs: requestTimeoutMs }); } catch {}
      throw arkResponseError(response.status, rejected, response.headers, false, normalizedKey);
    }
    try { return await responseJson(response, { signal, timeoutMs: requestTimeoutMs }); }
    catch (error) {
      if (error instanceof GenerationProviderError) throw withResponseDetails(error, response.status, null, response.headers, submission ? 'submit' : 'poll');
      throw requestFailure(error, response, submission ? 'submit' : 'poll', '方舟响应未完整收到，请核对原任务与网络', signal?.aborted);
    }
  };

  const downloadTaskVideo = async (rawUrl, remoteTaskId, directory, signal, recordDiagnostic) => {
    const options = { signal, recordDiagnostic, resolveHost, downloadTimeoutMs, maxVideoBytes };
    if (!guyscode) return downloadVideo(fetchImpl, rawUrl, directory, options);
    let contentUrl;
    try { contentUrl = new URL(rawUrl, base.origin); }
    catch { throw new GenerationProviderError("service", "方舟返回了无效的视频地址", { retryable: false }); }
    const expected = new URL(apiUrl(`/${encodeURIComponent(remoteTaskId)}/content`));
    if (contentUrl.origin === expected.origin && contentUrl.pathname === expected.pathname && !contentUrl.search && !contentUrl.hash) {
      const response = await fetchBounded(fetchImpl, expected.toString(), {
        method: "GET", redirect: "manual", headers: { Authorization: `Bearer ${normalizedKey}`, Accept: "video/*" },
      }, { signal, timeoutMs: requestTimeoutMs });
      if (response.status === 409) throw new GenerationProviderError("service", "视频已生成，下载入口尚未就绪；稍后继续核对同一任务", { retryable: true });
      if (response.status !== 307 || !response.headers.get("location")) {
        throw new GenerationProviderError("service", "视频下载入口未返回预期的跳转", { retryable: true });
      }
      let signedUrl;
      try { signedUrl = new URL(response.headers.get("location"), expected).toString(); }
      catch { throw new GenerationProviderError("service", "视频下载入口跳转地址无效", { retryable: true }); }
      return downloadVideo(fetchImpl, signedUrl, directory, options);
    }
    if (rawUrl.startsWith("/")) throw new GenerationProviderError("service", "视频下载入口地址无效", { retryable: false });
    return downloadVideo(fetchImpl, rawUrl, directory, options);
  };

  const results = createVideoResultHandler({ apiKey: normalizedKey, baseUrl: base.toString(), provider: 'volcengine-ark-video', model: normalizedModel, registerArtifact,
    download: async (url, directory, context) => downloadTaskVideo(url, await results.taskId(context), directory, context.signal, context.recordDiagnostic) });
  const finishTask = async (input, context, remoteTaskId, initial) => {
    const existing = typeof findArtifact === "function" ? await findArtifact(context.job.id) : null;
    if (existing) return { state: "succeeded", providerTaskId: remoteTaskId, artifactId: existing.id, recovered: true };
    const restored = await results.restore(input, context); if (restored) return restored;
    const deadline = Date.now() + maxPollMs;
    let task = initial;
    while (true) {
      const status = statusOf(task, "queued");
      await context.report({ providerJobId: remoteTaskId, providerStatus: status, progress: progressOf(task, status) });
      if (guyscode && PROCESSING.has(status) && task?.error?.code === "UPSTREAM_SUBMISSION_UNKNOWN") {
        const updatedAt = Number(task.updated_at);
        if (Number.isFinite(updatedAt) && updatedAt > 0 && Date.now() - updatedAt * 1000 > 2 * 60 * 1000) {
          throw new GenerationProviderError("service", "代理未确认上游是否接单，远端状态待核对，请勿重复提交付费任务", { retryable: true });
        }
      }
      if (SUCCEEDED.has(status)) {
        const billing = videoUsageCost(task, context.job.costEstimate || estimateCost(input));
        await context.report({ billing });
        const videoUrl = videoUrlOf(task);
        if (!videoUrl) throw new GenerationProviderError("service", "远端任务已完成，但未返回视频下载地址", { retryable: true });
        return results.save(videoUrl, input, context, { providerTaskId: remoteTaskId, ...(billing ? { billing } : {}) });
      }
      if (FAILED.has(status)) {
        const rejection = arkResponseError(null, task, null, true, normalizedKey);
        if (rejection) throw rejection;
        throw new GenerationProviderError("service", "方舟视频生成失败，请调整提示词或参数后重试", { retryable: true, remoteTerminal: true });
      }
      if (CANCELLED.has(status)) throw new GenerationProviderError("cancelled", "方舟任务已取消", { retryable: true, remoteTerminal: true });
      if (!PROCESSING.has(status)) throw withResponseDetails(new GenerationProviderError("service", "方舟返回了未知的任务状态，可恢复核对原任务", { retryable: false }), null, task, null, "poll");
      if (Date.now() >= deadline) throw new GenerationProviderError("network", "本次等待已超时，稍后会继续核对同一远端任务", { retryable: true });
      try { await sleep(guyscode ? Math.max(3000, pollIntervalMs) : pollIntervalMs, undefined, { signal: context.signal }); }
      catch { throw new GenerationProviderError("cancelled", "任务已取消", { retryable: false }); }
      task = await apiRequest("GET", `/${encodeURIComponent(remoteTaskId)}`, null, context.signal);
    }
  };

  const provider = defineProvider({
    id: "volcengine-ark-video",
    displayName: displayName?.trim() || "火山方舟视频",
    model: normalizedModel,
    sourceType: "generated",
    executionLocation: "remote",
    realGeneration: true,
    sendsAssets: true,
    kinds: ["video"],
    cost: { mode: "unknown" },
    estimateCost,
    resolution: videoBilling.resolution,
    run: async (input, context) => {
      const estimate = estimateCost({ ...input, model: context.job.model || normalizedModel });
      assertCostWithinBudget(estimate);
      if (context.job.costEstimate && JSON.stringify(context.job.costEstimate) !== JSON.stringify(estimate)) {
        throw new GenerationProviderError('input', '视频计价在排队期间已变化，请重新准备生成', { retryable: false });
      }
      if (guyscode && input.seed != null) {
        throw new GenerationProviderError("input", "Guyscode Seedance Official V3 不支持固定随机种子，请清空视频配置中的种子", { retryable: false });
      }
      const taskModel = context.job.model || normalizedModel;
      const firstFrame = guyscode && ["doubao-seedance-2-0-260128", "sd-2-0"].includes(taskModel);
      const referenceContent = await readReferences(input, readReference, readMediaInput, guyscode, firstFrame && !input.videoReference, { maxCount: require('../shared/video-services.cjs').videoCapabilities('volcengine-ark',taskModel).maxImages, maxBytes: 45*1024*1024 });
      const audioReferenceContent = await require('./audio-reference-input.cjs').audioContent(input,readAudioReference,context.signal);
      const videoContent=[];
      for (const reference of require('../shared/video-reference-inputs.cjs').videoReferencesFor(input)) {
        let url;try { url = await require('./video-reference.cjs').uploadFrozenVideoReference({...input,videoReference:reference},readVideoReference,uploadVideoReference,context); } catch(error) { throw new GenerationProviderError('input',error.message); }
        videoContent.push({type:'video_url',video_url:{url},role:'reference_video'});
      }
      const taskType = input.videoTaskType || 'edit';
      const ark25 = /seedance-2-5/.test(taskModel);
      const retained = Boolean(input.videoReference && ark25 && taskType==='edit');
      const adaptive = ark25 && (input.videoReference && taskType!=='reference' || referenceContent.some(ref=>['first_frame','last_frame'].includes(ref.role)));
      const body = {
        model: taskModel,
        content: [{ type: "text", text: promptFor(input) }, ...referenceContent, ...videoContent, ...audioReferenceContent],
        ratio: adaptive ? 'adaptive' : input.aspectRatio,
        ...(input.videoReference && /seedance-2-5/.test(taskModel) ? {omni_reference_task_type:taskType} : {}),
        duration: retained ? -1 : input.durationSeconds,
        resolution: input.resolution || videoBilling.resolution,
        watermark: false,
        ...(input.generateAudio !== undefined ? {generate_audio:input.generateAudio} : {}),
        ...(!guyscode && input.seed !== null ? { seed: input.seed } : {}),
      };
      if (Buffer.byteLength(JSON.stringify(body)) > 64*1024*1024) throw new GenerationProviderError('input','视频请求总大小超过64MB，请减少参考素材');
      const submitted = await apiRequest("POST", "", body, context.signal, true, guyscode ? context.job.id : null);
      const remoteTaskId = taskIdOf(submitted);
      await results.remember(remoteTaskId, context);
      await context.report({ providerJobId: remoteTaskId, providerStatus: statusOf(submitted, "queued"), progress: 0.05 });
      return finishTask(input, context, remoteTaskId, submitted);
    },
    reconcileWithoutTaskId: true,
    reconcile: async (input, context) => {
      const restored = await results.restore(input, context); if (restored) return restored;
      const remoteTaskId = taskIdOf({ id: await results.taskId(context) });
      const task = await apiRequest("GET", `/${encodeURIComponent(remoteTaskId)}`, null, context.signal);
      return finishTask(input, context, remoteTaskId, task);
    },
    ...(guyscode ? {} : { cancel: async (_input, context) => {
      const remoteTaskId = taskIdOf({ id: context.job.providerJobId });
      const response = await fetchBounded(fetchImpl, apiUrl(`/${encodeURIComponent(remoteTaskId)}`), {
        method: "DELETE", redirect: "manual", headers: { Authorization: `Bearer ${normalizedKey}`, Accept: "application/json" },
      }, { signal: context.signal, timeoutMs: requestTimeoutMs });
      if (response.status >= 300 && response.status < 400) throw new GenerationProviderError("service", "方舟 API 不允许重定向", { retryable: false });
      if (!response.ok) throw providerErrorForStatus(response.status, response.headers);
      return { cancelled: true };
    } }),
  });
  return provider;
}

module.exports = {
  readReferences,
  downloadVideo,
  createArkVideoProvider,
  assertPublicMediaUrl,
  isPrivateAddress,
  taskIdOf,
  statusOf,
  videoUrlOf,
  promptFor,
};

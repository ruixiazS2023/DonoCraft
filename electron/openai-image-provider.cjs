const { cleanupTemporary } = require('./operation-error.cjs');
const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const fs = require("node:fs");
const fsp = fs.promises;
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const sharp = require("sharp");
const { defineProvider, GenerationProviderError, retryAfterMs } = require("./generation-provider.cjs");
const { normalizeApiKey, normalizeBaseUrl, normalizeModel } = require("./provider-settings.cjs");

const { createMediaResultHandler } = require('./media-result-handler.cjs');
const { readMediaBody } = require('./media-transfer.cjs');

const MAX_RESPONSE_BYTES = 80 * 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const MAX_REFERENCE_COUNT = 4;
const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
const SIZES = { "16:9": "1536x864", "9:16": "864x1536", "1:1": "1024x1024" };
// The image edit endpoint accepts the API's canonical landscape/portrait sizes.
// Crop the returned image back to the requested canvas ratio before saving it.
const EDIT_SIZES = { "16:9": "1536x1024", "9:16": "1024x1536", "1:1": "1024x1024" };
const OUTPUT_DIMENSIONS = { "16:9": { width: 1536, height: 864 }, "9:16": { width: 864, height: 1536 }, "1:1": { width: 1024, height: 1024 } };

function providerErrorForStatus(status, headers, errorCode) {
  if (errorCode === 'image_generation_submission_unknown') return new GenerationProviderError('service',
    '图片服务可能已受理请求，但结果尚未确认；请先核对供应商任务与账单', { retryable: false, submissionUnknown: true });
  if (status === 401 || status === 403) return new GenerationProviderError("auth", "图片 API Key 无效或没有所选模型权限", { retryable: false });
  if (status === 402) return new GenerationProviderError("quota", "OpenAI 账户额度不足，请检查账户余额", { retryable: false });
  if (status === 429) return new GenerationProviderError("rate_limit", "OpenAI 请求过于频繁，请稍后重试", { retryable: true, retryAfterMs: retryAfterMs(headers) });
  if (status === 409) return new GenerationProviderError('service', '图片请求发生冲突，请核对供应商任务及幂等键', { retryable: false });
  if (status >= 400 && status < 500) return new GenerationProviderError("input", "OpenAI 拒绝了图片生成参数，请检查提示词和模型权限", { retryable: false });
  return new GenerationProviderError("service", "OpenAI 图片服务暂时不可用，请稍后重试", { retryable: true });
}


function scopedSignal(parent, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) controller.abort(parent.reason);
  else parent?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  return { signal: controller.signal, timedOut: () => timedOut,
    dispose: () => { clearTimeout(timer); parent?.removeEventListener("abort", onAbort); } };
}

async function fetchBounded(fetchImpl, url, init, signal, timeoutMs) {
  const { withResponseDetails, requestFailure } = createResponseDiagnostics(init.headers.Authorization?.replace(/^Bearer /, ''));
  const scope = scopedSignal(signal, timeoutMs);
  let response;
  try {
    response = await fetchImpl(url, { ...init, redirect: "manual", signal: scope.signal });
    if (response.status >= 300 && response.status < 400) throw new GenerationProviderError("service", "OpenAI API 不允许重定向", { retryable: false });
    if (!response.ok) {
      const payload = await readErrorResponse(response, scope.signal);
      throw withResponseDetails(providerErrorForStatus(response.status, response.headers, payload?.error?.code), response.status, payload, response.headers, 'submit');
    }
    return await readMediaBody(response, { maxBytes: MAX_RESPONSE_BYTES, signal: scope.signal });
  } catch (error) {
    if (error instanceof GenerationProviderError) throw withResponseDetails(error, response?.status, null, response?.headers, 'submit');
    throw requestFailure(error, response, 'submit', scope.timedOut() ? '连接 OpenAI 超时，请核对原任务' : 'OpenAI 响应未完整收到，请核对原任务与网络', signal?.aborted);
  } finally { await response?.body?.cancel().catch(() => {}); scope.dispose(); }
}

function promptFor(input) {
  const primary = input.prompt.trim() || input.script.trim().slice(0, 4000);
  const notes = input.assetRefs.map((item) => `${item.usage || "general"} · ${item.type}:${item.name} V${item.version} ${item.continuityNote}`.trim()).join("\n");
  const settings = input.settingSnapshot?.values || {};
  const settingLines = [["视觉风格", settings.visualStyle], ["色彩", settings.colorPalette], ["氛围", settings.mood],
    ["镜头语言", settings.cameraLanguage], ["保持约束", settings.continuityRules]]
    .filter(([, value]) => value).map(([label, value]) => `${label}：${value}`).join("\n");
  const revision = input.changeNote ? `\n\n修改要求：\n${input.changeNote}` : "";
  return `${primary}${settingLines ? `\n\n项目创作设定（按本次快照执行）：\n${settingLines}` : ""}${notes ? `\n\n连续性要求：\n${notes}` : ""}${revision}`.slice(0, 12000);
}

async function readReferences(input, readReference) {
  const candidates = input.assetRefs.filter((item) => item.image).slice(0, MAX_REFERENCE_COUNT);
  const references = [];
  let total = 0;
  for (const reference of candidates) {
    let file;
    try { file = await readReference(reference.versionId); }
    catch { throw new GenerationProviderError("input", `参考图“${reference.name}”已失效，请重新导入`, { retryable: false }); }
    if (!file || file.sha256 !== reference.image.sha256 || file.sizeBytes !== reference.image.sizeBytes || file.mimeType !== reference.image.mimeType) {
      throw new GenerationProviderError("input", `参考图“${reference.name}”已发生变化，请重新选择版本`, { retryable: false });
    }
    total += file.sizeBytes;
    if (total > MAX_REFERENCE_BYTES) throw new GenerationProviderError("input", "发送的参考图总计不能超过 20 MB", { retryable: false });
    let handle;
    let bytes;
    try {
      handle = await fsp.open(file.file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size !== file.sizeBytes) throw new Error();
      bytes = await handle.readFile();
    } catch {
      throw new GenerationProviderError("input", `参考图“${reference.name}”已发生变化，请重新选择版本`, { retryable: false });
    } finally { await handle?.close().catch(() => {}); }
    if (createHash("sha256").update(bytes).digest("hex") !== file.sha256) {
      throw new GenerationProviderError("input", `参考图“${reference.name}”已发生变化，请重新选择版本`, { retryable: false });
    }
    references.push({ bytes, mimeType: file.mimeType, name: reference.name });
  }
  return references;
}

function imageBytesFromResponse(bytes) {
  let value;
  try { value = JSON.parse(bytes.toString("utf8")); }
  catch { throw new GenerationProviderError("service", "OpenAI 返回了无法识别的响应", { retryable: false }); }
  const encoded = value?.data?.[0]?.b64_json;
  if (typeof encoded !== "string" || !encoded || encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 8 ||
      encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new GenerationProviderError("service", "OpenAI 响应缺少有效图片", { retryable: false });
  }
  const image = Buffer.from(encoded, "base64");
  if (!image.length || image.length > MAX_IMAGE_BYTES || image.toString("hex", 0, 8) !== "89504e470d0a1a0a") {
    throw new GenerationProviderError("service", "OpenAI 返回的图片格式无效", { retryable: false });
  }
  return image;
}

async function normalizeOutputAspect(image, aspectRatio) {
  const target = OUTPUT_DIMENSIONS[aspectRatio];
  if (!target) return image;
  let metadata;
  try { metadata = await sharp(image).metadata(); }
  catch { return image; }
  if (metadata.width === target.width && metadata.height === target.height) return image;
  return sharp(image).resize({ ...target, fit: "cover", position: "centre" }).png().toBuffer();
}

function createOpenAIImageProvider({ custom = false, baseUrl, apiKey, model = "gpt-image-2", fetchImpl = globalThis.fetch,
  readReference, registerArtifact, findArtifact, resolveHost, requestTimeoutMs = 10 * 60 * 1000 } = {}) {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  const normalizedKey = normalizeApiKey(apiKey);
  const normalizedModel = normalizeModel(model, "image", custom ? "custom" : "openai");
  if (typeof fetchImpl !== "function" || typeof readReference !== "function" || typeof registerArtifact !== "function") {
    throw new Error("OpenAI 图片 Provider 依赖无效");
  }
  const handlers = createMediaResultHandler({ apiKey: normalizedKey, baseUrl: normalizedBaseUrl, fetchImpl, resolveHost, findArtifact,
    timeoutMs: requestTimeoutMs, maxBytes: MAX_IMAGE_BYTES,
    request: async (input, context) => {
      const references = await readReferences(input, readReference);
      const requestModel = normalizeModel(context.job.model || normalizedModel, 'image', custom ? 'custom' : 'openai');
      const isImage25 = requestModel === 'gpt-image-2.5-flare' || requestModel === 'gpt-image-2.5-sunburst';
      const headers = { Authorization: `Bearer ${normalizedKey}`, Accept: "application/json", 'Idempotency-Key': context.job.id };
      let body;
      let endpoint;
      if (references.length) {
        endpoint = "images/edits";
        body = new FormData();
        body.append("model", requestModel);
        body.append("prompt", promptFor(input));
        body.append("size", (isImage25 ? SIZES : EDIT_SIZES)[input.aspectRatio]);
        if (!isImage25) body.append("quality", "medium");
        body.append("n", "1");
        body.append("output_format", "png");
        references.forEach((reference, index) => body.append(references.length === 1 ? "image" : "image[]", new Blob([reference.bytes], { type: reference.mimeType }), `reference-${index + 1}.png`));
      } else {
        endpoint = "images/generations";
        headers["Content-Type"] = "application/json";
        body = JSON.stringify({ model: requestModel, prompt: promptFor(input),
          size: SIZES[input.aspectRatio], ...(!isImage25 ? { quality: "medium" } : {}), output_format: "png", n: 1 });
      }
      await context.report({ providerStatus: "generating", progress: 0.1 });
      const response = await fetchBounded(fetchImpl, `${normalizedBaseUrl}/${endpoint}`, { method: "POST", headers, body }, context.signal, requestTimeoutMs);
      let payload; try { payload = JSON.parse(response.toString('utf8')); } catch {}
      if (payload?.data?.[0]?.url && !payload.data[0].b64_json) return { url: payload.data[0].url };
      return { bytes: imageBytesFromResponse(response) };
    },
    save: async ({ bytes }, input, context) => {
      let image;
      try {
        const decoder = sharp(bytes, { limitInputPixels: 64 * 1024 * 1024 });
        const metadata = await decoder.metadata();
        if (!['png', 'jpeg', 'webp'].includes(metadata.format)) throw Error();
        image = await normalizeOutputAspect(await decoder.png().toBuffer(), input.aspectRatio);
      } catch { throw new GenerationProviderError('service', '收到的文件无法解码为图片；原结果保留，不会重新生成'); }
      await context.report({ providerStatus: "saving", progress: 0.9 });
      const directory = await fsp.mkdtemp(path.join(os.tmpdir(), "donocraft-openai-image-"));
      try {
        const file = path.join(directory, "result.png");
        await fsp.writeFile(file, image, { flag: "wx", mode: 0o600 });
        const artifact = await registerArtifact(file, { shotId: input.shotId, jobId: context.job.id, signal: context.signal,
            metadata: { provider: "openai-image", model: context.job.model || normalizedModel } });
        return { state: "succeeded", artifactId: artifact.id };
      } finally { await cleanupTemporary(directory, context); }
    },
  });
  return defineProvider({ id: 'openai-image', displayName: 'OpenAI 图片', model: normalizedModel,
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: true,
    kinds: ['image'], cost: { mode: 'unknown' }, ...handlers });
}

module.exports = { createOpenAIImageProvider, imageBytesFromResponse, normalizeOutputAspect, promptFor };

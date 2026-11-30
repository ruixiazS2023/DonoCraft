const { cleanupTemporary } = require('./operation-error.cjs');
const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { defineProvider, GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { normalizeBaseUrl, normalizeApiKey, normalizeModel } = require('./provider-settings.cjs');
const { normalizeWanBaseUrl } = require('../shared/video-services.cjs');
const { readReferences } = require('./ark-video-provider.cjs');
const { promptFor, normalizeOutputAspect } = require('./openai-image-provider.cjs');
const { imageServices } = require('../shared/image-services.cjs');

const { createMediaResultHandler } = require('./media-result-handler.cjs');
const { readMediaBody } = require('./media-transfer.cjs');

const MB = 1024 * 1024;
const sizes = { '16:9': '1536x864', '9:16': '864x1536', '1:1': '1024x1024' };
const fail = (code, message, options) => new GenerationProviderError(code, message, options);

function base64Bytes(value) {
  if (typeof value !== 'string' || !value || value.length > Math.ceil(50 * MB / 3) * 4 + 4 || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw fail('service', '图片服务未返回有效的图片数据');
  }
  return Buffer.from(value, 'base64');
}
function validateReferences(input, providerId) {
  const refs = [...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || [])];
  if (providerId === 'minimax' && (refs.length > 1 || refs.some(ref => ref.type !== 'character'))) {
    throw fail('input', 'MiniMax 图片仅支持一张人物主体参考，不支持通用场景或上游图片编辑');
  }
  for (const ref of refs) {
    const image = ref.image || ref;
    const limit = providerId === 'minimax' ? 10 : providerId === 'aliyun-wan' ? 20 : 30;
    const formats = providerId === 'minimax' ? ['image/jpeg', 'image/png'] : ['image/jpeg', 'image/png', 'image/webp'];
    const minimum = providerId === 'aliyun-wan' ? 240 : providerId === 'volcengine-ark' ? 15 : 1;
    const maxRatio = providerId === 'aliyun-wan' ? 8 : providerId === 'volcengine-ark' ? 16 : Infinity;
    if (!formats.includes(image.mimeType) || !Number.isSafeInteger(image.sizeBytes) || image.sizeBytes <= 0 || image.sizeBytes > limit * MB || (providerId === 'minimax' && image.sizeBytes === limit * MB) ||
      !Number.isInteger(image.width) || !Number.isInteger(image.height) || Math.min(image.width, image.height) < minimum ||
      (providerId === 'aliyun-wan' && Math.max(image.width, image.height) > 8000) ||
      (providerId === 'volcengine-ark' && image.width * image.height > 36000000) || image.width / image.height < 1 / maxRatio || image.width / image.height > maxRatio) {
      throw fail('input', '参考图片的格式、大小或尺寸不符合所选图片服务要求');
    }
  }
}
function createNativeImageProvider({ providerId, baseUrl, apiKey, model, fetchImpl = fetch, readReference, readMediaInput,
  registerArtifact, findArtifact, resolveHost, requestTimeoutMs = 10 * 60 * 1000 } = {}) {
  if (!['volcengine-ark', 'minimax', 'aliyun-wan'].includes(providerId)) throw new Error('图片服务无效');
  const base = normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(baseUrl) : baseUrl);
  const key = normalizeApiKey(apiKey);
  const normalizedModel = normalizeModel(model, 'image', providerId);
  const { requestFailure, withResponseDetails } = createResponseDiagnostics(key);
  if (typeof registerArtifact !== 'function' || typeof fetchImpl !== 'function') throw new Error('图片服务依赖无效');
  const handlers = createMediaResultHandler({ apiKey: key, baseUrl: base, fetchImpl, resolveHost, findArtifact,
    maxBytes: 50 * MB, timeoutMs: requestTimeoutMs,
    request: async (input, context) => {
      const requestModel = normalizeModel(context.job.model || normalizedModel, 'image', providerId);
      if (providerId === 'aliyun-wan' && context.job.costEstimate && JSON.stringify(context.job.costEstimate) !== JSON.stringify(require('./wan-pricing.cjs').estimateWanImageCost({ baseUrl: base, model: normalizedModel }, { ...input, model: requestModel }))) throw fail('input', '图片计价已变化，请重新确认');
      if (!sizes[input.aspectRatio]) throw fail('input', '图片比例不受支持');
      if (input.seed != null && (!Number.isInteger(input.seed) || input.seed < 0 || input.seed > 2147483647)) throw fail('input', '图片种子需为0至2147483647的整数');
      validateReferences(input, providerId);
      const refs = await readReferences(input, readReference, readMediaInput, false, false, { kind: 'image', maxCount: providerId === 'minimax' ? 1 : providerId === 'aliyun-wan' ? 9 : 10, maxBytes: 45 * MB });
      const images = refs.map(ref => ref.image_url.url);
      const prompt = promptFor(input);
      if (providerId === 'minimax' && prompt.length > 1500) throw fail('input', 'MiniMax 图片提示词连同创作设定不能超过1500字符，请缩短后再生成');
      const seed = input.seed == null ? {} : { seed: input.seed };
      const body = providerId === 'volcengine-ark'
          ? { model: requestModel, prompt, size: sizes[input.aspectRatio], response_format: 'b64_json', sequential_image_generation: 'disabled', stream: false, watermark: false, ...seed, ...(images.length ? { image: images } : {}) }
          : providerId === 'minimax'
            ? { model: requestModel, prompt, aspect_ratio: input.aspectRatio, response_format: 'base64', n: 1, ...seed, ...(images.length ? { subject_reference: [{ type: 'character', image_file: images[0] }] } : {}) }
            : { model: requestModel, input: { messages: [{ role: 'user', content: [{ text: prompt }, ...images.map(image => ({ image }))] }] }, parameters: { size: sizes[input.aspectRatio].replace('x', '*'), n: 1, watermark: false, ...seed } };
      const route = providerId === 'volcengine-ark' ? '/images/generations' : providerId === 'minimax' ? '/image_generation' : '/services/aigc/multimodal-generation/generation';
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(requestTimeoutMs)]);
      let response;
      try {
        await context.report({ providerStatus: 'generating', progress: 0.1 });
        response = await fetchImpl(base + route, { method: 'POST', redirect: 'error', signal,
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body) });
        if (!response.ok) {
          const code = [401, 403].includes(response.status) ? 'auth' : response.status === 402 ? 'quota' : response.status === 429 ? 'rate_limit' : response.status < 500 ? 'input' : 'service';
          throw withResponseDetails(fail(code, `图片服务请求失败（HTTP ${response.status}）`, { remoteTerminal: response.status < 500,
            retryable: response.status === 429, submissionUnknown: response.status >= 500, retryAfterMs: retryAfterMs(response.headers) }), response.status, await readErrorResponse(response, signal), response.headers, 'submit');
        }
        const raw = await readMediaBody(response, { maxBytes: 80 * MB, signal });
        let payload;
        try { payload = JSON.parse(raw.toString('utf8')); }
        catch { throw fail('service', '图片服务响应格式无效'); }
        if (providerId === 'minimax') {
          if (!Number.isInteger(payload.base_resp?.status_code)) throw fail('service', 'MiniMax 图片响应缺少状态码');
          if (payload.base_resp.status_code !== 0) {
            const error = require('./minimax-api.cjs').apiError(payload.base_resp.status_code, true, response.headers);
            throw withResponseDetails(error, response.status, payload, response.headers, 'submit');
          }
        }
        if (payload.error || payload.code) throw withResponseDetails(fail('service', '图片服务未返回成功结果', { remoteTerminal: true }), response.status, payload, response.headers, 'submit');

        const encoded = providerId === 'minimax' ? payload.data?.image_base64?.[0] : payload.data?.[0]?.b64_json;
        if (encoded) return { bytes: base64Bytes(encoded) };
        const url = providerId === 'aliyun-wan' ? payload.output?.choices?.[0]?.message?.content?.find(item => item.image)?.image
          : providerId === 'minimax' ? payload.data?.image_urls?.[0] : payload.data?.[0]?.url;
        return { url };
      } catch (error) {
        if (error instanceof GenerationProviderError) {
          if (!error.remoteTerminal && !error.retryable) error.submissionUnknown = true;
          throw withResponseDetails(error, response?.status, null, response?.headers, 'submit');
        }
        throw requestFailure(error, response, 'submit', '图片请求结果未确认，请核对服务记录；不会自动重复生成', context.signal.aborted);
      }
    },
    save: async ({ bytes }, input, context) => {
      let output;
      try {
        const decoder = sharp(bytes, { limitInputPixels: 64 * 1024 * 1024 });
        const metadata = await decoder.metadata();
        if (!['png', 'jpeg', 'webp'].includes(metadata.format)) throw Error();
        output = await normalizeOutputAspect(await decoder.png().toBuffer(), input.aspectRatio);
      } catch { throw fail('service', '收到的文件无法解码为图片；原结果保留，不会重新生成'); }
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-native-image-'));
      try {
        const file = path.join(directory, 'result.png');
        await fs.writeFile(file, output, { flag: 'wx', mode: 0o600 });
        const artifact = await registerArtifact(file, { shotId: input.shotId, jobId: context.job.id, signal: context.signal,
          metadata: { provider: `${providerId}-image`, model: context.job.model || normalizedModel } });
        return { state: 'succeeded', artifactId: artifact.id };
      } finally { await cleanupTemporary(directory, context); }
    },
  });
  return defineProvider({ id: `${providerId}-image`, displayName: `${imageServices[providerId].name} 图片`, model: normalizedModel,
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: true, kinds: ['image'], cost: { mode: 'unknown' },
    ...(providerId === 'aliyun-wan' ? { estimateCost: input => require('./wan-pricing.cjs').estimateWanImageCost({ baseUrl: base, model: normalizedModel }, input) } : {}),
    ...handlers,
  });
}
module.exports = { createNativeImageProvider };

const { createVideoResultHandler } = require('./video-result-handler.cjs');
const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { defineProvider, GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { normalizeBaseUrl, normalizeApiKey, normalizeModel } = require('./provider-settings.cjs');
const { downloadVideo, readMediaBody } = require('./media-transfer.cjs');
const { readReferences, promptFor } = require('./ark-video-provider.cjs');
const { estimateVideoCost, assertCostWithinBudget, normalizeVideoBilling } = require('./video-pricing.cjs');
const taskId = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) throw new GenerationProviderError('service', '视频接口返回了无效任务编号');
  return value;
};
function createCustomVideoProvider({ baseUrl, apiKey, model, billing, fetchImpl = fetch, readReference, readMediaInput,
  registerArtifact, findArtifact, resolveHost, sleep = delay, pollIntervalMs = 3000, maxPollMs = 30 * 60 * 1000,
  requestTimeoutMs = 30000, maxVideoBytes = 512 * 1024 * 1024 }) {
  const base = normalizeBaseUrl(baseUrl), key = normalizeApiKey(apiKey);
  const { requestFailure, withResponseDetails, responseDetails } = createResponseDiagnostics(key);
  model = normalizeModel(model, 'video', 'custom');
  const settings = normalizeVideoBilling(billing);
  const validate = input => {
    try { require('../shared/connection-protocols.cjs').assertCustomVideoEndpoint(base); }
    catch (error) { throw new GenerationProviderError('input', error.message); }
    require('../shared/video-generation-controls.cjs').validateVideoControls('custom',input,input.model || model,input.resolution || settings.resolution);
    const refs = [...(input.assetRefs || []).filter(item => item.image), ...(input.mediaInputs || []), ...(input.pendingImageRoles || []).map(role => ({ role }))];
    if (require('../shared/video-reference-inputs.cjs').audioReferencesFor(input).length || require('../shared/video-reference-inputs.cjs').videoReferencesFor(input).length || input.seed != null || refs.length > 1 || refs.some(item => item.role !== 'first_frame')) throw new GenerationProviderError('input', 'Videos 兼容协议仅支持文生视频或一张首帧，不支持种子、尾帧与声音参考');
    if (!['16:9', '9:16'].includes(input.aspectRatio) || ![4, 8, 12].includes(input.durationSeconds) || (input.resolution || settings.resolution) !== '720p') throw new GenerationProviderError('input', 'Videos 兼容协议支持 720p 横竖画幅和 4、8、12 秒');
    normalizeModel(input.model || model, 'video', 'custom');
  };
  const estimateCost = input => {
    validate(input);
    if (settings.mode === 'manual' && settings.unit !== 'second') throw new GenerationProviderError('input', 'Videos 兼容协议的自定义计价仅支持每秒视频');
    return estimateVideoCost({ baseUrl: 'https://custom.invalid/v1', model, billing: settings }, input);
  };
  const request = async (route, context, { body } = {}) => {
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(requestTimeoutMs)]);
    let response;
    try {
      response = await fetchImpl(`${base}${route}`, { method: body ? 'POST' : 'GET', body, signal, redirect: 'error',
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Idempotency-Key': context.job.id } : {}) } });
      if (!response.ok) throw withResponseDetails(new GenerationProviderError([401, 403].includes(response.status) ? 'auth' : response.status === 429 ? 'rate_limit' : response.status < 500 ? 'input' : 'service',
        `视频接口请求失败（HTTP ${response.status}）`, { remoteTerminal: Boolean(body) && response.status < 500, retryable: !body, retryAfterMs: retryAfterMs(response.headers) }), response.status, await readErrorResponse(response, signal), response.headers, body ? 'submit' : 'poll');
      const task = JSON.parse((await readMediaBody(response, { maxBytes: 1024 * 1024, signal })).toString('utf8'));
      if (!task || typeof task !== 'object' || Array.isArray(task)) throw Error('任务响应无效');
      Object.defineProperty(task, 'responseDetails', { value: responseDetails(response.status, task, response.headers, body ? 'submit' : 'poll') });
      return task;
    } catch (error) {
      if (error instanceof GenerationProviderError) throw withResponseDetails(error, response?.status, null, response?.headers, body ? 'submit' : 'poll');
      throw requestFailure(error, response, body ? 'submit' : 'poll', body ? '未能确认视频提交结果，请核对原任务，避免重复计费' : '视频查询或内容读取失败，稍后核对同一任务', context.signal.aborted);
    } finally { await response?.body?.cancel().catch(() => {}); }
  };
  const results = createVideoResultHandler({ apiKey: key, baseUrl: base, provider: 'custom-video', model, registerArtifact,
    download: (url, directory, context) => downloadVideo(fetchImpl, url, directory, { signal: context.signal, recordDiagnostic: context.recordDiagnostic, resolveHost,
      downloadTimeoutMs: 5 * 60 * 1000, maxVideoBytes, authenticated: true, headers: { Authorization: `Bearer ${key}` } }) });
  const finish = async (input, context, id) => {
    const existing = await findArtifact?.(context.job.id);
    if (existing) return { artifactId: existing.id, providerTaskId: id, recovered: true };
    const restored = await results.restore(input, context); if (restored) return restored;
    const deadline = Date.now() + maxPollMs;
    while (true) {
      const task = await request(`/videos/${taskId(id)}`, context);
      if (taskId(task.id) !== id || !['queued', 'in_progress', 'completed', 'failed'].includes(task.status)) throw withResponseDetails(new GenerationProviderError('service', '视频查询结果或任务状态与原任务不匹配'), null, task, null, 'poll');
      await context.report({ providerJobId: id, providerStatus: task.status, progress: task.status === 'completed' ? .95 : Math.min(.9, Math.max(.1, Number(task.progress) / 100 || .1)) });
      if (task.status === 'failed') throw withResponseDetails(new GenerationProviderError('service', '视频任务生成失败，请核对服务端记录', { remoteTerminal: true }), null, task, null, 'poll');
      if (task.status === 'completed') {
        return results.save(`${base}/videos/${id}/content`, input, context, { providerTaskId: id });
      }
      if (Date.now() >= deadline) throw new GenerationProviderError('network', '视频任务仍在处理中，请稍后核对同一任务', { retryable: false });
      await sleep(pollIntervalMs, undefined, { signal: context.signal });
    }
  };
  return defineProvider({ id: 'custom-video', displayName: '自定义视频', model, resolution: settings.resolution, kinds: ['video'], sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: true,
    cost: { mode: 'unknown' }, estimateCost,
    async run(input, context) {
      assertCostWithinBudget(estimateCost(input));
      const body = new FormData(); body.set('model', context.job.model || model); body.set('prompt', promptFor(input)); body.set('seconds', String(input.durationSeconds)); body.set('size', input.aspectRatio === '16:9' ? '1280x720' : '720x1280');
      const references = await readReferences(input, readReference, readMediaInput, false, true);
      if (references[0]) {
        const [header, data] = references[0].image_url.url.split(',');
        body.set('input_reference', new Blob([Buffer.from(data, 'base64')], { type: header.slice(5, header.indexOf(';')) }), 'reference.png');
      }
      const task = await request('/videos', context, { body });
      let id;
      try { id = taskId(task.id); } catch { throw new GenerationProviderError('service', '视频提交结果未知，请核对服务端记录', { submissionUnknown: true }); }
      await results.remember(id, context);
      await context.report({ providerJobId: id, providerStatus: 'queued', progress: .1 });
      return finish(input, context, id);
    },
    reconcileWithoutTaskId: true,
    async reconcile(input, context) {
      return finish(input, context, taskId(await results.taskId(context)));
    },
  });
}
module.exports = { createCustomVideoProvider };

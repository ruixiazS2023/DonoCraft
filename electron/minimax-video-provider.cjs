const { createVideoResultHandler } = require('./video-result-handler.cjs');
const { createResponseDiagnostics } = require('./provider-response.cjs');
const { downloadVideo } = require('./media-transfer.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { defineProvider, GenerationProviderError } = require('./generation-provider.cjs');
const { normalizeModel } = require('./provider-settings.cjs');
const { normalizeVideoBilling, assertCostWithinBudget } = require('./video-pricing.cjs');
const { readReferences, promptFor } = require('./ark-video-provider.cjs');
const { validateVideoInput, isH3 } = require('../shared/minimax-options.cjs');
const { createMiniMaxApi } = require('./minimax-api.cjs');
const { estimateMiniMaxVideoCost } = require('./minimax-pricing.cjs');

function remoteId(value) {
  if (typeof value !== 'string' || !/^[0-9]{1,64}$/.test(value)) throw new GenerationProviderError('service', 'MiniMax 返回了无效的任务或文件编号');
  return value;
}

function createMiniMaxVideoProvider({ baseUrl, apiKey, model, billing, fetchImpl = fetch, registerArtifact, findArtifact,
  readReference, readMediaInput, readAudioReference, readVideoReference, uploadVideoReference, resolveHost = require('./media-host-resolver.cjs').createMediaHostResolver(fetchImpl), sleep = delay,
  pollIntervalMs = 3000, maxPollMs = 30 * 60 * 1000, requestTimeoutMs = 30000, downloadTimeoutMs = 5 * 60 * 1000,
  maxVideoBytes = 2 * 1024 * 1024 * 1024 }) {
  model = normalizeModel(model, 'video', 'minimax');
  const { withResponseDetails } = createResponseDiagnostics(apiKey);
  const settings = normalizeVideoBilling(billing || { resolution: '768p' });
  const api = createMiniMaxApi({ baseUrl, apiKey, fetchImpl, requestTimeoutMs });
  const estimateCost = input => {
    const taskModel = input.model || model, resolution = input.resolution || settings.resolution;
    try { validateVideoInput(input, taskModel, resolution); }
    catch (error) { throw new GenerationProviderError('input', error.message); }
    const maxPrompt = isH3(taskModel) ? 7000 : 2000;
    if (promptFor(input).length > maxPrompt) throw new GenerationProviderError('input', `MiniMax 视频提示词含项目设定最多 ${maxPrompt} 字，请精简后提交`);
    return estimateMiniMaxVideoCost({ baseUrl, model, billing: settings }, input);
  };
  const results = createVideoResultHandler({ apiKey, baseUrl, provider: 'minimax-video', model, registerArtifact,
    download: (url, directory, context) => downloadVideo(fetchImpl, url, directory, { signal: context.signal, recordDiagnostic: context.recordDiagnostic, resolveHost, downloadTimeoutMs, maxVideoBytes }) });
  const finish = async (input, context, taskId) => {
    const existing = await findArtifact?.(context.job.id);
    if (existing) return { artifactId: existing.id, providerTaskId: taskId, recovered: true };
    const restored = await results.restore(input, context); if (restored) return restored;
    const deadline = Date.now() + maxPollMs;
    const h3 = isH3(context.job.model || model);
    while (true) {
      const response = await api(h3 ? `/query/video_generation/${remoteId(taskId)}` : `/query/video_generation?task_id=${remoteId(taskId)}`, context, { version: h3 ? 2 : 1 });
      const task = h3 ? response.task : response;
      if (!task || remoteId(h3 ? task.id : task.task_id) !== taskId) throw new GenerationProviderError('service', 'MiniMax 查询结果与任务编号不匹配');
      const succeeded = h3 ? task.status === 'succeeded' : task.status === 'Success';
      await context.report({ providerJobId: taskId, providerStatus: task.status, progress: succeeded ? 0.95 : 0.2 });
      if (['Fail', 'failed', 'cancelled'].includes(task.status)) throw withResponseDetails(new GenerationProviderError(task.status === 'cancelled' ? 'cancelled' : 'service', 'MiniMax 视频生成失败或已取消，请核对账户任务', { remoteTerminal: true, retryable: task.status !== 'cancelled' }), null, response, null, 'poll');
      if (succeeded) {
        const result = h3 ? null : await api(`/files/retrieve?file_id=${remoteId(task.file_id)}`, context);
        return results.save(h3 ? task.content?.url : result.file?.download_url, input, context, { providerTaskId: taskId });
      }
      if (!(h3 ? ['queued', 'running'] : ['Preparing', 'Queueing', 'Processing']).includes(task.status)) throw withResponseDetails(new GenerationProviderError('service', 'MiniMax 返回未知任务状态，可恢复核对原任务'), null, response, null, 'poll');
      if (Date.now() >= deadline) throw new GenerationProviderError('network', 'MiniMax 等待超时，稍后继续核对同一任务', { retryable: true });
      await sleep(pollIntervalMs, undefined, { signal: context.signal });
    }
  };
  return defineProvider({ id: 'minimax-video', displayName: 'MiniMax 海螺视频', model, kinds: ['video'], sourceType: 'generated',
    executionLocation: 'remote', realGeneration: true, sendsAssets: true, resolution: settings.resolution, cost: { mode: 'unknown' }, estimateCost,
    async run(input, context) {
      const estimate = estimateCost({ ...input, model: context.job.model || model });
      assertCostWithinBudget(estimate);
      if (context.job.costEstimate && JSON.stringify(estimate) !== JSON.stringify(context.job.costEstimate)) throw new GenerationProviderError('input', 'MiniMax 计价已变化，请重新确认');
      const refs = await readReferences(input, readReference, readMediaInput, false, false, {maxCount:9,maxBytes:45*1024*1024});
      const taskModel = context.job.model || model, h3 = isH3(taskModel);
      refs.push(...await require('./audio-reference-input.cjs').audioContent(input,readAudioReference,context.signal));
      for(const reference of require('../shared/video-reference-inputs.cjs').videoReferencesFor(input)){
        let url;try{url=await require('./video-reference.cjs').uploadFrozenVideoReference({...input,videoReference:reference},readVideoReference,uploadVideoReference,context);}catch(e){throw new GenerationProviderError('input',e.message);}
        refs.push({type:'video_url',video_url:{url},role:'reference_video'});
      }
      const body = h3 ? { model: taskModel, content: [{ type: 'text', text: promptFor(input) }, ...refs],
        duration: input.durationSeconds, resolution: (input.resolution || settings.resolution).toUpperCase(),
        ratio: refs.some(ref => ['first_frame', 'last_frame'].includes(ref.role)) ? 'adaptive' : input.aspectRatio,
        ...(taskModel === 'MiniMax-H3-Max' ? { extra: { prompt_expansion_mode: 'disabled' } } : {}) }
        : { model: taskModel, prompt: promptFor(input), prompt_optimizer: false,
          duration: input.durationSeconds, resolution: (input.resolution || settings.resolution).toUpperCase() };
      if (!h3) for (const ref of refs) body[ref.role === 'first_frame' ? 'first_frame_image' : 'last_frame_image'] = ref.image_url.url;
      if (Buffer.byteLength(JSON.stringify(body)) > 64 * 1024 * 1024) throw new GenerationProviderError('input', 'MiniMax 请求总大小超过 64 MB，请减少参考素材');
      const submitted = await api('/video_generation', context, { body, version: h3 ? 2 : 1 });
      const taskId = remoteId(submitted.task_id);
      await results.remember(taskId, context);
      await context.report({ providerJobId: taskId, providerStatus: h3 ? 'queued' : 'Preparing', progress: 0.05 });
      return finish(input, context, taskId);
    },
    reconcileWithoutTaskId: true,
    reconcile: async (input, context) => finish(input, context, remoteId(await results.taskId(context))),
  });
}

module.exports = { createMiniMaxVideoProvider };

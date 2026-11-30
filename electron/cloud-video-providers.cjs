const { createVideoResultHandler } = require('./video-result-handler.cjs');
const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const { downloadVideo } = require('./media-transfer.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { defineProvider, GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { normalizeBaseUrl, normalizeApiKey, normalizeModel } = require('./provider-settings.cjs');
const { normalizeVideoBilling, assertCostWithinBudget } = require('./video-pricing.cjs');
const { readReferences, promptFor } = require('./ark-video-provider.cjs');
const { videoServices, runtimeVideoProviderId, validateCloudVideoInput, normalizeWanBaseUrl } = require('../shared/video-services.cjs');

function taskId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) throw new GenerationProviderError('service', '视频服务返回了无效的任务编号');
  return value;
}

function createCloudVideoProvider({ providerId, baseUrl, apiKey, model, billing, fetchImpl = fetch, readReference, readMediaInput,
  registerArtifact, findArtifact, readVideoReference, uploadVideoReference, readAudioReference, resolveHost = require('./media-host-resolver.cjs').createMediaHostResolver(fetchImpl), sleep = delay,
  pollIntervalMs = 15000, maxPollMs = 30 * 60 * 1000, requestTimeoutMs = 30000,
  downloadTimeoutMs = 5 * 60 * 1000, maxVideoBytes = 2 * 1024 * 1024 * 1024 }) {
  if (!['kling', 'aliyun-wan'].includes(providerId)) throw new Error('视频服务无效');
  const base = normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(baseUrl) : baseUrl), key = normalizeApiKey(apiKey);
  model = normalizeModel(model, 'video', providerId);
  const { requestFailure, withResponseDetails, responseDetails } = createResponseDiagnostics(key);
  const name = videoServices[providerId].name, kling = providerId === 'kling', id = runtimeVideoProviderId(providerId);
  const settings = normalizeVideoBilling(billing || { resolution: kling ? '1080p' : '720p', unit: 'second' });
  const errorFor = (code, terminal, headers) => {
    const type = [401, 403, 'InvalidApiKey', 'AccessDenied', 1000, 1001, 1002, 1003, 1004].includes(code) ? 'auth'
      : [402, 'Arrearage', 'InsufficientBalance', 1100].includes(code) ? 'quota'
      : [429, 'Throttling', 1006, 1102].includes(code) ? 'rate_limit'
      : [400, 422, 'InvalidParameter', 'InvalidParameterValue', 'DataInspectionFailed', 1200, 1201].includes(code) ? 'input' : 'service';
    return new GenerationProviderError(type, `${name}请求失败，请核对账户权限、余额和生成参数`,
      { remoteTerminal: terminal, retryable: ['rate_limit', 'service'].includes(type), retryAfterMs: retryAfterMs(headers) });
  };
  const api = async (route, context, body) => {
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(requestTimeoutMs)]);
    let response, reader;
    try {
      response = await fetchImpl(`${base}${route}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json', ...(!kling ? { 'X-DashScope-Async': 'enable', ...(body?.input?.audio_url?.startsWith('oss://') ? {'X-DashScope-OssResourceResolve':'enable'} : {}) } : {}) } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw withResponseDetails(errorFor(response.status, Boolean(body) && response.status < 500, response.headers), response.status, await readErrorResponse(response, signal), response.headers, body ? 'submit' : 'poll');
      if (!response.body || Number(response.headers.get('content-length')) > 2 * 1024 * 1024) throw new Error();
      reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      const chunks = []; let bytes = 0;
      try {
        while (true) {
          const chunk = await reader.read(); signal.throwIfAborted();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 2 * 1024 * 1024) throw new Error();
          chunks.push(Buffer.from(chunk.value));
        }
      } finally { signal.removeEventListener('abort', cancel); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error();
      if (kling) {
        if (!Number.isInteger(payload.code)) throw new Error();
        if (payload.code !== 0) throw withResponseDetails(errorFor(payload.code, Boolean(body)), response.status, payload, response.headers, body ? 'submit' : 'poll');
      } else if (payload.code) throw withResponseDetails(errorFor(payload.code, Boolean(body)), response.status, payload, response.headers, body ? 'submit' : 'poll');
      const task = kling ? payload.data : payload.output;
      if (!task || typeof task !== 'object') throw new Error();
      Object.defineProperty(task, 'responseDetails', { value: responseDetails(response.status, payload, response.headers, body ? 'submit' : 'poll') });
      return task;
    } catch (error) {
      if (error instanceof GenerationProviderError) throw withResponseDetails(error, response?.status, null, response?.headers, body ? 'submit' : 'poll');
      throw requestFailure(error, response, body ? 'submit' : 'poll', body ? `${name}提交结果未知，请先核对控制台，避免重复计费` : `${name}查询响应无法读取，稍后继续核对同一任务`, context.signal.aborted);
    } finally { await reader?.cancel().catch(() => {}); if (!reader) await response?.body?.cancel().catch(() => {}); }
  };
  const estimateCost = input => {
    const taskModel = input.model || model, resolution = input.resolution || settings.resolution;
    try { validateCloudVideoInput(providerId, input, taskModel, resolution); }
    catch (error) { throw new GenerationProviderError('input', error.message); }
    if (promptFor(input).length > (kling ? 2500 : 1500)) throw new GenerationProviderError('input', `${name}提示词含项目设定过长，请精简后提交`);
    if (!kling) return require('./wan-pricing.cjs').estimateWanVideoCost({ baseUrl: base, model, billing: settings }, input);
    const details = { model: taskModel, resolution, unit: settings.unit, unitPrice: settings.unitPrice, budgetLimit: settings.maxAmount,
      budgetCurrency: settings.currency, basis: `${name}自定义单价 · 原生音画 · 单镜头${kling ? ' Pro' : ''}`, blocked: false,
      notice: `不抵扣套餐、赠送额度或账户折扣，实际费用以${name}账单为准。` };
    if(kling && (input.generateAudio!==false)!==settings.generateAudio) return {mode:'unknown',amount:null,currency:null,details:{...details,blocked:settings.maxAmount!==null,reason:'当前单价与原生声音规格不匹配，请填写匹配单价'}};
    if (settings.mode !== 'manual' || settings.model !== taskModel || resolution !== settings.resolution || !['task', 'second'].includes(settings.unit) || (settings.unit === 'task' && settings.durationSeconds !== input.durationSeconds)) return { mode: 'unknown', amount: null, currency: null, details: { ...details, blocked: settings.maxAmount !== null, reason: '尚未配置本模型、音画规格与时长的单价；设置预算时需先填写匹配单价' } };
    const amount = Math.round(settings.unitPrice * (settings.unit === 'task' ? 1 : input.durationSeconds) * 1000000) / 1000000;
    return { mode: 'estimated', amount, currency: settings.currency, details: { ...details, blocked: settings.maxAmount !== null && amount > settings.maxAmount,
      ...(settings.maxAmount !== null && amount > settings.maxAmount ? { reason: '预计费用超过单次预算' } : {}),
      formula: settings.unit === 'task' ? `1 次 × ${settings.unitPrice} ${settings.currency}` : `${input.durationSeconds} 秒 × ${settings.unitPrice} ${settings.currency}/秒` } };
  };
  const routeFor = input => kling ? `/videos/${[...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || [])].length ? 'image2video' : 'text2video'}` : '/services/aigc/video-generation/video-synthesis';
  const results = createVideoResultHandler({ apiKey: key, baseUrl: base, provider: id, model, registerArtifact,
    download: (url, directory, context) => downloadVideo(fetchImpl, url, directory, { signal: context.signal, recordDiagnostic: context.recordDiagnostic, resolveHost, downloadTimeoutMs, maxVideoBytes }) });
  const finish = async (input, context, remoteId) => {
    const existing = await findArtifact?.(context.job.id);
    if (existing) return { artifactId: existing.id, providerTaskId: remoteId, recovered: true };
    const restored = await results.restore(input, context); if (restored) return restored;
    const deadline = Date.now() + maxPollMs;
    while (true) {
      const task = await api(kling ? `${routeFor(input)}/${remoteId}` : `/tasks/${remoteId}`, context);
      if (taskId(task.task_id) !== remoteId) throw new GenerationProviderError('service', `${name}查询结果与任务编号不匹配`);
      const succeeded = task.task_status === (kling ? 'succeed' : 'SUCCEEDED');
      if (!['submitted', 'processing', 'succeed', 'failed', 'PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELED', 'UNKNOWN'].includes(task.task_status)) throw withResponseDetails(new GenerationProviderError('service', `${name}返回未知任务状态，可恢复核对原任务`), null, task, null, 'poll');
      await context.report({ providerJobId: remoteId, providerStatus: task.task_status, progress: succeeded ? 0.95 : 0.2 });
      if (['failed', 'FAILED', 'CANCELED'].includes(task.task_status)) throw withResponseDetails(task.task_status === 'CANCELED' ? new GenerationProviderError('cancelled', `${name}任务已取消`, { remoteTerminal: true }) : errorFor(task.task_code || task.code, true), null, task, null, 'poll');
      if (task.task_status === 'UNKNOWN') throw new GenerationProviderError('service', '远端任务不存在或已过期，请核对控制台；不会自动重新提交');
      if (succeeded) {
        if (kling && task.task_result?.videos?.length !== 1) throw new GenerationProviderError('service', '远端产物数量异常，请核对控制台');
        return results.save(kling ? task.task_result.videos[0].url : task.video_url, input, context, { providerTaskId: remoteId });
      }
      if (Date.now() >= deadline) throw new GenerationProviderError('network', `${name}等待超时，稍后继续核对同一任务`, { retryable: true });
      await sleep(pollIntervalMs, undefined, { signal: context.signal });
    }
  };
  return defineProvider({ id, displayName: `${name}视频`, model, kinds: ['video'], sourceType: 'generated', executionLocation: 'remote', realGeneration: true,
    sendsAssets: true, resolution: settings.resolution, cost: { mode: 'unknown' }, estimateCost,
    async run(input, context) {
      const taskModel = context.job.model || model, estimate = estimateCost({ ...input, model: taskModel });
      assertCostWithinBudget(estimate);
      if (context.job.costEstimate && JSON.stringify(estimate) !== JSON.stringify(context.job.costEstimate)) throw new GenerationProviderError('input', '视频计价已变化，请重新确认');
      const refs = await readReferences(input, readReference, readMediaInput);
      const first = refs.find(ref=>ref.role==='first_frame')?.image_url.url;
      const last = refs.find(ref=>ref.role==='last_frame')?.image_url.url;
      const audio = require('../shared/video-reference-inputs.cjs').audioReferencesFor(input)[0];
      const audioUrl = audio ? await require('./wan-audio-upload.cjs').uploadWanAudio(audio,{baseUrl:base,apiKey:key,model:taskModel,readAudioReference,fetchImpl,signal:context.signal}) : null;
      let body = input.videoReference ? null : kling ? { model_name: taskModel, prompt: promptFor(input), duration: String(input.durationSeconds), mode: (input.resolution || settings.resolution)==='4k' ? '4k' : (input.resolution || settings.resolution)==='720p' ? 'std' : 'pro', sound: input.generateAudio===false ? 'off' : 'on', multi_shot: input.shotMode==='multi'||input.shotMode==='custom',
        ...(input.shotMode==='multi' ? {shot_type:'intelligence'} : input.shotMode==='custom' ? {shot_type:'customize',multi_prompt:input.multiShots.map((shot,index)=>({index:index+1,prompt:shot.prompt,duration:String(shot.durationSeconds)}))} : {}),
        ...(input.negativePrompt ? {negative_prompt:input.negativePrompt} : {}),
        external_task_id: context.job.id, ...(first || last ? { ...(first ? {image:first.split(',')[1]} : {}), ...(last ? {image_tail:last.split(',')[1]} : {}) } : { aspect_ratio: input.aspectRatio }) }
        : { model: taskModel, input: { prompt: promptFor(input), ...(input.negativePrompt ? {negative_prompt:input.negativePrompt} : {}), ...(first ? { img_url: first } : {}), ...(audioUrl ? {audio_url:audioUrl} : {}) }, parameters: {
          duration: input.durationSeconds, prompt_extend: input.shotMode==='multi', shot_type: input.shotMode==='multi' ? 'multi' : 'single',
          ...(input.seed != null ? { seed: input.seed } : {}),
          ...(first ? { resolution: (input.resolution || settings.resolution).toUpperCase() } : { size: {
            '720p': { '16:9': '1280*720', '9:16': '720*1280', '1:1': '960*960','4:3':'1088*832','3:4':'832*1088' },
            '1080p': { '16:9': '1920*1080', '9:16': '1080*1920', '1:1': '1440*1440','4:3':'1632*1248','3:4':'1248*1632' },
          }[input.resolution || settings.resolution][input.aspectRatio] }) } };
      if(input.videoReference){
        let url;try{url=await require('./video-reference.cjs').uploadFrozenVideoReference(input,readVideoReference,uploadVideoReference,context);}catch(e){throw new GenerationProviderError('input',e.message);}
        body={model:taskModel,input:{prompt:promptFor(input),media:[{type:'video',url},...refs.map(ref=>({type:'reference_image',url:ref.image_url.url}))]},parameters:{resolution:(input.resolution || settings.resolution).toUpperCase(),ratio:input.aspectRatio,duration:input.durationSeconds,prompt_extend:false,watermark:false,...(input.seed!=null?{seed:input.seed}:{})}};
      }
      const submitted = await api(routeFor(input), context, body);
      const remoteId = taskId(submitted.task_id);
      await results.remember(remoteId, context);
      await context.report({ providerJobId: remoteId, providerStatus: kling ? 'submitted' : 'PENDING', progress: 0.05 });
      return finish(input, context, remoteId);
    },
    reconcileWithoutTaskId: true,
    reconcile: async (input, context) => finish(input, context, taskId(await results.taskId(context))),
  });
}
module.exports = { createCloudVideoProvider };

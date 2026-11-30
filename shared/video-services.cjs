const minimax = require('./minimax-options.cjs');
const { videoReferencesFor, audioReferencesFor, assertUniqueReferences } = require('./video-reference-inputs.cjs');

const videoServices = Object.freeze({
  'volcengine-ark': { name: '火山方舟', defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], suggestions: ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-1-5-pro-251215'] },
  minimax: { name: 'MiniMax', defaultBaseUrl: minimax.baseUrl, models: minimax.videoModels, suggestions: minimax.videoModels },
  kling: { name: '可灵', defaultBaseUrl: 'https://api-singapore.klingai.com/v1', models: ['kling-v2-6', 'kling-v3'], suggestions: ['kling-v2-6', 'kling-v3'] },
  'aliyun-wan': { name: '阿里云万相', defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1', models: ['wan2.6-t2v', 'wan2.6-i2v', 'wan2.7-videoedit'], suggestions: ['wan2.6-t2v', 'wan2.6-i2v', 'wan2.7-videoedit'] },
});
// Accept the API Host copied from Bailian; never infer a workspace or change regions.
function normalizeWanBaseUrl(value) {
  if (typeof value !== 'string') return value;
  const raw=value.trim();
  try {
    const url=new URL(raw.includes('://') ? raw : `https://${raw}`);
    const official=['dashscope.aliyuncs.com','dashscope-intl.aliyuncs.com'].includes(url.hostname) || /^[a-z0-9][a-z0-9-]{0,63}\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(url.hostname);
    if(official && url.protocol==='https:' && !url.port && !url.username && !url.password && !url.search && !url.hash && (url.pathname==='/' || /^\/(?:api|compatible-mode)\/v1\/?$/.test(url.pathname))) return `${url.origin}/api/v1`;
  } catch {}
  return value;
}
const runtimeVideoProviderId = id => id === 'local-demo' ? id : `${id}-video`;
function videoInputSupported(providerId, model) {
  return providerId === 'volcengine-ark' ? /seedance-2-[05]|^sd-2-0$/.test(model) : providerId === 'minimax' ? minimax.isH3(model) : providerId === 'aliyun-wan' && model === 'wan2.7-videoedit';
}
function videoResolutions(providerId, model) {
  return providerId === 'minimax' ? minimax.videoResolutions(model) : providerId === 'kling' ? model === 'kling-v3' ? ['1080p','720p','4k'] : ['1080p','720p']
    : providerId === 'custom' ? ['720p']
    : providerId === 'volcengine-ark' && /seedance-2-0-(?:fast|mini)/.test(model) ? ['720p','480p']
    : providerId === 'volcengine-ark' ? /seedance-2-0-260128|^sd-2-0$/.test(model) ? ['720p','1080p','480p','4k'] : ['720p','1080p','480p'] : ['720p', '1080p'];
}
function videoDurations(providerId, model, resolution) {
  return providerId === 'aliyun-wan' && model === 'wan2.7-videoedit' ? Array.from({length:9},(_,i)=>i+2) : providerId === 'minimax' ? minimax.videoDurations(model, resolution)
    : providerId === 'kling' && model === 'kling-v2-6' ? [5, 10]
    : providerId === 'custom' ? [4, 8, 12]
    : providerId === 'volcengine-ark' && /seedance-2-5/.test(model) ? Array.from({ length: 27 }, (_, i) => i + 4)
    : providerId === 'volcengine-ark' && /seedance-2-0|^sd-2-0$/.test(model) ? Array.from({ length: 12 }, (_, i) => i + 4)
    : providerId === 'volcengine-ark' && /seedance-1-5/.test(model) ? Array.from({ length: 9 }, (_, i) => i + 4)
    : providerId === 'volcengine-ark' && /seedance-1-0/.test(model) ? Array.from({ length: 11 }, (_, i) => i + 2)
    : Array.from({ length: providerId === 'kling' ? 13 : 14 }, (_, i) => i + (providerId === 'kling' ? 3 : 2));
}
function videoFrameCapabilities(providerId, model) {
  if (providerId === 'minimax') {
    return {
      firstFrame: minimax.videoModels.includes(model),
      lastFrame: ['MiniMax-H3', 'MiniMax-H3-Max', 'MiniMax-Hailuo-02'].includes(model),
    };
  }
  if (providerId === 'custom') return { firstFrame: true, lastFrame: false };
  if (providerId === 'volcengine-ark') return { firstFrame: true, lastFrame: !/seedance-1-0-pro-fast/.test(model) };
  if (providerId === 'kling') return { firstFrame: videoServices.kling.models.includes(model), lastFrame: videoServices.kling.models.includes(model) };
  if (providerId === 'local-demo') return { firstFrame: true, lastFrame: true };
  return { firstFrame: providerId === 'aliyun-wan' && model.endsWith('-i2v'), lastFrame: false };
}
function videoCapabilities(providerId, model, resolution = videoResolutions(providerId, model)[0]) {
  const arkOmni = providerId === 'volcengine-ark' && /seedance-2-[05]|^sd-2-0$/.test(model);
  const h3 = providerId === 'minimax' && minimax.isH3(model);
  const ark25 = arkOmni && /seedance-2-5/.test(model);
  const wanAudio = providerId === 'aliyun-wan' && /^wan2\.6-(t2v|i2v)$/.test(model);
  return { model, resolutions: videoResolutions(providerId, model), durations: videoDurations(providerId, model, resolution),
    ...videoFrameCapabilities(providerId, model), videoInput: videoInputSupported(providerId, model),
    audioReference: h3 || arkOmni || wanAudio,
    maxVideos: ark25 ? 10 : arkOmni || h3 ? 3 : providerId === 'aliyun-wan' && model === 'wan2.7-videoedit' ? 1 : 0,
    maxAudios: ark25 ? 10 : arkOmni || h3 ? 3 : wanAudio ? 1 : 0,
    maxImages: ark25 ? 30 : arkOmni || h3 ? 9 : providerId === 'aliyun-wan' && model === 'wan2.7-videoedit' ? 4 : providerId === 'volcengine-ark' ? 4 : providerId === 'kling' || providerId === 'minimax' ? 2 : 1,
    referenceDurationLimit: ark25 || wanAudio ? 30 : 15,
    aspectRatios: arkOmni || h3 ? ['16:9','9:16','1:1','4:3','3:4','21:9','adaptive'] : providerId === 'aliyun-wan' && model !== 'wan2.7-videoedit' ? ['16:9','9:16','1:1','4:3','3:4'] : providerId === 'custom' ? ['16:9','9:16'] : ['16:9','9:16','1:1'],
    audioToggle: arkOmni || providerId === 'kling', negativePrompt: providerId === 'kling' ? 2500 : providerId === 'aliyun-wan' && /^wan2\.6/.test(model) ? 500 : 0,
    multiShot: providerId === 'kling' && model === 'kling-v3' || providerId === 'aliyun-wan' && /^wan2\.6/.test(model),
    taskTypes: ark25 ? ['reference','edit','extend'] : [],
    singleLastFrame: h3 || providerId === 'kling',
    preservesVideoDuration: providerId === 'volcengine-ark' && /seedance-2-5/.test(model),
    frameRatio: providerId === 'volcengine-ark' && /seedance-2-5/.test(model) ? 'adaptive' : 'configured' };
}
function validateArkVideoInput(input, model, resolution) {
  assertUniqueReferences(input);
  require('./video-generation-controls.cjs').validateVideoControls('volcengine-ark',input,model,resolution);
  if (!videoResolutions('volcengine-ark', model).includes(resolution)) throw new Error('所选方舟模型不支持该分辨率');
  if (!videoDurations('volcengine-ark', model, resolution).includes(input.durationSeconds)) throw new Error('所选方舟模型不支持该时长');
  const refs = [...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || []), ...(input.pendingImageRoles || []).map(role => ({ role }))];
  if (refs.some(ref => ref.role === 'last_frame') && !videoFrameCapabilities('volcengine-ark', model).lastFrame) throw new Error('所选方舟模型不支持尾帧');
  const caps = videoCapabilities('volcengine-ark', model, resolution), videos = videoReferencesFor(input), audios = audioReferencesFor(input);
  if (videos.length > caps.maxVideos || videos.some(v => v.duration > caps.referenceDurationLimit) || videos.reduce((sum,v)=>sum+v.duration,0) > caps.referenceDurationLimit) throw new Error('输入视频数量、总时长或所选方舟模型不支持视频输入');
  if (audios.length > caps.maxAudios || audios.reduce((sum,a)=>sum+a.duration,0) > caps.referenceDurationLimit) throw new Error('声音参考数量或总时长不符合方舟模型规格');
  if (refs.length > caps.maxImages || refs.length + videos.length + audios.length > (/seedance-2-5/.test(model) ? 50 : 12)) throw new Error('参考素材数量超出方舟模型限制');
  if (audios.length && !refs.length && !videos.length && !/seedance-2-5/.test(model)) throw new Error('当前方舟模型声音参考需要搭配图片或视频');
  if (audios.length || videos.length) if (refs.some(ref => ['first_frame','last_frame'].includes(ref.role))) throw new Error('首尾帧不能与视频或声音参考混用');
  if (refs.some(ref => ref.role === 'last_frame') && !refs.some(ref => ref.role === 'first_frame')) throw new Error('当前方舟模型尾帧必须搭配首帧');
}
function validateCloudVideoInput(providerId, input, model, resolution) {
  assertUniqueReferences(input);
  require('./video-generation-controls.cjs').validateVideoControls(providerId,input,model,resolution);
  if (!videoServices[providerId]?.models.includes(model)) throw new Error('所选视频服务不支持该模型');
  if (!videoResolutions(providerId, model).includes(resolution)) throw new Error('所选视频模型不支持该分辨率');
  if (!videoDurations(providerId, model, resolution).includes(input.durationSeconds)) throw new Error('所选视频模型不支持该时长');
  if (input.seed != null && providerId === 'kling') throw new Error('当前可灵接口不支持固定随机种子，请清空种子');
  const videos = videoReferencesFor(input), audios = audioReferencesFor(input), caps = videoCapabilities(providerId, model, resolution);
  if (audios.length > caps.maxAudios || audios.some(a => a.duration < 3 || a.duration > 30)) throw new Error('当前模型不支持这些声音参考，万相2.6只接受一段3–30秒MP3/WAV');
  if (model === 'wan2.7-videoedit') {
    const v=input.videoReference;
    if (videos.length !== 1 || !v || v.duration < 2 || v.duration > 10 || v.sizeBytes > 100*1024*1024 || Math.max(v.width,v.height)>4096) throw new Error('万相视频编辑需要一个2–10秒、不超过100MB、边长不超过4096px的输入视频');
    if (input.durationSeconds > v.duration) throw new Error('万相视频编辑输出时长不能超过输入视频，只能截断原片');
    const refs=[...(input.assetRefs || []).filter(ref=>ref.image), ...(input.mediaInputs || []), ...(input.pendingImageRoles || []).map(role=>({role}))];
    if(refs.length>4 || refs.some(ref=>ref.role!=='reference_image')) throw new Error('万相视频编辑最多四张参考图，不能混用首尾帧');
    for(const ref of refs){const image=ref.image || ref;if(image.mimeType && (!['image/png','image/jpeg','image/webp'].includes(image.mimeType) || image.sizeBytes>10*1024*1024))throw new Error('万相编辑参考图需为PNG/JPEG/WebP且不超过10MB');}
    return;
  }
  if(videos.length)throw new Error('当前模型不支持视频输入');
  // Pending roles are for workflow quotes only; JobQueue strips them before paid submission.
  const images = [...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || []), ...(input.pendingImageRoles || []).map(role => ({ role, pending: true }))];
  if (images.length > (providerId === 'kling' ? 2 : 1) || images.some(ref => !['first_frame', ...(providerId === 'kling' ? ['last_frame'] : [])].includes(ref.role)) ||
      ['first_frame','last_frame'].some(role => images.filter(ref=>ref.role===role).length>1)) throw new Error('当前接口只接受明确标记的首帧/尾帧，不能混用其他参考图');
  if (providerId === 'aliyun-wan' && (model.endsWith('-i2v') ? images.length !== 1 : images.length !== 0)) throw new Error(model.endsWith('-i2v') ? '万相 i2v 模型需要一张首帧图片' : '万相 t2v 模型不接受图片，请选择 i2v 模型');
  for (const ref of images) {
    if (ref.pending) continue;
    const image = ref.image || ref;
    const min = providerId === 'kling' ? 300 : 360;
    if (!['image/png', 'image/jpeg'].includes(image.mimeType) || image.sizeBytes > 10 * 1024 * 1024 || Math.min(image.width, image.height) < min || Math.max(image.width / image.height, image.height / image.width) > 2.5) throw new Error(`首帧须为 PNG/JPEG、不超过 10 MB、短边至少 ${min}px，长宽比不超过 2.5`);
    if (input.aspectRatio === 'adaptive') continue;
    const ratio = input.aspectRatio.split(':').map(Number);
    if (Math.abs(image.width / image.height - ratio[0] / ratio[1]) > 0.04) throw new Error('图生视频画幅跟随首帧，请将节点画幅调整为首帧的比例');
  }
}
module.exports = { normalizeWanBaseUrl, videoInputSupported, videoServices, runtimeVideoProviderId, videoResolutions, videoDurations, videoFrameCapabilities, videoCapabilities, validateArkVideoInput, validateCloudVideoInput };

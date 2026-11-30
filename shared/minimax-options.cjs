const videoModels = ['MiniMax-H3', 'MiniMax-H3-Max', 'MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02'];
const audioModels = ['speech-2.8-hd', 'speech-2.8-turbo', 'speech-2.6-hd', 'speech-2.6-turbo'];
const baseUrl = 'https://api.minimax.cn/v1';
const isH3 = model => ['MiniMax-H3', 'MiniMax-H3-Max'].includes(model);
const videoResolutions = model => model === 'MiniMax-H3' ? ['768p', '2k'] : model === 'MiniMax-H3-Max' ? ['480p', '768p'] : ['768p', '1080p'];
const videoDurations = (model, resolution) => isH3(model)
  ? Array.from({ length: model === 'MiniMax-H3' ? 12 : 11 }, (_, index) => index + (model === 'MiniMax-H3' ? 4 : 5))
  : resolution === '1080p' ? [6] : [6, 10];

function validateVideoInput(input, model, resolution) {
  const { videoReferencesFor, audioReferencesFor, assertUniqueReferences } = require('./video-reference-inputs.cjs');
  assertUniqueReferences(input);
  require('./video-generation-controls.cjs').validateVideoControls('minimax',input,model,resolution);
  const videos = videoReferencesFor(input), audios = audioReferencesFor(input);
  if (!videoModels.includes(model)) throw new Error('请选择支持的 MiniMax 视频模型');
  if (isH3(model)) {
    if (!videoResolutions(model).includes(resolution) || !videoDurations(model, resolution).includes(input.durationSeconds)) {
      throw new Error(model === 'MiniMax-H3' ? 'H3 支持 768p/2K、4–15 秒' : 'H3 Max 支持 480p/768p、5–15 秒');
    }
    if (input.seed != null) throw new Error('MiniMax 视频接口不支持固定种子，请清空种子');
    const refs = [...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || [])];
    const first = refs.filter(ref => ref.role === 'first_frame'), last = refs.filter(ref => ref.role === 'last_frame');
    const references = refs.filter(ref => !ref.role || ref.role === 'reference_image');
    if (refs.some(ref => ref.role && !['first_frame', 'last_frame', 'reference_image'].includes(ref.role)) ||
        first.length > 1 || last.length > 1 || references.length > 9 ||
        ((first.length || last.length) && (references.length || audios.length || videos.length))) {
      throw new Error('H3 首尾帧不能与角色/场景/声音参考混用，参考图最多 9 张');
    }
    for (const ref of refs) {
      const image = ref.image || ref;
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType) || !Number.isSafeInteger(image.sizeBytes) || image.sizeBytes <= 0 || image.sizeBytes > 30 * 1024 * 1024 ||
          !Number.isInteger(image.width) || !Number.isInteger(image.height) || Math.min(image.width, image.height) < 256 || Math.max(image.width, image.height) > 5760 ||
          image.width / image.height < 0.4 || image.width / image.height > 2.5) throw new Error('H3 图片需为不超过 30 MB、边长 256–5760px 的 JPG/PNG/WebP，比例在 2:5 至 5:2 之间');
    }
    const requested = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3':4/3, '3:4':3/4, '21:9':21/9, adaptive:1 }[input.aspectRatio];
    if (!requested || input.aspectRatio==='adaptive'&&!refs.length&&!videos.length&&!audios.length) throw new Error('H3纯文生视频需选择明确画幅');
    const frame = first[0] || last[0];
    if (frame && input.aspectRatio !== 'adaptive') {
      const image = frame.image || frame;
      if (Math.abs(image.width / image.height / requested - 1) > 0.03) throw new Error('H3 首尾帧视频画幅跟随输入图片，请将节点画幅设为图片比例');
    }
    if(videos.length > 3 || videos.reduce((sum,v)=>sum+v.duration,0)>15 || videos.some(video => video.sizeBytes>50*1024*1024 || Math.min(video.width,video.height)<256 || Math.max(video.width,video.height)>5760 || video.duration<2 || video.duration>15)) throw new Error('H3最多3个输入视频，总时长不超过15秒，单片不超过50MB、边长256–5760px');
    if (audios.length > 3 || audios.reduce((sum,a)=>sum+a.duration,0)>15 || audios.some(audio => !['audio/mpeg','audio/wav'].includes(audio.mimeType) || !Number.isFinite(audio.duration) || audio.duration < 2 || audio.duration > 15 ||
        !Number.isSafeInteger(audio.sizeBytes) || audio.sizeBytes <= 0 || audio.sizeBytes > 15 * 1024 * 1024)) throw new Error('H3最多3段2–15秒声音参考，总时长不超过15秒，单段MP3/WAV不超过15MB');
    return;
  }
  if (videos.length) throw new Error('视频参考需要使用 H3 或 H3 Max');
  if (audios.length) throw new Error('声音参考需要使用 H3 或 H3 Max');
  if (!['768p', '1080p'].includes(resolution) || ![6, 10].includes(input.durationSeconds) || (resolution === '1080p' && input.durationSeconds !== 6)) {
    throw new Error('MiniMax 视频支持 768p 的 6/10 秒，1080p 仅支持 6 秒');
  }
  if (input.seed != null) throw new Error('MiniMax 视频接口不支持固定种子，请清空种子');
  const refs = [...(input.assetRefs || []).filter(ref => ref.image), ...(input.mediaInputs || [])];
  const first = refs.filter(ref => ref.role === 'first_frame');
  const last = refs.filter(ref => ref.role === 'last_frame');
  if (refs.some(ref => !['first_frame', 'last_frame'].includes(ref.role)) || first.length > 1 || last.length > 1 || (last.length && !first.length)) {
    throw new Error('当前 MiniMax 适配仅接收明确指定的首帧/尾帧；请将角色与场景参考用于生成首帧');
  }
  if (last.length && model !== 'MiniMax-Hailuo-02') throw new Error('MiniMax 首尾帧生成请使用 Hailuo-02');
  if (model === 'MiniMax-Hailuo-2.3-Fast' && !first.length) throw new Error('Hailuo 2.3 Fast 需要首帧图片');
  for (const ref of refs) {
    const image = ref.image || ref;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(image.mimeType) || image.sizeBytes >= 20 * 1024 * 1024 ||
        !Number.isFinite(image.width) || !Number.isFinite(image.height) || Math.min(image.width, image.height) <= 300 ||
        image.width / image.height < 0.4 || image.width / image.height > 2.5) throw new Error('MiniMax 首尾帧需为小于 20 MB、短边大于 300px 的 JPG/PNG/WebP，比例在 2:5 至 5:2 之间');
  }
  // The v1 API has no aspect-ratio parameter; text generation uses its landscape default.
  const ratio = first.length ? (first[0].image || first[0]).width / (first[0].image || first[0]).height : 16 / 9;
  const requested = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1 }[input.aspectRatio];
  if (!requested || Math.abs(ratio / requested - 1) > 0.03) throw new Error(first.length
    ? 'MiniMax 视频画幅跟随首帧，请将节点画幅设为首帧比例'
    : 'MiniMax v1 文生视频不支持指定画幅，当前仅支持默认 16:9');
}

module.exports = { baseUrl, videoModels, audioModels, isH3, videoResolutions, videoDurations, validateVideoInput };

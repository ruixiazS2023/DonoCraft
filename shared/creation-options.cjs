const { z } = require('zod');

const referenceRole = z.enum(['reference_image', 'first_frame', 'last_frame']);
const creationOptions = z.object({
  connectionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$/).nullable().optional(),
  videoProviderId: z.enum(['local-demo', 'volcengine-ark', 'minimax', 'kling', 'aliyun-wan']).nullable().optional(),
  videoInputMode: z.enum(['text', 'reference', 'first_frame', 'last_frame', 'first_last_frame', 'video']).optional(),
  candidateCount: z.number().int().min(1).max(4).optional(),
  referenceVersionIds: z.array(z.string().uuid()).max(30).refine(ids => new Set(ids).size === ids.length).optional(),
  referenceRoles: z.record(z.string().regex(/^[\w:-]{1,128}$/), referenceRole).refine(roles => Object.keys(roles).length <= 50).optional(),
  voiceProfileId: z.string().uuid().nullable().optional(),
  audioOffsetSeconds: z.number().min(0).max(20).optional(),
  referenceVideoArtifactId: z.string().uuid().nullable().optional(),
  referenceAudioArtifactId: z.string().uuid().nullable().optional(),
  additionalVideoArtifactIds: z.array(z.string().uuid()).max(9).refine(ids => new Set(ids).size === ids.length).optional(),
  additionalAudioArtifactIds: z.array(z.string().uuid()).max(9).refine(ids => new Set(ids).size === ids.length).optional(),
  ...require('./video-generation-controls.cjs').videoControlFields,
  resolution: z.enum(['480p', '720p', '768p', '1080p', '2k', '4k']).nullable().optional(),
});

function normalizeCreationOptions(value) { return creationOptions.parse(value); }
function validateReferenceRoles(input) {
  const images = [...(input.assetRefs || []).filter(item => item.image), ...(input.mediaInputs || [])];
  for (const role of ['first_frame', 'last_frame']) {
    if (images.filter(item => item.role === role).length > 1) throw new Error('首帧与尾帧各只能选择一张图片');
  }
  if (input.kind !== 'video' && images.some(item => item.role && item.role !== 'reference_image')) throw new Error('首尾帧只适用于视频生成');
  if (input.kind === 'video' && input.videoInputMode) {
    const first = images.filter(item => item.role === 'first_frame').length;
    const last = images.filter(item => item.role === 'last_frame').length;
    if (input.videoInputMode === 'text' && images.length) throw new Error('文生视频不接受图片，请移除图片连线或切换输入方式');
    if (['first_frame', 'first_last_frame'].includes(input.videoInputMode) && first !== 1) throw new Error('请为视频节点选择一张首帧图片');
    if (input.videoInputMode === 'first_last_frame' && last !== 1) throw new Error('请为视频节点选择一张尾帧图片');
    if (input.videoInputMode === 'first_frame' && last) throw new Error('首帧模式不接受尾帧，请切换到首尾帧模式');
    if (input.videoInputMode === 'last_frame' && (last !== 1 || first)) throw new Error('尾帧模式需要一张尾帧，不能包含首帧');
  }
}

function candidateProviderInfo(queue, kind, input, count = 1) {
  const provider = queue.info(kind, input);
  const cost = { ...provider.cost };
  if (cost.mode === 'estimated') {
    cost.amount = Math.ceil(cost.amount * count * 1e6 - 1e-9) / 1e6;
    if (cost.details) {
      const limit = cost.details.budgetLimit;
      const exceeded = limit != null && cost.currency === cost.details.budgetCurrency && cost.amount > limit;
      cost.details = { ...cost.details, blocked: cost.details.blocked || exceeded,
        ...(exceeded && count > 1 ? { reason: '候选总费用超过单次预算上限' } : {}) };
    }
  }
  return { ...provider, cost };
}

module.exports = { creationOptions, normalizeCreationOptions, validateReferenceRoles, candidateProviderInfo };

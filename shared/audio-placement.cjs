// Placement is relative to the saved cut, never a request to regenerate speech.
function audioPlacement(duration, range, originalOffset, placement) {
  const offsetSeconds = placement?.offsetSeconds ?? originalOffset - range.startSeconds;
  let issue = '';
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(offsetSeconds)) issue = '配音时长或位置无效';
  else if (placement && Math.abs(placement.startSeconds - range.startSeconds) > 0.000001) issue = '裁切入点已变化，请重新确认配音位置';
  else if (offsetSeconds < -0.000001 || offsetSeconds + duration > range.playbackDuration + 0.05) issue = '裁切会截断配音或配音超过镜头时长，请调整裁切或配音位置';
  return { offsetSeconds: Math.max(0, offsetSeconds), issue };
}
module.exports = { audioPlacement };

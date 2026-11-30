// The same source-time interval is used by the editor, playlist and local export.
function clipRange(duration, requestedDuration, trim) {
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('视频时长无效');
  const startSeconds = trim?.startSeconds ?? 0;
  const endSeconds = trim?.endSeconds ?? (Number.isFinite(requestedDuration) && requestedDuration > 0 ? Math.min(duration, requestedDuration) : duration);
  if (!Number.isFinite(startSeconds) || !Number.isFinite(endSeconds) || startSeconds < 0 || endSeconds > duration + 0.000001 ||
      endSeconds <= startSeconds || (trim && endSeconds - startSeconds < 1 / 24)) throw new Error('裁切需在原视频内，出点晚于入点且至少保留一帧（1/24 秒）');
  return { startSeconds, endSeconds: Math.min(endSeconds, duration), playbackDuration: Math.min(endSeconds, duration) - startSeconds };
}
module.exports = { clipRange };

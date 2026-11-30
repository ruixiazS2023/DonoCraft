// Shot-bound generation nodes follow the current shot and configuration.
// Standalone assets and imported media keep their own names.
function shotNodeLabel(node, shot, config) {
  if (!shot || node.data.referenceVersionId || node.data.mediaArtifactId || node.data.generationDraft) return node.data.label;
  const kind = { image: '首帧', video: '视频', audio: '配音' }[node.data.kind];
  if (!kind) return node.data.label;
  const retainsDuration = config?.videoInputMode === 'video' && /seedance-2-5/.test(config.model || '') && (!config.videoTaskType || config.videoTaskType === 'edit');
  return `${shot.title}｜${kind}${node.data.kind === 'video' && config ? retainsDuration ? ' · 保留输入视频时长' : ` · ${config.durationSeconds}秒` : ''}`;
}

module.exports = { shotNodeLabel };

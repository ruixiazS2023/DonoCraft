import type { LocalJob, LocalMedia, LocalShot, LocalWorkflow, WorkspaceState } from './desktop-bridge';

type Objects = { state: WorkspaceState; shots: LocalShot[]; workflow: LocalWorkflow; jobs: LocalJob[]; media: LocalMedia[] };
export type WorkspaceIssue = { id: string; title: string; detail: string };

function versionIndex({ shots, jobs, media }: Pick<Objects, 'shots' | 'jobs' | 'media'>) {
  const index = new Map(shots.map((shot) => [shot.id, new Set<string>()]));
  const numbers = new Map(shots.map((shot) => [shot.shotNumber, shot.id]));
  jobs.forEach((job) => index.get(job.shotId || numbers.get(job.shot) || '')?.add(job.id));
  media.forEach((item) => {
    if (item.artifact_shot_id && item.artifact_id) index.get(item.artifact_shot_id)?.add(item.artifact_job_id || item.artifact_id);
  });
  return index;
}

export function workspaceIssues(objects: Objects): WorkspaceIssue[] {
  const { state, shots, workflow, media } = objects;
  const shotIds = new Set(shots.map((shot) => shot.id));
  const versions = versionIndex(objects);
  const issues: WorkspaceIssue[] = [];
  const add = (id: string, title: string, detail: string) => issues.push({ id, title, detail });
  if (state.shotOrder.some((id) => !shotIds.has(id))) add('shot-order', '排序中含有失效镜头', '移除失效编号，保留其余镜头顺序。');
  if (state.currentCut?.some(id => !shotIds.has(id))) add('current-cut', '当前成片含有失效镜头', '移除失效编号，保留其余成片范围与顺序。');
  if (Object.keys(state.storyboardNotes || {}).some(id => !shotIds.has(id))) add('storyboard-notes', '故事板标注含失效镜头', '移除失效引用，保留其他镜头标注与原件。');
  if (Object.values(state.cutAudio || {}).some(value => !shotIds.has(value.shotId) || !media.some(item => item.artifact_id === value.videoArtifactId && item.artifact_shot_id === value.shotId) || !objects.jobs.some(job => job.artifactId === value.audioArtifactId && job.shotId === value.shotId && job.kind === 'audio'))) add('cut-audio', '配音位置含失效版本', '清除无效引用，保留有效版本的位置与原件。');
  if (Object.values(state.cutChecks || {}).some(check => !shotIds.has(check.leftShotId) || !shotIds.has(check.rightShotId))) add('cut-checks', '相邻检查含有失效镜头', '移除失效引用的检查记录，保留其余备注与媒体。');
  for (const [id, trim] of Object.entries(state.cutTrims || {})) if (!shotIds.has(trim.shotId) || !media.some(item => item.artifact_id === id && item.artifact_shot_id === trim.shotId && item.duration >= trim.endSeconds)) add(`trim:${id}`, '裁切视频引用已失效', '移除无效裁切，保留视频和有效区间。');
  if (state.activeShotId && !shotIds.has(state.activeShotId)) add('active-shot', '上次镜头已失效', '请选择恢复位置；不会将历史任务改绑其他镜头。');
  if (state.activeConfigId && (!state.configs[state.activeConfigId] || state.configs[state.activeConfigId].shotId !== state.activeShotId)) add('active-config', '当前配置已失效或归属不一致', '清除失效的配置选择，保留有效配置。');
  if (state.selectedNodeId && !workflow.nodes.some((node) => node.id === state.selectedNodeId)) add('active-node', '上次节点已移除', '清除节点选择，保留任务与历史产物。');
  const orphaned = Object.values(state.configs).filter((config) => !shotIds.has(config.shotId));
  if (orphaned.length) add('orphaned-configs', `${orphaned.length} 个配置的镜头已失效`, '确认恢复将移除这些孤立配置；剧本与历史任务保持原样。');
  const orphanedNotes = new Set([...Object.keys(state.descriptions), ...Object.keys(state.reviewNotes)].filter((id) => !shotIds.has(id)));
  if (orphanedNotes.size) add('orphaned-notes', `${orphanedNotes.size} 个失效镜头仍有简报或审核草稿`, '确认恢复将移除这些失效镜头的草稿。');
  for (const [shotId, configId] of Object.entries(state.configSelections)) {
    if (!shotIds.has(shotId) || state.configs[configId]?.shotId !== shotId) add(`config:${shotId}`, '镜头的上次配置不可用', '清除失效选择，保留其他镜头配置。');
  }
  for (const field of ['previews', 'comparisons'] as const) for (const [shotId, takeId] of Object.entries(state[field])) {
    if (!versions.has(shotId) || (takeId && (!versions.get(shotId)?.has(takeId) || (field === 'comparisons' && takeId === state.previews[shotId])))) {
      add(`${field}:${shotId}`, `${shots.find((shot) => shot.id === shotId)?.shotNumber || '失效镜头'} 的${field === 'previews' ? '预览' : '对比'}版本不可用`, '清除失效版本位置，不改变采用结果。');
    }
  }
  workflow.nodes.forEach((node) => {
    if ((node.shotId && !shotIds.has(node.shotId)) || (node.data.configId && state.configs[node.data.configId]?.shotId !== node.shotId)) {
      add(`node:${node.id}`, `${node.data.label} 的引用已失效`, '解除无效的镜头或配置引用，保留节点位置和连线。');
    }
  });
  return issues;
}

export function repairWorkspace(objects: Objects, requestedShotId: string) {
  const { state, workflow, shots } = objects;
  const shotIds = new Set(shots.map((shot) => shot.id));
  if (requestedShotId && !shotIds.has(requestedShotId)) throw new Error('恢复镜头不存在');
  const versions = versionIndex(objects);
  const configs = Object.fromEntries(Object.entries(state.configs).filter(([, config]) => shotIds.has(config.shotId)));
  const configSelections = Object.fromEntries(Object.entries(state.configSelections).filter(([id, configId]) => shotIds.has(id) && configs[configId]?.shotId === id));
  const next = { ...state, configs, configSelections, cutTrims: Object.fromEntries(Object.entries(state.cutTrims || {}).filter(([id, trim]) => shotIds.has(trim.shotId) && objects.media.some(item => item.artifact_id === id && item.artifact_shot_id === trim.shotId && item.duration >= trim.endSeconds))), currentCut: state.currentCut?.filter(id => shotIds.has(id)) ?? null, shotOrder: state.shotOrder.filter((id) => shotIds.has(id)), activeShotId: requestedShotId,
    storyboardNotes: Object.fromEntries(Object.entries(state.storyboardNotes || {}).filter(([id]) => shotIds.has(id))),
    cutAudio: Object.fromEntries(Object.entries(state.cutAudio || {}).filter(([, value]) => shotIds.has(value.shotId) && objects.media.some(item => item.artifact_id === value.videoArtifactId && item.artifact_shot_id === value.shotId) && objects.jobs.some(job => job.artifactId === value.audioArtifactId && job.shotId === value.shotId && job.kind === 'audio'))),
    cutChecks: Object.fromEntries(Object.entries(state.cutChecks || {}).filter(([, check]) => shotIds.has(check.leftShotId) && shotIds.has(check.rightShotId))),
    activeConfigId: configs[state.activeConfigId]?.shotId === requestedShotId ? state.activeConfigId : configSelections[requestedShotId] || '',
    selectedNodeId: workflow.nodes.some((node) => node.id === state.selectedNodeId) ? state.selectedNodeId : '' };
  for (const field of ['descriptions', 'reviewNotes', 'previews', 'comparisons'] as const) {
    next[field] = Object.fromEntries(Object.entries(state[field]).filter(([id, value]) => shotIds.has(id) &&
      ((field !== 'previews' && field !== 'comparisons') || !value || (versions.get(id)?.has(value) && (field !== 'comparisons' || value !== state.previews[id])))));
  }
  return { state: next, workflow: { ...workflow, nodes: workflow.nodes.map((node) => {
    const shotId = node.shotId && shotIds.has(node.shotId) ? node.shotId : null;
    return { ...node, shotId, data: { ...node.data, configId: node.data.configId && configs[node.data.configId]?.shotId === shotId ? node.data.configId : null } };
  }) } };
}

export function adoptionConflicts({ shots, jobs, media }: Pick<Objects, 'shots' | 'jobs' | 'media'>) {
  return shots.filter((shot) => {
    const selected = media.filter((item) => item.artifact_shot_id === shot.id && item.artifact_selected_at);
    const selectedJobs = jobs.filter((job) => (job.shotId ? job.shotId === shot.id : job.shot === shot.shotNumber) && job.kind === 'video' && job.sourceType === 'generated' && job.selected);
    return selected.length > 1 || selectedJobs.length > 1 ||
      selectedJobs.some((job) => !selected.some((item) => item.artifact_job_id === job.id)) ||
      selected.some((item) => item.artifact_job_id && !selectedJobs.some((job) => job.id === item.artifact_job_id));
  });
}

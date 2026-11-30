import { clipRange } from '../../shared/clip-range.cjs';
import type { LocalJob, LocalMedia, LocalShot, ProductionState, WorkspaceState } from './desktop-bridge';

export type AdjacentSide = { shotId: string; shot?: LocalShot; media?: LocalMedia; range?: ReturnType<typeof clipRange>; blocked: string; notices: string[] };
export function adjacentPairs({ state, shots, media, jobs, production }: { state: WorkspaceState; shots: LocalShot[]; media: LocalMedia[]; jobs: LocalJob[]; production: ProductionState | null }) {
  const side = (shotId: string): AdjacentSide => {
    const shot = shots.find(item => item.id === shotId), takes = media.filter(item => item.artifact_shot_id === shotId && item.artifact_selected_at);
    const take = takes.length === 1 ? takes[0] : undefined, job = jobs.find(item => item.id === take?.artifact_job_id);
    const config = job?.configId ? state.configs[job.configId] : undefined;
    const notices: string[] = [];
    let blocked = !shot ? '镜头引用已失效' : !takes.length ? '尚未采用视频' : takes.length > 1 ? '存在多个采用视频' : take?.status !== 'ready' || !take.previewUrl ? '采用视频预览未就绪' : '';
    let range: ReturnType<typeof clipRange> | undefined;
    if (take) try { range = clipRange(take.duration, take.artifact_source_type === 'generated' ? job?.durationSeconds : null, take.artifact_id ? state.cutTrims[take.artifact_id] : null); }
    catch { blocked = '裁切区间已失效，请调整'; }
    if (take?.artifact_job_id && (!job || job.status !== 'succeeded' || job.demo)) blocked = '采用视频的生成记录未就绪';
    const changed = config && job && ((['prompt', 'aspectRatio', 'durationSeconds'] as const).some(field => config[field] !== job[field]) || (config.model && config.model !== job.model));
    if (changed || production?.nodes.some(node => node.jobId === take?.artifact_job_id && node.jobId && node.needsUpdate)) blocked = '采用视频的输入或依赖已变化，请核对';
    if (shot?.status === 'changes_requested') notices.push('此镜头已退回修改，请查看审核意见');
    for (const asset of production?.assets.filter(item => item.shots.includes(shotId) && (item.needsReference || item.sourceChanged)) || []) notices.push(`${asset.name}：${asset.sourceChanged ? '来源已变化' : '参考资料未齐'}`);
    return { shotId, shot, media: take, range, blocked, notices };
  };
  const cut = state.currentCut || [];
  return cut.slice(0, -1).map((id, index) => {
    const left = side(id), right = side(cut[index + 1]);
    const notices = [...left.notices.map(note => `${left.shot?.shotNumber || '前镜'}：${note}`), ...right.notices.map(note => `${right.shot?.shotNumber || '后镜'}：${note}`)];
    if (left.media && right.media) {
      if (Math.abs(left.media.width / left.media.height - right.media.width / right.media.height) > .01) notices.push('两镜画幅比例不同，合成会留边统一画幅；请看构图是否突兀');
      if (left.media.width !== right.media.width || left.media.height !== right.media.height) notices.push('两镜分辨率不同，合成会缩放；请核对清晰度差异');
    }
    // Include only data relevant to this directed cut. Layout and unrelated edits do not invalidate it.
    const snapshot = JSON.stringify([left, right].map(item => [item.shotId, item.shot?.title, item.shot?.status, state.descriptions[item.shotId] || '',
      item.media?.artifact_id, item.media?.artifact_sha256, item.media?.width, item.media?.height, item.range, item.blocked, item.notices]));
    return { id: `${left.shotId}:${right.shotId}`, left, right, notices, snapshot };
  });
}
export type AdjacentPair = ReturnType<typeof adjacentPairs>[number];

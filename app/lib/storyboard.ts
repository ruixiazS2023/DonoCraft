import type { LocalJob, LocalMedia, LocalShot } from './desktop-bridge';

export type StoryboardPreview = {
  kind: 'image' | 'video' | null;
  url: string | null;
  label: string;
  empty: string;
  jobId: string | null;
  duration: number | null;
  startSeconds?: number; endSeconds?: number;
};

// Adoption wins over newer candidates; viewing the board never changes adoption.
export function storyboardPreview(shot: LocalShot, jobs: LocalJob[], media: LocalMedia[]): StoryboardPreview {
  const videos = media.filter(item => item.artifact_shot_id === shot.id);
  const images = jobs.filter(job => job.shotId === shot.id && job.kind === 'image' && job.status === 'succeeded'
    && !job.demo && job.sourceType !== 'demo' && job.artifactPreviewUrl)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const adoptedVideo = videos.find(item => item.artifact_selected_at);
  const adoptedImage = images.find(job => job.selected);
  const video = adoptedVideo?.status === 'ready' && adoptedVideo.previewUrl ? adoptedVideo
    : adoptedImage ? null : videos.find(item => item.status === 'ready' && item.previewUrl);
  if (video) return { kind: 'video', url: video.previewUrl, label: video.artifact_selected_at ? '已采用视频' : '视频候选 · 未采用',
    empty: '', jobId: video.artifact_job_id, duration: video.duration };
  const image = adoptedImage || images[0];
  if (image) return { kind: 'image', url: image.artifactPreviewUrl, label: image.selected ? '已采用首帧' : '首帧候选 · 未采用',
    empty: '', jobId: image.id, duration: null };
  const demo = jobs.some(job => job.shotId === shot.id && job.selected && job.sourceType === 'demo');
  return { kind: null, url: null, label: '暂无预览', jobId: null, duration: null,
    empty: adoptedVideo ? adoptedVideo.status === 'failed' ? '视频预览处理失败' : '视频预览准备中'
      : demo ? '演示记录无媒体产物' : '尚无可预览画面' };
}

// Only visible slots change, so hidden shots retain their positions when filtering.
export function reorderStoryboard(shots: string[], visible: string[], from: string, to: string): string[] {
  if (from === to || !visible.includes(from) || !visible.includes(to)) return shots;
  const reordered = visible.filter(id => id !== from);
  reordered.splice(visible.indexOf(to), 0, from);
  const visibleIds = new Set(visible);
  let position = 0;
  return shots.map(id => visibleIds.has(id) ? reordered[position++] : id);
}

export type StoryboardNotes = { framing: string; camera: string; action: string; dialogue: string; connection: string };
export const emptyStoryboardNotes: StoryboardNotes = { framing: '', camera: '', action: '', dialogue: '', connection: '' };
export const storyboardFields = [['framing', '景别与视角', 80], ['camera', '运镜', 200], ['action', '动作与画面', 1200], ['dialogue', '台词与声音', 1200], ['connection', '下一镜衔接', 600]] as const;

// Linked text stays live; viewing or annotating never rewrites its source.
export function storyboardText(notes: Partial<StoryboardNotes> | undefined, description: string, jobs: LocalJob[], shotId: string) {
  const audio = jobs.filter(job => job.shotId === shotId && job.kind === 'audio' && job.selected && job.status === 'succeeded' && !job.demo && job.sourceType === 'generated');
  return { ...emptyStoryboardNotes, ...notes, action: notes?.action || description, dialogue: notes?.dialogue || (audio.length === 1 ? audio[0].prompt : ''),
    actionSource: notes?.action ? '手工标注' : description ? '镜头描述' : '', dialogueSource: notes?.dialogue ? '手工标注' : audio.length === 1 ? '采用配音文本' : '' };
}

"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { audioPlacement } from '../../shared/audio-placement.cjs';
import { getDesktopBridge, type VideoExportPreview } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';
import { AlignedClipVideo } from './aligned-clip-video';

type Clip = VideoExportPreview['clips'][number];
export function AudioAlignment({ clip, videoSrc, includeOriginal, onClose }: { clip: Clip; videoSrc: string; includeOriginal: boolean; onClose: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace(), dialog = useRef<HTMLDialogElement>(null), sessionId = ws.project!.sessionId;
  const audio = clip.audio!, key = `${clip.artifactId}:${audio.artifactId}`;
  const [offset, setOffset] = useState(String(audio.offsetSeconds)), [error, setError] = useState(''), [reset, setReset] = useState(false), [run, setRun] = useState(0), [readId] = useState(() => crypto.randomUUID());
  const [playingOffset, setPlayingOffset] = useState<number | null>(null);
  const alive = useRef(true);
  useEffect(() => { dialog.current?.showModal(); return () => { alive.current = false; }; }, []);
  const value = offset.trim() ? Number(offset) : NaN;
  const candidate = audioPlacement(audio.duration, clip, audio.originalOffset, { startSeconds: clip.startSeconds, offsetSeconds: value });
  const invalid = value < 0 ? '配音入点不能早于镜头开始' : candidate.issue;
  // A stale generation cannot be made current by moving its timing.
  const sourceIssue = audio.sourceIssue || '';
  const edit = (next: string) => { setOffset(next); setPlayingOffset(null); setReset(false); setError(''); };
  return <dialog ref={dialog} className="clip-trim-dialog" aria-label={t("{{value0}} 配音对齐", { value0: clip.number })} onCancel={onClose} onClose={onClose}>
    <header><div><strong>{clip.number} {t("· 配音对齐")}</strong><small>{t("相对裁切后的镜头开始，保存到当前视频与配音版本组合")}</small></div><button aria-label={t("关闭配音对齐")} onClick={() => dialog.current?.close()}><X size={18} /></button></header>
    <p>{t("镜头")}{clip.playbackDuration.toFixed(2)} {t("秒 · 配音")}{audio.duration.toFixed(2)} {t("秒 ·")}{audio.voice?.name || t("采用配音")}</p>
    <p>{audio.text}</p>
    <label className="audio-placement-field">{t("配音入点（秒）")}<input aria-label={t("配音入点")} type="number" min="0" max={Math.max(0, clip.playbackDuration - audio.duration)} step="0.01" value={offset} onChange={event => edit(event.target.value)} /></label>
    <p role="status">{t(error) || sourceIssue || invalid || t("配音在镜头内 {{value0}}—{{value1}} 秒{{value2}}", { value0: candidate.offsetSeconds.toFixed(2), value1: (candidate.offsetSeconds + audio.duration).toFixed(2), value2: reset ? t(" · 保存后恢复生成时位置") : '' })}</p>
    {playingOffset !== null && <AlignedClipVideo key={run} src={`${videoSrc}?alignment=${readId}-${run}`} label={t("{{value0}} 配音对齐试听", { value0: clip.number })} start={clip.startSeconds} end={clip.endSeconds} muted={!includeOriginal} autoPlay
      audioSrc={`donocraft-audio://app/${sessionId}/${audio.artifactId}?alignment=${readId}-${run}`} offsetSeconds={playingOffset} audioDuration={audio.duration} onError={() => { setPlayingOffset(null); setError('画面或配音无法读取，请检查本地素材后重试'); }} onFinish={() => setPlayingOffset(null)} />}
    <p>{t("试听使用本地视频")}{includeOriginal ? t("原声与配音") : t("和配音")}{t("，可用视频控制条暂停或定位；精确混合以导出为准。")}</p>
    <footer><button onClick={() => { edit(String(audio.originalOffset - clip.startSeconds)); setReset(true); }}>{t("恢复生成时位置")}</button><button disabled={Boolean(sourceIssue || invalid)} onClick={() => { setRun(n => n + 1); setPlayingOffset(candidate.offsetSeconds); setError(''); }}>{t("试听对齐")}</button><button onClick={onClose}>{t("取消")}</button><button className="primary" disabled={Boolean(sourceIssue || invalid)} onClick={async () => {
      if (!ws.flush()) { setError('项目尚未保存'); return; }
      try {
        const latest = await getDesktopBridge()!.prepareVideoExport(sessionId, { scope: 'current', shotIds: ws.state.currentCut || [], aspectRatio: '16:9', resolution: '720p', includeAudio: includeOriginal, includeDubbing: false });
        if (!alive.current) return;
        const current = latest.clips.find(item => item.shotId === clip.shotId);
        if (current?.artifactId !== clip.artifactId || current.audio?.artifactId !== audio.artifactId || current.startSeconds !== clip.startSeconds || current.endSeconds !== clip.endSeconds || current.audio.issue !== audio.issue) throw new Error('采用版本、裁切或配音状态已变化，请重新打开对齐');
        const cutAudio = { ...ws.state.cutAudio };
        if (reset) {
          const original = audioPlacement(audio.duration, clip, audio.originalOffset);
          if (original.issue) throw new Error(original.issue);
          delete cutAudio[key];
        } else cutAudio[key] = { shotId: clip.shotId, videoArtifactId: clip.artifactId, audioArtifactId: audio.artifactId, startSeconds: clip.startSeconds, offsetSeconds: candidate.offsetSeconds };
        ws.patch({ cutAudio }); if (ws.flush()) onClose(); else setError('保存配音位置失败');
      } catch (cause) { setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '保存失败'); }
    }}>{t("保存配音位置")}</button></footer>
  </dialog>;
}

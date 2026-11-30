"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useRef, useState } from 'react';
import { Play, Pause, SkipBack, SkipForward, RotateCcw } from 'lucide-react';
import type { LocalMedia, VideoExportPreview } from '../lib/desktop-bridge';
import { AlignedClipVideo } from './aligned-clip-video';
import { ClipVideo } from './clip-video';

export function CutPlaylist({ preview, media, reason, title = '当前成片预览', label = '当前成片连续播放', completedLabel = '当前成片播放完毕' }: { preview: Pick<VideoExportPreview, 'options' | 'clips' | 'duration'> | null; media: LocalMedia[]; reason: string; title?: string; label?: string; completedLabel?: string }) {
  const { t } = useUiTranslation();
  const [readId] = useState(() => crypto.randomUUID());
  const [active, setActive] = useState(false), [index, setIndex] = useState(0), [run, setRun] = useState(0);
  const [playing, setPlaying] = useState(false), [complete, setComplete] = useState(false), [error, setError] = useState(''), [position, setPosition] = useState(0);
  const container = useRef<HTMLDivElement>(null), token = `${index}:${run}`, current = useRef(token); current.current = token;
  const clips = preview?.clips || [];
  const sources = clips.map(clip => media.find(item => item.artifact_id === clip.artifactId && item.artifact_shot_id === clip.shotId && item.artifact_selected_at && item.status === 'ready')?.previewUrl);
  const missing = clips.find((_, i) => !sources[i]);
  const blocked = !preview || !clips.length || Boolean(missing);
  const clip = clips[index];
  const jump = (next: number, autoplay: boolean) => { setIndex(next); setRun(value => value + 1); setPosition(clips[next].startSeconds); setError(''); setComplete(false); setPlaying(autoplay); setActive(true); };
  const fail = () => { if (current.current !== token) return; container.current?.querySelector('video')?.pause(); setPlaying(false); setError(`${clip.number} 视频或配音无法播放。检查本地预览或源文件后重试，未跳过此镜头。`); };
  const elapsed = clips.slice(0, index).reduce((sum, item) => sum + item.playbackDuration, 0) + (complete ? clip?.playbackDuration || 0 : Math.max(0, Math.min(clip?.playbackDuration || 0, position - (clip?.startSeconds || 0))));
  return <section className="cut-playlist" aria-label={t(label)}>
    <div className="cut-playlist-heading"><div><strong>{t(title)}</strong><small>{t("按已保存顺序与裁切播放 · 无生成费用")}</small></div><button disabled={blocked} onClick={() => jump(0, true)}>{active ? <RotateCcw size={16} /> : <Play size={16} />}{active ? t("从头播放") : t("连续播放")}</button></div>
    {active && !blocked && <div ref={container} className="cut-playlist-screen">
      {(() => {
        const props = { src: `${sources[index]}?playback=${readId}-${run}`, label: t("{{value0}} 连续播放预览", { value0: clip.number }), start: clip.startSeconds, end: clip.endSeconds, muted: !preview!.options.includeAudio, autoPlay: playing,
          onPlayingChange: (value: boolean) => { if (current.current === token) { setPlaying(value); if (value) setComplete(false); } }, onPosition: (value: number) => { if (current.current === token) setPosition(value); }, onError: fail,
          onFinish: () => { if (current.current !== token) return; if (index + 1 < clips.length) jump(index + 1, true); else { setComplete(true); setPlaying(false); } } };
        return preview!.options.includeDubbing && clip.dubbing ? <AlignedClipVideo key={token} {...props} audioSrc={`donocraft-audio://app/${new URL(sources[index]!).pathname.split('/')[1]}/${clip.dubbing.artifactId}?playback=${readId}-${run}`} offsetSeconds={clip.dubbing.offsetSeconds} audioDuration={clip.dubbing.duration} /> : <ClipVideo key={token} {...props} />;
      })()}

      <div className="cut-playlist-controls"><button aria-label={t("连续播放上一镜")} disabled={index === 0 || Boolean(error)} onClick={() => jump(index - 1, playing)}><SkipBack size={16} /></button><button aria-label={playing ? t("暂停连续播放") : t("继续连续播放")} disabled={Boolean(error) || complete} onClick={() => {
        const video = container.current?.querySelector('video'); if (!video) { setPlaying(false); return; } if (video.paused) void video.play().catch(fail); else video?.pause();
      }}>{playing ? <Pause size={16} /> : <Play size={16} />}</button><button aria-label={t("连续播放下一镜")} disabled={index + 1 === clips.length || Boolean(error)} onClick={() => jump(index + 1, playing)}><SkipForward size={16} /></button><span>{index + 1} / {clips.length} · {clip.number} · {clip.title}</span><small>{elapsed.toFixed(1)} / {preview!.duration.toFixed(1)} {t("秒")}</small></div>
      <progress aria-label={t("连续播放进度")} value={elapsed} max={preview!.duration} />
      <p role={error ? 'alert' : 'status'}>{t(error) || (complete ? t(completedLabel) : playing ? t("正在播放 {{value0}}", { value0: clip.number }) : t("已暂停 {{value0}}", { value0: clip.number }))}{error && <button onClick={() => jump(index, true)}>{t("重试当前镜头")}</button>}</p>
    </div>}
    {blocked ? <p role="status">{missing ? t("{{value0}} 的本地预览未就绪，请检查采用版本", { value0: missing.number }) : t(reason) || t("正在核对当前成片…")}</p> : <p>{preview!.options.includeAudio ? t("播放视频原声") : t("视频原声已静音")}{preview!.options.includeDubbing ? t(" · 同步播放已采用配音") : ''}{t("；精确混合及统一画幅以合成导出为准。镜头切换可能有短暂加载停顿。")}</p>}
  </section>;
}

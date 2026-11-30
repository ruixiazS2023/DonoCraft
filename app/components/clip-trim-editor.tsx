"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { clipRange } from '../../shared/clip-range.cjs';
import type { LocalMedia } from '../lib/desktop-bridge';
import { ClipVideo } from './clip-video';
import { useWorkspace } from './workspace-provider';

export function ClipTrimEditor({ media, shotNumber, onClose }: { media: LocalMedia; shotNumber: string; onClose: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace(), dialog = useRef<HTMLDialogElement>(null);
  const job = ws.jobs.find(item => item.id === media.artifact_job_id);
  const saved = ws.state.cutTrims[media.artifact_id!];
  const original = clipRange(media.duration, media.artifact_source_type === 'generated' ? job?.durationSeconds : null);
  const initial = saved || original;
  const [start, setStart] = useState(String(initial.startSeconds)), [end, setEnd] = useState(String(initial.endSeconds));
  const [position, setPosition] = useState(0), [preview, setPreview] = useState<{ startSeconds: number; endSeconds: number; id: number } | null>(null);
  const [reset, setReset] = useState(false), [error, setError] = useState('');
  useEffect(() => { dialog.current?.showModal(); }, []);
  let range: ReturnType<typeof clipRange> | null = null, invalid = '';
  try { range = clipRange(media.duration, null, { startSeconds: start.trim() ? Number(start) : NaN, endSeconds: end.trim() ? Number(end) : NaN }); }
  catch (cause) { invalid = cause instanceof Error ? cause.message : '裁切区间无效'; }
  const edit = (field: 'start' | 'end', value: string) => { setPreview(null); setReset(false); setError(''); (field === 'start' ? setStart : setEnd)(value); };
  return <dialog ref={dialog} className="clip-trim-dialog" aria-label={t("{{value0}} 基础裁切", { value0: shotNumber })} onClose={onClose} onCancel={onClose}>
    <header><div><strong>{shotNumber} {t("· 基础裁切")}</strong><small>{t("仅保存当前视频版本的区间，原件完整保留")}</small></div><button aria-label={t("关闭裁切")} onClick={() => dialog.current?.close()}><X size={18} /></button></header>
    <ClipVideo key={`${media.artifact_id}:${preview?.id || 0}`} src={media.previewUrl!} label={t("{{value0}} 裁切预览", { value0: shotNumber })} start={preview?.startSeconds} end={preview?.endSeconds} autoPlay={Boolean(preview)} onPosition={setPosition} onError={() => setError('视频无法播放，请核对源文件或本地预览')} />
    <p>{t("原视频")}{media.duration.toFixed(2)} {t("秒 · 当前播放位置")}{position.toFixed(2)} {t("秒")}</p>
    <div className="clip-trim-fields"><label>{t("入点（秒）")}<input aria-label={t("裁切入点")} type="number" min="0" max={media.duration} step="0.01" value={start} onChange={event => edit('start', event.target.value)} /></label><button onClick={() => edit('start', position.toFixed(2))}>{t("当前位置设为入点")}</button><label>{t("出点（秒）")}<input aria-label={t("裁切出点")} type="number" min="0" max={media.duration} step="0.01" value={end} onChange={event => edit('end', event.target.value)} /></label><button onClick={() => edit('end', Math.min(position, media.duration).toFixed(2))}>{t("当前位置设为出点")}</button></div>
    <p role="status">{t(error) || invalid || (range ? t("保留 {{value0}} 秒{{value1}}", { value0: range.playbackDuration.toFixed(2), value1: reset ? t(" · 保存后恢复默认区间") : '' }) : '')}</p>
    <footer><button onClick={() => { setStart(String(original.startSeconds)); setEnd(String(original.endSeconds)); setPreview(null); setReset(true); setError(''); }}>{t("恢复默认区间")}</button><button disabled={!range} onClick={() => range && setPreview({ ...range, id: Date.now() })}>{t("预览选段")}</button><button onClick={() => dialog.current?.close()}>{t("取消")}</button><button className="primary" disabled={!range} onClick={() => {
      if (!range || !ws.flush()) return;
      if (!ws.media.some(item => item.artifact_id === media.artifact_id && item.artifact_selected_at)) { setError('采用版本已变化，请重新打开裁切'); return; }
      ws.patch(previous => { const cutTrims = { ...previous.cutTrims }; if (reset) delete cutTrims[media.artifact_id!]; else cutTrims[media.artifact_id!] = { shotId: media.artifact_shot_id!, startSeconds: range!.startSeconds, endSeconds: range!.endSeconds }; return { ...previous, cutTrims }; });
      if (ws.flush()) dialog.current?.close();
      else setError('裁切未能保存，请检查项目保存提示后重试');
    }}>{t("保存裁切")}</button></footer>
  </dialog>;
}

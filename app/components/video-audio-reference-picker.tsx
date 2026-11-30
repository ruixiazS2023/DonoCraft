"use client";

import { useEffect, useState } from 'react';
import { useUiTranslation } from './ui-language-provider';
import { videoCapabilities } from '../../shared/video-services.cjs';
import { getDesktopBridge, type AudioReference } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';

type Reference = AudioReference & { previewUrl: string };
export function VideoAudioReferencePicker({ model, providerId, artifactId, additionalIds = [], onChange, onAdditionalChange }: {
  model: string; providerId?: string; artifactId?: string | null; additionalIds?: string[];
  onChange: (id: string | null) => void; onAdditionalChange: (ids: string[]) => void;
}) {
  const { t } = useUiTranslation(), ws = useWorkspace();
  const [references, setReferences] = useState<Reference[]>([]), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const caps = videoCapabilities(providerId, model), jobRevision = ws.jobs.map(job => `${job.id}:${job.status}`).join(',');
  useEffect(() => {
    let active = true;
    if (ws.project) void getDesktopBridge()!.listAudioReferences(ws.project.sessionId).then(value => { if(active)setReferences(value); }).catch(() => { if(active)setError('声音参考读取失败'); });
    return () => { active=false; };
  }, [ws.project?.sessionId, jobRevision]);
  if (!caps.audioReference && !artifactId && !additionalIds.length) return null;
  const selectedIds = [...(artifactId ? [artifactId] : []), ...additionalIds];
  const options = (id?: string | null) => <>
    <option value="">{t('无声音参考')}</option>
    {!caps.audioReference && id && <option value={id} disabled>{references.find(ref=>ref.artifactId===id)?.name || t('参考不可用，请重新选择')}</option>}
    {caps.audioReference && id && !references.some(ref => ref.artifactId === id) && <option value={id}>{t('参考不可用，请重新选择')}</option>}
    {caps.audioReference && references.filter(ref => !selectedIds.includes(ref.artifactId) || ref.artifactId === id).map(ref => <option key={ref.artifactId} value={ref.artifactId}>{ref.name} · {ref.duration.toFixed(1)}s</option>)}
  </>;
  const preview = (id: string) => { const ref=references.find(ref=>ref.artifactId===id);return ref && <audio controls preload="metadata" src={ref.previewUrl} aria-label={`${t('视频声音参考试听')} · ${ref.name}`} />; };
  const importAudio = async () => {
    if(!ws.project || busy)return;setBusy(true);setError('');
    try { const ref=await getDesktopBridge()!.importAudioReference(ws.project.sessionId);if(ref){setReferences(await getDesktopBridge()!.listAudioReferences(ws.project.sessionId));if(!artifactId)onChange(ref.artifactId);else if(selectedIds.length<caps.maxAudios)onAdditionalChange([...additionalIds,ref.artifactId]);} }
    catch { setError('声音参考导入失败，请检查MP3/WAV规格后重试'); } finally { setBusy(false); }
  };
  return <div className="field-group video-audio-reference-picker">
    <label>{t('声音参考')}<select aria-label={t('视频声音参考')} disabled={busy} value={artifactId || ''} onChange={event=>{onChange(event.target.value || null);if(!event.target.value)onAdditionalChange([]);}}>{options(artifactId)}</select></label>
    {artifactId && preview(artifactId)}
    {additionalIds.map((id,index)=><div key={id}><label>{t('额外声音参考')} {index+2}<select aria-label={`${t('额外声音参考')} ${index+2}`} value={id} disabled={busy} onChange={event=>onAdditionalChange(event.target.value ? additionalIds.map((value,i)=>i===index?event.target.value:value) : additionalIds.filter((_,i)=>i!==index))}>{options(id)}</select></label>{preview(id)}</div>)}
    {artifactId && selectedIds.length<caps.maxAudios && <label>{t('添加声音参考')}<select aria-label={t('添加声音参考')} value="" onChange={event=>{if(event.target.value)onAdditionalChange([...additionalIds,event.target.value]);}}>{options()}</select></label>}
    {caps.audioReference && <button type="button" disabled={busy} onClick={()=>void importAudio()}>{t(busy ? '正在导入…' : '导入声音参考')}</button>}
    <small>{t(caps.audioReference ? '声音参考会在确认后发送；数量与总时长按当前模型校验' : '当前模型不支持声音参考，请移除已有引用')}</small>
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}

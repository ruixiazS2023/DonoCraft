"use client";
import { useState } from 'react';
import { useUiTranslation } from './ui-language-provider';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';
export function VideoInputPicker({artifactId,shotId,onChange,additionalIds=[],maxVideos=1,onAdditionalChange}:{artifactId?:string|null;shotId?:string|null;onChange:(artifactId:string|null)=>void;additionalIds?:string[];maxVideos?:number;onAdditionalChange?:(ids:string[])=>void}) {
 const {t}=useUiTranslation(),ws=useWorkspace(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const candidates=ws.media.filter(item=>item.artifact_id),selected=candidates.find(item=>item.artifact_id===artifactId);
 const importVideo=async()=>{if(!ws.project||!shotId||busy)return;setBusy(true);setError('');try{const video=await getDesktopBridge()!.registerVideoArtifact(ws.project.sessionId,shotId);if(video){onChange(video.id);await ws.refresh();}}catch{setError('视频导入失败，请检查文件后重试');}finally{setBusy(false);}};
 return <div className="field-group">
  <label>{t('输入视频')}<select aria-label={t('输入视频')} value={artifactId||''} disabled={busy} onChange={event=>{onChange(event.target.value||null);if(!event.target.value)onAdditionalChange?.([]);}}>
   <option value="">{t('请选择项目视频')}</option>{artifactId&&!selected&&<option value={artifactId}>{t('参考不可用，请重新选择')}</option>}
   {candidates.map(item=><option key={item.id} value={item.artifact_id!}>{item.name} · {item.duration.toFixed(1)} {t('秒')}</option>)}
  </select></label>
  {additionalIds.map((id,index)=><label key={id}>{t('额外视频参考')} {index+2}<select aria-label={`${t('额外视频参考')} ${index+2}`} value={id} onChange={event=>onAdditionalChange?.(event.target.value?additionalIds.map((value,i)=>i===index?event.target.value:value):additionalIds.filter((_,i)=>i!==index))}><option value="">{t('移除参考')}</option>{candidates.filter(item=>item.artifact_id===id || item.artifact_id!==artifactId&&!additionalIds.includes(item.artifact_id!)).map(item=><option key={item.id} value={item.artifact_id!}>{item.name} · {item.duration.toFixed(1)}s</option>)}</select></label>)}
  {artifactId&&additionalIds.length+1<maxVideos&&<label>{t('添加视频参考')}<select aria-label={t('添加视频参考')} value="" onChange={event=>{if(event.target.value)onAdditionalChange?.([...additionalIds,event.target.value]);}}><option value="">{t('请选择项目视频')}</option>{candidates.filter(item=>item.artifact_id!==artifactId&&!additionalIds.includes(item.artifact_id!)).map(item=><option key={item.id} value={item.artifact_id!}>{item.name} · {item.duration.toFixed(1)}s</option>)}</select></label>}
  <button type="button" disabled={busy||!shotId} onClick={()=>void importVideo()}>{busy?t('正在导入…'):t('导入输入视频')}</button>
  {selected?.previewUrl&&<video controls preload="metadata" src={selected.previewUrl} aria-label={t('输入视频预览')} style={{width:'100%',maxHeight:180}}/>}
  <p>{t('视频生视频：用文字描述编辑、替换或参考要求，可添加参考图。项目输入支持 2–30 秒 MP4/MOV，具体范围取决于模型，提交后上传输入视频，原片保留。')}</p>
  {error&&<p role="alert">{t(error)}</p>}
 </div>;
}

"use client";
import { useUiTranslation } from './ui-language-provider';
import { videoCapabilities } from '../../shared/video-services.cjs';
import { X } from 'lucide-react';
import type { CreationOptions } from '../lib/desktop-bridge';
export function VideoGenerationControls({ providerId, model, values, onChange }: { providerId?: string; model:string; values:CreationOptions & {durationSeconds:number}; onChange:(fields:CreationOptions & {durationSeconds?:number})=>void }) {
  const {t}=useUiTranslation(), caps=videoCapabilities(providerId,model,values.resolution || undefined);
  const stale=Boolean(values.generateAudio!==undefined&&!caps.audioToggle || values.negativePrompt&&!caps.negativePrompt || values.videoTaskType&&!caps.taskTypes.length || values.shotMode&&values.shotMode!=='single'&&!caps.multiShot);
  const mode=values.shotMode || 'single';
  return <div className="video-generation-controls">
    {stale && <button type="button" onClick={()=>onChange({generateAudio:undefined,negativePrompt:undefined,videoTaskType:undefined,shotMode:undefined,multiShots:undefined})}>{t('清除当前模型不支持的生成设置')}</button>}
    {caps.taskTypes.length>0&&values.videoInputMode==='video'&&<label>{t('视频任务')}<select aria-label={t('视频任务')} value={values.videoTaskType || 'edit'} onChange={event=>onChange({videoTaskType:event.target.value as CreationOptions['videoTaskType']})}><option value="edit">{t('编辑原视频')}</option><option value="reference">{t('参考视频生成新片')}</option><option value="extend">{t('延长视频')}</option></select></label>}
    {caps.audioToggle&&<label className="video-audio-toggle"><input type="checkbox" aria-label={t('生成原生声音')} checked={values.generateAudio!==false} onChange={event=>onChange({generateAudio:event.target.checked})}/>{t('生成原生声音')}</label>}
    {caps.multiShot&&<label>{t('镜头模式')}<select aria-label={t('镜头模式')} value={mode} onChange={event=>{const next=event.target.value as CreationOptions['shotMode'];onChange({shotMode:next,multiShots:next==='custom'?[{prompt:'',durationSeconds:values.durationSeconds}]:undefined});}}><option value="single">{t('单镜头')}</option><option value="multi">{t('智能多镜头')}</option>{providerId==='kling'&&<option value="custom">{t('自定义多镜头')}</option>}</select></label>}
    {mode==='custom'&&(values.multiShots || []).map((shot,index)=><div className="video-shot-fields" key={index}>
      <div className="video-shot-heading"><span>{t('分镜内容')} {index+1}</span>{(values.multiShots?.length || 0)>1&&<button type="button" aria-label={`${t('移除分镜')} ${index+1}`} onClick={()=>onChange({multiShots:values.multiShots!.filter((_,i)=>i!==index)})}><X size={14} aria-hidden="true" /></button>}</div>
      <textarea aria-label={`${t('分镜内容')} ${index+1}`} rows={2} maxLength={512} value={shot.prompt} onChange={event=>onChange({multiShots:values.multiShots!.map((item,i)=>i===index?{...item,prompt:event.target.value}:item)})}/>
      <label className="video-shot-duration">{t('分镜时长')} {index+1}<input type="number" aria-label={`${t('分镜时长')} ${index+1}`} min={1} max={15} value={shot.durationSeconds} onChange={event=>{const value=Number(event.target.value);if(Number.isInteger(value)&&value>=1&&value<=15)onChange({multiShots:values.multiShots!.map((item,i)=>i===index?{...item,durationSeconds:value}:item)});}}/></label>
    </div>)}
    {mode==='custom'&&(values.multiShots?.length||0)<6&&<button type="button" onClick={()=>onChange({multiShots:[...(values.multiShots||[]),{prompt:'',durationSeconds:1}]})}>{t('添加分镜')}</button>}
    {mode==='custom'&&<small>{t('各分镜时长之和必须等于总生成时长')}</small>}
    {caps.negativePrompt>0&&<label>{t('负面提示词')}<textarea aria-label={t('负面提示词')} maxLength={caps.negativePrompt} value={values.negativePrompt||''} onChange={event=>onChange({negativePrompt:event.target.value})}/></label>}
  </div>;
}

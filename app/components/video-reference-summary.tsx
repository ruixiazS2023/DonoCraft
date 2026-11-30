"use client";
import { useUiTranslation } from './ui-language-provider';
import { videoReferencesFor, audioReferencesFor } from '../../shared/video-reference-inputs.cjs';
import type { JobInput } from '../lib/desktop-bridge';
export function VideoReferenceSummary({ input, retained = false }: { input: Pick<JobInput,'videoReference'|'audioReference'|'additionalVideoReferences'|'additionalAudioReferences'|'videoTaskType'|'generateAudio'|'negativePrompt'|'shotMode'|'multiShots'>; retained?: boolean }) {
  const { t } = useUiTranslation();
  return <>
    {input.videoTaskType && <small>{t('视频任务')} · {t(({edit:'编辑原视频',reference:'参考视频生成新片',extend:'延长视频'})[input.videoTaskType])}</small>}
    {input.generateAudio!==undefined && <small>{t('原生声音')} · {t(input.generateAudio?'开启':'关闭')}</small>}
    {input.shotMode && <small>{t('镜头模式')} · {t(({single:'单镜头',multi:'智能多镜头',custom:'自定义多镜头'})[input.shotMode])}</small>}
    {input.multiShots?.map((shot,index)=><small key={index}>{t('分镜内容')} {index+1} · {shot.durationSeconds}s · {shot.prompt}</small>)}
    {input.negativePrompt && <small>{t('负面提示词')} · {input.negativePrompt}</small>}
    {retained && <small>{t('画幅和时长跟随输入视频，生成结果以实际产物为准')}</small>}
    {videoReferencesFor(input).map((ref,index)=><small key={ref.artifactId}>{t('发送输入视频：')} {index+1} · {ref.duration.toFixed(1)}s · {ref.width}×{ref.height} · {(ref.sizeBytes/1024/1024).toFixed(1)} MB</small>)}
    {audioReferencesFor(input).map((ref,index)=><small key={ref.artifactId}>{t('发送声音参考：')} {index+1} · {ref.name} · {ref.duration.toFixed(1)}s · {(ref.sizeBytes/1024/1024).toFixed(1)} MB</small>)}
  </>;
}

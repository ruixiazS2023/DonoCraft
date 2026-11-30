"use client";

import { useUiTranslation } from './ui-language-provider';
import type { CreationOptions, ProviderChannelSettings, GenerationConfig } from '../lib/desktop-bridge';
import { videoCapabilities } from '../../shared/video-services.cjs';

export function VideoSpecificationFields({ model, channel, values, onChange }: {
  model: string; channel?: ProviderChannelSettings;
  values: CreationOptions & { durationSeconds: number; aspectRatio?: GenerationConfig['aspectRatio'] };
  onChange: (fields: CreationOptions & { durationSeconds?: number; aspectRatio?: GenerationConfig['aspectRatio'] }) => void;
}) {
  const { t } = useUiTranslation();
  const providerId = channel?.providerId === 'custom' && channel.protocol === 'ark' ? 'volcengine-ark' : channel?.providerId;
  const resolution = values.resolution || channel?.billing?.resolution || '720p';
  const caps = videoCapabilities(providerId, model, resolution);
  const retained = caps.preservesVideoDuration && values.videoInputMode === 'video' && (!values.videoTaskType || values.videoTaskType==='edit');
  const ratioLocked=caps.frameRatio==='adaptive' && (values.videoInputMode==='video' && values.videoTaskType!=='reference' || ['first_frame','first_last_frame'].includes(values.videoInputMode||''));
  return <>
    {ratioLocked ? <small>{t('画幅跟随输入素材')}</small> : values.aspectRatio && <label className="canvas-node-param"><span>{t('画幅')}</span><select aria-label={t('节点画幅')} value={values.aspectRatio} onChange={event=>onChange({aspectRatio:event.target.value as GenerationConfig['aspectRatio']})}>{!caps.aspectRatios.includes(values.aspectRatio)&&<option value={values.aspectRatio} disabled>{values.aspectRatio} · {t('不支持')}</option>}{caps.aspectRatios.map(ratio=><option key={ratio} value={ratio}>{ratio==='adaptive'?t('自适应画幅'):ratio}</option>)}</select></label>}
    <label className="canvas-node-param video-resolution-field"><span>{t('分辨率')}</span><select aria-label={t('视频分辨率')} title={values.resolution || `${t('跟随服务设置')} · ${channel?.billing?.resolution || '720p'}`} value={values.resolution || ''}
      onChange={event => onChange({ resolution: event.target.value as CreationOptions['resolution'] || null })}>
      <option value="">{(channel?.billing?.resolution || '720p').toUpperCase()} · {t('默认')}</option>
      {caps.resolutions.map(value => <option key={value} value={value}>{value.toUpperCase()}</option>)}
    </select></label>
    <label className="canvas-node-param"><span>{t('时长（秒）')}</span>{retained ? <span>{t('保留输入视频时长')}</span> : <select aria-label={t('节点时长')} value={values.durationSeconds}
      onChange={event => onChange({ durationSeconds: Number(event.target.value) })}>
      {!caps.durations.includes(values.durationSeconds) && <option value={values.durationSeconds} disabled>{values.durationSeconds} · {t('不支持')}</option>}
      {caps.durations.map(value => <option key={value} value={value}>{value} s</option>)}
    </select>}</label>
    {retained && <small>{t('画幅和时长跟随输入视频，生成结果以实际产物为准')}</small>}
    {caps.frameRatio === 'adaptive' && ['first_frame', 'first_last_frame'].includes(values.videoInputMode || '') && <small>{t('画幅跟随首帧图片')}</small>}
  </>;
}

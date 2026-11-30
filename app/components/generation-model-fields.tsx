"use client";
import { useUiTranslation } from './ui-language-provider';
import type { CreationOptions, ProviderSettings, GenerationKind } from '../lib/desktop-bridge';

export function generationChannel(settings: ProviderSettings | undefined, kind: GenerationKind, values: CreationOptions) {
  return values.connectionId ? settings?.connections[kind]?.[values.connectionId] : settings?.[kind];
}
export function GenerationModelFields({ kind, settings, values, onChange, prefix }: {
  kind: GenerationKind; settings?: ProviderSettings; values: CreationOptions & { model: string };
  onChange: (fields: CreationOptions & { model: string }) => void; prefix: string;
}) {
  const { t } = useUiTranslation();
  const channel = generationChannel(settings, kind, values);
  const entries = Object.values(settings?.connections[kind] || {});
  const unavailable = !channel?.configured || channel.enabled === false;
  const models = unavailable ? [] : channel.models || [];
  return <div className="video-model-fields">
    <label htmlFor={`${prefix}-connection`}>{t('模型配置')}</label>
    <select id={`${prefix}-connection`} aria-label={t('节点模型配置')} value={values.connectionId || ''}
      onChange={event => onChange({ connectionId: event.target.value || null, videoProviderId: null, model: '', ...(kind === 'audio' ? { voiceProfileId: null } : {}) })}>
      <option value="" disabled={!settings?.[kind].configured || settings[kind].enabled === false}>{t('默认 ·')}{settings?.[kind].enabled === false ? t('未配置') : settings?.[kind].profileName || t('未配置')}</option>
      {values.connectionId && !entries.some(item => item.profileId === values.connectionId) && <option value={values.connectionId} disabled>{t('配置不可用')}</option>}
      {entries.map(item => <option key={item.profileId} value={item.profileId} disabled={!item.configured || item.enabled === false}>
        {item.profileName} · {item.providerName}{!item.configured ? t(' · 待配置') : item.enabled === false ? t(' · 已停用') : ''}
      </option>)}
    </select>
    <label htmlFor={`${prefix}-model`}>{t('本次使用的模型')}</label>
    <select id={`${prefix}-model`} aria-label={t('节点模型')} disabled={unavailable} value={values.model} onChange={event => onChange({ model: event.target.value })}>
      <option value="">{t('默认 ·')}{unavailable ? t('未配置') : channel.model}</option>
      {values.model && !models.includes(values.model) && <option value={values.model} disabled>{values.model} {t('· 不支持')}</option>}
      {models.map(model => <option key={model} value={model}>{model}</option>)}
    </select>
  </div>;
}

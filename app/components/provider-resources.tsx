'use client';

import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { providerResources } from '../../shared/provider-resources.cjs';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';

export function ProviderResources({ providerId }: { providerId: string }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState('');
  const resource = Object.hasOwn(providerResources, providerId) ? providerResources[providerId] : null;
  if (!resource) return <p className="model-provider-help">{t('使用自定义服务时，请向服务提供方获取 API 地址、Key 和模型 ID；官网地址不能填作 API 地址。')}</p>;
  return <aside className="model-provider-help" aria-label={t('官方接入帮助')}>
    <div>{(['website', 'keyGuide', ...(resource.regions ? ['regions' as const] : [])] as const).map(kind => <a key={kind} href={resource[kind]} target="_blank" rel="noopener noreferrer" onClick={event => {
      const desktop = getDesktopBridge();
      if (!desktop) return;
      event.preventDefault();
      setFailed('');
      void desktop.openProviderResource(providerId, kind).catch(() => setFailed(resource[kind] || ''));
    }}>{t(kind === 'website' ? '官方网站' : kind === 'keyGuide' ? '获取 API Key' : '地域与地址说明')}<ExternalLink size={13} aria-hidden="true" /></a>)}</div>
    <p>{t(resource.note)}</p>
    {failed && <p role="alert">{t('无法打开浏览器，请复制以下地址访问：')}{failed}</p>}
  </aside>;
}

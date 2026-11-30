'use client';

import { useState } from 'react';
import { Copy } from 'lucide-react';
import community from '../../shared/community.json';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';
import { GettingStartedGuide } from './getting-started-guide';

export function FeedbackSettingsPanel() {
  const { t } = useUiTranslation();
  const [message, setMessage] = useState('');
  const copy = async () => {
    try {
      const desktop = getDesktopBridge();
      if (desktop) await desktop.copyFeedbackGroup();
      else await navigator.clipboard.writeText(community.qqGroup);
      setMessage('群号已复制，请在 QQ 中搜索群号加入。');
    } catch {
      setMessage('复制失败，请手动选择并复制群号。');
    }
  };
  return <div className="feedback-settings-panel">
    <h3>{t('帮助与反馈')}</h3>
    <GettingStartedGuide />
    <p>{t('加入 DonoCraft 反馈 QQ 群，反馈问题或分享使用建议。')}</p>
    <div className="feedback-group">
      <span>{t('QQ 群号')}：<strong>{community.qqGroup}</strong></span>
      <button type="button" onClick={() => void copy()}><Copy size={15} aria-hidden="true" />{t('复制群号')}</button>
    </div>
    <p role="status">{t(message)}</p>
    <p>{t('反馈问题时，请附上软件版本、操作步骤、预期结果、实际结果和截图。')}</p>
  </div>;
}

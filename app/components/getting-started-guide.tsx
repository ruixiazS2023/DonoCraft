'use client';

import { ArrowRight, BookOpen, X } from 'lucide-react';
import { useSettingsState } from './workspace-provider';
import { useUiTranslation } from './ui-language-provider';

export function GettingStartedGuide({ onDismiss }: { onDismiss?: () => void }) {
  const { t } = useUiTranslation();
  const { openSettings } = useSettingsState();
  return <section className="getting-started-guide" aria-label={t('新手指引')}>
    <header><div><BookOpen size={17} aria-hidden="true" /><h3>{t('从第一条短片开始')}</h3></div>
      {onDismiss && <button type="button" onClick={onDismiss} aria-label={t('收起新手指引')} title={t('稍后可在帮助与反馈中查看')}><X size={16} aria-hidden="true" /></button>}</header>
    <ol>
      <li><b>01</b><div><strong>{t('连接你的模型')}</strong><p>{t('先配置一个 Dono 对话模型，再按需添加图片、视频或配音服务，不必一次配齐。')}</p></div></li>
      <li><b>02</b><div><strong>{t('告诉 Dono 你想做什么')}</strong><p>{t('新建项目，输入创意或放入剧本、图片、视频。让 Dono 规划镜头，也可以在画布上逐步制作。')}</p></div></li>
      <li><b>03</b><div><strong>{t('确认生成，预览成片')}</strong><p>{t('核对生成确认卡后再提交；预览并采用满意的候选，调整镜头顺序后导出成片。')}</p></div></li>
    </ol>
    <footer><p>{t('模型 API 用量由各厂商结算，具体额度和套餐范围以厂商为准。')}</p><div>
      <button type="button" className="primary" onClick={() => openSettings('models')}>{t('配置模型')}<ArrowRight size={14} aria-hidden="true" /></button>
    </div></footer>
  </section>;
}

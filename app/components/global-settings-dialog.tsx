"use client";

import { useUiTranslation } from "./ui-language-provider";
import { memo, useEffect, useRef, useState } from 'react';
import { BookMarked, Layers3, Palette, Settings, MessageCircle, RefreshCw, X } from 'lucide-react';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { ModelSettingsPanel } from './model-settings-panel';
import { UserPreferencesPanel } from './agent-memory-panel';
import { QueueSettingsPanel } from './queue-settings-panel';
import { AppearanceSettingsPanel } from './appearance-settings-panel';
import { AppUpdateNotice } from './app-update-notice';
import { FeedbackSettingsPanel } from './feedback-settings-panel';
import { useSettingsState, type SettingsSection } from './workspace-provider';

const sections = [
  { id: 'models', label: '模型服务', icon: Settings },
  { id: 'appearance', label: '外观', icon: Palette },
  { id: 'preferences', label: '个人偏好', icon: BookMarked },
  { id: 'generation', label: '生成队列', icon: Layers3 },
  { id: 'updates', label: '检查更新', icon: RefreshCw },
  { id: 'feedback', label: '帮助与反馈', icon: MessageCircle },
] as const;

export const GlobalSettingsDialog = memo(function GlobalSettingsDialog() {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  const dialog = useRef<HTMLDialogElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [desktopAvailable, setDesktopAvailable] = useState<boolean | null>(null);
  const [mobile, setMobile] = useState(false);
  useEffect(() => {
    setDesktopAvailable(Boolean(getDesktopBridge()));
    void ws.refreshGlobalSettings();
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [ws.refreshGlobalSettings]);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 520px)');
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const changeSection = (section: SettingsSection) => { if (!busy) ws.openSettings(section); };

  return <dialog ref={dialog} id="global-settings-dialog" className="global-settings-dialog" closedby={busy ? 'none' : 'any'} aria-labelledby="global-settings-title"
    onCancel={event => { if (busy) event.preventDefault(); }} onClose={ws.closeSettings}>
    <header>
      <h2 id="global-settings-title">{t("全局设置")}</h2>
      <button type="button" aria-label={t("关闭设置")} title={t("关闭设置")} disabled={busy} autoFocus onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
    </header>
    <div className="global-settings-body">
      <div ref={tabs} className="global-settings-navigation" role="tablist" aria-label={t("设置分类")} aria-orientation={mobile ? 'horizontal' : 'vertical'} onKeyDown={event => {
        if (busy) return;
        const index = sections.findIndex(section => section.id === ws.settingsSection);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? sections.length - 1
          : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (index + 1) % sections.length
            : ['ArrowUp', 'ArrowLeft'].includes(event.key) ? (index + sections.length - 1) % sections.length : null;
        if (next === null) return;
        event.preventDefault();
        changeSection(sections[next].id);
        tabs.current?.querySelector<HTMLButtonElement>(`#settings-tab-${sections[next].id}`)?.focus();
      }}>
        {sections.map(({ id, label, icon: Icon }) => <button key={id} id={`settings-tab-${id}`} type="button" role="tab"
          aria-selected={ws.settingsSection === id} aria-controls={`settings-panel-${id}`} tabIndex={ws.settingsSection === id ? 0 : -1}
          disabled={busy} onClick={() => changeSection(id)}><Icon size={17} aria-hidden="true" /><span>{t(label)}</span></button>)}
      </div>
      <div className="global-settings-content" aria-busy={busy}>
        {sections.map(({ id }) => <section key={id} id={`settings-panel-${id}`} role="tabpanel" aria-labelledby={`settings-tab-${id}`} hidden={ws.settingsSection !== id}>
          {id === 'appearance' ? <AppearanceSettingsPanel />
            : id === 'feedback' ? <FeedbackSettingsPanel />
            : id === 'updates' ? <AppUpdateNotice embedded />
            : desktopAvailable === false ? <p className="global-settings-unavailable" role="status">{t("桌面连接不可用")}</p>
            : desktopAvailable && (id === 'models' ? <ModelSettingsPanel onChanged={ws.modelSettingsChanged} onBusyChange={setBusy} />
              : id === 'preferences' ? <UserPreferencesPanel onBusyChange={setBusy} />
                : <QueueSettingsPanel onBusyChange={setBusy} />)}
        </section>)}
      </div>
    </div>
  </dialog>;
});

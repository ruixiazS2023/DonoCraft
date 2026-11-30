'use client';

import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { AgentPluginsPanel } from './agent-plugins-panel';
import { useSettingsState } from './workspace-provider';
import { useUiTranslation } from './ui-language-provider';

export function PluginManagerPanel({ onClose }: { onClose: () => void }) {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  const close = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    void ws.refreshGlobalSettings();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [ws.refreshGlobalSettings]);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !busy && !document.querySelector('dialog[open], :popover-open')) { event.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [busy, onClose]);
  return <aside id="plugin-manager-panel" className="plugin-manager-panel" aria-label={t('插件')}>
    <header><h2>{t('插件')}</h2><button ref={close} aria-label={t('关闭插件面板')} title={t('关闭插件面板')} disabled={busy} onClick={onClose}><X size={18} /></button></header>
    <div className="plugin-manager-content" aria-busy={busy}>
      <AgentPluginsPanel onBusyChange={setBusy} />
    </div>
  </aside>;
}

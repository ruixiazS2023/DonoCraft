"use client";

import { PluginBundleImport, CompositionPackageActions } from './plugin-sharing';
import { useUiTranslation } from './ui-language-provider';
import { Power, PowerOff, Puzzle, Search, Plus, ChevronRight, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PluginInfo } from '../lib/desktop-bridge';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useSettingsState } from './workspace-provider';

export const permissionLabels: Record<string, string> = {
  'project.read': '读取当前项目的剧本、镜头方案和项目设定',
  'canvas.read': '读取当前项目的画布节点和连线',
  'project.write': '修改当前项目（可撤销）',
  'canvas.propose': '提出可预览、可撤销的画布修改',
};

function PluginEntry({ plugin, busy, onRun, sessionId }: { sessionId: string | null; plugin: PluginInfo; busy: boolean; onRun: (operation: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useUiTranslation();
  const bridge = getDesktopBridge()!;
  const [removing, setRemoving] = useState(false);
  const enabled = plugin.versions.find(version => version.version === plugin.enabledVersion);
  const installed = plugin.versions.find(version => version.status === 'installed');
  const ready = plugin.versions.find(version => version.status === 'tested');
  return <li className="agent-plugin-item">
    <details name="plugin-details" className="plugin-entry">
      <summary aria-label={plugin.name}>
        <span className="plugin-entry-icon"><Puzzle size={20} aria-hidden="true" /></span>
        <span className="plugin-entry-label"><strong>{plugin.name}</strong><span>{plugin.description || t('为你的创作添加新能力')}</span></span>
        <span className={`agent-plugin-state${enabled ? ' is-enabled' : ''}`}>{enabled ? t('已启用') : t('未启用')}</span>
        <ChevronRight size={14} className="plugin-entry-chevron" aria-hidden="true" />
      </summary>
      <div className="plugin-entry-detail">
        {plugin.description && <p>{plugin.description}</p>}
        {(plugin.activationError || enabled?.missing) && <p className="agent-inline-error" role="alert">{t('插件暂时无法使用，请重新安装。')}</p>}
        <div className="agent-plugin-actions">
          {enabled ? <button onClick={() => void onRun(() => bridge.disablePlugin(sessionId, plugin.id))} disabled={busy}><PowerOff size={13} />{t('停用')}</button>
            : installed ? <button onClick={() => void onRun(() => bridge.enablePlugin(sessionId, plugin.id, installed.version))} disabled={busy || !sessionId}><Power size={13} />{t('启用')}</button>
              : ready && <button onClick={() => void onRun(() => bridge.installPlugin(sessionId, plugin.id, ready.version))} disabled={busy || !sessionId}>{t('安装')}</button>}
          {(installed || ready) && <button disabled={busy} onClick={() => void onRun(() => bridge.exportPluginBundle(plugin.id, (installed || ready)!.version))}>{t('分享组合包')}</button>}
          {!removing && <button onClick={() => setRemoving(true)} disabled={busy}><Trash2 size={13} />{t('卸载')}</button>}
        </div>
        {removing && <div className="plugin-uninstall-confirm" role="group" aria-label={t('卸载插件')}>
          <p>{t('卸载这个插件？已创作的项目内容会保留。')}</p>
          <div><button onClick={() => setRemoving(false)} disabled={busy}>{t('取消')}</button><button className="danger" onClick={() => void onRun(() => bridge.removePlugin(sessionId, plugin.id))} disabled={busy}>{t('确认卸载')}</button></div>
        </div>}
      </div>
    </details>
  </li>;
}

export function AgentPluginsPanel({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setError('');
    try { await operation(); await ws.refreshGlobalSettings(); }
    catch { setError('操作未完成，请重试。'); }
    finally { setBusy(false); }
  };
  const packages = (ws.plugins || []).filter(plugin => plugin.versions.some(version => ['installed', 'tested'].includes(version.status)));
  const plugins = packages.filter(plugin => `${plugin.name} ${plugin.description || ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const studioInstalled = packages.some(plugin => plugin.id === 'local.screenwriter-studio' && plugin.versions.some(version => version.status === 'installed'));
  return <div className="agent-plugins-work">
    <div className="plugin-list-toolbar">
      <label className="plugin-search"><Search size={15} aria-hidden="true" /><input type="search" aria-label={t('搜索插件')} placeholder={t('搜索插件')} value={query} onChange={event => setQuery(event.target.value)} /></label>
      <details className="plugin-install-menu">
        <summary><Plus size={15} aria-hidden="true" />{t('安装')}</summary>
        <div className="plugin-install-options">
          {ws.project && <PluginBundleImport sessionId={ws.project.sessionId} onChanged={ws.refreshGlobalSettings} onBusyChange={value => { setBusy(value); onBusyChange?.(value); }} />}
          {!studioInstalled && <button disabled={busy || !ws.project} onClick={() => void run(() => getDesktopBridge()!.installStudioPlugin(ws.project!.sessionId))}>{t('安装并启用编剧工作室')}</button>}
        </div>
      </details>
    </div>
    <CompositionPackageActions onBusyChange={value => { setBusy(value); onBusyChange?.(value); }} />
    {error && <p className="agent-inline-error" role="alert">{t(error)}</p>}
    <section className="plugin-list-section" aria-label={t('已安装的插件')}>
      <h3>{t('已安装')}<span>{packages.length}</span></h3>
      {ws.globalSettingsLoading ? <p className="agent-inline-note" role="status">{t('正在读取插件')}</p>
        : ws.plugins === null ? <p className="agent-inline-error" role="alert">{t('插件读取失败')}</p>
          : plugins.length ? <ul className="agent-plugin-list">{plugins.map(plugin => <PluginEntry sessionId={ws.project?.sessionId || null} key={plugin.id} plugin={plugin} busy={busy} onRun={run} />)}</ul>
            : <p className="plugin-list-empty">{t(query ? '没有找到匹配的插件' : '还没有已安装的插件')}</p>}
    </section>
  </div>;
}

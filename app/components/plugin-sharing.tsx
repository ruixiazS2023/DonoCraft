'use client';

import { useEffect, useState } from 'react';
import { getDesktopBridge, type DesktopBridge } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';

const accessLabels: Record<string, string> = {
  'project.read': '读取当前项目内容',
  'canvas.read': '读取当前画布内容',
  'project.write': '修改项目内容（可撤销）',
  'canvas.propose': '提供可预览的画布建议',
};

export function PluginBundleImport({ sessionId, onChanged, onBusyChange }: { sessionId: string; onChanged: () => Promise<unknown>; onBusyChange?: (busy: boolean) => void }) {
  const { t } = useUiTranslation();
  const bridge = getDesktopBridge()!;
  const [bundle, setBundle] = useState<Awaited<ReturnType<DesktopBridge['selectPluginBundle']>>>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const cancel = () => { if(bundle)void bridge.cancelPluginBundle(sessionId,bundle.token).catch(() => {});setBundle(null); };
  return <>
    <button disabled={busy} onClick={async () => {
      setError('');
      try { setBundle(await bridge.selectPluginBundle(sessionId)); }
      catch { setError('无法读取这个插件文件，请选择有效的插件包。'); }
    }}>{t('从文件安装')}</button>
    {error && !bundle && <p role="alert">{t(error)}</p>}
    {bundle && <dialog ref={element => { if (element && !element.open) element.showModal(); }}
      onCancel={event => { if (busy) event.preventDefault(); else cancel(); }}
      className="plugin-command-overlay plugin-task-dialog plugin-install-dialog" aria-label={t('安装插件')}>
      <h2>{t('安装插件')}</h2>
      <p>{t('将为当前项目添加以下创作能力。')}</p>
      {bundle.composition && <p><strong>{t('工作台组合')}：{t(bundle.composition.title)}</strong><br />{t('工作台配置影响整个应用，重启后生效；插件仅在当前项目启用。')}</p>}
      <ul>{bundle.packages.map(item => <li key={item.id}>
        <strong>{item.name}</strong>
        {item.permissions.length > 0 && <p>{[...new Set(item.permissions.map(permission => t(accessLabels[permission] || '使用当前项目内容')))].join('；')}</p>}
        {item.localTasks.length > 0 && <p>{t('附带本地脚本，安装后不会自动运行。')}</p>}
      </li>)}</ul>
      {error && <p role="alert">{t(error)}</p>}
      <footer>
        <button disabled={busy} onClick={cancel}>{t('取消')}</button>
        <button disabled={busy} onClick={async () => {
          setBusy(true); onBusyChange?.(true); setError('');
          try { await bridge.importPluginBundle(sessionId, bundle.token); setBundle(null); window.dispatchEvent(new Event('donocraft:composition-changed'));try { await onChanged(); } catch { setError('已安装，但列表刷新失败，请重新打开插件面板。'); } }
          catch { setBundle(null); setError('安装未完成，请重新选择文件后重试。'); }
          finally { setBusy(false); onBusyChange?.(false); }
        }}>{t(busy ? '正在安装' : '安装并启用')}</button>
      </footer>
    </dialog>}
  </>;
}

export function CompositionPackageActions({ recovery = false, onBusyChange }: { recovery?: boolean; onBusyChange?: (busy: boolean) => void }) {
  const { t } = useUiTranslation(), bridge = getDesktopBridge()!;
  const [status, setStatus] = useState<Awaited<ReturnType<DesktopBridge['getCompositionStatus']>>>({ canRestore: false, pendingRestart: false });
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    const refresh = () => { void bridge.getCompositionStatus().then(value => { if (live) { setStatus(value); setError(''); } }).catch(() => { if (live) setError('无法读取组合恢复记录，请保留文件并重启。'); }); };
    refresh(); window.addEventListener('donocraft:composition-changed', refresh);
    const unsubscribe=bridge.onWorkspaceChanged(change=>{if(change.settings)refresh();});
    return () => { live = false; unsubscribe(); window.removeEventListener('donocraft:composition-changed', refresh); };
  }, [bridge]);
  const run = async (operation: () => Promise<unknown>) => {
    setBusy(true); onBusyChange?.(true); setError('');
    try { await operation(); window.dispatchEvent(new Event('donocraft:composition-changed')); }
    catch { setError('组合操作未完成，请检查当前配置后重试。'); }
    finally { setBusy(false); onBusyChange?.(false); }
  };
  return <div className="composition-package-actions">
    <div className="agent-plugin-actions">
      {!recovery && <button disabled={busy} onClick={() => void run(() => bridge.exportCurrentComposition())}>{t('导出当前组合')}</button>}
      {status.pendingRestart && !recovery && <button disabled={busy} onClick={() => void run(() => bridge.restartApplication())}>{t('重启并应用')}</button>}
      {status.canRestore && <button disabled={busy} onClick={() => void run(() => bridge.restorePreviousComposition())}>{t('恢复上次组合并重启')}</button>}
    </div>
    {status.pendingRestart && !recovery && <p role="status">{t('组合已更改，重启后生效。')}</p>}
    {status.conflict && <p role="status">{t('配置或插件启用状态已变化，已保留恢复记录。')}</p>}
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}

'use client';
import { useState } from 'react';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';
import { useOfficialWorkbench } from './official-workbench-provider';
import { useWorkspace } from './workspace-provider';
import { AgentWorkspace } from './agent-workspace';
import { CompositionPackageActions } from './plugin-sharing';
import { CanvasWorkspace } from './canvas-workspace';
function RecoveryWorkspace() {
  const { t } = useUiTranslation(), manifest = useOfficialWorkbench(), ws = useWorkspace();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const act = async (operation: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await operation(); } catch { setError('恢复操作未完成，请检查项目文件后重试'); }
    finally { setBusy(false); }
  };
  const bridge = getDesktopBridge()!;
  return <section className="official-recovery" aria-label={t('工作台恢复')}>
    <header className="official-recovery-header">
      <div className="official-recovery-status">
        <AlertTriangle size={17} aria-hidden="true" />
        <div>
          <h1>{t('工作台恢复')}</h1>
          <p role="status">{t(manifest.message || '制作界面暂时无法启动。作品仍可查看、备份和导出。')}</p>
        </div>
      </div>
      <div className="official-recovery-actions">
        <button disabled={busy} onClick={() => void act(() => bridge.openProject())}>{t('打开项目')}</button>
        <button className="official-recovery-primary" disabled={busy} onClick={() => void act(() => bridge.restoreOfficialComposition())}>{t('恢复官方工作台并重启')}</button>
        <details className="official-recovery-more">
          <summary>{t('更多操作')}<ChevronDown size={13} aria-hidden="true" /></summary>
          <div className="official-recovery-more-panel">
            {ws.project && <>
              <button disabled={busy} onClick={() => void act(() => bridge.backupProject(ws.project!.sessionId))}>{t('备份项目')}</button>
              <button disabled={busy} onClick={() => void act(() => bridge.revealRecentProject(ws.project!.id))}>{t('定位项目文件夹')}</button>
            </>}
            <button disabled={busy} onClick={() => void act(() => bridge.openOfficialDownload())}>{t('下载并修复安装')}</button>
            <CompositionPackageActions recovery />
          </div>
        </details>
      </div>
      {(error || ws.error) && <p className="official-recovery-error" role="alert">{t(error || ws.error)}</p>}
    </header>
    {ws.project ? <div className="official-recovery-content"><CanvasWorkspace /></div> : <div className="workbench-empty">{t('打开项目后可查看、备份和导出已有成果')}</div>}
  </section>;
}
// Only compiled, shipped components can satisfy a trusted main-view declaration.
const officialViews = { dono: AgentWorkspace, recovery: RecoveryWorkspace };
export function OfficialApplication() {
  const manifest = useOfficialWorkbench();
  const View = officialViews[manifest.mainView];
  return <View />;
}

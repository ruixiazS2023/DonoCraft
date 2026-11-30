'use client';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { parseWorkbench, type OfficialWorkbench } from '../../shared/official-workbench.cjs';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';
const WorkbenchContext = createContext<OfficialWorkbench | null>(null);
export function OfficialWorkbenchProvider({ children }: { children: ReactNode }) {
  const { t } = useUiTranslation();
  const [manifest, setManifest] = useState<OfficialWorkbench | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    const bridge = getDesktopBridge();
    if (!bridge) { setError('请在 DonoCraft 桌面版中打开工作区'); return; }
    void bridge.getOfficialWorkbench().then(value => { if (alive) setManifest(parseWorkbench(value)); })
      .catch(() => { if (alive) setError('工作台无法加载，请重新打开应用或修复安装'); });
    return () => { alive = false; };
  }, []);
  if (error) return <main className="workbench-empty" role="alert"><p>{t(error)}</p></main>;
  if (!manifest) return <main className="workbench-empty" role="status">{t('正在打开工作区')}</main>;
  return <WorkbenchContext.Provider value={manifest}>{children}</WorkbenchContext.Provider>;
}
export function useOfficialWorkbench() {
  const value = useContext(WorkbenchContext);
  if (!value) throw new Error('OfficialWorkbenchProvider missing');
  return value;
}

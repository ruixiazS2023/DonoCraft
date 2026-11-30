"use client";

import { useUiTranslation } from "./ui-language-provider";
import { AlertTriangle, Check, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { adoptionConflicts, repairWorkspace, workspaceIssues } from '../lib/workspace-recovery';
import { useWorkspace } from './workspace-provider';

export function WorkspaceRecovery() {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const issues = useMemo(() => ws.loading ? [] : workspaceIssues(ws), [ws.loading, ws.state, ws.shots, ws.workflow, ws.jobs, ws.media]);
  const conflicts = useMemo(() => ws.loading ? [] : adoptionConflicts(ws), [ws.loading, ws.shots, ws.jobs, ws.media]);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const count = issues.length + conflicts.length;
  useEffect(() => { setOpen(false); }, [ws.project?.sessionId]);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  const repair = () => {
    try {
      const next = repairWorkspace(ws, target);
      ws.patch(next.state);
      if (JSON.stringify(next.workflow) !== JSON.stringify(ws.workflow)) ws.updateWorkflow(next.workflow);
      if (target) ws.openShot(target);
      if (ws.flush()) { ws.setError(''); if (!conflicts.length) setOpen(false); }
    } catch { setError('恢复位置已变化，请重新选择'); }
  };
  const adopt = async (shotId: string, artifactId?: string) => {
    if (!ws.project || busy || !ws.flush()) return;
    setBusy(true);
    setError('');
    try {
      if (artifactId) await getDesktopBridge()!.selectArtifact(ws.project.sessionId, artifactId);
      else await getDesktopBridge()!.clearShotAdoption(ws.project.sessionId, shotId);
      await ws.refresh();
    } catch { setError('采用记录恢复失败，请检查产物后重试'); }
    finally { setBusy(false); }
  };
  if (!ws.project) return null;
  return <>
    {count > 0 && <div className="workspace-recovery-notice" role="status"><AlertTriangle size={16} /><span>{count} {t("项工作区记录需要恢复")}</span>
      <button onClick={() => { setTarget(ws.shots.some((shot) => shot.id === ws.state.activeShotId) ? ws.state.activeShotId : ''); setError(''); setOpen(true); }}>{t("检查恢复")}</button></div>}
    <dialog ref={dialog} className="workbench-dialog recovery-dialog" aria-label={t("工作区恢复")} onCancel={() => setOpen(false)} onClose={() => setOpen(false)}>
      <header><h2>{t("工作区恢复")}</h2><button aria-label={t("关闭恢复")} title={t("关闭恢复")} onClick={() => setOpen(false)}><X size={17} /></button></header>
      <div className="dialog-body">
        {error && <p className="field-error" role="alert">{t(error)}</p>}
        {issues.length > 0 && <section className="recovery-positions">
          {issues.map((issue) => <article key={issue.id}><strong>{t(issue.title)}</strong><p>{t(issue.detail)}</p></article>)}
          <label className="field-group">{t("恢复到镜头")}<select aria-label={t("恢复到镜头")} value={target} onChange={(event) => setTarget(event.target.value)}>
            <option value="">{t("暂不选择镜头")}</option>{ws.shots.map((shot) => <option key={shot.id} value={shot.id}>{shot.shotNumber} · {shot.title}</option>)}
          </select></label>
          <button className="primary" onClick={repair}><Check size={16} />{t("确认恢复位置")}</button>
        </section>}
        {conflicts.map((shot) => <section className="recovery-adoption" key={shot.id}><h3>{shot.shotNumber} {t("· 视频采用记录冲突")}</h3>
          {ws.media.filter((item) => item.artifact_shot_id === shot.id && item.artifact_id).map((item) => <button key={item.id} disabled={busy || issues.length > 0 || item.status !== 'ready'} onClick={() => void adopt(shot.id, item.artifact_id!)}><Check size={15} />{t("保留")}{item.name}</button>)}
          <button disabled={busy || issues.length > 0} onClick={() => void adopt(shot.id)}>{t("清除视频选定")}</button>
        </section>)}
        {!count && <p role="status">{t("工作区记录已恢复")}</p>}
      </div>
    </dialog>
  </>;
}

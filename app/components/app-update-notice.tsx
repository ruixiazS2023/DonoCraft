'use client';

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useId, useRef, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { getDesktopBridge, type AppUpdateStatus } from '../lib/desktop-bridge';
import styles from './app-update-notice.module.css';

export function AppUpdateNotice({ embedded = false }: { embedded?: boolean }) {
  const { t } = useUiTranslation();
  const [status, setStatus] = useState<AppUpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headingId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    let alive = true;
    const unsubscribe = bridge.onAppUpdateChanged(value => { if (alive) { setStatus(value); setError(''); } });
    void bridge.getAppUpdateStatus().then(value => { if (alive) setStatus(value); })
      .catch(() => { if (alive) setError('无法读取更新状态，请稍后重试'); });
    return () => { alive = false; unsubscribe(); };
  }, []);
  const check = async () => {
    const bridge = getDesktopBridge();
    if (!bridge || busy) return;
    setBusy(true); setError('');
    try { setStatus(await bridge.checkAppUpdates()); }
    catch { setError('检查更新失败，请稍后重试'); }
    finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true); setError('');
    try { setStatus(await getDesktopBridge()!.downloadAppUpdate()); }
    catch { setError('无法下载更新，请重试'); }
    finally { setBusy(false); }
  };
  const cancel = async () => {
    try { setStatus(await getDesktopBridge()!.cancelAppUpdateDownload()); }
    catch { setError('无法取消下载，请稍后重试'); }
  };
  const install = async () => {
    if (busy) return;
    setBusy(true); setError('');
    try { setStatus(await getDesktopBridge()!.installAppUpdate()); }
    catch (cause) { setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '无法安装更新，请重试'); }
    finally { setBusy(false); }
  };
  const available = !!status && ['available', 'download-error', 'downloading', 'verifying', 'ready', 'installing'].includes(status.status);
  const downloading = status?.status === 'downloading';
  const processing = downloading || status?.status === 'verifying' || status?.status === 'installing';
  const canDownload = status?.status === 'available' || status?.status === 'download-error';
  const ready = status?.status === 'ready';
  const content = <>
      <header><div><p>DonoCraft</p><h2 id={headingId}>{t("软件更新")}</h2></div>
        {!embedded && <button type="button" aria-label={t("关闭软件更新")} onClick={() => dialog.current?.close()}><X size={18} /></button>}
      </header>
      <p>{t("当前版本")}{status?.currentVersion || '—'}</p>
      <p role="status" aria-live="polite">{t(error) || t(status?.message ?? "") || t("请在桌面版中检查更新")}</p>
      {status?.installationError && <p role="alert">{status.installationError}</p>}
      {status?.latestVersion && <h3>{t("最新可用版本")}{status.latestVersion}</h3>}
      {!!status?.notes.length && <ul>{status.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
      {available && status.artifact && <section className={styles.package}>
        <p>{status.artifact.fileName} · {(status.artifact.sizeBytes / 1024 / 1024).toFixed(1)} MB</p>
        {downloading && <div className={styles.progress}>
          <progress aria-label={t("更新下载进度")} value={status.progress} max={100} />
          <span>{status.progress}% · {(status.downloadedBytes / 1024 / 1024).toFixed(1)} MB</span>
        </div>}
        <p>{ready ? t("重启前会保存项目。制作任务结束后，点击“重启并更新”完成安装。") : t("更新将在应用内下载并自动校验，下载时可以继续制作。")}</p>
        <details><summary>{t("更新包详情")}</summary><p>{t("更新来源已通过清单签名验证。")}</p>
          <label>SHA-256<input readOnly aria-label={t("安装包 SHA-256")} value={status.artifact.sha256} onFocus={event => event.target.select()} /></label>
        </details>
      </section>}
      <footer><button type="button" onClick={() => void check()} disabled={busy || processing || ready}><RefreshCw size={14} />{t("检查更新")}</button>
        {downloading && <button type="button" onClick={() => void cancel()}>{t("取消下载")}</button>}
        {canDownload && <button type="button" onClick={() => void download()} disabled={busy}><Download size={14} />{status.status === 'download-error' ? t("重新下载") : t("下载更新")}</button>}
        {ready && <button type="button" onClick={() => void install()} disabled={busy}><RefreshCw size={14} />{t("重启并更新")}</button>}
      </footer>
  </>;
  if (embedded) return <div className={`${styles.dialog} ${styles.embedded}`} aria-labelledby={headingId}>{content}</div>;
  return <>
    {available && <button type="button" className={styles.available}
      title={t("新版本 {{value0}} 可下载", { value0: status.latestVersion })}
      aria-label={t("新版本 {{value0}} 可下载", { value0: status.latestVersion })}
      aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <Download size={16} aria-hidden="true" /><span>{t("有更新")}</span>
    </button>}
    <dialog ref={dialog} className={styles.dialog} aria-labelledby={headingId}>
      {content}
    </dialog>
  </>;
}

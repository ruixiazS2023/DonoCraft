"use client";

import { enterMediaFullscreen } from '../lib/media-fullscreen';

import { useUiTranslation } from "./ui-language-provider";
import { startObjectReferenceDrag } from '../lib/agent-object-drag';
import { ObjectReferenceButton } from "./object-reference-button";

import { ArrowLeft, ArrowRight, ImageIcon, Link2, Lock, Maximize2, RefreshCw, Unlink, Unlock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { getDesktopBridge, LocalAssetDetail } from '../lib/desktop-bridge';
import { shotStatusLabels, useWorkspace } from './workspace-provider';

export function AssetDetail({ assetId, initialVersionId, onBack, onChanged, onOpenShot }: {
  assetId: string; initialVersionId?: string; onBack: () => void; onChanged: () => void; onOpenShot: (shotId: string) => void;
}) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const sessionId = ws.project?.sessionId;
  const shotId = ws.state.activeShotId;
  const [detail, setDetail] = useState<LocalAssetDetail>();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [broken, setBroken] = useState(false);
  const epoch = useRef(0);
  const frame = useRef<HTMLDivElement>(null);
  const refresh = useCallback(async () => {
    const request = ++epoch.current;
    if (!sessionId) return;
    try {
      const next = await getDesktopBridge()!.getAssetDetail(sessionId, assetId);
      if (request !== epoch.current) return;
      setDetail(next);
      const missingVersion = Boolean(initialVersionId && !next.versions.some(item => item.id === initialVersionId));
      const preferred = initialVersionId || next.versions.find(item => item.usages.some(usage => usage.shotId === shotId))?.id || next.versions[0]?.id || '';
      setSelected(previous => missingVersion ? '' : next.versions.some(item => item.id === previous) ? previous : preferred);
      setError(missingVersion ? '原始引用不可用' : '');
    } catch { if (request === epoch.current) setError('资产详情不可用，请检查资产是否仍在当前项目中'); }
  }, [sessionId, assetId, shotId, initialVersionId]);
  useEffect(() => {
    setDetail(undefined);
    setSelected('');
    void refresh();
    return () => { epoch.current += 1; };
  }, [refresh]);
  useEffect(() => { setBroken(false); }, [selected]);
  const mutate = async (operation: () => Promise<unknown>) => {
    if (busy || !ws.flush()) return;
    const request = epoch.current;
    setBusy(true);
    try {
      await operation();
      if (request !== epoch.current) return;
      await refresh();
      onChanged();
    } catch { if (request === epoch.current) setError('资产操作未保存，请重试'); }
    finally { setBusy(false); }
  };
  const version = detail?.versions.find((item) => item.id === selected);
  const referenced = version?.usages.some((item) => item.shotId === shotId);
  const shot = ws.shots.find((item) => item.id === shotId);
  const fileName = detail?.asset.fileName;
  return <section className="asset-detail" aria-label={fileName ? t("图片预览") : t("资产详情")}>
    <header><button onClick={onBack}><ArrowLeft size={15} />{t("资产列表")}</button><strong>{fileName || detail?.asset.name || t("资产详情")}</strong></header>
    {error && <p className="field-error" role="alert">{t(error)} <button onClick={() => void refresh()}><RefreshCw size={14} />{t("重试")}</button></p>}
    {!detail && !t(error) && <p role="status">{t("正在读取资产")}</p>}
    {detail && version && <>
      <div className={`asset-detail-grid ${fileName ? 'is-image-file' : ''}`}>
        <div>
          <div className="asset-large-preview" ref={frame} draggable onDragStart={event => startObjectReferenceDrag(event.dataTransfer, sessionId!, [{ projectId: ws.project!.id, kind: 'asset', id: assetId, versionId: version.id }])}>
            {version.image?.previewUrl && !broken ? <img draggable={false} src={version.image.previewUrl} alt={fileName || t("{{value0}} V{{value1}} 大图", { value0: detail.asset.name, value1: version.version })} onError={() => setBroken(true)} /> :
              <div className="preview-empty"><ImageIcon size={32} /><span>{broken ? t("参考图无法读取") : t("此版本没有参考图")}</span></div>}
            {version.image && !broken && <button aria-label={t("全屏参考图")} title={`${t("全屏参考图")} · ⌘/Ctrl+Shift+D Dono`} onClick={() => void (frame.current && enterMediaFullscreen(frame.current))?.catch(() => setError('无法进入全屏'))}><Maximize2 size={16} /></button>}
          </div>
          <div className="asset-version-meta">
            {!fileName && <strong>V{version.version}{version.locked && <Lock size={13} aria-label={t("已锁定")} />}</strong>}
            <span>{new Date(version.createdAt).toLocaleString(language)}</span>
            {version.image && <span>{version.image.width} × {version.image.height} · {version.image.format.toUpperCase()} · {(version.image.sizeBytes / 1024).toFixed(0)} KB</span>}
          </div>
          {!fileName && <p className="asset-version-note">{version.continuityNote || t("无连续性说明")}</p>}
          <div className="task-actions"><ObjectReferenceButton reference={{ kind: 'asset', id: assetId, versionId: version.id }} title={detail.asset.name} />
            {shot && <button disabled={busy} onClick={() => void mutate(() => getDesktopBridge()!.setShotAssetReference(sessionId!, shotId, assetId, referenced ? null : version.id))}>
              {referenced ? <Unlink size={15} /> : <Link2 size={15} />}{referenced ? t("从 {{value0}} 移出", { value0: shot.shotNumber }) : t("用于 {{value0}}", { value0: shot.shotNumber })}</button>}
            {!fileName && <button disabled={busy} onClick={() => void mutate(() => getDesktopBridge()!.setAssetVersionLocked(sessionId!, version.id, !version.locked))}>
              {version.locked ? <Unlock size={15} /> : <Lock size={15} />}{version.locked ? t("解除锁定") : t("锁定版本")}</button>}
          </div>
          <section className="asset-usages" aria-label={fileName ? t("图片引用情况") : t("版本引用情况")}><h3>{fileName ? t("使用此图片") : t("使用此版本")} · {version.usages.length}</h3>
            {version.usages.map((usage) => <button key={usage.shotId} onClick={() => onOpenShot(usage.shotId)}>
              <span>{usage.shotNumber} · {usage.title}</span><small>{t(shotStatusLabels[usage.status])}</small><ArrowRight size={14} /></button>)}
            {!version.usages.length && <p>{fileName ? t("没有镜头引用此图片") : t("没有镜头引用此版本")}</p>}
          </section>
        </div>
        {!fileName && <aside className="asset-history" aria-label={t("资产版本历史")}><h3>{t("版本历史 ·")}{detail.versions.length}</h3>
          {detail.versions.map((item) => <button key={item.id} aria-label={t("查看资产 V{{value0}}", { value0: item.version })} aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>
            <span>V{item.version}{item.locked && <Lock size={12} />}</span>
            <small>{item.usages.length} {t("个镜头引用")}</small><small>{item.continuityNote || t("无说明")}</small>
          </button>)}
        </aside>}
      </div>
    </>}
  </section>;
}

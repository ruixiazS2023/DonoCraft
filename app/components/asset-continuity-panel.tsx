"use client";

import { useUiTranslation } from "./ui-language-provider";
import { startObjectReferenceDrag } from '../lib/agent-object-drag';
import { ObjectReferenceButton } from "./object-reference-button";

import { AlertCircle, AlertTriangle, ImagePlus, Info, LoaderCircle, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useWorkspace } from './workspace-provider';
import { ContinuityState, getDesktopBridge } from "../lib/desktop-bridge";

export function ContinuityIssues({ state, compact = false }: { state: ContinuityState; compact?: boolean }) {
  const { t } = useUiTranslation();
  if (!state.issues.length) return null;
  return <div className={`continuity-issues ${compact ? "is-compact" : ""}`} aria-label={t("参考检查结果")}>
    {state.issues.map((issue) => {
      const Icon = issue.severity === "error" ? AlertCircle : issue.severity === "warning" ? AlertTriangle : Info;
      return <div className={`continuity-issue is-${issue.severity}`} key={issue.code}>
        <Icon size={16} aria-hidden="true" /><span><strong>{t(issue.title)}</strong><small>{t(issue.detail)}</small></span>
      </div>;
    })}
  </div>;
}

export function ReferenceImages({ sessionId, shotId, onChanged }: {
  sessionId: string; shotId: string; onChanged?: () => void;
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [state, setState] = useState<ContinuityState>();
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(true);
  const lock = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  useEffect(() => {
    let alive = true;
    void getDesktopBridge()!.getContinuityState(sessionId, shotId, "assets").then((value) => { if (alive) setState(value); })
      .catch(() => { if (alive) setError("参考图片读取失败"); });
    return () => { alive = false; };
  }, [sessionId, shotId, revision]);
  const mutate = async (operation: () => Promise<string | void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError("");
    try {
      const message = await operation();
      if (active.current) { setError(message || ""); setRevision((value) => value + 1); onChanged?.(); }
    } catch (cause) { if (active.current) setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { lock.current = false; if (active.current) setBusy(false); }
  };
  return <section className="reference-images" aria-label={t("参考图片")}>
    <header><strong>{t("参考图片")}</strong><button disabled={busy} onClick={() => void mutate(async () => {
      const result = await getDesktopBridge()!.selectReferenceImages(sessionId, shotId);
      return result?.failures.map((item) => `${item.name}：${item.error}`).join("\n");
    })}>{busy ? <LoaderCircle size={14} className="spin" /> : <ImagePlus size={14} />}{t("选择图片")}</button></header>
    <div className="reference-image-list">{state?.references.map((reference) => <div key={reference.versionId} draggable onDragStart={event => startObjectReferenceDrag(event.dataTransfer, sessionId, [{ projectId: ws.project!.id, kind: 'asset', id: reference.assetId, versionId: reference.versionId }])}><ObjectReferenceButton reference={{ kind: 'asset', id: reference.assetId, versionId: reference.versionId }} title={reference.name} />
      {reference.image?.previewUrl ? <img draggable={false} src={reference.image.previewUrl} alt={reference.name} /> : <ImagePlus size={20} />}
      <span title={reference.name}>{state.assets.find((asset) => asset.id === reference.assetId)?.fileName || reference.name}</span>
      <button disabled={busy} title={t("移除 {{value0}}", { value0: reference.name })} aria-label={t("移除 {{value0}}", { value0: reference.name })} onClick={() => void mutate(async () => {
        await getDesktopBridge()!.setShotAssetReference(sessionId, shotId, reference.assetId, null);
      })}><X size={14} /></button>
    </div>)}</div>
    {state && !state.references.length && <p className="reference-empty">{t("未选择图片")}</p>}
    {error && <p className="field-error" role="alert">{t(error)}</p>}
  </section>;
}

export function AssetContinuityPanel({ sessionId, shotId, onAssetsChanged }: {
  sessionId: string; shotId: string | null; onAssetsChanged?: () => void;
}) {
  const { t } = useUiTranslation();
  return <div className="asset-continuity-panel">{shotId
    ? <ReferenceImages key={`${sessionId}:${shotId}`} sessionId={sessionId} shotId={shotId} onChanged={onAssetsChanged} />
    : <p className="workbench-empty">{t("请选择镜头")}</p>}</div>;
}

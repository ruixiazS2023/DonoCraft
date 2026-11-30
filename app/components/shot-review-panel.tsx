"use client";

import { useUiTranslation } from "./ui-language-provider";
import { AlertTriangle, BadgeCheck, Check, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ContinuityState, getDesktopBridge, LocalJob, LocalShot } from "../lib/desktop-bridge";
import { ContinuityIssues } from "./asset-continuity-panel";

const statusLabels: Record<string, string> = {
  draft: "制作中",
  review: "待审核",
  approved: "已通过",
  changes_requested: "需修改",
};

function VersionSummary({ label, version, skipped = false }: { label: string; version?: LocalJob; skipped?: boolean }) {
  const { t } = useUiTranslation();
  return <div className="shot-review-version">
    <span>{t(label)}</span>
    {skipped ? <>
      <strong><Check size={13} aria-hidden="true" />{t("当前 Provider 不需要")}</strong>
      <small>{t("视频可直接使用连续性参考图生成")}</small>
    </> : version ? <>
      <strong><Check size={13} aria-hidden="true" />{t("已选定")}</strong>
      <small>{version.aspectRatio}{version.kind === "video" ? t(" · {{value0}} 秒", { value0: version.durationSeconds }) : ""}{version.seed !== null ? ` · seed ${version.seed}` : ""}</small>
      <p>{version.prompt || t("未填写独立提示词")}</p>
      <small>{version.assetRefs.length ? t("资产快照 · {{value0}}", { value0: version.assetRefs.map((item) => `${item.name} V${item.version}`).join(" / ") }) : t("未启用连续性资产")}</small>
    </> : <>
      <strong className="is-missing"><AlertTriangle size={13} aria-hidden="true" />{t("尚未选定")}</strong>
      <small>{t("返回生成步骤选定一个完成版本")}</small>
    </>}
  </div>;
}

export function ShotReviewPanel({ sessionId, shot, onShotUpdated, onReturnToVideo }: {
  sessionId: string;
  shot: LocalShot;
  onShotUpdated: (shot: LocalShot) => void;
  onReturnToVideo: () => void;
}) {
  const { t } = useUiTranslation();
  const [imageVersion, setImageVersion] = useState<LocalJob>();
  const [videoVersion, setVideoVersion] = useState<LocalJob>();
  const [continuity, setContinuity] = useState<ContinuityState>();
  const [requiresImage, setRequiresImage] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const bridge = getDesktopBridge()!;
      const [images, videos, continuityState] = await Promise.all([
        bridge.listJobVersions(sessionId, { kind: "image", shot: shot.shotNumber }),
        bridge.listJobVersions(sessionId, { kind: "video", shot: shot.shotNumber }),
        bridge.getContinuityState(sessionId, shot.id, "review"),
      ]);
      const provider = videos.provider;
      const matchesProvider = (job: LocalJob) => job.provider === provider.id && (!provider.realGeneration || job.realGeneration);
      setRequiresImage(provider.kinds.includes("image"));
      setImageVersion(images.jobs.find((job) => job.selected && matchesProvider(job)));
      setVideoVersion(videos.jobs.find((job) => job.selected && matchesProvider(job)));
      setContinuity(continuityState);
      setError(images.error || videos.error || "");
    } catch {
      setError("审核信息读取失败，请检查项目数据库后重试");
    } finally {
      setLoading(false);
    }
  }, [sessionId, shot.id, shot.shotNumber]);

  useEffect(() => { void refresh(); }, [refresh]);

  const updateStatus = async (status: "review" | "approved" | "changes_requested") => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const updated = await getDesktopBridge()!.updateShotStatus(sessionId, shot.id, status);
      onShotUpdated(updated);
      if (status === "changes_requested") onReturnToVideo();
    } catch {
      setError("审核状态保存失败，请检查项目数据库后重试");
    } finally {
      setBusy(false);
    }
  };

  const canApprove = Boolean((!requiresImage || imageVersion) && videoVersion && continuity && continuity.summary.errors === 0);
  const isApproved = shot.status === "approved";

  return <section className="shot-review-panel" aria-label={t("{{value0}} 镜头审核", { value0: shot.shotNumber })}>
    <div className={`shot-review-banner ${isApproved ? "is-approved" : ""}`}>
      <span>{isApproved ? <BadgeCheck size={21} aria-hidden="true" /> : <Check size={19} aria-hidden="true" />}</span>
      <div><small>{shot.shotNumber} {t("· 镜头状态")}</small><strong>{t(statusLabels[shot.status]) || shot.status}</strong></div>
    </div>
    {loading ? <p role="status">{t("正在核对选定版本…")}</p> : <div className="shot-review-versions">
      <VersionSummary label={t("图片首帧")} version={imageVersion} skipped={!requiresImage} />
      <VersionSummary label={t("视频镜头")} version={videoVersion} />
    </div>}
    {!loading && continuity && <ContinuityIssues state={continuity} compact />}
    {error && <p role="alert">{t(error)}</p>}
    <div className="shot-review-actions">
      {isApproved ? <button type="button" disabled={busy} onClick={() => void updateStatus("review")}><RotateCcw size={15} aria-hidden="true" />{t("重新打开审核")}</button> : <>
        <button className="shot-review-approve" type="button" disabled={busy || loading || !canApprove} onClick={() => void updateStatus("approved")}><BadgeCheck size={16} aria-hidden="true" />{t("审核通过")}</button>
        <button type="button" disabled={busy} onClick={() => void updateStatus("changes_requested")}>{t("退回修改")}</button>
      </>}
      <button type="button" disabled={busy || loading} onClick={() => void refresh()}>{t("刷新版本")}</button>
    </div>
    {!loading && !canApprove && <p className="shot-review-hint">{requiresImage ? t("图片首帧、视频与连续性资产版本全部一致后才能审核通过。") : t("选定当前真实 Provider 的视频版本并通过连续性检查后才能审核通过。")}</p>}
  </section>;
}

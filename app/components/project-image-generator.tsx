"use client";

import { useUiTranslation } from "./ui-language-provider";
import { Image as ImageIcon, LoaderCircle, RefreshCw, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getDesktopBridge, LocalJob, ProviderChannelSettings } from "../lib/desktop-bridge";
import { isActiveJob, jobStatusLabel } from "../lib/agent-feedback";
import { SuggestionInput } from './suggestion-input';
import { OPENAI_IMAGE_MODEL_IDS } from '../../shared/image-models.cjs';


export function ProjectImageGenerator({ sessionId, onFilesChanged }: {
  sessionId: string;
  onFilesChanged: () => void;
}) {
  const { t } = useUiTranslation();
  const [prompt, setPrompt] = useState("");
  const [name, setName] = useState("");
  const [model, setModel] = useState("");
  const [aspectRatio, setAspectRatio] = useState<"16:9" | "9:16" | "1:1">("1:1");
  const [seed, setSeed] = useState("");
  const [channel, setChannel] = useState<ProviderChannelSettings>();
  const [providerName, setProviderName] = useState("");
  const [jobs, setJobs] = useState<LocalJob[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const completed = useRef(new Set<string>());

  const refresh = useCallback(async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    try {
      const [settings, result] = await Promise.all([
        bridge.getProviderSettings(),
        bridge.listJobVersions(sessionId, { kind: "image", shot: "PROJECT" }),
      ]);
      setChannel(settings.image);
      setProviderName(result.provider.displayName);
      setJobs(result.jobs);
      setError(result.error || "");
      const generated = result.jobs.filter((job) => job.status === "succeeded" && job.artifactId).map((job) => job.id);
      if (generated.some((id) => !completed.current.has(id))) onFilesChanged();
      completed.current = new Set(generated);
    } catch {
      setError("项目图片任务读取失败");
    }
  }, [onFilesChanged, sessionId]);

  useEffect(() => {
    let alive = true;
    const run = () => { if (alive) void refresh(); };
    run();
    const timer = window.setInterval(run, 1000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [refresh]);

  const submit = async () => {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await getDesktopBridge()!.enqueueJob(sessionId, {
        scope: "project", kind: "image", shot: "PROJECT",
        name: name.trim() || "项目图片", script: prompt.trim(), prompt: prompt.trim(), model: model.trim(),
        aspectRatio, durationSeconds: 8, seed: seed ? Number(seed) : null,
      });
      setPrompt("");
      setName("");
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交图片生成失败");
    } finally { setBusy(false); }
  };

  const action = async (job: LocalJob, kind: "cancel" | "retry") => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const bridge = getDesktopBridge()!;
      if (kind === "cancel") await bridge.cancelJob(sessionId, job.id);
      else await bridge.retryJob(sessionId, job.id);
      await refresh();
    } catch { setError("任务操作失败，请稍后重试"); }
    finally { setBusy(false); }
  };

  const suggestions = [...new Set([channel?.model, ...OPENAI_IMAGE_MODEL_IDS].filter(Boolean))];
  const pending = jobs.some(isActiveJob);
  return <section className="project-image-generator" aria-labelledby="project-image-title">
    <header className="project-image-heading">
      <div><span><ImageIcon size={18} aria-hidden="true" /></span><div><h2 id="project-image-title">{t("生成项目图片")}</h2><p>{t("用于海报、角色探索、概念图等不属于任何镜头的图片。")}</p></div></div>
      <small>{providerName || channel?.providerName || t("图片服务")} · {model.trim() || channel?.model || t("默认模型")}</small>
    </header>
    <div className="project-image-form">
      <label className="field-group">{t("名称（可选）")}<input value={name} maxLength={120} placeholder={t("例如：角色气氛探索")} onChange={(event) => setName(event.target.value)} /></label>
      <label className="field-group">{t("生成提示词")}<span className="required-mark">{t("必填")}</span><textarea required aria-required="true" rows={6} maxLength={4000} value={prompt} placeholder={t("描述想生成的独立图片…")} onChange={(event) => setPrompt(event.target.value)} /></label>
      <div className="project-image-parameters">
        <label>{t("画幅")}<select value={aspectRatio} onChange={(event) => setAspectRatio(event.target.value as typeof aspectRatio)}><option>16:9</option><option>9:16</option><option>1:1</option></select></label>
        <label>{t("模型")}<SuggestionInput options={suggestions} value={model} maxLength={120} placeholder={channel?.model || t("模型 ID")} onValueChange={setModel} /></label>
        <label>{t("种子（可选）")}<input inputMode="numeric" value={seed} placeholder={t("随机")} onChange={(event) => setSeed(event.target.value.replace(/\D/g, "").slice(0, 10))} /></label>
      </div>
      <p className="field-hint">{t("留空模型时使用设置页的默认图片模型。生成结果保存在项目的 exports/images/project 目录。")}</p>
      {error && <p className="field-error" role="alert">{t(error)}</p>}
      <button className="primary project-image-submit" type="button" disabled={busy || pending || !prompt.trim()} onClick={() => void submit()}>{busy ? <LoaderCircle className="spin" size={16} aria-hidden="true" /> : <Sparkles size={16} aria-hidden="true" />}{pending ? t("已有图片正在生成") : t("生成项目图片")}</button>
    </div>
    <div className="project-image-history">
      <div><h3>{t("生成记录 ·")}{jobs.length}</h3><button type="button" onClick={() => void refresh()} aria-label={t("刷新生成记录")} title={t("刷新生成记录")}><RefreshCw size={15} /></button></div>
      <div className="project-image-grid">{jobs.slice(0, 12).map((job) => <article key={job.id}>
        <div className="project-image-preview">{job.artifactPreviewUrl ? <img src={job.artifactPreviewUrl} alt={job.name || job.prompt} loading="lazy" /> : <ImageIcon size={28} aria-hidden="true" />}</div>
        <div><strong>{job.name || t("项目图片")}</strong><small>{job.aspectRatio} · {job.model} · {t(jobStatusLabel(job))}{job.status === "running" ? ` ${Math.round(job.progress * 100)}%` : ""}</small><p>{job.prompt}</p></div>
        {isActiveJob(job) && <button type="button" disabled={busy} onClick={() => void action(job, "cancel")}><X size={14} aria-hidden="true" />{t("取消")}</button>}
        {["failed", "cancelled"].includes(job.status) && job.retryable && <button type="button" disabled={busy} onClick={() => void action(job, "retry")}>{t("重试")}</button>}
      </article>)}</div>
      {!jobs.length && <p className="workbench-empty">{t("还没有独立图片生成记录。")}</p>}
    </div>
  </section>;
}

"use client";

import { enterMediaFullscreen } from '../lib/media-fullscreen';

import { useUiTranslation } from "./ui-language-provider";
import { CSSProperties, RefObject, useEffect, useRef, useState } from "react";
import {
  Check,
  Columns2,
  Film,
  Image as ImageIcon,
  Maximize2,
  Play,
  Sparkles,
  GitBranch,
  WandSparkles,
  X,
  AudioLines,
  ChevronDown,
} from "lucide-react";
import {
  getDesktopBridge,
  LocalJob,
  LocalMedia,
  LocalShot,
} from "../lib/desktop-bridge";
import { isActiveJob, jobProgressLabel, jobStatusLabel } from "../lib/agent-feedback";
import { useWorkspace, versionLabel } from "./workspace-provider";
import { WorkspaceResizer } from './workspace-resizer';
import { ComparisonTransport } from './comparison-transport';

export type Take = {
  id: string;
  label: string;
  job?: LocalJob;
  media?: LocalMedia;
  adopted: boolean;
  parent?: { id: string; label: string };
};
const adoptedLabel = (take: Take) =>
  take.job?.sourceType === "demo" && !take.media ? "演示已选" : "已采用";
const takeState = (take: Take) => take.adopted ? adoptedLabel(take)
  : take.job && take.job.status !== 'succeeded' ? jobStatusLabel(take.job)
  : take.media?.status === 'failed' ? '预览准备失败' : take.media && take.media.status !== 'ready' ? '预览准备中'
  : take.job?.sourceType === 'demo' ? '演示完成' : '候选 · 未采用';

function TakeThumbnail({ take }: { take: Take }) {
  const { t } = useUiTranslation();
  const [failed, setFailed] = useState(false);
  const url = take.job?.kind === 'image' ? take.job.artifactPreviewUrl : take.media?.status === 'ready' ? take.media.previewUrl : null;
  return url && !failed ? take.job?.kind === 'image' ? <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
    : <video src={url} muted preload="metadata" onError={() => setFailed(true)} />
    : <span className="version-thumb-empty">{take.job?.kind === 'image' ? <ImageIcon size={22} /> : take.job?.kind === 'audio' ? <AudioLines size={22} /> : <Film size={22} />}{failed && <small>{t("预览不可用")}</small>}</span>;
}

function GenerationActivity({ job, media }: { job: LocalJob; media?: LocalMedia }) {
  const { t } = useUiTranslation();
  const progress = Math.max(0, Math.min(1, job.progress || 0));
  const determinate = progress > 0 && job.status !== "reconciling";
  return <div className="generation-activity" aria-busy="true">
    <div className="generation-activity-visual" aria-hidden="true">
      <span className="generation-activity-halo" />
      <span className="generation-activity-orbit"><i /><i /><i /></span>
      <Sparkles size={27} />
    </div>
    <strong role="status" aria-live="polite">{jobProgressLabel(job, media)}</strong>
    <span>{job.model} · {job.aspectRatio}{job.kind === "video" ? t(" · {{value0}} 秒", { value0: job.durationSeconds }) : ""}</span>
    <div className={`generation-activity-track ${determinate ? "is-determinate" : ""}`}
      style={{ "--generation-progress": progress } as CSSProperties} aria-hidden="true"><i /></div>
    <small aria-hidden="true">{determinate ? t("已完成 {{value0}}%", { value0: Math.round(progress * 100) }) : t("生成时间取决于模型与队列状态")}</small>
  </div>;
}
export function useTakes(shot?: LocalShot) {
  const ws = useWorkspace();
  const jobs = ws.jobs.filter(
    (job) => shot && (job.shotId ? job.shotId === shot.id : job.shot === shot.shotNumber),
  );
  const jobLabel = (job: LocalJob) => `${versionLabel(job, ws.jobs)} · ${job.kind === 'video' ? '视频' : job.kind === 'audio' ? '配音' : '首帧'}`;
  const takes: Take[] = jobs.map((job) => {
    const media = ws.media.find(
      (item) =>
        item.artifact_job_id === job.id && item.artifact_shot_id === shot?.id,
    );
    const parent = job.parentJobId ? ws.jobs.find((item) => item.id === job.parentJobId) : undefined;
    return {
      id: job.id,
      label: jobLabel(job),
      job,
      media,
      adopted: media ? Boolean(media.artifact_selected_at) : job.selected,
      parent: parent && { id: parent.id, label: jobLabel(parent) },
    };
  });
  ws.media
    .filter(
      (item) =>
        item.artifact_shot_id === shot?.id &&
        !item.artifact_job_id &&
        item.artifact_id,
    )
    .forEach((media) =>
      takes.push({
        id: media.artifact_id!,
        label: media.name,
        media,
        adopted: Boolean(media.artifact_selected_at),
      }),
    );
  return takes;
}

function TakePreview({
  take,
  shot,
  side,
  videoRef,
  linked = false,
  emptyLabel,
}: {
  take?: Take;
  shot: LocalShot;
  side?: string;
  videoRef?: RefObject<HTMLVideoElement | null>;
  linked?: boolean;
  emptyLabel?: string;
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const localVideo = useRef<HTMLVideoElement>(null);
  const video = videoRef || localVideo;
  const frame = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  const key = take?.id || shot.id;
  useEffect(() => {
    setFailed(false);
  }, [take?.media?.previewUrl, take?.job?.artifactPreviewUrl]);
  useEffect(() => {
    const element = video.current;
    return () => {
      element?.pause();
    };
  }, [key]);
  const mediaPreview = take?.job && take.job.kind !== 'video' ? take.job.artifactPreviewUrl : null;
  const previewUrl = take?.media?.status === "ready" ? take.media.previewUrl : mediaPreview;
  const adoption = take && ws.adoptionFeedback?.takeIds.includes(take.id) ? ws.adoptionFeedback.id : undefined;
  const generating = Boolean(take?.job && (isActiveJob(take.job) || take.media?.status === "processing"));
  const empty = failed
    ? "预览文件无法读取"
    : take?.job?.sourceType === "demo"
      ? "演示记录无媒体产物"
      : take?.media
        ? take.media.status === "failed"
          ? "预览准备失败"
          : "预览准备中"
        : take
          ? "尚无可预览产物"
          : emptyLabel || "尚无版本";
  return (
    <div className="take-preview" ref={frame} data-loaded={Boolean(previewUrl && loadedUrl === previewUrl)} data-adoption-feedback={adoption}>
      {adoption && <span key={adoption} className="adoption-highlight" aria-hidden="true" />}
      <header>
        <span>
          <small>{side ? `${side} · ` : ''}{t("当前预览")}</small>
          {take?.label || shot.shotNumber}
        </span>
        {take && <b data-adopted={take.adopted}>{take.adopted && <Check size={12} />}{takeState(take)}</b>}
        <button
          onClick={() => {
            const target = linked ? frame.current?.closest('.version-viewer') : frame.current;
            if (target instanceof HTMLElement) void enterMediaFullscreen(target).catch(() => ws.setError('无法进入全屏'));
          }}
          aria-label={t("全屏预览")}
          title={`${t("全屏预览")} · ⌘/Ctrl+Shift+D Dono`}
        >
          <Maximize2 size={16} />
        </button>
      </header>
      {previewUrl && !failed && take?.job?.kind === "image" ? (
        <img key={previewUrl} src={previewUrl} alt={t("{{value0}} 预览", { value0: take.label })} onLoad={() => setLoadedUrl(previewUrl)} onError={() => { setLoadedUrl(undefined); setFailed(true); }} />
      ) : previewUrl && !failed && take?.job?.kind === 'audio' ? <div className="take-audio-preview"><AudioLines size={36} /><strong>{take.label}</strong><audio src={previewUrl} controls preload="metadata" aria-label={t("{{value0}} 预览", { value0: take.label })} onError={() => setFailed(true)} /></div> : previewUrl && !failed ? (
        <video
          ref={video}
          key={previewUrl}
          controls={!linked}
          preload="metadata"
          src={previewUrl}
          aria-label={t("{{value0}} 预览", { value0: take?.label })}
          onError={() => { setLoadedUrl(undefined); setFailed(true); }}
          onLoadedMetadata={(event) => {
            setLoadedUrl(previewUrl);
            const element = event.currentTarget;
            const time = ws.state.playheads[key] || 0;
            if (Number.isFinite(element.duration))
              element.currentTime = Math.min(time, element.duration);
          }}
          onTimeUpdate={(event) => {
            ws.patch((previous) => ({
              ...previous,
              playheads: {
                ...previous.playheads,
                [key]: event.currentTarget.currentTime,
              },
            }));
          }}
        />
      ) : generating && take?.job ? (
        <GenerationActivity job={take.job} media={take.media} />
      ) : (
        <div className="preview-empty">
          {take?.job?.kind === "image" ? <ImageIcon size={32} /> : <Film size={32} />}
          <strong>{empty}</strong>
          {take?.job && (
            <span>
              {t(jobStatusLabel(take.job))} · {take.job.aspectRatio}
              {take.job.kind === "video" ? t(" · {{value0}} 秒", { value0: take.job.durationSeconds }) : ""}
              {take.job.workflowRunId ? t(" · 流程 {{value0}}", { value0: take.job.workflowRunId.slice(0, 8) }) : ""}
            </span>
          )}
          {take?.job?.error && <p className="take-error" title={t(take.job.error)}>{t(take.job.error)}</p>}
          {take?.media?.status === "failed" && (
            <button
              onClick={() => {
                if (ws.project)
                  void getDesktopBridge()!
                    .retryMedia(ws.project.sessionId, take.media!.id)
                    .then(ws.refresh)
                    .catch(() => ws.setError("预览重试失败"));
              }}
            >
              {t("重试预览")}</button>
          )}
        </div>
      )}
    </div>
  );
}

export function VersionViewer({
  shot,
  review = false,
  manualEdit = true,
}: {
  shot: LocalShot;
  review?: boolean;
  // Hosts without the parameter inspector route revisions elsewhere (e.g. the Agent composer).
  manualEdit?: boolean;
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const takes = useTakes(shot);
  const firstVideo = useRef<HTMLVideoElement>(null);
  const secondVideo = useRef<HTMLVideoElement>(null);
  const preview =
    takes.find((take) => take.id === ws.state.previews[shot.id]) ||
    takes.find((take) => take.adopted) ||
    takes[0];
  const missingPreview = Boolean(
    ws.state.previews[shot.id] &&
    !takes.some((take) => take.id === ws.state.previews[shot.id]),
  );
  const adopted = takes.find((take) => take.adopted && take.media);
  const current = review ? adopted : missingPreview ? undefined : preview;
  const comparison =
    !review &&
    takes.find(
      (take) =>
        take.id === ws.state.comparisons[shot.id] && take.id !== current?.id,
    );
  const [busy, setBusy] = useState(false);
  const linked = Boolean(current?.job?.kind !== "image" && current?.media?.status === 'ready' && comparison && comparison.media?.status === 'ready');
  useEffect(() => {
    if (!review && preview && !ws.state.previews[shot.id])
      ws.patch((previous) => ({
        ...previous,
        previews: { ...previous.previews, [shot.id]: preview.id },
      }));
  }, [review, preview?.id, shot.id, ws.state.previews, ws.patch]);
  const adopt = async (take: Take) => {
    if (!ws.project || !ws.flush()) return;
    setBusy(true);
    try {
      if (take.media?.artifact_id)
        await getDesktopBridge()!.selectArtifact(
          ws.project.sessionId,
          take.media.artifact_id,
        );
      else if (take.job)
        await getDesktopBridge()!.selectJobVersion(
          ws.project.sessionId,
          take.job.id,
        );
      await ws.refresh();
    } catch {
      ws.setError("采用失败，请确认产物已就绪");
    } finally {
      setBusy(false);
    }
  };
  const modify = (take: Take) => {
    if (!take.job || !ws.flush()) return;
    const job = take.job;
    const config = ws.configFor(shot.id, job.kind);
    ws.updateConfig(config, {
      prompt: job.prompt,
      model: job.model,
      aspectRatio: job.aspectRatio,
      durationSeconds: job.durationSeconds,
      seed: job.seed === null ? "" : String(job.seed),
      parentJobId: job.id,
      changeNote: "",
    });
    ws.openShot(shot.id, config.id);
    ws.setResourceRequest({ id: shot.id, kind: 'properties' });
  };
  const compareWith = (id: string) =>
    ws.patch((previous) => ({
      ...previous,
      comparisons: { ...previous.comparisons, [shot.id]: id },
    }));
  const parentTake = current?.parent && takes.find((take) => take.id === current.parent!.id);
  const canAdopt =
    current &&
    !current.adopted &&
    (current.media?.status === "ready" ||
      Boolean(current.job && current.job.kind !== 'video' && current.job.status === 'succeeded' && current.job.artifactPreviewUrl) ||
      (current.job?.status === "succeeded" &&
        current.job?.sourceType === "demo"));
  return (
    <section className={`version-viewer ${comparison ? "is-comparing" : ""}`} aria-label={t("镜头版本预览")}>
      <div className="viewer-overview"><div className="viewer-current"><span>{review ? t("审核已采用视频") : t("正在预览")}</span><strong>{current?.label || t("尚无版本")}</strong></div>

        <div className="viewer-adopted-summary" role="group" aria-label={t("已采用版本")}><span>{t("已采用")}</span>{takes.filter(take => take.adopted).map(take => review ? <span className="viewer-adopted-chip" key={take.id}>{take.label}</span> : <button key={take.id} title={take.label} onClick={() => ws.patch(previous => ({ ...previous, previews: { ...previous.previews, [shot.id]: take.id } }))}><Check size={11} />{take.label}{take.job?.sourceType === 'demo' && t(" · 演示")}</button>)}{!takes.some(take => take.adopted) && <small>{t("尚未采用")}</small>}</div>
      </div>
      <div className="viewer-previews">
        <TakePreview
          key={current?.id}
          take={current}
          shot={shot}
          side={comparison ? "A" : undefined}
          videoRef={firstVideo}
          linked={linked}
          emptyLabel={missingPreview && !review ? '原预览版本已不存在，请在下方重新选择' : review ? '尚未采用视频，请先选择制作结果' : undefined}
        />
        {comparison && <TakePreview key={comparison.id} take={comparison} shot={shot} side="B" videoRef={secondVideo} linked={linked} />}
      </div>
      {linked && <ComparisonTransport key={`${current!.media!.previewUrl}:${comparison && comparison.media!.previewUrl}`} first={firstVideo} second={secondVideo} />}
      {current?.parent && (
        <div className="viewer-lineage">
          <GitBranch size={14} aria-hidden="true" />
          <strong>{t("修改自")}{current.parent.label}</strong>
          <span title={current.job?.changeNote || undefined}>{current.job?.changeNote || t("未填写修改意见")}</span>
          {!review && parentTake && comparison !== parentTake && (
            <button onClick={() => compareWith(parentTake.id)}>
              <Columns2 size={14} />
              {t("与父版本对比")}</button>
          )}
        </div>
      )}
      <div className="viewer-actions">
        <span>
          {current?.job
            ? `${current.job.aspectRatio}${current.job.kind === "video" ? t(" · {{value0}} 秒", { value0: current.job.durationSeconds }) : ""} · ${current.job.model}`
            : current?.media
              ? t("{{value0}} × {{value1}} · {{value2}} 秒 · 外部导入", { value0: current.media.width, value1: current.media.height, value2: current.media.duration.toFixed(1) })
              : t("无预览")}
        </span>
        {!review && (
          <>
            {manualEdit && current?.job?.status === "succeeded" && (
                <button onClick={() => modify(current)}>
                  <WandSparkles size={14} />
                  {t("基于此版本修改")}</button>
              )}
            <button className="viewer-adopt-button"
              disabled={!canAdopt || busy}
              onClick={() => current && void adopt(current)}
            >
              <Check size={14} />
              {current?.adopted
                ? t(adoptedLabel(current))
                : current?.job?.sourceType === "demo"
                  ? t("选定演示记录")
                  : t("采用")}
            </button>
            {comparison && (
              <button
                onClick={() =>
                  ws.patch((previous) => ({
                    ...previous,
                    comparisons: { ...previous.comparisons, [shot.id]: "" },
                  }))
                }
              >
                <X size={14} />
                {t("退出对比")}</button>
            )}
          </>
        )}
      </div>
      {comparison && (
        <details className="comparison-differences">
          <summary>{t("参数差异")}</summary>
          <table>
            <thead>
              <tr>
                <th>{t("参数")}</th>
                <th>A</th>
                <th>B</th>
              </tr>
            </thead>
            <tbody>
              {(
                [
                  "prompt",
                  "aspectRatio",
                  "durationSeconds",
                  "seed",
                  "model",
                  "changeNote",
                ] as const
              ).map((key) => (
                <tr key={key}>
                  <th>
                    {
                      {
                        prompt: t("提示词"),
                        aspectRatio: t("画幅"),
                        durationSeconds: t("时长"),
                        seed: t("种子"),
                        model: t("模型"),
                        changeNote: t("修改意见"),
                      }[key]
                    }
                  </th>
                  <td>{current?.job?.[key] ?? "-"}</td>
                  <td>{comparison.job?.[key] ?? "-"}</td>
                </tr>
              ))}
              <tr>
                <th>{t("父版本")}</th>
                <td>{current?.parent?.label ?? "-"}</td>
                <td>{comparison.parent?.label ?? "-"}</td>
              </tr>
              <tr>
                <th>{t("参考版本")}</th>
                <td>
                  {current?.job?.assetRefs
                    .map((ref) => `${ref.name} V${ref.version}`)
                    .join(" / ") || "-"}
                </td>
                <td>
                  {comparison.job?.assetRefs
                    .map((ref) => `${ref.name} V${ref.version}`)
                    .join(" / ") || "-"}
                </td>
              </tr>
            </tbody>
          </table>
        </details>
      )}
      {!review && (
        <section
          aria-label={t("候选版本")}
          className={`version-strip ${!ws.state.versionsOpen ? "collapsed" : ""}`}
          style={ws.state.versionsOpen ? { flexBasis: ws.state.panelSizes.versions } : undefined}
        >
          {ws.state.versionsOpen && <WorkspaceResizer label={t("版本带高度")} axis="horizontal" value={ws.state.panelSizes.versions} min={104} max={260} reverse onChange={(value) => ws.patch((previous) => ({ ...previous, panelSizes: { ...previous.panelSizes, versions: value } }))} />}
          <header>
            <button
              aria-expanded={ws.state.versionsOpen}
              onClick={() => ws.patch({ versionsOpen: !ws.state.versionsOpen })}
            >
              <ChevronDown size={13} />{t("版本 ·")}{takes.length}
            </button>
            <span>{t("切换预览不改变采用结果")}</span>
          </header>
          {ws.state.versionsOpen && (
            <div className="version-items">
              {takes.map((take) => (
                <article
                  key={take.id}
                  className={take.id === current?.id ? "previewing" : ""}
                  data-take-id={take.id} data-adopted={take.adopted}
                >
                  <button
                    className="version-thumb"
                    onClick={() =>
                      ws.patch((previous) => ({
                        ...previous,
                        previews: { ...previous.previews, [shot.id]: take.id },
                      }))
                    }
                    aria-label={t("预览 {{value0}}", { value0: take.label })}
                    aria-pressed={take.id === current?.id}
                  >
                    <TakeThumbnail key={take.job?.artifactPreviewUrl || take.media?.previewUrl || take.id} take={take} />
                    {take.parent && <em className="version-lineage" title={t("修改自 {{value0}}", { value0: take.parent.label })}>{t("自")}{take.parent.label.split(" · ")[0]}</em>}
                    {take.id === current?.id && <span className="version-preview-marker">{t("预览中")}</span>}
                  </button>
                  <div className="version-card-meta"><div><strong title={take.label}>{take.label}</strong><small data-adopted={take.adopted}>{take.adopted && <Check size={10} />}{takeState(take)}</small></div>
                    <button
                      aria-label={t("对比 {{value0}}", { value0: take.label })}
                      title={t("对比 {{value0}}", { value0: take.label })}
                      disabled={take.id === current?.id}
                      aria-pressed={Boolean(comparison && comparison.id === take.id)}
                      onClick={() => compareWith(take.id)}
                    >
                      <Columns2 size={14} />
                    </button>
                  </div>
                </article>
              ))}
              {!takes.length && <p className="workbench-empty">{t("暂无版本 · 生成或导入后，候选会显示在这里")}</p>}
            </div>
          )}
        </section>
      )}
    </section>
  );
}

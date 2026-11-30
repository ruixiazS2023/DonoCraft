"use client";

import { enterMediaFullscreen } from '../lib/media-fullscreen';

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { Check, CircleAlert, LoaderCircle, Maximize2, RotateCcw, WandSparkles } from 'lucide-react';
import { getDesktopBridge, type LocalJob } from '../lib/desktop-bridge';
import { isActiveJob, jobStatusLabel } from '../lib/agent-feedback';
import { useGenerationResultsState, versionLabel } from './workspace-provider';

function ResultPreview({ job, label, compact, onFailure }: { job: LocalJob; label: string; compact: boolean; onFailure: (failed: boolean) => void }) {
  const { t, language } = useUiTranslation();
  const ws = useGenerationResultsState();
  const frame = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLMediaElement | null>(null);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setFailed(false); setLoaded(false); onFailure(false); }, [job.artifactPreviewUrl, attempt]);
  useEffect(() => { const element = media.current; return () => element?.pause(); }, [job.artifactPreviewUrl, attempt]);
  const fail = () => { setFailed(true); onFailure(true); };
  const pending = isActiveJob(job);
  const message = failed ? '预览文件无法读取' : job.sourceType === 'demo' ? '演示记录无媒体产物'
    : job.status === 'succeeded' ? '预览尚未就绪' : jobStatusLabel(job);
  return <div ref={frame} data-loaded={loaded} className={`generation-result-preview ${job.kind === 'audio' ? 'is-audio' : ''}`}>
    {job.artifactPreviewUrl && !failed ? <>
      {job.kind === 'image' ? <img key={attempt} src={job.artifactPreviewUrl} alt={t("{{value0}} 预览", { value0: label })} loading="lazy" onLoad={() => setLoaded(true)} onError={fail} />
        : job.kind === 'audio' ? <audio key={attempt} ref={element => { media.current = element; }} src={job.artifactPreviewUrl} aria-label={t("{{value0}} 试听", { value0: label })} controls preload="metadata" onLoadedMetadata={() => setLoaded(true)} onError={fail} />
          : <video key={attempt} ref={element => { media.current = element; }} src={job.artifactPreviewUrl} aria-label={t("{{value0}} 预览", { value0: label })} controls preload="metadata" onLoadedMetadata={() => setLoaded(true)} onError={fail} />}
      {!loaded && <span className="generation-result-loading" role="status"><LoaderCircle size={16} className="spin" aria-hidden="true" />{t("加载预览")}</span>}
      {!compact && loaded && job.kind !== 'audio' && <button type="button" className="generation-result-fullscreen" title={`${t("全屏预览")} · ⌘/Ctrl+Shift+D Dono`} aria-label={t("{{value0}} 全屏预览", { value0: label })} onClick={() => void (frame.current && enterMediaFullscreen(frame.current))?.catch(() => ws.setError('无法进入全屏'))}><Maximize2 size={16} aria-hidden="true" /></button>}
    </> : <div className="generation-result-empty" role="status">
      {pending ? <LoaderCircle size={18} className="spin" aria-hidden="true" /> : <CircleAlert size={18} aria-hidden="true" />}
      <span>{t(message)}</span>
      {failed && <button type="button" title={t("重新加载预览")} aria-label={t("{{value0}} 重新加载预览", { value0: label })} onClick={() => setAttempt(value => value + 1)}><RotateCcw size={16} aria-hidden="true" /></button>}
    </div>}
  </div>;
}

export function GenerationResults({ jobs, workflow, compact = false, busy: parentBusy = false, onModify }: {
  jobs: LocalJob[]; workflow?: { runId: string; nodeId: string }; compact?: boolean; busy?: boolean; onModify?: (job: LocalJob) => void;
}) {
  const { t, language } = useUiTranslation();
  const ws = useGenerationResultsState();
  const lock = useRef(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (!jobs.length) return null;
  const adopt = async (job: LocalJob, waiting: boolean) => {
    if (lock.current || parentBusy || !ws.project || !ws.flush()) return;
    lock.current = true; setBusy(job.id); setError('');
    try {
      if (waiting && workflow) await getDesktopBridge()!.chooseWorkflowCandidate(ws.project.sessionId, workflow.runId, workflow.nodeId, job.id);
      else await getDesktopBridge()!.selectJobVersion(ws.project.sessionId, job.id);
      await ws.refresh();
    } catch (cause) { setError(cause instanceof Error ? cause.message : '采用失败，请重试'); }
    finally { lock.current = false; setBusy(''); }
  };
  return <section className={compact ? 'canvas-candidates' : 'agent-results'} aria-label={compact ? t("节点候选") : t("生成结果")} data-run-id={workflow?.runId}>
    {jobs.map(job => <Result key={job.id} job={job} workflow={workflow} compact={compact} busy={Boolean(busy) || parentBusy} adopting={busy === job.id} onAdopt={adopt} onModify={onModify} />)}
    {error && <p className="agent-inline-error generation-result-error" role="alert">{t(error)}</p>}
  </section>;
}

function Result({ job, workflow, compact, busy, adopting, onAdopt, onModify }: {
  job: LocalJob; workflow?: { runId: string; nodeId: string }; compact: boolean; busy: boolean; adopting: boolean;
  onAdopt: (job: LocalJob, waiting: boolean) => Promise<void>; onModify?: (job: LocalJob) => void;
}) {
  const { t, language } = useUiTranslation();
  const ws = useGenerationResultsState();
  const [failed, setFailed] = useState(false);
  const runId = workflow?.runId || job.workflowRunId;
  const run = ws.workflowRuns.find(item => item.id === runId);
  const node = run?.nodes.find(item => item.nodeId === (workflow?.nodeId || job.nodeId));
  const waiting = Boolean(workflow && run?.status === 'waiting_review' && node?.status === 'waiting_review' && !((node.kind === 'review' || node.review) || node.review) && job.workflowRunId === workflow.runId);
  const ended = Boolean(run && ['stopped', 'failed', 'changes_requested', 'succeeded'].includes(run.status));
  const blocked = Boolean(runId && (!run || (!ended && !waiting)));
  const shot = ws.shots.find(item => item.id === job.shotId);
  const candidate = job.candidateIndex === undefined ? '' : t('本次第 {{value0}} 个结果', { value0: job.candidateIndex + 1 });
  const version = versionLabel(job, ws.jobs);
  const label = [version, t({ image: '图片', video: '视频', audio: '配音' }[job.kind])].filter(Boolean).join(' · ');
  const ready = job.status === 'succeeded' && Boolean(job.artifactId && job.artifactPreviewUrl) && !failed;
  const adoption = ws.adoptionFeedback?.takeIds.includes(job.id) ? ws.adoptionFeedback.id : undefined;
  return <div className="generation-result" data-job-id={job.id} data-adopted={job.selected || undefined} data-adoption-feedback={adoption} aria-busy={adopting}>
    {adoption && <span key={adoption} className="adoption-highlight" aria-hidden="true" />}
    {!compact && <header><strong>{t(label)}</strong><span>{job.selected ? t("已采用") : t(jobStatusLabel(job))}</span></header>}
    <ResultPreview job={job} label={t(label)} compact={compact} onFailure={setFailed} />
    <div className="generation-result-actions">
      <button type="button" disabled={busy || !ready || blocked || (job.selected && !waiting) || (!shot && job.scope !== 'project')}
        title={candidate || undefined} aria-label={compact ? t("采用{{value0}}", { value0: version }) : t("采用 {{value0}}", { value0: label })} onClick={() => void onAdopt(job, waiting)}>
        {adopting ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}
        {compact ? `${version}${job.selected ? t(" · 已采用") : ` · ${job.status === 'succeeded' ? t("采用") : t(jobStatusLabel(job))}`}` : job.selected ? t("已采用") : t("采用")}
      </button>
      {onModify && job.kind !== 'audio' && <button type="button" disabled={busy || !ready || !shot || Boolean(runId && !ended)} title={runId && !ended ? t("停止当前流程后可修改此版本") : !shot ? t("原镜头已移除") : t("将此版本交给 Dono")} onClick={() => onModify(job)}><WandSparkles size={14} aria-hidden="true" />{t("基于此版本修改")}</button>}
    </div>
    {!compact && <details className="generation-result-record"><summary>{t("生成记录")}</summary>{candidate && <span>{candidate}</span>}<span>{job.provider} · {job.model}</span><time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString(language)}</time><span>{t("任务")}{job.id.slice(0, 8)}{job.errorCode ? ` · ${job.errorCode}` : ''}</span></details>}
  </div>;
}

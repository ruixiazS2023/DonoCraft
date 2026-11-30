"use client";

import { useOfficialWorkbench } from './official-workbench-provider';
import { useUiTranslation } from "./ui-language-provider";
import { usePathname, useRouter } from "next/navigation";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  ChevronDown,
  Film,
  Image as ImageIcon,
  AudioLines,
  Search,
  Settings,
  Puzzle,
  X,
} from "lucide-react";
import { ListPagination, usePagedItems } from './list-pagination';
import { LocalProjectControls } from "./local-project-controls";
import { AppUpdateNotice } from './app-update-notice';
import { GlobalSettingsDialog } from "./global-settings-dialog";
import { PluginManagerPanel } from './plugin-manager-panel';
import { WorkspaceRecovery } from './workspace-recovery';
import { useShellState, versionLabel } from "./workspace-provider";
import { isActiveJob, jobStatusLabel } from "../lib/agent-feedback";
import {
  getDesktopBridge,
  LocalJob,
  LocalContinuityAsset,
} from "../lib/desktop-bridge";

export function WorkspaceShell({ children }: { children: React.ReactNode }) {
  const { t, language } = useUiTranslation();
  const ws = useShellState();
  const workbench = useOfficialWorkbench();
  const pathname = usePathname();
  const router = useRouter();
  const [platform, setPlatform] = useState('');
  useEffect(() => { let alive = true; void getDesktopBridge()?.getRuntimeInfo().then(info => { if (alive) setPlatform(info.platform); }).catch(() => {}); return () => { alive = false; }; }, []);
  const [panel, setPanel] = useState<"tasks" | "search" | null>(null);
  useEffect(() => {
    if (ws.resourceRequest?.kind !== 'tasks') return;
    setPanel('tasks'); setFilter('all'); setSelectedJobId(ws.resourceRequest.id); ws.setResourceRequest(null);
  }, [ws.resourceRequest, ws.setResourceRequest]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [selectedJobId, setSelectedJobId] = useState("");
  const [busy, setBusy] = useState("");
  const [searchAssets, setSearchAssets] = useState<LocalContinuityAsset[]>([]);
  useEffect(() => {
    let alive = true;
    setSearchAssets([]);
    if (panel === "search" && ws.project)
      void getDesktopBridge()!
        .listProjectAssets(ws.project.sessionId)
        .then((value) => {
          if (alive) setSearchAssets(value);
        })
        .catch(() => {
          if (alive) ws.setError("搜索资产读取失败，请重新打开搜索");
        });
    return () => {
      alive = false;
    };
  }, [
    panel,
    ws.project?.sessionId,
    ws.state.activeShotId,
    ws.shots.length,
    ws.setError,
  ]);
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const previousProject = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (ws.loading || !ws.project) return;
    const previous = previousProject.current;
    previousProject.current = ws.project.id;
    if (previous !== ws.project.id && (previous || pathname === '/projects')) router.replace('/agent');
  }, [ws.loading, ws.project?.id, router]);
  useEffect(() => {
    if (panel) {
      dialog.current?.showModal();
      if (panel === 'search') searchInput.current?.focus();
    }
    else dialog.current?.close();
  }, [panel]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (document.querySelector('#global-settings-dialog[open]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPanel("search");
      }
      if (
        event.key === "Escape" &&
        !document.fullscreenElement &&
        !document.querySelector("dialog[open]") &&
        !document.querySelector("[data-document-open]") &&
        !Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).some(menu => menu.getClientRects().length) &&
        !(event.target instanceof HTMLInputElement) &&
        !(event.target instanceof HTMLTextAreaElement)
      )
        ws.patch({ focus: false });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ws.patch]);
  const taskFilters = [
    { value: 'all', label: '全部任务', count: ws.jobs.length },
    { value: 'active', label: '进行中', count: ws.jobs.filter(isActiveJob).length },
    { value: 'failed', label: '失败', count: ws.jobs.filter(job => job.status === 'failed').length },
    { value: 'succeeded', label: '已完成', count: ws.jobs.filter(job => job.status === 'succeeded').length },
  ];
  const visibleJobs = useMemo(() => ws.jobs.filter(job => filter === 'all' || (filter === 'active' ? isActiveJob(job) : job.status === filter)), [ws.jobs, filter]);
  const pagination = usePagedItems(visibleJobs, `${ws.project?.sessionId}:${filter}:${panel}`);
  const nodeIds = useMemo(() => new Set(ws.workflow.nodes.map(node => node.id)), [ws.workflow.nodes]);
  useEffect(() => {
    if (panel !== 'tasks' || !selectedJobId) return;
    const index = visibleJobs.findIndex(job => job.id === selectedJobId);
    if (index >= 0) pagination.show(Math.floor(index / pagination.size) * pagination.size);
    const frame = requestAnimationFrame(() => document.getElementById(`task-${selectedJobId}`)?.scrollIntoView({ block: 'nearest' }));
    return () => cancelAnimationFrame(frame);
  }, [selectedJobId, filter, panel]);
  const toggleJob = useCallback((id: string) => setSelectedJobId(previous => previous === id ? '' : id), []);
  const navigateJob = useCallback((job: LocalJob, node = false) => {
    if (job.scope === "project") {
      ws.setResourceRequest({ id: job.id, kind: "image-generator" });
      setPanel(null);
      router.push("/agent");
      return;
    }
    const shot = ws.shots.find(
      (item) => item.id === job.shotId || item.shotNumber === job.shot,
    );
    if (!shot) { ws.setError('任务的原镜头已移除，历史任务和输入仍可在此查看'); return; }
    if (!ws.flush()) return;
    ws.openShot(shot.id, job.configId || undefined);
    if (node && job.nodeId) ws.setLocateNodeId(job.nodeId);
    ws.patch((previous) => ({
      ...previous,
      previews: { ...previous.previews, [shot.id]: job.id },
      selectedNodeId: node && job.nodeId ? job.nodeId : previous.selectedNodeId,
      scope: node ? "all" : previous.scope,
    }));
    setPanel(null);
    ws.setResourceRequest({ id: node ? '' : shot.id, kind: node ? 'canvas' : 'shot' });
    router.push('/agent');
  }, [ws.shots, ws.flush, ws.openShot, ws.setLocateNodeId, ws.patch, ws.setResourceRequest, ws.setError, router]);
  const action = useCallback(async (job: LocalJob, kind: "cancelJob" | "retryJob" | "recoverJob") => {
    if (!ws.project) return;
    setBusy(job.id);
    try {
      await getDesktopBridge()![kind](ws.project.sessionId, job.id);
      await ws.refresh();
    } catch (error) {
      ws.setError(error instanceof Error ? error.message : "任务操作失败，请检查引用或模型状态");
    } finally {
      setBusy("");
    }
  }, [ws.project, ws.refresh, ws.setError]);
  const releaseJob = useCallback(async (job: LocalJob) => {
                          if (!ws.project || !window.confirm(t("原任务远端结果及费用仍未知。本地停止不代表未扣费。解除后重新生成可能重复计费，原费用预留仍保留。确认接受风险并解除重提限制？"))) return;
                          setBusy(job.id);
                          try {
                            await getDesktopBridge()!.releaseUnknownJob(ws.project.sessionId, { id: job.id, acceptDuplicateCharge: true });
                            await ws.refresh();
                          } catch { ws.setError('解除失败，请核对任务停止状态'); }
                          finally { setBusy(''); }

  }, [ws.project, ws.refresh, ws.setError, t]);
  const taskCount = ws.jobs.filter(isActiveJob).length;
  const production = pathname === "/agent";
  const searchQuery = query.trim().toLocaleLowerCase();
  const matches = (name: string) => name.toLocaleLowerCase().includes(searchQuery);
  const searchResults = searchQuery ? [
    ...ws.shots.filter(shot => matches(`${shot.shotNumber} ${shot.title}`)).map(shot => ({
      id: `shot:${shot.id}`, type: '镜头', name: `${shot.shotNumber} ${shot.title}`,
      open: () => { ws.openShot(shot.id); ws.setResourceRequest({ id: shot.id, kind: 'shot' }); },
    })),
    ...searchAssets.filter(asset => matches(asset.name)).map(asset => ({
      id: `asset:${asset.id}`, type: '素材', name: asset.name,
      open: () => { ws.setResourceRequest({ id: asset.id, kind: 'asset' }); },
    })),
    ...ws.media.filter(media => matches(media.name)).map(media => ({
      id: `media:${media.id}`, type: '素材', name: media.name,
      open: () => { ws.setResourceRequest({ id: media.id, kind: 'media' }); },
    })),
    ...ws.workflow.nodes.filter(node => matches(node.data.label)).map(node => ({
      id: `node:${node.id}`, type: '节点', name: node.data.label,
      open: () => {
        if (node.shotId) ws.openShot(node.shotId, node.data.configId || undefined);
        ws.patch({ selectedNodeId: node.id, scope: 'all', inspectorOpen: true });
        ws.setLocateNodeId(node.id);
        ws.setResourceRequest({ id: '', kind: 'canvas' });
      },
    })),
  ] : [];

  if (workbench.mode === 'recovery') return <div className="workbench"><div className="workbench-content">{children}</div></div>;
  return (
    <div
      data-platform={platform}
      className={`workbench ${ws.state.focus && production ? "focus-mode" : ""}`}
    >
      <header className="workbench-header">
        <div className="workbench-project">
          <LocalProjectControls compact />
        </div>
        <div className="workbench-actions">
          {(!production || !ws.project || ws.loading) && <button type="button" className="global-settings-trigger" aria-label={t("全局设置")} title={t("全局设置")}
            aria-haspopup="dialog" aria-controls="global-settings-dialog" aria-expanded={ws.settingsSection !== null} onClick={() => ws.openSettings()}>
            <Settings size={18} aria-hidden="true" />
          </button>}

          {(!production || !ws.project || ws.loading) && <button aria-label={t("插件")} title={t("插件")} aria-expanded={ws.pluginsOpen} aria-controls="plugin-manager-panel" onClick={() => ws.setPluginsOpen(value => !value)}><Puzzle size={18} /></button>}
          <AppUpdateNotice />
          <button
            title={t("项目内查找")}
            aria-label={t("项目内查找")}
            onClick={() => setPanel("search")}
          >
            <Search size={17} />
          </button>
          <button
            className="tasks-trigger"
            title={t("任务中心")}
            onClick={() => setPanel("tasks")}
          >
            <Activity size={16} />
            <span>{t("任务")}</span>
            <b>
              {taskCount ||
                ws.jobs.filter((job) => job.status === "failed").length ||
                0}
            </b>
          </button>

        </div>
      </header>
      {ws.error && (
        <div className="workbench-error" role="alert">
          <span>{t(ws.error)}</span>
          {ws.saveStatus === "error" && (
            <button
              onClick={() => {
                if (ws.flush()) ws.setError("");
              }}
            >
              {t("重试保存")}</button>
          )}
          <button
            onClick={() => ws.setError("")}
            aria-label={t("关闭消息")}
            title={t("关闭消息")}
          >
            <X size={15} />
          </button>
        </div>
      )}
      <WorkspaceRecovery />
      <div className="workbench-content">{children}</div>
      {ws.settingsSection && <GlobalSettingsDialog />}
      {ws.pluginsOpen && <PluginManagerPanel onClose={() => ws.setPluginsOpen(false)} />}
      <dialog
        ref={dialog}
        className={`workbench-dialog ${panel === "tasks" ? "tasks-dialog" : "project-search-dialog"}`}
        onCancel={() => setPanel(null)}
        onClose={() => setPanel(null)}
        aria-label={panel === "search" ? t("项目内查找") : t("任务中心")}
      >
        <header>
          <div className="task-dialog-heading"><h2>{panel === "search" ? t("项目内查找") : t("任务中心")}</h2>
            {panel === 'tasks' && <p>{t("查看生成进度与结果")}</p>}</div>
          <button onClick={() => setPanel(null)} aria-label={t("关闭")} title={t("关闭")}>
            <X size={18} />
          </button>
        </header>
        {panel === "search" ? (
          <div className="dialog-body">
            <label className="workbench-search">
              <Search size={16} />
              <input
                ref={searchInput}
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("输入名称查找")}
                aria-label={t("项目内查找")}
              />
            </label>
            <div className="search-results">
              {searchResults.map(result => <button key={result.id} type="button" aria-label={`${t(result.type)} · ${result.name}`} onClick={() => {
                if (!ws.flush()) return;
                result.open();
                setPanel(null);
                router.push('/agent');
              }}><span className="search-result-type">{t(result.type)}</span><span className="search-result-name" title={result.name}>{result.name}</span><ArrowRight size={14} aria-hidden="true" /></button>)}
              {!searchResults.length && <p className="search-empty" role="status">{t(searchQuery ? "没有找到匹配的内容" : "输入名称查找")}</p>}
            </div>
          </div>
        ) : (
          <div className="dialog-body task-dialog-body">
            <div className="task-filters" role="group" aria-label={t("任务状态筛选")}>
              {taskFilters.map(item => <button key={item.value} type="button" aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>
                {t(item.label)}<span>{item.count}</span>
              </button>)}
            </div>
            <div className="task-list">
              {pagination.page.map((job) => (
                <TaskRow key={job.id} job={job} version={versionLabel(job, ws.jobs)} hasNode={Boolean(job.nodeId && nodeIds.has(job.nodeId))}
                  providerId={ws.provider?.id} selected={selectedJobId === job.id} busy={busy === job.id}
                  onSelect={toggleJob} onNavigate={navigateJob} onAction={action} onRelease={releaseJob} />
                ))}
              <ListPagination {...pagination} />
              {!visibleJobs.length && <div className="task-empty" role="status"><Activity size={28} aria-hidden="true" /><strong>{t(ws.jobs.length ? "没有符合筛选的任务" : "暂无任务")}</strong><p>{t(ws.jobs.length ? "切换状态查看其他任务" : "生成图片、视频或音频后，进度与结果会显示在这里")}</p></div>}
            </div>
          </div>
        )}
      </dialog>
    </div>
  );
}
const TaskRow = memo(function TaskRow({ job, version, hasNode, providerId, selected, busy, onSelect, onNavigate, onAction, onRelease }: {
  job: LocalJob; version: string; hasNode: boolean; providerId?: string; selected: boolean; busy: boolean;
  onSelect: (id: string) => void; onNavigate: (job: LocalJob, node?: boolean) => void;
  onAction: (job: LocalJob, action: 'cancelJob' | 'retryJob' | 'recoverJob') => Promise<void>; onRelease: (job: LocalJob) => Promise<void>;
}) {
  const { t, language } = useUiTranslation();
  return (
                  <article id={`task-${job.id}`} className={`task-card task-card-${job.status}`}>
                    <button
                      className="task-summary"
                      aria-expanded={selected}
                      aria-controls={`task-detail-${job.id}`}
                      onClick={() => onSelect(job.id)}
                    >
                      <span className="task-kind-icon" aria-hidden="true">{job.kind === 'video' ? <Film size={19} /> : job.kind === 'audio' ? <AudioLines size={19} /> : <ImageIcon size={19} />}</span>
                      <span className="task-title">
                        {job.scope === "project" ? (job.name || t("项目图片")) : `${job.shot} · ${t(version)}`} ·{" "}
                        {job.kind === "video" ? t("视频") : job.kind === "audio" ? t("音频") : t("图片")}
                      </span>
                      <small title={job.model}>
                          {job.model} · {job.nodeId ? t("画布") : t("工作台")}
                          {job.workflowRunId ? t(" · 流程 {{value0}}", { value0: job.workflowRunId.slice(0, 8) }) : ""}
                      </small>
                      <b className={`status-${job.status}`}>
                        {t(jobStatusLabel(job))}
                      </b>
                      <ChevronDown size={15} className="task-disclosure" aria-hidden="true" />
                    </button>
                    {job.status === 'running' && <div className="task-progress"><progress max={1} value={Math.max(0, Math.min(1, job.progress))} aria-label={t("当前任务进度")} /><span>{Math.round(Math.max(0, Math.min(1, job.progress)) * 100)}%</span></div>}
                    <div className="task-card-footer">
                    <time dateTime={job.createdAt}>{new Date(job.createdAt).toLocaleString(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                    <div className="task-actions">
                      <button onClick={() => onNavigate(job)}>{t("打开结果")}</button>
                      {hasNode && (
                          <button onClick={() => onNavigate(job, true)}>
                            {t("定位节点")}</button>
                        )}
                      {isActiveJob(job) && (
                        <button
                          disabled={busy}
                          onClick={() => void onAction(job, "cancelJob")}
                        >
                          {t("取消任务")}</button>
                      )}
                      {job.status === 'reconciling' && job.canRecover && (
                        <button disabled={busy || job.recovering} onClick={() => void onAction(job, 'recoverJob')}
                          title={t('只恢复原任务，不重新提交生成')}>{t(job.recovering ? '正在恢复原结果…' : '恢复原任务')}</button>
                      )}
                      {job.status === 'reconciling' && job.providerStatus === 'stopped_unknown' && (
                        <button disabled={busy} onClick={() => void onRelease(job)}>{t("接受风险并解除重提限制")}</button>
                      )}
                      {job.provider === providerId &&
                        job.retryable &&
                        ["failed", "cancelled"].includes(job.status) && (
                          <button
                            disabled={busy}
                            onClick={() => void onAction(job, "retryJob")}
                          >
                            {t("重试")}</button>
                        )}
                    </div>
                    </div>
                    {selected && (
                      <div className="task-detail" id={`task-detail-${job.id}`}>
                        <strong>{t("任务详情")}</strong>
                        <p>{job.prompt}</p>
                        <p>
                          {job.aspectRatio}{job.kind === "video" ? t(" · {{value0}} 秒", { value0: job.durationSeconds }) : ""} ·{" "}
                          {job.seed ?? t("随机种子")}
                        </p>
                        <p>
                          {job.assetRefs
                            .map((ref) => `${ref.name} V${ref.version}`)
                            .join(" / ") || t("无参考引用")}
                        </p>
                        <p>
                          {t("创建于")}{" "}
                          {new Date(job.createdAt).toLocaleString(language)}
                        </p>
                        <p>{job.changeNote}</p>
                        {job.error && <p className="danger" role="alert">{t(job.error)}</p>}
                        {job.lastFailure && <details><summary>{t('最近错误记录')}</summary><p>{job.lastFailure.at} · {job.lastFailure.code}</p><p>{job.lastFailure.message}</p><p>{job.lastFailure.details.supplierCode} {job.lastFailure.details.httpStatus ? `HTTP ${job.lastFailure.details.httpStatus}` : ''} {job.lastFailure.details.requestId} {job.lastFailure.details.systemCode} {job.lastFailure.details.stage}</p>{job.lastFailure.details.causes?.map((cause, index) => <p key={index}>{cause.layer} {cause.systemCode} {cause.supplierCode} {cause.httpStatus ? `HTTP ${cause.httpStatus}` : ''} {cause.requestId}</p>)}</details>}
                        <code>{job.id}</code>
                      </div>
                    )}
                  </article>
  );
});

"use client";

import { useOfficialWorkbench } from './official-workbench-provider';
import { workbenchIcons } from '../lib/workbench-icons';
import { transitionWorkspace } from '../lib/workspace-transition';

import { enterMediaFullscreen } from '../lib/media-fullscreen';
import { useUiTranslation } from "./ui-language-provider";
import Link from 'next/link';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Clapperboard, FileText, Film, FolderOpen, Maximize2, MoreVertical, Pencil, Minimize2, PanelLeft, Plus, Puzzle, Settings, Split, Trash2, Workflow, X } from 'lucide-react';
import { ListPagination, usePagedItems } from './list-pagination';
import { DonoIcon } from './dono-icon';
import { useFloatingDono } from './use-floating-dono';
import type { AgentTurn, LocalProject } from '../lib/desktop-bridge';

type ScriptRange = { start: number; end: number };
import { AgentProductionPanel } from './agent-production-panel';
import { useAgentConversation } from './use-agent-conversation';
import { useWorkspace } from './workspace-provider';
import { CanvasWorkspace, type CanvasWorkspaceView } from './canvas-workspace';
import { WorkspaceResizer } from './workspace-resizer';
import { useAgentLayout } from './use-agent-layout';
import { canvasDonoFeedback } from '../lib/agent-feedback';
import { canvasProposal } from '../lib/agent-workspace-state';

export function AgentWorkspace() {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  if (ws.loading) return <div className="workbench-empty" role="status">{t("正在打开 Dono 工作区")}</div>;
  if (!ws.project) return <div className="workbench-empty"><FolderOpen size={30} /><Link href="/projects">{t("打开项目")}</Link></div>;
  return <ProjectAgentWorkspace key={ws.project.sessionId} project={ws.project} />;
}

function ProjectAgentWorkspace({ project }: { project: LocalProject }) {
  const workbench = useOfficialWorkbench();
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const task = useAgentConversation();
  const threadPagination = usePagedItems(task.threads, project.sessionId, 30);
  useEffect(() => {
    const index = task.threads.findIndex(item => item.id === task.threadId);
    if (index >= 0) threadPagination.show(Math.floor(index / 30) * 30);
  }, [task.threadId, task.threads]);
  const layout = useAgentLayout();
  const [sidebar, setSidebar] = useState(false);
  const [conversationFullscreen, setConversationFullscreen] = useState(false);
  const [fullscreenSidebar, setFullscreenSidebar] = useState(true);
  const sidebarVisible = conversationFullscreen ? fullscreenSidebar : sidebar;
  const sidebarWidth = conversationFullscreen ? Math.max(260, layout.sidebar) : layout.sidebar;
  const closeSidebar = () => transitionWorkspace(() => {
    if (conversationFullscreen) {
      setFullscreenSidebar(false);
      requestAnimationFrame(() => layout.container.current?.querySelector<HTMLButtonElement>('.agent-sidebar-toggle')?.focus());
    } else setSidebar(false);
  });
  const conversationFullscreenRef = useRef(conversationFullscreen);
  conversationFullscreenRef.current = conversationFullscreen;
  const navigation = useRef<HTMLElement>(null);
  const [deletingThread, setDeletingThread] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [threadMenu, setThreadMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const threadMenuRef = useRef<HTMLDivElement>(null);
  const threadMenuTrigger = useRef<HTMLElement | null>(null);
  const [renamingThread, setRenamingThread] = useState<string | null>(null);
  const [threadTitle, setThreadTitle] = useState('');
  const [renameError, setRenameError] = useState('');
  const renameInput = useRef<HTMLInputElement>(null);
  const renameHeadingId = useId();
  const renameDescriptionId = useId();
  const menuItem = task.threads.find(item => item.id === threadMenu?.id);
  const openThreadMenu = (id: string, trigger: HTMLElement, x: number, y: number) => {
    threadMenuTrigger.current = trigger;
    setThreadMenu({ id, x, y });
  };
  useLayoutEffect(() => {
    const menu = threadMenuRef.current;
    if (!menu || !threadMenu) return;
    if (!sidebarVisible) { setThreadMenu(null); return; }
    const bounds = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(8, Math.min(threadMenu.x, innerWidth - bounds.width - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(threadMenu.y, innerHeight - bounds.height - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
    const close = () => setThreadMenu(null);
    const outside = (event: PointerEvent) => { if (!menu.contains(event.target as Node) && !threadMenuTrigger.current?.contains(event.target as Node)) close(); };
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    document.addEventListener('pointerdown', outside);
    const scroll = (event: Event) => { if (navigation.current?.contains(event.target as Node)) close(); };
    document.addEventListener('scroll', scroll, true);
    return () => { window.removeEventListener('resize', close); window.removeEventListener('blur', close); document.removeEventListener('pointerdown', outside); document.removeEventListener('scroll', scroll, true); };
  }, [threadMenu, sidebarVisible]);
  useEffect(() => {
    if (!renamingThread) return;
    renameInput.current?.focus(); renameInput.current?.select();
    return () => { threadMenuTrigger.current?.focus(); };
  }, [renamingThread]);

  const [canvasView, setCanvasView] = useState<CanvasWorkspaceView>('canvas');
  const [workView, setWorkView] = useState<'conversation' | 'work'>('conversation');
  const viewKey = `donocraft:creation-view:${project.id}`;
  const [workRequested, setWorkRequested] = useState(() => {
    try { return typeof window !== 'undefined' && sessionStorage.getItem(viewKey) === 'work'; } catch { return false; }
  });
  const enterWorkspace = () => {
    setWorkRequested(true);
    try { sessionStorage.setItem(viewKey, 'work'); } catch { /* The view remains usable for this mount. */ }
  };
  const [mediaFullscreen, setMediaFullscreen] = useState(false);
  useEffect(() => {
    const changed = () => setMediaFullscreen(Boolean(document.fullscreenElement));
    changed(); document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  const expanded = ws.state.focus;
  const setExpanded = (focus: boolean) => ws.patch({ focus });
  const floating = useFloatingDono(mediaFullscreen || (expanded && !conversationFullscreen), layout.container, Boolean(task.runningTurn || task.sending),
    id => task.ready && !task.sending ? ws.workflow.nodes.find(node => node.id === id)?.data.label ?? null : null,
    id => {
      if (!task.ready || task.sending || !ws.workflow.nodes.some(node => node.id === id) || !ws.flush()) return false;
      task.addReferences(JSON.stringify({ sessionId: project.sessionId, references: [{ projectId: project.id, kind: 'node', id }] }));
      return true;
    }, task.timeline.length || task.pending ? 0 : task.attachments.length ? 360 : task.references.length ? 260 : 200, mediaFullscreen);
  useEffect(() => {
    const summon = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || event.code !== 'KeyD' ||
        event.isComposing || document.querySelector('dialog[open]')) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.repeat) return;
      const media = document.fullscreenElement;
      if (media || expanded) {
        if (media) setMediaFullscreen(true);
        if (media instanceof HTMLElement && media !== layout.container.current) {
          void enterMediaFullscreen(media).then(() => floating.reveal()).catch(() => ws.setError('无法进入全屏'));
        } else floating.toggle();
      } else {
        setWorkView('conversation');
        if (layout.conversation === 0) layout.reset();
        requestAnimationFrame(() => document.getElementById('agent-input')?.focus());
      }
    };
    window.addEventListener('keydown', summon, true);
    return () => window.removeEventListener('keydown', summon, true);
  }, [mediaFullscreen, expanded, floating.open]);
  const revealConversation = () => {
    if (expanded) floating.reveal();
    else { setWorkView('conversation'); requestAnimationFrame(() => document.getElementById('agent-input')?.focus()); }
  };
  const presentation = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(expanded);
  useEffect(() => {
    if (previousFocus.current === expanded) return;
    previousFocus.current = expanded;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = presentation.current?.animate([{ opacity: .8, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' });
    return () => animation?.cancel();
  }, [expanded]);
  const [layoutTurnId, setLayoutTurnId] = useState<string | null>(null);
  const seenLayoutTurns = useRef(new Set<string>());
  const latestTurn = task.timeline.at(-1)?.turn;
  const layoutTurn = task.timeline.find(entry => entry.turn.id === layoutTurnId)?.turn;
  const canvasPreview = canvasProposal(layoutTurn);
  useEffect(() => { setLayoutTurnId(null); }, [task.threadId]);
  useEffect(() => {
    if (latestTurn?.status === 'running') { setLayoutTurnId(null); return; }
    const proposal = canvasProposal(latestTurn);
    if (!proposal || seenLayoutTurns.current.has(proposal.turnId)) return;
    seenLayoutTurns.current.add(proposal.turnId);
    setLayoutTurnId(proposal.turnId);
  }, [latestTurn?.id, latestTurn?.status, latestTurn?.updatedAt]);
  // The passage to select once the script is open; a new object each time, so the same passage selects again.
  const [scriptSelection, setScriptSelection] = useState<{ range: ScriptRange } | null>(null);
  const hasContent = Boolean(ws.shots.length || ws.media.length || ws.state.script.trim() || (ws.workflow.nodes.length && ws.workflow.nodes.length !== 3)
    || ws.workflow.nodes.some(node => node.shotId || node.data.configId || node.data.generationDraft || node.data.referenceVersionId || node.data.mediaArtifactId
      || !['图片生成', '视频生成', '镜头审核'].includes(node.data.label)));
  const intro = !workRequested && !hasContent && !task.threads.length && !task.threadId && !task.timeline.length && !task.pending;
  useEffect(() => { if (!ws.resourceRequest) ws.patch({ module: 'production', resourcesOpen: false, inspectorOpen: false, focus: false }); }, [ws.patch]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || document.fullscreenElement) return;
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;
      if (document.querySelector('[data-dono-floating-open="true"]')) return;
      if (conversationFullscreenRef.current) { transitionWorkspace(() => setConversationFullscreen(false)); return; }
      if (document.querySelector('[data-document-open]') || [...document.querySelectorAll<HTMLElement>('[role="menu"]')].some(menu => menu.getClientRects().length)) return;
      setSidebar(false); setExpanded(false); setConversationFullscreen(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, []);
  useEffect(() => {
    if (!sidebar) return;
    const previous = document.activeElement as HTMLElement | null;
    navigation.current?.querySelector<HTMLButtonElement>('button')?.focus();
    return () => previous?.focus();
  }, [sidebar]);
  useEffect(() => {
    if (!ws.resourceRequest) return;
    enterWorkspace(); setSidebar(false);
    if (ws.resourceRequest.kind === 'agent') { revealConversation(); ws.setResourceRequest(null); }
    else { setConversationFullscreen(false); setWorkView('work'); }
  }, [ws.resourceRequest]);
  useEffect(() => {
    if (!ws.state.focus) return;
    enterWorkspace(); setWorkView('work'); setSidebar(false);
    ws.patch({ resourcesOpen: false, inspectorOpen: false });
  }, [ws.state.focus]);
  const openSurface = (next: 'canvas' | 'files' | 'preview' | 'script') => {
    if (!ws.flush()) return;
    setConversationFullscreen(false);
    if (layout.conversation === layout.conversationMax) layout.reset();
    enterWorkspace();
    ws.setResourceRequest({ id: '', kind: next === 'preview' ? 'storyboard' : next });
    setWorkView('work'); setSidebar(false);
  };
  const openResult = (shotId: string, jobId?: string) => {
    if (!ws.shots.some(item => item.id === shotId)) { ws.setError('原镜头已移除，运行记录仍保留'); return; }
    if (!ws.flush()) return;
    ws.openShot(shotId);
    if (jobId) ws.patch(previous => ({ ...previous, previews: { ...previous.previews, [shotId]: jobId } }));
    enterWorkspace(); setWorkView('work'); setSidebar(false);
    ws.setResourceRequest({ id: shotId, kind: 'shot' });
  };
  const selectThread = (id: string | null) => { enterWorkspace(); task.selectThread(id); setWorkView('conversation'); setSidebar(false); };
  const previewCanvasProposal = (turn: AgentTurn) => {
    if (!canvasProposal(turn)) return;
    setLayoutTurnId(turn.id); openSurface('canvas');
  };

  return <><main inert={Boolean(renamingThread)} ref={layout.container} className={`agent-workspace ${intro ? 'creation-intro' : 'creation-active'} ${sidebarVisible ? 'sidebar-open' : ''} ${expanded ? 'work-expanded' : ''} ${conversationFullscreen ? 'conversation-fullscreen' : ''}`} data-media-fullscreen={mediaFullscreen} data-dono-floating-open={floating.open} data-conversation-collapsed={layout.conversation === 0} data-work-collapsed={layout.conversation === layout.available} data-work-view={workView} data-split={layout.splitVisible}
    style={{ ...floating.panelStyle, '--agent-sidebar-width': `${sidebarWidth}px`, ...(layout.width ? { '--agent-conversation-width': `${layout.conversation}px` } : {}) } as CSSProperties}>
    <nav className="creation-resource-rail" aria-label={t("创作快捷入口")}>
      <button aria-label={t("Dono 对话")} title={`${t("Dono 对话")} · ⌘/Ctrl+Shift+D`} aria-pressed={workView === 'conversation' && !expanded && !sidebar} onClick={() => transitionWorkspace(() => { setWorkView('conversation'); setExpanded(false); setSidebar(false); if (layout.conversation === 0) layout.reset(); })}><DonoIcon size={23} /></button>
      <button aria-label={t("打开对话列表")} title={t("历史对话")} aria-expanded={sidebar} aria-controls="agent-task-navigation" onClick={() => transitionWorkspace(() => { if (!sidebar && layout.sidebar === 0) layout.resizeSidebar(216); setSidebar(value => !value); })}><PanelLeft size={19} /></button>
      <span className="creation-rail-divider" />
      {workbench.navigation.map(item => { const Icon = workbenchIcons[item.icon]; return <button key={item.id} aria-label={t(item.title)} title={t(item.title)} aria-pressed={!intro && !sidebar && !conversationFullscreen && workView === 'work' && (item.id === canvasView || (item.id === 'canvas' && canvasView === 'files'))} onClick={() => openSurface(item.id)}><Icon size={18} /></button>; })}
      <button type="button" aria-label={t("插件")} title={t("插件")} aria-expanded={ws.pluginsOpen} aria-controls="plugin-manager-panel" onClick={() => ws.setPluginsOpen(value => !value)}><Puzzle size={18} aria-hidden="true" /></button>
      <button type="button" className="global-settings-trigger" aria-label={t("全局设置")} title={t("全局设置")}
        aria-haspopup="dialog" aria-controls="global-settings-dialog" aria-expanded={ws.settingsSection !== null} onClick={() => ws.openSettings()}>
        <Settings size={18} aria-hidden="true" />
      </button>
    </nav>
    <nav ref={navigation} id="agent-task-navigation" className="agent-task-sidebar" aria-label={t("对话")} onKeyDown={event => {
      if (!sidebar || conversationFullscreen || event.key !== 'Tab') return;
      const controls = Array.from(navigation.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), a[href], [role="separator"]'));
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }}>
      <header><strong title={project.name}>{project.name}</strong><button className="agent-sidebar-close" aria-label={t("关闭对话列表")} title={t("关闭对话列表")} onClick={closeSidebar}><X size={16} /></button></header>
      <button className={`agent-new-task ${!task.threadId ? 'selected' : ''}`} disabled={!task.ready} onClick={() => selectThread(null)}><Plus size={16} />{t("新对话")}</button>
      <div className="agent-sidebar-label">{t("历史对话")}<span>{task.threads.length}</span></div>
      <div className="agent-task-list">{threadPagination.page.map(item => {
        const selected = task.threadId === item.id;
        return <div key={item.id} className="agent-thread-row" onContextMenu={event => {
          event.preventDefault(); openThreadMenu(item.id, event.currentTarget.querySelector('button')!, event.clientX, event.clientY);
        }} onKeyDown={event => {
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault(); const bounds = event.currentTarget.getBoundingClientRect();
            openThreadMenu(item.id, event.target as HTMLElement, bounds.left + 16, bounds.bottom);
          }
        }}><button className={selected ? 'selected' : ''} aria-current={selected ? 'true' : undefined} title={item.title} onClick={() => selectThread(item.id)}>
          <span><span className="agent-thread-title"><strong>{item.title}</strong>{item.forked && <span className="agent-fork-marker" role="img" aria-label={t("分叉对话")} title={t("分叉对话")}><Split size={14} aria-hidden="true" /></span>}</span><small className={item.running ? 'is-running' : ''}>{item.running ? t("进行中") : t("{{value0}} 轮 · {{value1}}", { value0: item.turns, value1: new Date(item.updatedAt).toLocaleDateString(language, { month: 'numeric', day: 'numeric' }) })}</small></span>
        </button><button type="button" className="agent-thread-actions" aria-label={t("对话操作：{{value0}}", { value0: item.title })} title={t("对话操作")} aria-haspopup="menu" aria-expanded={threadMenu?.id === item.id} onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect(); openThreadMenu(item.id, event.currentTarget, bounds.left, bounds.bottom);
        }}><MoreVertical size={16} aria-hidden="true" /></button>
        {deletingThread === item.id && <div className="agent-thread-delete-confirm" role="group" aria-label={t("确认删除对话")}>
          <p>{t("删除这条对话及其上下文？已写入项目的内容和素材会保留。此操作无法撤销。")}</p>
          {deleteError && <p role="alert">{t(deleteError)}</p>}
          <button type="button" disabled={Boolean(task.busy)} onClick={async () => { const result = await task.deleteThread(item.id); if (result.ok) setDeletingThread(null); else setDeleteError(result.error); }}>{t("确认删除")}</button>
          <button type="button" disabled={Boolean(task.busy)} onClick={() => setDeletingThread(null)}>{t("取消")}</button>
        </div>}</div>;
      })}<ListPagination {...threadPagination} />{task.threadsLoaded && !task.threads.length && <p className="agent-sidebar-empty">{t("还没有对话")}</p>}</div>
      {sidebarVisible && <WorkspaceResizer label={t("侧栏宽度")} value={sidebarWidth} min={conversationFullscreen ? 260 : 0} max={360} style={{ left: sidebarWidth - 6 }} onChange={value => { layout.resizeSidebar(value); if (value === 0) setSidebar(false); }} />}
    </nav>
    {threadMenu && <div ref={threadMenuRef} className="agent-thread-menu" role="menu" aria-label={t("对话操作")} onKeyDown={event => {
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
      if (event.key === 'Escape' || event.key === 'Tab') { if (event.key === 'Escape') event.preventDefault(); event.stopPropagation(); setThreadMenu(null); threadMenuTrigger.current?.focus(); }
    }}>
      <button type="button" role="menuitem" disabled={!menuItem || Boolean(task.busy)} onClick={() => {
        if (!menuItem) return;
        setRenamingThread(menuItem.id); setThreadTitle(menuItem.title); setRenameError(''); setDeletingThread(null); setThreadMenu(null);
      }}><Pencil size={14} aria-hidden="true" />{t("重命名")}</button>
      <button type="button" role="menuitem" disabled={!menuItem || menuItem.running || Boolean(task.busy)} onClick={() => {
        if (!menuItem) return;
        setDeletingThread(menuItem.id); setDeleteError(''); setRenamingThread(null); setThreadMenu(null);
      }}><Trash2 size={14} aria-hidden="true" />{t("删除对话")}</button>
    </div>}
    {sidebar && !conversationFullscreen && <button className="agent-sidebar-backdrop" aria-label={t("收起对话列表")} onClick={() => transitionWorkspace(() => setSidebar(false))} />}
    <AgentProductionPanel navigationToggle={conversationFullscreen ? <button type="button" className="agent-new-conversation agent-sidebar-toggle" aria-label={t("打开对话列表")} title={t("历史对话")} aria-expanded={sidebarVisible} aria-controls="agent-task-navigation" onClick={() => transitionWorkspace(() => setFullscreenSidebar(value => !value))}><PanelLeft size={19} aria-hidden="true" /></button> : undefined} task={task} floatingControls={floating.controls} mediaFullscreen={mediaFullscreen} floating={floating.open} onMinimize={expanded || mediaFullscreen ? floating.minimize : undefined} intro={intro} fullscreen={conversationFullscreen} onFullscreen={() => transitionWorkspace(() => { enterWorkspace(); ws.patch({ resourcesOpen: false, inspectorOpen: false, focus: false }); setSidebar(false); setFullscreenSidebar(true); setConversationFullscreen(value => !value); })} onEnterWorkspace={enterWorkspace} onResult={openResult} onScript={range => { if (!ws.flush()) return; setScriptSelection(range ? { range } : null); openSurface('script'); }} onCanvas={() => openSurface('canvas')} onCanvasProposal={previewCanvasProposal} />
    {floating.ball}{floating.dropHint}
    {!intro && !expanded && !conversationFullscreen && layout.splitVisible && <WorkspaceResizer label={t("对话栏宽度")} value={layout.conversation} min={layout.conversationMin} max={layout.conversationMax} onChange={layout.resizeConversation} />}
    <section className="agent-work-surface" aria-label={t("制作结果工作区")}>
      {layout.error && <p className="agent-layout-error" role="status">{t(layout.error)}</p>}
      {ws.error && <p className="agent-layout-error" role="alert">{t(ws.error)}{ws.error.startsWith('画布已在其他地方修改') && <button type="button" onClick={() => void ws.reloadWorkflow()}>{t("载入最新画布（放弃本地未保存的画布改动）")}</button>}</p>}
      {!intro && <>
        <div ref={presentation} className="creation-canvas-content">
          <CanvasWorkspace onViewChange={setCanvasView} onAgentShot={id => { task.setTarget({ type: 'shot', id }); revealConversation(); }} headerActions={<>
        {expanded && <><span className="creation-focus-save" role="status">{({ saved: t("已保存"), dirty: t("未保存"), saving: t("保存中"), error: t("保存失败") })[ws.saveStatus]}</span></>}
        <button className="agent-expand-work" aria-label={expanded ? t("退出画布专注") : t("画布专注")} title={expanded ? t("退出画布专注") : t("画布专注")} onClick={() => transitionWorkspace(() => { enterWorkspace(); setWorkView('work'); setSidebar(false); setExpanded(!expanded); })}>{expanded ? <><Minimize2 size={16} /><span>{t("返回创作")}</span></> : <Maximize2 size={16} />}</button>
          </>} scriptSelection={scriptSelection}
            onAgentSelection={range => { task.setTarget({ type: 'script', ...range, quote: ws.state.script.slice(range.start, range.end) }); revealConversation(); }}
            onExtract={() => { task.setTarget(null); task.setDraft('根据当前剧本整理角色、场景和道具，保留原文来源，并关联已有镜头。'); revealConversation(); }}
            onAttach={file => void task.attachFiles(undefined, JSON.stringify({ sessionId: project.sessionId, relativePaths: [file.relativePath] }))}
            donoFeedback={canvasDonoFeedback(task.runningTurn, task.timeline.flatMap(entry => entry.cards), ws.workflow)}
            donoProposal={canvasPreview && layoutTurn ? { ...canvasPreview, busy: Boolean(task.busy),
              onApply: () => task.applyTurn(layoutTurn), onDiscard: () => task.discardTurn(layoutTurn), onClose: () => setLayoutTurnId(null) } : undefined} />
        </div>
      </>}

    </section>
  </main>
    {renamingThread && <div className="agent-rename-backdrop" onPointerDown={event => {
      if (event.target === event.currentTarget && !task.busy) setRenamingThread(null);
    }}>
      <form className="agent-rename-dialog" role="dialog" aria-modal="true" aria-labelledby={renameHeadingId} aria-describedby={renameDescriptionId} onSubmit={async event => {
        event.preventDefault();
        if (!threadTitle.trim() || task.busy) return;
        const result = await task.renameThread(renamingThread, threadTitle);
        if (result.ok) setRenamingThread(null); else setRenameError(result.error);
      }} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); if (!task.busy) setRenamingThread(null); }
        if (event.key === 'Tab') {
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'));
          const first = controls[0], last = controls.at(-1);
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
        <button className="agent-rename-close" type="button" aria-label={t("关闭")} disabled={Boolean(task.busy)} onClick={() => setRenamingThread(null)}><X size={18} aria-hidden="true" /></button>
        <h2 id={renameHeadingId}>{t("重命名对话")}</h2>
        <p id={renameDescriptionId}>{t("保持简短且易于识别")}</p>
        <input ref={renameInput} value={threadTitle} maxLength={80} aria-label={t("对话名称")} aria-invalid={Boolean(renameError)} onChange={event => { setThreadTitle(event.target.value); setRenameError(''); }} disabled={Boolean(task.busy)} />
        {renameError && <p className="agent-rename-error" role="alert">{t(renameError)}</p>}
        <footer>
          <button type="button" disabled={Boolean(task.busy)} onClick={() => setRenamingThread(null)}>{t("取消")}</button>
          <button className="agent-rename-save" type="submit" disabled={!threadTitle.trim() || Boolean(task.busy)}>{t("保存")}</button>
        </footer>
      </form>
    </div>}
  </>;
}

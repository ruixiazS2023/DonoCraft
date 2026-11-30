"use client";

import { settleWorkspaceTransition, transitionWorkspace } from '../lib/workspace-transition';

import { useOfficialWorkbench } from './official-workbench-provider';
import { workbenchIcons } from '../lib/workbench-icons';
import { useUiTranslation } from "./ui-language-provider";
import { startObjectReferenceDrag } from '../lib/agent-object-drag';

import { PluginView, type PluginViewController } from './plugin-view';
import type { PluginCatalog, PluginLayout, PluginViewEntry, PluginCommandProposal } from '../lib/desktop-bridge';
import { DeliveryPanel } from "./delivery-panel";
import { ChangeEvent, CSSProperties, type ComponentProps, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Check,
  Clapperboard,
  Download,
  Film,
  FileText,
  Workflow,
  FolderOpen,
  Image as ImageIcon,
  MessageSquare,
  PanelLeft,
  Plus,
  Search,
  Upload,
  X,
} from "lucide-react";
import { AssetContinuityPanel } from "./asset-continuity-panel";
import { GenerationInspector } from "./generation-inspector";
import { ProductionCanvas } from "./production-canvas";
import { CanvasFilesPanel } from "./canvas-files-panel";
import { VersionViewer } from "./version-viewer";
import { WorkspaceResizer } from './workspace-resizer';
import { AssetDetail } from './asset-detail';
import { Storyboard } from './storyboard';
import { ProductionContext } from './production-context';
import { ProjectImageGenerator } from './project-image-generator';
import { StructuredScriptEditor } from './structured-script-editor';
import { PlaybookPanel } from './playbook-panel';
import { shotStatusLabels, useWorkspace } from "./workspace-provider";
import { isActiveJob } from "../lib/agent-feedback";
import {
  getDesktopBridge,
  LocalShot,
  LocalWorkflowNode,
} from "../lib/desktop-bridge";

type BuiltinDocumentTab = 'assets' | 'script' | 'media' | 'storyboard' | 'image-generator' | 'delivery' | 'shot';

type DocumentTab = BuiltinDocumentTab | `plugin-${string}`;

export type CanvasWorkspaceView = 'canvas' | 'preview' | 'files' | 'script' | null;

export function CanvasWorkspace({ donoFeedback, donoProposal, scriptSelection, onAttach, onAgentSelection, onExtract, headerActions, onAgentShot, onViewChange }: {
  onViewChange?: (view: CanvasWorkspaceView) => void;
  headerActions?: ReactNode;
  onAgentShot?: (shotId: string) => void;
  donoFeedback?: ComponentProps<typeof ProductionCanvas>['donoFeedback'];
  donoProposal?: ComponentProps<typeof ProductionCanvas>['donoProposal'];
  scriptSelection?: { range: { start: number; end: number } } | null;
  onAttach?: ComponentProps<typeof CanvasFilesPanel>['onAttach'];
  onAgentSelection?: ComponentProps<typeof StructuredScriptEditor>['onAgentSelection'];
  onExtract?: ComponentProps<typeof StructuredScriptEditor>['onExtract'];
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const workbench = useOfficialWorkbench();
  const CanvasIcon = workbenchIcons[workbench.canvas.icon];
  const layout = useRef<HTMLDivElement>(null);
  const [panelTop, setPanelTop] = useState(112);
  const [workspaceWidth, setWorkspaceWidth] = useState(1440);
  useEffect(() => {
    if (!layout.current) return;
    const observer = new ResizeObserver(([entry]) => setWorkspaceWidth(entry.contentRect.width));
    observer.observe(layout.current);
    return () => observer.disconnect();
  }, []);
  const [documentTab, selectDocumentTab] = useState<DocumentTab | null>(null);
  const [openDocuments, setOpenDocuments] = useState<DocumentTab[]>([]);
  const [catalog, setCatalog] = useState<PluginCatalog | null>(null);
  const [workspaceLayout, setWorkspaceLayout] = useState<PluginLayout>({ workspaceId: null, width: 280 });
  const [sidebarVisible, setSidebarVisible] = useState(true);
  const [pluginDocuments, setPluginDocuments] = useState<Record<string, { entry: PluginViewEntry; documentId: string }>>({});
  const viewControllers = useRef<Record<string, PluginViewController | null>>({});
  const [viewProposal, setViewProposal] = useState<PluginCommandProposal | null>(null);
  const sessionId = ws.project?.sessionId;
  const restoredWorkspace = useRef('');
  useEffect(() => {
    let disposed = false;
    if (!sessionId) { setCatalog(null); return; }
    void getDesktopBridge()!.pluginCatalog(sessionId).then(value => {
      if (disposed) return;
      setCatalog(value);
      const active = value.workspaces.find(item => item.id === value.layout.workspaceId);
      const restore = restoredWorkspace.current !== `${sessionId}/${active?.handle || ''}`;
      restoredWorkspace.current = `${sessionId}/${active?.handle || ''}`;
      setWorkspaceLayout(active ? value.layout : { ...value.layout, workspaceId: null });
      selectDocumentTab(previous => previous?.startsWith('plugin-') && !value.views.some(view => view.handle === pluginDocuments[previous]?.entry.handle) ? null : previous);
      setOpenDocuments(previous => previous.filter(tab => !tab.startsWith('plugin-') || Boolean(pluginDocuments[tab] && value.views.some(view => view.handle === pluginDocuments[tab].entry.handle))));
      setPluginDocuments(previous => Object.fromEntries(Object.entries(previous).filter(([, item]) => value.views.some(view => view.handle === item.entry.handle))));
      if (restore && active?.definition.primary && 'builtin' in active.definition.primary) setDocumentTab(active.definition.primary.builtin);
      else if (restore && active?.definition.primary && 'view' in active.definition.primary) {
        const view = value.views.find(item => item.pluginId === (('view' in active.definition.primary && active.definition.primary.plugin) || active.pluginId) && item.id.endsWith(`/view/${'view' in active.definition.primary ? active.definition.primary.view : ''}`));
        if (view) openPlugin(view, 'workspace-main');
      }
    }).catch(cause => { if (!disposed) ws.setError(cause.message); });
    return () => { disposed = true; };
  }, [sessionId, ws.plugins]);
  useEffect(() => {
    setPluginDocuments({}); setOpenDocuments([]); selectDocumentTab(null); setViewProposal(null); setSidebarVisible(true);
  }, [sessionId]);
  const activeWorkspace = catalog?.workspaces.find(item => item.id === workspaceLayout.workspaceId);
  const secondary = activeWorkspace && catalog?.views.find(item => item.pluginId === (activeWorkspace.definition.secondary.plugin || activeWorkspace.pluginId) && item.id.endsWith(`/view/${activeWorkspace.definition.secondary.view}`));
  const openPlugin = (entry: PluginViewEntry, documentId: string) => {
    if (!ws.flush()) return;
    const existing = Object.entries(pluginDocuments).find(([, item]) => item.entry.handle === entry.handle && item.documentId === documentId);
    const key = (existing?.[0] || `plugin-${crypto.randomUUID()}`) as DocumentTab;
    setPluginDocuments(previous => ({ ...previous, [key]: { entry: { ...entry, title: documentId === 'default' || documentId.startsWith('workspace-') ? entry.title : `${entry.title} · ${documentId.slice(0, 6)}` }, documentId } })); setDocumentTab(key);
  };
  const renderPlugin = (key: string, visible: boolean) => {
    const item = pluginDocuments[key];
    return item && <PluginView ref={value => { viewControllers.current[key] = value; }} entry={item.entry} documentId={item.documentId} visible={visible} onProposal={setViewProposal} />;
  };
  const persistLayout = async (value: PluginLayout) => {
    if (!sessionId) return;
    setWorkspaceLayout(value);
    try { await getDesktopBridge()!.savePluginLayout(sessionId, value); }
    catch (cause) { ws.setError((cause as Error).message); }
  };
  const changeWorkspace = async (id: string | null) => {
    if (!ws.flush()) return;
    const next = catalog?.workspaces.find(item => item.id === id);
    await persistLayout({ workspaceId: id, width: next?.definition.secondary.width || 280 }); setSidebarVisible(true);
    if (!next) { setDocumentTab(null); return; }
    if ('builtin' in next.definition.primary) setDocumentTab(next.definition.primary.builtin);
    else {
      const viewName = next.definition.primary.view;
      const view = catalog?.views.find(item => item.pluginId === (('view' in next.definition.primary && next.definition.primary.plugin) || next.pluginId) && item.id.endsWith(`/view/${viewName}`));
      if (view) openPlugin(view, 'workspace-main');
    }
  };
  const tabs = useRef<HTMLDivElement>(null);
  const tabIndicator = useRef<HTMLSpanElement>(null);
  const indicatorMotion = useRef<Animation | null>(null);
  const addTabButton = useRef<HTMLButtonElement>(null);
  const contentMenu = useRef<HTMLDivElement>(null);
  const [contentMenuOpen, setContentMenuOpen] = useState(false);
  const setDocumentTab = (next: DocumentTab | null) => {
    if (next && !next.startsWith('plugin-') && !workbench.documents.some(item => item.id === next)) { ws.setError('当前工作台未提供这个视图'); return false; }
    if (!ws.flush()) return;
    if (next) setOpenDocuments(previous => previous.includes(next) ? previous : [...previous, next]);
    selectDocumentTab(next);
    return true;
  };
  const closeDocument = async (tab: DocumentTab) => {
    if (!ws.flush()) return;
    if (pluginDocuments[tab]) {
      try { const controller = viewControllers.current[tab]; if (controller && !await controller.close()) return; }
      catch (cause) { ws.setError((cause as Error).message); return; }
      setPluginDocuments(previous => { const next = { ...previous }; delete next[tab]; return next; });
    }
    const index = openDocuments.indexOf(tab);
    const remaining = openDocuments.filter(item => item !== tab);
    const next = documentTab === tab ? remaining[Math.max(0, index - 1)] || null : documentTab;
    if (ws.project) void getDesktopBridge()!.pluginCatalog(ws.project.sessionId).then(setCatalog).catch(cause => ws.setError(cause.message));
    setOpenDocuments(remaining);
    selectDocumentTab(next);
    requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>(`#work-tab-${next || 'canvas'}`)?.focus());
  };
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [documentTab]);
  useLayoutEffect(() => {
    const bar = tabs.current, indicator = tabIndicator.current;
    const selected = bar?.querySelector<HTMLElement>('.workspace-tab.is-active');
    if (!bar || !indicator || !selected) return;
    const previous = indicator.getBoundingClientRect();
    const previousX = previous.left - bar.getBoundingClientRect().left + bar.scrollLeft;
    indicatorMotion.current?.cancel();
    const x = selected.offsetLeft, width = selected.offsetWidth;
    indicator.style.width = `${width}px`;
    indicator.style.transform = `translateX(${x}px)`;
    if (!previous.width || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    indicatorMotion.current = indicator.animate([
      { transform: `translateX(${previousX}px) scaleX(${previous.width / width})` },
      { transform: `translateX(${x}px) scaleX(1)` },
    ], { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' });
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cancel = () => indicatorMotion.current?.cancel();
    preference.addEventListener('change', cancel);
    return () => preference.removeEventListener('change', cancel);
  }, [documentTab, openDocuments, workspaceWidth, t]);
  useEffect(() => () => indicatorMotion.current?.cancel(), []);
  useLayoutEffect(() => {
    const panel = layout.current?.querySelector(`#work-panel-${documentTab || 'canvas'}`);
    // Hidden panels keep their DOM and editing state; playback must stop on leaving.
    return () => {
      panel?.querySelectorAll<HTMLMediaElement>('video, audio').forEach(media => media.pause());
      panel?.querySelectorAll<HTMLElement>(':popover-open').forEach(popover => popover.hidePopover());
    };
  }, [documentTab]);
  useEffect(() => {
    const root = layout.current;
    if (!root) return;
    const header = root.querySelector(documentTab ? '.production-center > .production-toolbar' : '#work-panel-canvas .production-toolbar');
    const measure = () => {
      if (header) setPanelTop(Math.ceil(header.getBoundingClientRect().bottom - root.getBoundingClientRect().top + 8));
    };
    const observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    measure();
    return () => observer.disconnect();
  }, [documentTab, ws.loading]);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [assetRevision, setAssetRevision] = useState(0);
  const [title, setTitle] = useState("");
  const [mediaId, setMediaId] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const [scriptTarget, setScriptTarget] = useState<{ range: { start: number; end: number } } | null>(null);
  const projectId = useRef(ws.project?.id);
  projectId.current = ws.project?.id;
  const [selectedAssetId, setSelectedAssetId] = useState("");
  const [selectedAssetVersionId, setSelectedAssetVersionId] = useState<string>();
  const [assetNavigation, setAssetNavigation] = useState(0);
  const [shotView, setShotView] = useState<'preview' | 'generation' | 'context' | 'playbook' | 'review'>('preview');
  const [generationNodeId, setGenerationNodeId] = useState<string>();
  useLayoutEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const surface = layout.current?.querySelector<HTMLElement>(`#work-panel-${documentTab || 'canvas'} .document-body, #work-panel-${documentTab || 'canvas'} .production-canvas`);
    if (!surface) return;
    const animation = surface.animate([{ opacity: .5, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' });
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cancel = () => animation.cancel();
    preference.addEventListener('change', cancel);
    return () => { animation.cancel(); preference.removeEventListener('change', cancel); };
  }, [documentTab, shotView]);
  const shot = ws.shots.find((item) => item.id === ws.state.activeShotId);
  const selectedNode = documentTab === "shot" ? undefined : ws.workflow.nodes.find((node) => node.id === ws.state.selectedNodeId);
  const inspectedShot = selectedNode ? ws.shots.find((item) => item.id === selectedNode.shotId) : shot;
  const nodeConfig = selectedNode?.data.configId
    ? ws.state.configs[selectedNode.data.configId]
    : undefined;
  const activeConfig = ws.state.configs[ws.state.activeConfigId];
  const config = selectedNode ? nodeConfig : (inspectedShot ? activeConfig?.shotId === inspectedShot.id ? activeConfig : ws.configFor(inspectedShot.id) : undefined);
  const generationNodes = config ? ws.workflow.nodes.filter(node => node.type === 'media' && node.shotId === inspectedShot?.id && node.data.configId === config.id) : [];
  const generationNode = generationNodes.find(node => node.id === generationNodeId) || (generationNodes.length === 1 ? generationNodes[0] : undefined);
  useEffect(() => {
    if (!ws.loading)
      ws.patch({ view: "canvas", module: "production" });
  }, [ws.loading, ws.patch]);
  useEffect(() => {
    selectDocumentTab(null);
    setOpenDocuments([]);
    setCreateOpen(false);
    setShotView('preview'); setGenerationNodeId(undefined);
  }, [ws.project?.id]);
  useEffect(() => {
    if (!ws.resourceRequest || ['agent', 'tasks'].includes(ws.resourceRequest.kind)) return;
    const { id, kind, jobId, versionId } = ws.resourceRequest;
    if (kind === 'review') {
      if (id) ws.openShot(id);
      setDocumentTab('shot'); setShotView('review'); setGenerationNodeId(undefined);
      ws.patch({ inspectorOpen: false, resourcesOpen: false, focus: false });
    } else if (kind === 'delivery') {
      setDocumentTab('delivery');
      ws.patch({ focus: false });
    } else if (kind === 'new-shot') {
      setCreateOpen(true);
    } else if (kind === 'canvas') {
      setDocumentTab(null);
      ws.patch({ resourcesOpen: false });
    } else if (kind === 'shot' || kind === 'properties') {
      if (id) ws.openShot(id);
      if (jobId) ws.patch(previous => ({ ...previous, previews: { ...previous.previews, [id]: jobId } }));
      setDocumentTab('shot'); setShotView(kind === 'properties' ? 'generation' : 'preview'); setGenerationNodeId(undefined);

      ws.patch({ inspectorOpen: false, resourcesOpen: false });
    } else if (kind === 'files' || kind === 'shots') {
      setDocumentTab(null);
      ws.patch({ resourcesOpen: true, inspectorOpen: false, resourceTab: kind === 'files' ? 'assets' : 'shots' });
    } else if (kind === 'storyboard') {
      setDocumentTab('storyboard');
      ws.patch({ resourcesOpen: false, inspectorOpen: false, focus: false });
    } else if (kind === 'image-generator') {
      setDocumentTab('image-generator');
      ws.patch({ resourceTab: 'assets' });
    } else if (kind === 'script') {
      setScriptTarget(null); setDocumentTab('script');
      ws.patch({ resourcesOpen: false, inspectorOpen: false });
    } else if (kind === "media") {
      setMediaId(id);
      setDocumentTab("media");
    } else {
      setSelectedAssetId(id); setSelectedAssetVersionId(versionId); setAssetNavigation(value => value + 1);
      setDocumentTab("assets");
    }
    ws.setResourceRequest(null);
  }, [ws.resourceRequest, ws.setResourceRequest]);
  useEffect(() => {
    setTitle(inspectedShot?.title || "");
  }, [inspectedShot?.id, inspectedShot?.title]);
  useEffect(() => {
    if (createOpen) {
      dialog.current?.showModal();
      dialog.current?.querySelector<HTMLInputElement>('input[required]')?.focus();
    }
    else dialog.current?.close();
  }, [createOpen]);
  useEffect(() => {
    const close = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) settleWorkspaceTransition();
      if (document.fullscreenElement || document.querySelector('.agent-workspace.conversation-fullscreen, [data-dono-floating-open="true"]')) return;
      if (
        event.key === "Escape" &&
        !document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') &&
        !Array.from(document.querySelectorAll<HTMLElement>('[role="menu"]')).some(menu => menu.getClientRects().length) &&
        documentTab
      ) {
        if (layout.current?.closest('.work-expanded')) ws.patch({ focus: false });
        else setDocumentTab(null);
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [documentTab, ws.state.focus, ws.patch]);
  const refreshAssets = useCallback(() => {
    setAssetRevision((value) => value + 1);
    void ws.refresh();
  }, [ws.refresh]);
  const chooseShot = (item: LocalShot) => {
    if (!ws.flush()) return;
    ws.openShot(item.id);
    setDocumentTab("shot"); setShotView("preview"); setGenerationNodeId(undefined);
    ws.patch({ inspectorOpen: false, resourcesOpen: false });
  };
  const createShot = async () => {
    if (!ws.project || !newTitle.trim() || busy || !ws.flush()) return;
    setBusy(true);
    try {
      const created = await getDesktopBridge()!.createShot(
        ws.project.sessionId,
        { title: newTitle },
      );
      await ws.refresh();
      ws.openShot(created.id);
        setDocumentTab("shot"); setShotView("generation"); setGenerationNodeId(undefined);
      ws.patch({ inspectorOpen: false, resourcesOpen: false });
      ws.patch((previous) => ({
        ...previous,
        descriptions: {
          ...previous.descriptions,
          [created.id]: newDescription,
        },
      }));
      ws.updateConfig(ws.configFor(created.id), { prompt: newDescription });
      setCreateOpen(false);
      setNewTitle("");
      setNewDescription("");
    } catch {
      ws.setError("创建镜头失败，请检查名称或项目状态");
    } finally {
      setBusy(false);
    }
  };
  const rename = async () => {
    if (!ws.project || !inspectedShot || !title.trim()) return;
    setBusy(true);
    try {
      await getDesktopBridge()!.renameShot(
        ws.project.sessionId,
        inspectedShot.id,
        title,
      );
      await ws.refresh();
    } catch {
      ws.setError("镜头名称保存失败");
    } finally {
      setBusy(false);
    }
  };
  const importScript = async (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files?.[0];
    event.target.value = "";
    if (!selected) return;
    const owner = projectId.current;
    if (!/\.(txt|md)$/i.test(selected.name) || selected.size > 800000) {
      ws.setError("仅支持小于 800 KB 的 TXT / MD");
      return;
    }
    try {
      const content = await selected.text();
      if (projectId.current !== owner) return;
      if (content.length > 200000) throw new Error();
      ws.patch({ script: content, fileName: selected.name, scriptRanges: {} });
    } catch {
      ws.setError("剧本读取失败或超过 20 万字符");
    }
  };
  const openScriptRange = (range: { start: number; end: number }) => {
    setDocumentTab('script');
    setScriptTarget({ range });
  };
  const openNodeShot = (node: LocalWorkflowNode, view: typeof shotView = 'preview') => {
    if (!node.shotId || !ws.flush()) return;
    ws.openShot(node.shotId, node.data.configId || undefined);
    setDocumentTab("shot"); setShotView(view); setGenerationNodeId(node.id);
    ws.patch({ inspectorOpen: false, resourcesOpen: false });
  };
  const filtered = ws.shots.filter(
    (item) =>
      `${item.shotNumber} ${item.title}`
        .toLowerCase()
        .includes(ws.state.search.toLowerCase()) &&
      (ws.state.shotFilter === "all" || item.status === ws.state.shotFilter),
  );
  useEffect(() => { if (scriptSelection) { setScriptTarget(scriptSelection); setDocumentTab("script"); } }, [scriptSelection]);
  const media = ws.media.find((item) => item.id === mediaId);
  const resourceOpen = ws.state.resourcesOpen && !documentTab && ['shots', 'assets'].includes(ws.state.resourceTab);
  const currentView: CanvasWorkspaceView = documentTab
    ? documentTab === 'storyboard' ? 'preview' : documentTab === 'script' ? 'script' : documentTab === 'shot' ? 'preview'
      : ['assets', 'media', 'image-generator'].includes(documentTab) ? 'files' : null
    : resourceOpen ? ws.state.resourceTab === 'shots' ? 'preview' : ws.state.resourceTab === 'assets' ? 'files' : 'script' : 'canvas';
  useEffect(() => { onViewChange?.(currentView); }, [currentView, onViewChange]);
  useEffect(() => {
    const closePanel = (event: KeyboardEvent) => {
      if (document.fullscreenElement || document.querySelector('.agent-workspace.conversation-fullscreen, [data-dono-floating-open="true"]')) return;
      if (event.key !== 'Escape' || event.defaultPrevented || documentTab || document.querySelector('dialog[open], details[open], :popover-open') ||
          [...document.querySelectorAll<HTMLElement>('[role="menu"]')].some(menu => menu.getClientRects().length)) return;
      if (resourceOpen) {
        event.preventDefault(); event.stopPropagation();
        ws.patch({ resourcesOpen: false, inspectorOpen: false });
      }
    };
    window.addEventListener('keydown', closePanel, true);
    return () => window.removeEventListener('keydown', closePanel, true);
  }, [documentTab, resourceOpen, ws.patch]);
  const resourcesMax = Math.max(0, Math.min(360, workspaceWidth - 20));
  const resourceWidth = Math.min(ws.state.panelSizes.resources, resourcesMax);
  const resize = (value: number) => { if (value === 0) ws.patch({ resourcesOpen: false }); else ws.patch(previous => ({ ...previous, panelSizes: { ...previous.panelSizes, resources: value } })); };
  const documentRenderers: Record<BuiltinDocumentTab, { render: () => ReactNode }> = {
    'script': { render: () => ((
                <>
                  <input
                    hidden
                    ref={file}
                    type="file"
                    accept=".txt,.md"
                    onChange={(event) => void importScript(event)}
                  />
                  <StructuredScriptEditor onImport={() => file.current?.click()} focusRange={scriptTarget} shotId={inspectedShot?.id} onAgentSelection={onAgentSelection} onExtract={onExtract} />
                </>
              )) },
    'storyboard': { render: () => (<Storyboard onCreate={() => setCreateOpen(true)} onClose={() => setDocumentTab(null)} />) },
    'shot': { render: () => ((inspectedShot ? <section className="shot-workspace" aria-label={t("镜头制作")}>
                <div className="shot-workspace-navigation">
                  <nav className="shot-workspace-tabs" role="tablist" aria-label={t("镜头制作内容")} onKeyDown={event => {
                    const views = ['preview', 'generation', 'review'] as const;
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                    event.preventDefault();
                    if (!ws.flush()) return;
                    const current = views.findIndex(view => view === shotView);
                    const index = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1
                      : (Math.max(0, current) + (event.key === 'ArrowLeft' ? -1 : 1) + views.length) % views.length;
                    setShotView(views[index]);
                    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index]?.focus();
                  }}>
                    {(['preview', 'generation', 'review'] as const).map(view => <button key={view} role="tab" title={view === 'generation' ? t("管理生成方案与完整输入") : undefined}
                      aria-selected={shotView === view} aria-controls="shot-workspace-panel"
                      tabIndex={shotView === view || (view === 'preview' && ['context', 'playbook'].includes(shotView)) ? 0 : -1}
                      onClick={() => { if (ws.flush()) setShotView(view); }}>
                      {t({ preview: '预览', generation: '生成', review: '审核' }[view])}
                    </button>)}
                  </nav>
                  <div className="shot-workspace-tools" role="group" aria-label={t("镜头资料与复用")}>
                    {(['context', 'playbook'] as const).map(view => <button key={view} type="button" aria-pressed={shotView === view}
                      aria-controls="shot-workspace-panel" onClick={() => { if (ws.flush()) setShotView(view); }}>
                      {t({ context: '资料快照', playbook: '设定复用' }[view])}
                    </button>)}
                  </div>
                </div>
                <div id="shot-workspace-panel" className="shot-workspace-content" role={['context', 'playbook'].includes(shotView) ? 'group' : 'tabpanel'} aria-label={t({ preview: '预览', generation: '生成设置', context: '制作资料快照', playbook: '设定复用', review: '审核' }[shotView])}>{shotView === 'preview' ? <VersionViewer key={`${ws.project?.id}:${inspectedShot.id}:preview`} shot={inspectedShot} /> : shotView === 'review' ? <div className="shot-review-pane"><VersionViewer key={`${ws.project?.id}:${inspectedShot.id}:review`} shot={inspectedShot} review /><ReviewInspector shot={inspectedShot} onReturn={() => setShotView('preview')} /></div> : shotView === 'generation' ? <div className="shot-making-pane"><h2>{t("生成设置")}</h2>
                <details className="shot-properties">
                  <summary>{t("镜头简报")}</summary>
                  <label>
                    {t("名称")}<div className="inline-field">
                      <input
                        aria-label={t("镜头名称")}
                        value={title}
                        maxLength={120}
                        onChange={(event) => setTitle(event.target.value)}
                      />
                      <button
                        aria-label={t("保存镜头名称")}
                        title={t("保存镜头名称")}
                        disabled={
                          busy || title === inspectedShot.title || !title.trim()
                        }
                        onClick={() => void rename()}
                      >
                        <Check size={16} />
                      </button>
                    </div>
                  </label>
                  <label>
                    {t("镜头描述")}<textarea
                      aria-label={t("镜头描述")}
                      rows={4}
                      maxLength={4000}
                      value={ws.state.descriptions[inspectedShot.id] || ""}
                      onChange={(event) =>
                        ws.patch((previous) => ({
                          ...previous,
                          descriptions: {
                            ...previous.descriptions,
                            [inspectedShot.id]: event.target.value,
                          },
                        }))
                      }
                    />
                  </label>
                  {ws.state.scriptRanges[inspectedShot.id] && <div className="script-range-summary">
                    <span>{t("剧本关联")}</span>
                    <p>{ws.state.script.slice(ws.state.scriptRanges[inspectedShot.id].start, ws.state.scriptRanges[inspectedShot.id].end)}</p>
                    <button type="button" onClick={() => openScriptRange(ws.state.scriptRanges[inspectedShot.id])}>{t("回到剧本位置")}<ArrowRight size={13} /></button>
                  </div>}
                </details>
                  {inspectedShot && (
                    <div className="config-selector">
                      <select
                        aria-label={t("生成类型")}
                        value={config?.kind || "video"}
                        onChange={(event) => {
                          const next = ws.configFor(
                            inspectedShot.id,
                            event.target.value as "image" | "video" | "audio",
                          );
                          ws.updateConfig(next, {});
                          ws.openShot(inspectedShot.id, next.id);
                        }}
                      >
                        <option value="video">{t("视频")}</option>
                        <option value="image">{t("图片首帧")}</option>
                        {config?.kind === 'audio' && <option value="audio">{t("配音")}</option>}
                      </select>
                      <select
                        aria-label={t("当前方案")}
                        value={config?.id || ""}
                        onChange={(event) =>
                          ws.openShot(inspectedShot.id, event.target.value)
                        }
                      >
                        {Object.values({
                          ...ws.state.configs,
                          ...(config ? { [config.id]: config } : {}),
                        })
                          .filter((item) => item.shotId === inspectedShot.id)
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.name}
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  {config ? (
                    <GenerationInspector
                      key={`${ws.project?.sessionId}:${config.id}:${assetRevision}`}
                      config={config}
                      nodeId={generationNode?.id}
                    />
                  ) : (
                    <p className="workbench-empty">
                      {selectedNode
                        ? selectedNode.data.referenceVersionId || selectedNode.data.mediaArtifactId ? t("本地素材已保存在当前项目") : t("选择镜头后配置生成节点")
                        : t("请选择镜头或生成节点")}
                    </p>
                  )}
                </div> : shotView === 'context' ? <div className="shot-making-pane"><ProductionContext shotId={inspectedShot.id} configId={config?.id} nodeId={generationNode?.id} /></div> : <div className="shot-making-pane"><PlaybookPanel shotId={inspectedShot.id} config={config} /></div>}</div>
              </section> : <p className="workbench-empty">{t("选择镜头查看制作结果")}</p>)) },
    'assets': { render: () => ((
                ws.project && selectedAssetId ? <AssetDetail key={`${ws.project.sessionId}:${selectedAssetId}:${selectedAssetVersionId || ''}:${assetNavigation}`} assetId={selectedAssetId} initialVersionId={selectedAssetVersionId}
                  onBack={() => setSelectedAssetId('')} onChanged={refreshAssets}
                  onOpenShot={(id) => { if (ws.flush()) { ws.openShot(id); setDocumentTab('shot'); setShotView('preview'); setGenerationNodeId(undefined); ws.patch({ inspectorOpen: false, resourcesOpen: false }); } }} /> : ws.project ? (
                  <AssetContinuityPanel
                    key={`${ws.project.sessionId}:${shot?.id || 'project'}`}
                    sessionId={ws.project.sessionId}
                    shotId={shot?.id || null}
                    onAssetsChanged={refreshAssets}
                  />
                ) : (
                  <p className="workbench-empty">{t("请选择镜头")}</p>
                )
              )) },
    'media': { render: () => ((
                <>
                  <div className="document-actions">
                    <button
                      disabled={!ws.project || busy}
                      onClick={async () => {
                        if (!ws.project) return;
                        setBusy(true);
                        try {
                          await getDesktopBridge()!.importMedia(
                            ws.project.sessionId,
                          );
                          await ws.refresh();
                        } catch {
                          ws.setError("媒体导入失败");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      <Upload size={15} />
                      {t("导入视频")}</button>
                  </div>
                  {media?.previewUrl && (
                    <video
                      className="media-detail-video"
                      key={media.previewUrl}
                      controls
                      src={media.previewUrl}
                    />
                  )}
                  <div className="media-directory">
                    {ws.media.map((item) => (
                      <button key={item.id} onClick={() => setMediaId(item.id)}>
                        <Film size={18} />
                        <span>
                          {item.name}
                          <small>
                            {item.width} × {item.height} ·{" "}
                            {item.status === "ready"
                              ? t("可预览")
                              : item.status === "failed"
                                ? t("代理失败")
                                : t("代理处理中")}
                          </small>
                        </span>
                      </button>
                    ))}
                  </div>
                </>
              )) },
    'image-generator': { render: () => (ws.project ? <ProjectImageGenerator sessionId={ws.project.sessionId} onFilesChanged={refreshAssets} /> : null) },
    'delivery': { render: () => (<DeliveryPanel onOpenShot={(id, review) => { if (!ws.flush()) return; ws.openShot(id); setGenerationNodeId(undefined); setShotView(review ? 'review' : 'preview'); ws.patch({ inspectorOpen: false, resourcesOpen: false, focus: false }); setDocumentTab('shot'); }} />) },
  };
  const builtinProviders: Record<string, {title:string;menuTitle?:string;Icon:typeof FileText;render:()=>ReactNode}> = Object.fromEntries(workbench.documents.map(item => [item.id, {
    ...documentRenderers[item.id], title: item.id === 'shot' && inspectedShot ? `${inspectedShot.shotNumber} · ${inspectedShot.title}` : t(item.title),
    menuTitle: item.menuTitle ? t(item.menuTitle) : undefined, Icon: workbenchIcons[item.icon],
  }]));
  const titleOf = (tab: DocumentTab) => pluginDocuments[tab]?.entry.title || builtinProviders[tab as BuiltinDocumentTab]?.title || t('插件视图');
  const documentTitle = documentTab ? titleOf(documentTab) : null;
  const contextTitle = documentTitle || t(workbench.canvas.title);
  const toolbarContext = (<div className="production-context">
    <strong title={contextTitle} role={documentTab === 'delivery' ? 'heading' : undefined} aria-level={documentTab === 'delivery' ? 1 : undefined}>{contextTitle}</strong>
    {documentTab !== 'script' && <button className="production-cut-context" aria-label={t("设置当前成片范围")} onClick={() => { if (ws.flush()) setDocumentTab('delivery'); }}><Clapperboard size={15} aria-hidden="true" /><span>{ws.state.currentCut === null ? t("成片范围未确定") : t("当前成片 {{value0}} 镜", { value0: ws.cutShots.length })}{inspectedShot && ws.state.currentCut && !ws.state.currentCut.includes(inspectedShot.id) ? t(" · 当前镜头在范围外") : ''}</span></button>}
  </div>);
  const toolbarActions = (<div className="production-tools">
    {!documentTab && <button type="button" aria-label={t("打开项目文件")} title={t("项目文件")} aria-pressed={resourceOpen && ws.state.resourceTab === 'assets'} disabled={!ws.project} onClick={() => {
      if (!ws.flush()) return;
      transitionWorkspace(() => {
        if (resourceOpen && ws.state.resourceTab === 'assets') ws.patch({ resourcesOpen: false });
        else ws.setResourceRequest({ id: '', kind: 'files' });
      });
    }}><FolderOpen size={16} aria-hidden="true" /></button>}
    {(!documentTab || documentTab === 'shot') && <>
      <div className="production-delivery-actions" role="group" aria-label={t("审核与导出")}>
        <button disabled={!inspectedShot} aria-label={t("审核当前镜头")} title={t("审核当前镜头")} onClick={() => { if (!inspectedShot || !ws.flush()) return; ws.openShot(inspectedShot.id, config?.id); setDocumentTab('shot'); setShotView('review'); setGenerationNodeId(selectedNode?.id); ws.patch({ inspectorOpen: false, resourcesOpen: false, focus: false }); }}><Check size={16} /><span>{t("审核")}</span></button>
        <button disabled={!ws.project} aria-label={t("打开导出清单")} title={t("导出清单")} onClick={() => { if (!ws.flush()) return; setDocumentTab('delivery'); ws.patch({ focus: false }); }}><Download size={16} /><span>{t("导出")}</span></button>
      </div>
    </>}
    {documentTab === 'shot' && onAgentShot && <button aria-label={t("将当前镜头交给 Dono")} title={t("交给 Dono")} disabled={!inspectedShot} onClick={() => { if (inspectedShot) onAgentShot(inspectedShot.id); }}><MessageSquare size={16} /></button>}
    {headerActions}
  </div>);
  return (
    <div
      ref={layout}
      style={{ '--creation-panel-top': `${panelTop}px`, '--resource-width': `${resourceWidth}px` } as CSSProperties}
      className={`production-layout unified-canvas ${documentTab ? 'document-active' : ''} ${resourceOpen ? "has-resources" : ""}`}
    >
      {resourceOpen && (
        <aside className="resource-panel">
          <header>
            <strong>{t(ws.state.resourceTab === "assets" ? "项目文件" : "镜头")}</strong>
            <button
              title={t("收起资源")}
              aria-label={t("收起资源")}
              onClick={() => ws.patch({ resourcesOpen: false })}
            >
              <PanelLeft size={16} />
            </button>
          </header>
          {ws.state.resourceTab === "shots" ? (
            <>
              <label className="workbench-search">
                <Search size={14} />
                <input
                  aria-label={t("搜索镜头")}
                  placeholder={t("搜索镜头")}
                  value={ws.state.search}
                  onChange={(event) => ws.patch({ search: event.target.value })}
                />
              </label>
              <select
                aria-label={t("镜头状态筛选")}
                value={ws.state.shotFilter}
                onChange={(event) =>
                  ws.patch({ shotFilter: event.target.value })
                }
              >
                <option value="all">{t("全部状态")}</option>
                {Object.entries(shotStatusLabels).map(([key, label]) => (
                  <option key={key} value={key}>
                    {t(label)}
                  </option>
                ))}
              </select>
              <div className="shot-directory">
                {filtered.map((item) => {
                  const selected = ws.media.find(
                    (media) =>
                      media.artifact_shot_id === item.id &&
                      media.artifact_selected_at,
                  );
                  const running = ws.jobs.some(
                    (job) => job.shotId === item.id && isActiveJob(job),
                  );
                  return (
                    <button
                      key={item.id} draggable onDragStart={event => startObjectReferenceDrag(event.dataTransfer, ws.project!.sessionId, [{ projectId: ws.project!.id, kind: 'shot', id: item.id }])}
                      className={shot?.id === item.id ? "selected" : ""}
                      onClick={() => chooseShot(item)}
                    >
                      <span className="shot-thumbnail">
                        {selected?.previewUrl ? (
                          <video
                            muted
                            preload="metadata"
                            src={selected.previewUrl}
                          />
                        ) : (
                          <Film size={19} />
                        )}
                      </span>
                      <span>
                        <strong>
                          {item.shotNumber} · {item.title}
                        </strong>
                        <small>
                          {running ? t("生成中 · ") : ""}
                          {t(shotStatusLabels[item.status])}
                        </small>
                      </span>
                    </button>
                  );
                })}
                {!filtered.length && (
                  <p className="workbench-empty">
                    {ws.shots.length ? t("无匹配镜头") : t("暂无镜头")}
                  </p>
                )}
              </div>
              <button
                className="new-shot"
                disabled={!ws.project || ws.loading}
                onClick={() => setCreateOpen(true)}
              >
                <Plus size={16} />
                {t("新建镜头")}</button>
            </>
          ) : (
            <>
              <CanvasFilesPanel key={ws.project?.sessionId} onClose={() => ws.patch({ resourcesOpen: false })} onAttach={onAttach} />
              <button className="generate-project-image" onClick={() => setDocumentTab("image-generator")}>
                <ImageIcon size={15} aria-hidden="true" />{t("生成项目图片")}</button>
            </>
          )}
        </aside>
      )}
      {resourceOpen && <WorkspaceResizer label={t("资源栏宽度")} value={resourceWidth} min={0} max={resourcesMax} style={{ left: resourceWidth + 9 }} onChange={(value) => resize(value)} />}
      <div className="plugin-workspace-shell">
        <div className="plugin-workspace-body">
      <section className="production-center">
        <div ref={tabs} className="workspace-tabs" role="tablist" aria-label={t("工作区标签")} onKeyDown={event => {
          if (!(event.target as HTMLElement).closest('[role="tab"]')) return;
          if (event.key === 'Delete' && documentTab) { event.preventDefault(); closeDocument(documentTab); return; }
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const items: (DocumentTab | null)[] = [null, ...openDocuments];
          const index = items.indexOf(documentTab);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
            : (index + (event.key === 'ArrowLeft' ? -1 : 1) + items.length) % items.length;
          setDocumentTab(items[next]);
          requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
        }}>
          <span ref={tabIndicator} className="workspace-tab-indicator" aria-hidden="true" />
          {([null, ...openDocuments] as (DocumentTab | null)[]).map(tab => {
            const key = tab || 'canvas';
            const label = tab ? titleOf(tab) : t(workbench.canvas.title);
            const Icon = tab ? builtinProviders[tab as BuiltinDocumentTab]?.Icon || FileText : CanvasIcon;
            return <div key={key} className={`workspace-tab${documentTab === tab ? ' is-active' : ''}`} role="presentation">
              <button type="button" id={`work-tab-${key}`} role="tab" aria-selected={documentTab === tab}
                aria-controls={`work-panel-${key}`} tabIndex={documentTab === tab ? 0 : -1} title={label}
                onClick={() => setDocumentTab(tab)}><Icon size={14} aria-hidden="true" /><span>{label}</span></button>
              {tab && <button type="button" className="workspace-tab-close" aria-label={t('关闭标签：{{value0}}', { value0: label })}
                title={t('关闭标签：{{value0}}', { value0: label })} onClick={() => closeDocument(tab)}><X size={13} aria-hidden="true" /></button>}
            </div>;
          })}
          <button ref={addTabButton} type="button" className="workspace-add-tab" popoverTarget="workspace-content-menu"
            aria-label={t('打开工作内容')} title={t('打开工作内容')} aria-haspopup="menu" aria-expanded={contentMenuOpen}
            aria-controls="workspace-content-menu" onClick={event => {
              event.preventDefault();
              const menu = contentMenu.current;
              menu?.togglePopover();
              if (menu?.matches(':popover-open')) menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
            }} onKeyDown={event => {
              if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
              event.preventDefault();
              contentMenu.current?.showPopover();
              const items = contentMenu.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
              (event.key === 'ArrowUp' ? items?.[items.length - 1] : items?.[0])?.focus();
            }}><Plus size={16} aria-hidden="true" /></button>
        </div>
        <div ref={contentMenu} id="workspace-content-menu" popover="auto" role="menu" className="workspace-content-menu"
          aria-label={t('选择工作内容')} onToggle={event => {
            setContentMenuOpen(event.newState === 'open');
          }} onKeyDown={event => {
            event.stopPropagation();
            if (event.key === 'Escape' || event.key === 'Tab') {
              if (event.key === 'Escape') event.preventDefault();
              contentMenu.current?.hidePopover(); addTabButton.current?.focus();
              return;
            }
            if (event.target instanceof HTMLSelectElement || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), select:not(:disabled)'));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}>
          {([{ tab: null, label: t(workbench.canvas.title), Icon: CanvasIcon }, ...Object.entries(builtinProviders).map(([tab, item]) => ({ tab: tab as DocumentTab, label: item.menuTitle || item.title, Icon: item.Icon }))]).map(({tab, label, Icon}) => <button key={tab || 'canvas'} type="button" role="menuitem"
            aria-label={t(label)} disabled={tab === 'shot' && !inspectedShot} onClick={() => {
              if (!setDocumentTab(tab)) return;
              contentMenu.current?.hidePopover();
              requestAnimationFrame(() => tabs.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus());
            }}><Icon size={15} aria-hidden="true" /><span>{t(label)}</span>
            {(tab === null || openDocuments.includes(tab)) && <small>{t('已打开')}</small>}
            {documentTab === tab && <Check size={14} aria-hidden="true" />}
          </button>)}
          <div className="workspace-layout-options">
          {Boolean(catalog?.workspaces.length) && <label>{t('工作区')}<select aria-label={t('选择工作区')} value={workspaceLayout.workspaceId || ''} onChange={event => { void changeWorkspace(event.target.value || null); contentMenu.current?.hidePopover(); }}>
            <option value="">{t('默认工作区')}</option>
            {catalog?.workspaces.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>}
          {workspaceLayout.workspaceId && <button onClick={() => { void changeWorkspace(null); contentMenu.current?.hidePopover(); }}>{t('恢复默认工作区')}</button>}
          {secondary && <button aria-pressed={sidebarVisible} onClick={() => { setSidebarVisible(value => !value); contentMenu.current?.hidePopover(); }}>{t(sidebarVisible ? '隐藏辅助视图' : '显示辅助视图')}</button>}
          </div>
          {catalog?.views.map(view => <button key={view.id} type="button" role="menuitem" onClick={() => { openPlugin(view, 'default'); contentMenu.current?.hidePopover(); }}><FileText size={15} /><span>{view.title}</span></button>)}
          {catalog?.views.map(view => <button key={`${view.id}/new`} type="button" role="menuitem" onClick={() => { openPlugin(view, crypto.randomUUID()); contentMenu.current?.hidePopover(); }}><Plus size={15} /><span>{t('新建文档：{{value0}}', { value0: view.title })}</span></button>)}
          {catalog?.documents.filter(item => item.documentId !== 'default' && !item.documentId.startsWith('workspace-')).map(item => {
            const view = catalog.views.find(view => view.id === item.viewId);
            return view && <button key={`${view.id}/${item.documentId}`} type="button" role="menuitem" onClick={() => { openPlugin(view, item.documentId); contentMenu.current?.hidePopover(); }}><FolderOpen size={15} /><span>{t('重新打开文档：{{value0}}', { value0: `${view.title} · ${item.documentId.slice(0, 6)}` })}</span></button>;
          })}
        </div>
        {documentTab && <header className={`production-toolbar agent-work-heading${documentTab === 'storyboard' ? ' storyboard-workspace-heading' : documentTab === 'delivery' ? ' delivery-workspace-heading' : ''}`}>{toolbarContext}{toolbarActions}</header>}
        {openDocuments.map(panelTab => {
          return <section key={panelTab} id={`work-panel-${panelTab}`} role="tabpanel" aria-labelledby={`work-tab-${panelTab}`}
            className="workspace-document" hidden={panelTab !== documentTab} inert={panelTab !== documentTab}
            data-document-open={panelTab === documentTab ? '' : undefined}>
            <div className={`document-body${panelTab === 'script' ? ' script-document-body' : panelTab === 'storyboard' ? ' storyboard-document-body' : panelTab === 'delivery' ? ' delivery-document-body' : ''}`}>
              {pluginDocuments[panelTab] ? renderPlugin(panelTab, panelTab === documentTab) : builtinProviders[panelTab as BuiltinDocumentTab]?.render()}
            </div>
          </section>;
        })}
        <section id="work-panel-canvas" role="tabpanel" aria-labelledby="work-tab-canvas" className="workspace-canvas-panel"
          hidden={documentTab !== null} inert={documentTab !== null}>
          <ProductionCanvas key={ws.project?.sessionId} onOpenShot={openNodeShot}
            donoFeedback={donoFeedback} donoProposal={donoProposal} toolbarContext={toolbarContext} toolbarActions={toolbarActions} />
        </section>

      </section>
      {secondary && <aside className="plugin-workspace-secondary" hidden={!sidebarVisible} style={{ width: Math.min(workspaceLayout.width, Math.max(220, workspaceWidth * .4)) }} aria-label={secondary.title}>
        <WorkspaceResizer label={t('辅助视图宽度')} value={workspaceLayout.width} min={220} max={Math.min(480, Math.max(220, workspaceWidth * .4))} reverse onChange={width => void persistLayout({ ...workspaceLayout, width })} />
        <header>{secondary.title}</header>
        <PluginView key={`${ws.project?.sessionId}/${secondary.handle}`} entry={secondary} documentId="workspace-sidebar" visible={sidebarVisible} onProposal={setViewProposal} />
      </aside>}
        </div>
      </div>
      {viewProposal && <dialog ref={element => { if (element && !element.open) element.showModal(); }} className="plugin-command-overlay" aria-label={t('插件命令预览')} onCancel={() => setViewProposal(null)}><h2>{viewProposal.title}</h2><p>{viewProposal.summary.join('；')}</p>
        <button onClick={() => setViewProposal(null)}>{t('取消')}</button><button onClick={async () => {
          try { await getDesktopBridge()!.applyPluginCommand(ws.project!.sessionId, viewProposal.proposalId); setViewProposal(null); await ws.refresh(); }
          catch (cause) { ws.setError((cause as Error).message); }
        }}>{t('应用修改')}</button></dialog>}
      <dialog
        ref={dialog}
        className="workbench-dialog create-shot-dialog"
        aria-label={t("新建镜头")}
        onCancel={() => setCreateOpen(false)}
        onClose={() => setCreateOpen(false)}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void createShot();
          }}
        >
          <header>
            <h2>{t("新建镜头")}</h2>
            <button
              type="button"
              aria-label={t("关闭新建镜头")}
              title={t("关闭")}
              onClick={() => setCreateOpen(false)}
            >
              <X size={18} />
            </button>
          </header>
          <div className="dialog-body">
            <label className="field-group">
              {t("名称")}<input
                autoFocus
                required
                maxLength={120}
                value={newTitle}
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </label>
            <label className="field-group">
              {t("镜头描述")}<textarea
                rows={5}
                maxLength={4000}
                value={newDescription}
                onChange={(event) => setNewDescription(event.target.value)}
              />
            </label>
          </div>
          <footer>
            <button type="button" onClick={() => setCreateOpen(false)}>
              {t("取消")}</button>
            <button
              className="primary"
              type="submit"
              disabled={busy || !newTitle.trim()}
            >
              <Plus size={15} />
              {t("创建镜头")}</button>
          </footer>
        </form>
      </dialog>
    </div>
  );
}

function ReviewInspector({ shot, onReturn }: { shot: LocalShot; onReturn: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = ws.media.find(item => item.artifact_shot_id === shot.id && item.artifact_selected_at);
  const waiting = ws.cutShots.filter(item => item.status === 'review');
  const next = waiting.find(item => item.id !== shot.id);
  useEffect(() => setError(''), [shot.id]);
  const update = async (status: 'approved' | 'changes_requested' | 'review') => {
    if (!ws.project || busy || !ws.flush()) return;
    setBusy(true); setError('');
    try {
      await getDesktopBridge()!.updateShotStatus(ws.project.sessionId, shot.id, status);
      await ws.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
        : '审核保存失败，请确认采用产物与参考有效');
    } finally { setBusy(false); }
  };
  return <section className="review-inspector" aria-label={t("镜头审核")} aria-busy={busy}>
    <header className="review-heading"><small>{shot.shotNumber} {t("· 镜头审核")}</small><strong>{shot.title}</strong></header>
    <div className="review-state-banner" data-status={shot.status}><Check size={20} aria-hidden="true" /><div><small>{t("审核结果")}</small><strong>{t(shotStatusLabels[shot.status])}</strong></div></div>
    <div className="review-adopted"><span>{t("审核采用版本")}</span><strong>{selected?.name || t("尚未采用视频产物")}</strong>
      <small>{selected ? selected.status === 'ready' ? t("{{value0}} × {{value1}} · {{value2}} 秒 · 已就绪", { value0: selected.width, value1: selected.height, value2: selected.duration.toFixed(1) }) : selected.status === 'failed' ? t("视频预览准备失败，请返回制作区处理") : t("视频预览准备中") : t("先在制作区采用一个真实视频，再提交审核")}</small>
    </div>
    <div className="field-group review-notes"><label htmlFor="review-note">{t("审核意见")}</label><textarea id="review-note" aria-describedby="review-note-hint" rows={6} maxLength={4000} value={ws.state.reviewNotes[shot.id] || ''}
      onChange={event => ws.patch(previous => ({ ...previous, reviewNotes: { ...previous.reviewNotes, [shot.id]: event.target.value } }))} />
      <small id="review-note-hint">{t("随项目自动保存，可在导出清单查看。")}</small>
    </div>
    {error && <p className="review-error" role="alert">{t(error)}</p>}
    <div className="review-decision-actions"><button className="primary" disabled={!selected || selected.status !== 'ready' || busy}
      onClick={() => void update(shot.status === 'approved' ? 'review' : 'approved')}><Check size={16} aria-hidden="true" />{busy ? t("保存审核结果…") : shot.status === 'approved' ? t("重新打开审核") : t("审核通过")}</button>
      <button disabled={busy} onClick={() => void update('changes_requested')}>{t("退回修改")}</button></div>
    <div className="review-queue-next"><span>{t("当前成片待审核")}<strong>{waiting.length}</strong> {t("镜")}</span><button disabled={!next || busy} onClick={() => {
      if (!next || !ws.flush()) return;
      ws.openShot(next.id); ws.setResourceRequest({ id: next.id, kind: 'review' });
    }}>{t("下一待审核镜头")}<ArrowRight size={14} aria-hidden="true" /></button></div>
    <button className="review-back" disabled={busy} onClick={onReturn}>{t("返回属性")}<ArrowRight size={15} aria-hidden="true" /></button>
  </section>;
}

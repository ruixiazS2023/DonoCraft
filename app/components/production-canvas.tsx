"use client";
import { VideoReferenceSummary } from './video-reference-summary';

import { useUiTranslation } from "./ui-language-provider";
import { ObjectReferenceButton } from "./object-reference-button";

import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { PROJECT_FILE_DRAG_TYPE } from "../lib/project-file-drag";
import {
  Background,
  Controls,
  Handle,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowInstance,
  SelectionMode,
  Node,
  NodeProps,
  applyNodeChanges,
  addEdge,
  useUpdateNodeInternals,
  useReactFlow,
} from "@xyflow/react";
import {
  BadgeCheck,
  Check,
  CircleAlert,
  CircleStop,
  Clock3,
  Copy,
  Film,
  FileText,
  Hand,
  Image as ImageIcon,
  LayoutGrid,
  LocateFixed,
  LoaderCircle,
  MessageSquareWarning,
  Mic,
  MoreHorizontal,
  Minus,
  Scan,
  MousePointer2,
  Play,
  Plus,
  Puzzle,
  Redo2,
  RotateCcw,
  Search,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import {
  LocalJob,
  LocalMedia,
  WorkflowRun,
  WorkflowRunNode,
  LocalWorkflow,
  LocalWorkflowNode,
  PluginCommandInfo,
  PluginCommandProposal,
  WorkflowNodeKind,
  WorkflowRunNodeStatus,
  WorkflowQuote,
} from "../lib/desktop-bridge";
import { useWorkspace } from "./workspace-provider";
import { isActiveJob, isLocallyStopped, jobStatusLabel, jobStatusLabels } from "../lib/agent-feedback";
import { getDesktopBridge } from "../lib/desktop-bridge";
import { providerCostLabel } from "../lib/provider-labels";
import { GenerationCostDetails } from './generation-cost';
import { PluginNodeEditorById } from './plugin-node-editor';
import { CanvasNodeEditor } from './canvas-node-editor';
import { CanvasCandidates } from './canvas-candidates';
import { DonoIcon } from './dono-icon';
import { definitions, definitionFor, connectionError } from '../../shared/workflow-definitions.cjs';
import { findCanvasSlot } from '../../shared/canvas-layout.cjs';
import { visibleConnectionIds, visibleNodeIds } from '../../shared/canvas-connections.cjs';
import { shotNodeLabel } from '../../shared/shot-node-label.cjs';
import { reuseCanvasTopology, type CanvasTopology } from '../lib/workspace-snapshots';
import type { CanvasProposalPreview } from '../lib/agent-workspace-state';

type FlowNode = Node<
  LocalWorkflowNode["data"] & {
    shotLabel?: string;
    summary?: string;
    previewUrl?: string;
    imagePreview?: boolean;
    prompt?: string;
    execution?: string;
    executionStatus?: string;
    activity?: string;
    donoState?: 'preparing' | 'confirmation';
    adoption?: number;
    inputChanges?: string[];
    emptyTitle?: string;
    emptyMeta?: string;
    defaultModel: string;
    runDisabled: boolean;
    layoutPreview?: boolean;
    proposalState?: 'added' | 'removed' | 'changed';
    onRun: (id: string, trigger: HTMLButtonElement) => void;
    onEdit: (id: string) => void;
  }
>;
const icons = { extension: Puzzle, script: FileText, image: ImageIcon, video: Film, audio: Mic, review: Film };
function NodePreview({ data }: { data: FlowNode['data'] }) {
  const { t } = useUiTranslation();
  const preview = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLMediaElement | null>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = preview.current;
    if (!element) return;
    let visible = false;
    const pause = () => { if (!visible || document.hidden) media.current?.pause(); };
    const observer = new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      if (visible) setSeen(true);
      pause();
    }, { root: element.closest('.react-flow'), threshold: 0 });
    observer.observe(element);
    document.addEventListener('visibilitychange', pause);
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', pause); media.current?.pause(); };
  }, []);
  const imageUrl = data.imagePreview && data.previewUrl && /^(donocraft-image|donocraft-asset):/.test(data.previewUrl)
    ? `${data.previewUrl}${data.previewUrl.includes('?') ? '&' : '?'}thumbnail=1` : data.previewUrl;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fail = () => { setFailed(true); setLoaded(false); };
  return <div ref={preview} className="node-preview" data-loaded={loaded} data-media-mounted={seen}>
    {!seen ? <div className="node-preview-status"><ImageIcon size={18} aria-hidden="true" /></div> : failed ? <div className="node-preview-status" role="status"><CircleAlert size={18} aria-hidden="true" /><span>{t("预览文件无法读取")}</span>
      <button className="nodrag nopan" type="button" aria-label={t("重新加载节点预览")} title={t("重新加载节点预览")} onClick={() => { setFailed(false); setLoaded(false); setAttempt(value => value + 1); }}><RotateCcw size={16} /></button></div>
      : <>
        {data.kind === 'audio' ? <audio ref={element => { media.current = element; }} key={attempt} className="nodrag nopan nowheel" controls preload="metadata" src={data.previewUrl} aria-label={t("{{value0}}试听", { value0: data.label })} onLoadedMetadata={() => setLoaded(true)} onError={fail} />
          : data.imagePreview ? <img key={attempt} draggable={false} decoding="async" src={imageUrl} alt={data.label} onLoad={() => setLoaded(true)} onError={fail} />
            : <video ref={element => { media.current = element; }} key={attempt} className="nodrag nopan nowheel" controls muted preload="metadata" src={data.previewUrl} aria-label={t("{{value0}}预览", { value0: data.label })}
              onLoadedMetadata={() => setLoaded(true)} onError={fail} onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()} />}
        {!loaded && <div className="node-preview-status" role="status"><LoaderCircle size={18} className="spin" aria-hidden="true" /><span>{t("加载预览")}</span></div>}
      </>}
  </div>;
}
const ProductionNode = memo(function ProductionNode({ id, data, selected, width, height }: NodeProps<FlowNode>) {
  const { t } = useUiTranslation();
  const updateNodeInternals = useUpdateNodeInternals();
  const { fitView } = useReactFlow<FlowNode>();
  const [editing, setEditing] = useState(false);
  useEffect(() => { if (data.layoutPreview) setEditing(false); }, [data.layoutPreview]);
  const card = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; pointerId: number } | null>(null);
  const editable = !data.referenceVersionId && !data.mediaArtifactId && ['extension', 'image', 'video', 'audio'].includes(data.kind);
  const openEditor = () => { data.onEdit(id); setEditing(true); };
  useEffect(() => {
    if (!editing) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof globalThis.Node && !card.current?.contains(event.target)) setEditing(false);
    };
    document.addEventListener('pointerdown', dismiss, true);
    return () => document.removeEventListener('pointerdown', dismiss, true);
  }, [editing]);
  // Controlled nodes may arrive after the first measurement; refresh their handle bounds too.
  useEffect(() => { updateNodeInternals(id); }, [id, data.kind, data.referenceVersionId, width, height, editing, updateNodeInternals]);
  useEffect(() => {
    if (!editing) return;
    // Fit the measured editor above the floating tools, including after a window resize.
    const viewport = card.current?.closest('.react-flow');
    const dock = viewport?.querySelector('.canvas-viewport-controls');
    let frame = 0;
    const fit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const bottom = (dock?.getBoundingClientRect().height || 0) + 24;
          void fitView({ nodes: [{ id }], padding: { top: '6%', right: '6%', bottom: `${bottom}px`, left: '6%' }, minZoom: 0.1, maxZoom: 1,
            duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 });
        });
      });
    };
    const observer = new ResizeObserver(fit);
    if (viewport) observer.observe(viewport);
    if (dock) observer.observe(dock);
    fit();
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [editing, id, height, fitView]);
  const Icon = icons[data.kind];
  const definition = definitionFor(data);
  const displayLabel = data.kind === "image" && data.label.includes("单张静帧")
    ? data.label.replace("单张静帧", "图片生成")
    : data.label === data.kindLabel ? t(data.label) : data.label;
  const kindLabel = data.referenceVersionId ? '图片素材' : data.mediaArtifactId ? '视频素材' : data.kind === "image" ? "图片生成" : data.kind === "video" ? "视频生成" : data.kind === "audio" ? "音频生成" : data.kindLabel;
  const stateLabel = data.execution || (data.summary ? "待确认" : data.status || "待配置");
  const status = data.executionStatus || data.status;
  const visualState = data.donoState === 'preparing' && !data.activity ? 'preparing' : ['waiting_review', 'queued', 'reconciling', 'awaiting_confirmation'].includes(status) ? 'waiting' : data.activity ? 'working'
    : ['failed', 'changes_requested'].includes(status) ? 'error' : status === 'succeeded' ? 'complete' : 'idle';
  const StateIcon = visualState === 'working' || visualState === 'preparing' ? LoaderCircle : visualState === 'waiting' ? Clock3 : visualState === 'error' ? CircleAlert : visualState === 'complete' ? Check : null;
  return (
    <div ref={card} inert={data.layoutPreview} data-proposal-state={data.proposalState} data-state={visualState} data-dono-state={data.donoState} data-adoption-feedback={data.adoption} className={`production-node kind-${data.kind} ${selected ? "selected" : ""} ${editing ? 'is-editing' : ''}`}
      role="group" aria-label={t("{{value0}}节点", { value0: displayLabel })} aria-expanded={editable ? editing : undefined} tabIndex={editable ? 0 : undefined}
      onPointerDownCapture={event => {
        press.current = editable && !editing && event.button === 0 && !(event.target as Element).closest('.react-flow__handle, .nodrag, video')
          ? { x: event.clientX, y: event.clientY, pointerId: event.pointerId } : null;
      }}
      onPointerMoveCapture={event => {
        if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 4) press.current = null;
      }}
      onPointerUpCapture={event => {
        // React Flow can suppress native clicks after handling node selection/dragging.
        const start = press.current;
        press.current = null;
        if (start?.pointerId === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) <= 4) openEditor();
      }}
      onPointerCancel={() => { press.current = null; }}
      onClick={event => {
        if (editable && !(event.target as Element).closest('.react-flow__handle, .nodrag')) {
          event.stopPropagation();
          if (!editing) openEditor();
        }
      }}
      onKeyDown={event => {
        if (editable && !editing && event.target === event.currentTarget && ['Enter', ' '].includes(event.key)) {
          event.preventDefault(); event.stopPropagation(); openEditor();
        }
      }}>
      <header className="node-caption"><ObjectReferenceButton reference={{ kind: 'node', id }} title={displayLabel} />
        <Icon size={15} aria-hidden="true" />
        <strong title={displayLabel}>{displayLabel}</strong>
        {data.proposalState && <small className="node-proposal-label">{{ added: t("待新增"), removed: t("待删除"), changed: t("待修改") }[data.proposalState]}</small>}
        {stateLabel && <small className={`node-execution status-${data.executionStatus || data.status || 'draft'}`} title={data.inputChanges?.length ? data.inputChanges.join('；') : t(stateLabel)}>{StateIcon && <StateIcon size={12} className={['working', 'preparing'].includes(visualState) ? 'spin' : undefined} aria-hidden="true" />}{t(stateLabel)}</small>}
      </header>
      <div className={`node-media${data.activity ? ' is-generating' : ''}`} aria-busy={Boolean(data.activity)}>
      {definition.input && <Handle id={definition.input.id} type="target" position={Position.Left} title={`${data.label} · ${t(definition.input.label)}`} />}
      {data.previewUrl ? (
        <NodePreview key={data.previewUrl} data={data} />
      ) : (
        <div className={`node-no-media node-no-media-${data.kind}`}>
          <div className="node-empty-state">
            <span className="node-empty-icon">
              {data.kind === 'video' ? <Play size={22} strokeWidth={1.5} aria-hidden="true" /> : <Icon size={22} strokeWidth={1.5} aria-hidden="true" />}
            </span>
            <strong>{(data.emptyTitle ? t(data.emptyTitle) : '') || (data.kind === 'review' ? t("等待上游媒体") : t("尚未生成"))}</strong>
            {!data.summary && <small>{(data.emptyMeta ? t(data.emptyMeta) : '') || t("点击节点查看详情")}</small>}
          </div>
        </div>
      )}
      {data.activity && <div className="node-rendering" role="status" aria-label={t(data.activity)}>
        <div className="node-rendering-scan" aria-hidden="true" />
        <div className="node-rendering-label"><DonoIcon size={30} spinning={visualState === 'working'} /><span>{t(data.activity)}<span className="node-rendering-dots" aria-hidden="true"><i>.</i><i>.</i><i>.</i></span></span></div>
      </div>}
      {definition.output && <Handle id={definition.output.id} type="source" position={Position.Right} title={`${data.label} · ${t(definition.output.label)}`} />}
      {data.adoption && <span key={data.adoption} className="adoption-highlight" aria-hidden="true" />}
      </div>
      <div className="node-brief">
        <div className="node-meta"><small className="node-kind-label">{t(kindLabel)}</small>{data.shotLabel && <small>{data.shotLabel}</small>}</div>
        {data.summary && <span title={t(data.summary)}>{t(data.summary)}</span>}
        {data.prompt && !(editable && editing) && <p title={data.prompt}>{data.prompt}</p>}
      </div>
      {editable && editing && data.kind === 'extension' && <PluginNodeEditorById nodeId={id} onClose={()=>setEditing(false)} />}
      {editable && editing && data.kind !== 'extension' && <CanvasNodeEditor nodeId={id}
        defaultModel={data.defaultModel} onRun={data.onRun} disabled={data.runDisabled} onClose={() => setEditing(false)} />}
      {editable && <CanvasCandidates nodeId={id} editing={editing} onOpen={openEditor} />}
    </div>
  );
}, (previous, next) => previous.id === next.id && previous.selected === next.selected && previous.width === next.width && previous.height === next.height
  && Object.keys(previous.data).length === Object.keys(next.data).length
  && Object.entries(previous.data).every(([key, value]) => Object.is(value, next.data[key as keyof FlowNode['data']])));
const nodeTypes = { media: ProductionNode };
const kinds = (Object.keys(definitions) as WorkflowNodeKind[]).filter(kind => kind !== 'script' && kind !== 'extension').map(kind => ({ kind, label: definitions[kind].menuLabel }));
const runNodeStatusLabels: Record<WorkflowRunNodeStatus, string> = {
  pending: "待执行",
  queued: "排队中",
  running: "执行中",
  waiting_review: "待审核",
  succeeded: "已完成",
  failed: "失败",
  stopped: "已停止",
  detached: "独立继续",
  changes_requested: "需修改",
};

// Keep React Flow's key listener stable across dialog and workspace rerenders.
const canvasDeleteKeys = ['Delete', 'Backspace'];

function useCanvasTopology(nodes: LocalWorkflowNode[]) {
  // A position/content edit keeps the topology value, so it does not invalidate
  // visibility and connection presentation. This cache holds no project state.
  const read = useMemo(() => {
    let source: LocalWorkflowNode[] | undefined;
    let topology: CanvasTopology = [];
    return (next: LocalWorkflowNode[]) => {
      if (source !== next) { topology = reuseCanvasTopology(topology, next); source = next; }
      return topology;
    };
  }, []);
  return read(nodes);
}

export function ProductionCanvas({
  onOpenShot,
  toolbarContext,
  toolbarActions,
  donoFeedback = {},
  donoProposal,
}: {
  onOpenShot: (node: LocalWorkflowNode) => void;
  toolbarContext: ReactNode;
  toolbarActions: ReactNode;
  donoFeedback?: Record<string, 'preparing' | 'confirmation'>;
  donoProposal?: CanvasProposalPreview & { busy: boolean; onApply: () => void; onDiscard: () => void; onClose: () => void };
}) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [pluginNodes,setPluginNodes]=useState<Awaited<ReturnType<NonNullable<ReturnType<typeof getDesktopBridge>>['pluginNodes']>>>([]);
  useEffect(()=>{let cancelled=false;if(ws.project)void getDesktopBridge()!.pluginNodes(ws.project.sessionId).then(v=>{if(!cancelled)setPluginNodes(v);}).catch(()=>{if(!cancelled)setPluginNodes([]);});return()=>{cancelled=true;};},[ws.project?.sessionId,ws.plugins]);
  const flow = useRef<ReactFlowInstance<FlowNode> | null>(null);
  const [compactToolbar, setCompactToolbar] = useState(false);
  const optionsId = useId();
  const optionsMenu = useRef<HTMLDivElement>(null);
  const contextMenu = useRef<HTMLDivElement>(null);
  const contextPoint = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const history = useRef<LocalWorkflow[]>([]);
  const future = useRef<LocalWorkflow[]>([]);
  const historyViewports = useRef(new WeakMap<LocalWorkflow, { x: number; y: number; zoom: number }>());
  const graph = useRef(ws.workflow);
  const localGraph = useRef<LocalWorkflow | null>(null);
  const previousPositions = useRef<LocalWorkflow | null>(null);
  graph.current = ws.workflow;
  // React Flow needs measured dimensions on every controlled-node update.
  // Keep them in the renderer; workflow saves intentionally contain only project data.
  const [layoutBusy, setLayoutBusy] = useState(false);
  const layoutRequest = useRef(0);
  const [measurements, setMeasurements] = useState<Map<string, FlowNode['measured']>>(new Map());
  const [layoutPreview, setLayoutPreview] = useState<{ before: LocalWorkflow; after: LocalWorkflow; scope: 'all' | 'shot' | 'node';
    nodeCount: number; nodeIds: string[]; shotOrder: string[]; sessionId: string; viewport: { x: number; y: number; zoom: number } } | null>(null);
  const [showProposedLayout, setShowProposedLayout] = useState(true);
  const layoutClose = useRef<HTMLButtonElement>(null);
  const previewing = Boolean(layoutPreview || donoProposal);
  const proposalStale = Boolean(donoProposal && JSON.stringify(ws.workflow) !== JSON.stringify(donoProposal.before));
  useEffect(() => {
    if (!donoProposal) return;
    const viewport = flow.current?.getViewport();
    const before = donoProposal.before;
    setLayoutPreview(null); setShowProposedLayout(true);
    setLibraryOpen(false); setPluginCommandsOpen(false); setPluginProposal(null);
    setConfirmingRun(false); setPendingDelete(null);
    const focusFrame = requestAnimationFrame(() => layoutClose.current?.focus());
    return () => {
      cancelAnimationFrame(focusFrame);
      if (viewport && JSON.stringify(graph.current) === JSON.stringify(before)) void flow.current?.setViewport(viewport);
    };
  }, [donoProposal?.turnId]);
  useEffect(() => {
    if (!donoProposal) return;
    let timer: ReturnType<typeof setTimeout>;
    const fit = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void flow.current?.fitView({ nodes: (showProposedLayout ? donoProposal.overlay : donoProposal.before).nodes.map(node => ({ id: node.id })),
        padding: 0.2, maxZoom: 0.9, duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 }), 80);
    };
    const observer = new ResizeObserver(fit);
    if (canvas.current) observer.observe(canvas.current);
    fit();
    return () => { clearTimeout(timer); observer.disconnect(); };
  }, [donoProposal?.turnId, showProposedLayout]);
  const layoutTrigger = useRef<HTMLButtonElement>(null);
  const layoutCancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { setMeasurements(new Map()); setLayoutPreview(null); previousPositions.current = null; localGraph.current = null; }, [ws.project?.sessionId]);
  useEffect(() => {
    const bridge = getDesktopBridge(), session = ws.project?.sessionId;
    if (!session || !bridge?.reportCanvasMeasurements || !measurements.size) return;
    const timer = setTimeout(() => {
      const sizes = Object.fromEntries([...measurements].filter(([id, size]) => size?.width && size?.height && ws.workflow.nodes.some(node => node.id === id)));
      void bridge.reportCanvasMeasurements(session, sizes as Record<string, { width: number; height: number }>).catch(() => {});
    }, 150);
    return () => clearTimeout(timer);
  }, [measurements, ws.project?.sessionId, ws.workflow.nodes]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [pluginCommandsOpen, setPluginCommandsOpen] = useState(false);
  const [pluginCommands, setPluginCommands] = useState<PluginCommandInfo[]>([]);
  const [pluginProposal, setPluginProposal] = useState<PluginCommandProposal | null>(null);
  const [pluginUndoId, setPluginUndoId] = useState<string | null>(null);
  const [pluginBusy, setPluginBusy] = useState(false);
  const [pluginError, setPluginError] = useState('');
  const [dropActive, setDropActive] = useState(false);
  const [importing, setImporting] = useState(false);
  const importLock = useRef(false);
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const observer = new ResizeObserver(([entry]) => setCompactToolbar(entry.contentRect.width < 760));
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const [pendingDelete, setPendingDelete] = useState<{ sessionId: string; nodeIds: string[]; edgeIds: string[] } | null>(null);
  useEffect(() => {
    if (pendingDelete && pendingDelete.sessionId === ws.project?.sessionId) deleteDialog.current?.showModal();
    else { deleteDialog.current?.close(); setPendingDelete(null); }
  }, [pendingDelete, ws.project?.sessionId]);
  const owner = useRef(ws.project?.sessionId);
  owner.current = ws.project?.sessionId;
  useEffect(() => { owner.current = ws.project?.sessionId; return () => { owner.current = undefined; }; }, [ws.project?.sessionId]);
  const [query, setQuery] = useState("");
  const [minimap, setMinimap] = useState(false);
  const [pointerMode, setPointerMode] = useState<'hand' | 'select'>('hand');
  const [connectionMode, setConnectionMode] = useState<'key' | 'all'>('key');
  const [locatedIds, setLocatedIds] = useState<string[]>([]);
  useEffect(() => {
    if (!locatedIds.length) return;
    const timer = window.setTimeout(() => setLocatedIds([]), 1800);
    return () => window.clearTimeout(timer);
  }, [locatedIds]);
  const [selectedNodeIds, setSelectedNodeIds] = useState<Set<string>>(() => new Set(ws.state.selectedNodeId ? [ws.state.selectedNodeId] : []));
  useEffect(() => {
    setSelectedNodeIds(previous => previous.has(ws.state.selectedNodeId) ? previous
      : new Set(ws.state.selectedNodeId ? [ws.state.selectedNodeId] : []));
  }, [ws.state.selectedNodeId, ws.project?.sessionId]);
  useEffect(() => { setPointerMode('hand'); }, [ws.project?.sessionId]);
  const [zoom, setZoom] = useState(1);
  const zoomPercent = Math.round(zoom * 100);
  const zoomPresets = [10, 25, 50, 100, 200, 400, 800, 1000];
  const [runBusy, setRunBusy] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const [runNotice, setRunNotice] = useState("");
  const [confirmingRun, setConfirmingRun] = useState(false);
  const [runNodeId, setRunNodeId] = useState<string>();
  const [defaultModels, setDefaultModels] = useState({ image: '', video: '', audio: '' });
  const [connectionModels, setConnectionModels] = useState<Record<string, Record<string, string>>>({});
  useEffect(() => {
    let alive = true;
    setPluginCommands([]); setPluginProposal(null); setPluginUndoId(null); setPluginError('');
    if (!ws.project) return;
    void getDesktopBridge()!.listPluginCommands(ws.project.sessionId).then(commands => {
      if (alive) setPluginCommands(commands);
    }).catch(error => {
      if (alive) setPluginError(error instanceof Error ? error.message : '扩展命令读取失败');
    });
    return () => { alive = false; };
  }, [ws.project?.sessionId, ws.plugins]);
  useEffect(() => {
    let alive = true;
    void getDesktopBridge()?.getProviderSettings().then(settings => {
      if (alive) {
        setDefaultModels({ image: settings.image.model, video: settings.video.model, audio: settings.audio.model });
        setConnectionModels(Object.fromEntries(Object.entries(settings.connections).map(([kind, entries]) => [kind, Object.fromEntries(Object.entries(entries).map(([id, channel]) => [id, channel.model]))])));
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [ws.modelSettingsRevision]);
  const [runQuote, setRunQuote] = useState<WorkflowQuote>();
  const [runQuoteError, setRunQuoteError] = useState('');
  const nodeIdsSignature = ws.workflow.nodes.map(node => node.id).sort().join('|');
  const previousNodeIds = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    setRunQuote(undefined); setRunQuoteError('');
    if (!confirmingRun || !ws.project) return;
    void getDesktopBridge()!.quoteWorkflowRun(ws.project.sessionId, runNodeId ? { scope: 'node', nodeId: runNodeId } : { scope: ws.state.scope,
      shotId: ws.state.scope === 'shot' ? ws.state.activeShotId : null })
      .then(value => { if (alive) setRunQuote(value); })
      .catch(error => { if (alive) setRunQuoteError(error instanceof Error ? error.message : '费用估算读取失败，请检查节点配置后重新准备'); });
    return () => { alive = false; };
  }, [confirmingRun, runNodeId, ws.project?.sessionId, ws.state.scope, ws.state.activeShotId, ws.modelSettingsRevision]);
  const confirmCancel = useRef<HTMLButtonElement>(null);
  const runTrigger = useRef<HTMLButtonElement>(null);
  const nodeRunTrigger = useRef<HTMLElement | null>(null);
  const latestRun = ws.workflowRuns[0];
  const waitingReviewNode = latestRun?.nodes.find((node) => node.status === "waiting_review" && (node.kind === 'review' || node.review));
  const runFlow = async (action: "create" | "stop" | "retry", targetNodeId: string | null | undefined = runNodeId) => {
    if (!ws.project || runBusy || (previewing && action !== 'stop')) return;
    setRunBusy(true);
    setRunNotice("");
    try {
      const bridge = getDesktopBridge()!;
      if (action === "create") {
        setConfirmingRun(false);
        if (!ws.flush()) return;
        await bridge.createWorkflowRun(ws.project.sessionId, { ...(targetNodeId ? { scope: 'node' as const, nodeId: targetNodeId } :
          { scope: ws.state.scope, shotId: ws.state.scope === "shot" ? ws.state.activeShotId : null }),
          confirmedGenerations: runQuote?.generations ?? runGenerations.length, fingerprint: runQuote?.fingerprint });
      }
      else if (latestRun) await (action === "stop" ? bridge.cancelWorkflowRun(ws.project.sessionId, latestRun.id) : bridge.retryWorkflowRun(ws.project.sessionId, latestRun.id));
      await ws.refresh();
      setRunNotice(action === "create" ? "流程已开始" : action === "stop" ? "流程已停止" : "流程已恢复");
    } catch (error) { ws.setError(error instanceof Error ? error.message : "流程运行失败，请检查节点配置"); }
    finally { setRunBusy(false); }
  };
  const reviewFlow = async (decision: "approved" | "changes_requested") => {
    if (!ws.project || !latestRun || !waitingReviewNode || runBusy) return;
    const note = reviewNote.trim();
    if (decision === "changes_requested" && !note) {
      ws.setError("退回流程时需要填写修改要求");
      return;
    }
    setRunBusy(true);
    setRunNotice("");
    try {
      await getDesktopBridge()!.reviewWorkflowRun(ws.project.sessionId, latestRun.id, waitingReviewNode.nodeId, { decision, note });
      setReviewNote("");
      await ws.refresh();
      setRunNotice(decision === "approved" ? "审核已通过，流程继续执行" : "流程已退回修改");
    } catch (error) { ws.setError(error instanceof Error ? error.message : "流程审核失败，请重试"); }
    finally { setRunBusy(false); }
  };
  const previewPluginCommand = async (command: PluginCommandInfo) => {
    if (!ws.project || pluginBusy) return;
    if (!ws.flush()) return;
    setPluginBusy(true); setPluginError('');
    try {
      const proposal = await getDesktopBridge()!.previewPluginCommand(ws.project.sessionId, command.id, {});
      setPluginProposal(proposal); setPluginCommandsOpen(false);
    } catch (error) { setPluginError(error instanceof Error ? error.message : '扩展命令预览失败'); }
    finally { setPluginBusy(false); }
  };
  const applyPluginProposal = async () => {
    if (!ws.project || !pluginProposal || pluginBusy) return;
    if (!ws.flush()) return;
    setPluginBusy(true); setPluginError('');
    try {
      await getDesktopBridge()!.applyPluginCommand(ws.project.sessionId, pluginProposal.proposalId);
      await ws.reloadWorkflow();
      setPluginUndoId(pluginProposal.proposalId); setPluginProposal(null);
    } catch (error) { setPluginError(error instanceof Error ? error.message : '扩展修改应用失败'); }
    finally { setPluginBusy(false); }
  };
  const undoPluginApplication = async () => {
    if (!ws.project || !pluginUndoId || pluginBusy) return;
    if (!ws.flush()) return;
    setPluginBusy(true); setPluginError('');
    try {
      await getDesktopBridge()!.undoPluginCommand(ws.project.sessionId, pluginUndoId);
      await ws.reloadWorkflow();
      setPluginUndoId(null);
    } catch (error) { setPluginError(error instanceof Error ? error.message : '扩展修改撤销失败，画布可能已发生变化'); }
    finally { setPluginBusy(false); }
  };
  useEffect(() => {
    if (!ws.locateNodeId) return;
    const target = ws.workflow.nodes.find(node => node.id === ws.locateNodeId);
    if (!target) { ws.setLocateNodeId(""); return; }
    ws.patch({ selectedNodeId: target.id, scope: 'all' });
    setSelectedNodeIds(new Set([target.id]));
    setLocatedIds([target.id]);
    let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
      void flow.current
        ?.fitView({
          nodes: [{ id: target.id }],
          padding: 0.35,
          maxZoom: 1.2,
        })
        .then(() => ws.setLocateNodeId(""));
    }); });
    return () => cancelAnimationFrame(frame);
  }, [ws.locateNodeId, ws.setLocateNodeId]);
  const scopeKey =
    ws.state.scope === "all" ? "all" : ws.state.activeShotId || "shot";
  const snapshot = (viewport = flow.current?.getViewport()) => {
    const value = structuredClone(graph.current);
    if (viewport) historyViewports.current.set(value, viewport);
    return value;
  };
  const saveHistory = (viewport?: { x: number; y: number; zoom: number }) => {
    history.current = [
      ...history.current.slice(-39),
      snapshot(viewport),
    ];
    future.current = [];
  };
  const change = (value: LocalWorkflow) => { localGraph.current = value; ws.updateWorkflow(value); };
  const placeNode = (point: { x: number; y: number }, nodes = graph.current.nodes) => findCanvasSlot(nodes, point, Object.fromEntries(measurements));
  const selected = ws.workflow.nodes.find(
    (node) => node.id === ws.state.selectedNodeId,
  );
  const previewLayout = async (scope: 'all' | 'shot' | 'node') => {
    if (!ws.project || !flow.current || !ws.flush()) return;
    const request = ++layoutRequest.current, sessionId = ws.project.sessionId;
    const saved = ws.workflowSnapshot();
    if (!saved.base) return;
    const before = structuredClone(saved.workflow), viewport = layoutPreview?.viewport || flow.current.getViewport();
    setLayoutBusy(true);
    try {
      const ids = scope === 'node' ? selected ? [selected.id] : [] : scope === 'shot'
        ? graph.current.nodes.filter(node => node.shotId === ws.state.activeShotId).map(node => node.id) : null;
      if (ids && !ids.length) throw new Error('当前范围没有可整理的节点');
      const sizes = Object.fromEntries([...measurements].filter(([, size]) => size?.width && size?.height)) as Record<string, { width: number; height: number }>;
      const layout = await getDesktopBridge()!.previewCanvasLayout(sessionId, { base: saved.base, nodeIds: ids, sizes });
      if (request !== layoutRequest.current) return;
      if (JSON.stringify(graph.current) !== JSON.stringify(before)) throw new Error('整理期间画布已变化，请重新整理');
      setLibraryOpen(false); setPluginCommandsOpen(false);
      setLayoutPreview({ before, after: { ...before, nodes: layout.nodes }, scope,
        nodeCount: layout.positions.length, nodeIds: layout.positions.map(point => point.id), shotOrder: layout.shotOrder, sessionId,
        viewport });
    } catch (error) { if (request === layoutRequest.current) ws.setError(error instanceof Error ? error.message : '整理失败'); }
    finally { if (request === layoutRequest.current) setLayoutBusy(false); }
  };
  useEffect(() => { layoutRequest.current++; setLayoutBusy(false); }, [ws.project?.sessionId]);
  useEffect(() => () => { layoutRequest.current++; }, []);
  const cancelLayout = () => {
    layoutRequest.current++; setLayoutBusy(false);
    if (layoutPreview) void flow.current?.setViewport(layoutPreview.viewport);
    setLayoutPreview(null); requestAnimationFrame(() => layoutTrigger.current?.focus());
  };
  const applyLayout = () => {
    if (!layoutPreview || layoutPreview.sessionId !== ws.project?.sessionId) return;
    if (JSON.stringify(graph.current) !== JSON.stringify(layoutPreview.before)) { ws.setError('画布已变化，请重新预览整理'); cancelLayout(); return; }
    if (JSON.stringify(layoutPreview.before) !== JSON.stringify(layoutPreview.after)) { saveHistory(layoutPreview.viewport); change(layoutPreview.after); }
    setRunNotice(`已整理 ${layoutPreview.nodeCount} 个节点`);
    const viewport = flow.current?.getViewport();
    if (viewport) ws.patch(previous => ({ ...previous, viewports: { ...previous.viewports, [scopeKey]: viewport } }));
    setLayoutPreview(null); requestAnimationFrame(() => layoutTrigger.current?.focus());
  };
  useEffect(() => {
    if (!layoutPreview) return;
    layoutCancel.current?.focus();
    const timer = setTimeout(() => void flow.current?.fitView({ nodes: layoutPreview.nodeIds.map(id => ({ id })),
      padding: 0.2, maxZoom: 0.9, duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 }), 80);
    return () => clearTimeout(timer);
  }, [layoutPreview]);
  const removeElements = (nodeIds: string[], edgeIds: string[] = []) => {
    if (!nodeIds.length && !edgeIds.length) return;
    saveHistory();
    change({
      nodes: graph.current.nodes.filter(node => !nodeIds.includes(node.id)),
      edges: graph.current.edges.filter(edge => !edgeIds.includes(edge.id) && !nodeIds.includes(edge.source) && !nodeIds.includes(edge.target)),
    });
    if (nodeIds.includes(ws.state.selectedNodeId)) ws.patch({ selectedNodeId: "" });
  };
  const requestRemove = (nodeIds: string[], edgeIds: string[] = []) => {
    if (pendingDelete || !ws.project) return;
    const existingIds = nodeIds.filter(id => graph.current.nodes.some(node => node.id === id));
    if (!existingIds.length) { removeElements([], edgeIds); return; }
    setPendingDelete({ sessionId: ws.project.sessionId, nodeIds: existingIds, edgeIds });
  };
  const deletingNodes = ws.workflow.nodes.filter(node => pendingDelete?.nodeIds.includes(node.id));
  const deletingEdgeCount = ws.workflow.edges.filter(edge => pendingDelete?.edgeIds.includes(edge.id)
    || pendingDelete?.nodeIds.includes(edge.source) || pendingDelete?.nodeIds.includes(edge.target)).length;
  const displayedGraph = donoProposal ? showProposedLayout ? donoProposal.overlay : donoProposal.before
    : layoutPreview && layoutPreview.sessionId === ws.project?.sessionId ? layoutPreview.after : ws.workflow;
  const topology = useCanvasTopology(ws.workflow.nodes);
  const displayedTopology = useCanvasTopology(displayedGraph.nodes);
  const visibleIds = useMemo(() => visibleNodeIds(topology, ws.workflow.edges,
    ws.state.scope === 'shot' ? { shotId: ws.state.activeShotId } : undefined),
  [topology, ws.workflow.edges, ws.state.scope, ws.state.activeShotId]);
  const proposalNodes = donoProposal?.overlay.nodes;
  const displayedIds = useMemo(() => proposalNodes ? new Set(proposalNodes.map(node => node.id))
    : layoutPreview?.scope === 'all' ? new Set(topology.map(node => node.id)) : visibleIds,
  [proposalNodes, layoutPreview?.scope, topology, visibleIds]);
  useEffect(() => {
    const previous = previousNodeIds.current;
    previousNodeIds.current = nodeIdsSignature;
    if (!previous || previous === nodeIdsSignature || !flow.current) return;
    const visibleNodes = ws.workflow.nodes.filter(node => visibleIds.has(node.id));
    if (!visibleNodes.length) return;
    // An Agent turn can add a node while this view is open. Bring the changed
    // graph into view so the canvas reflects the work immediately.
    const frame = requestAnimationFrame(() => {
      void flow.current?.fitView({
        nodes: visibleNodes.map(node => ({ id: node.id })),
        padding: 0.2,
        maxZoom: 0.9,
        duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [nodeIdsSignature, visibleIds, ws.workflow.nodes]);
  useEffect(() => {
    const before = previousPositions.current;
    previousPositions.current = ws.workflow;
    if (!before || previewing || !flow.current || localGraph.current === ws.workflow
      || JSON.stringify(localGraph.current) === JSON.stringify(ws.workflow)) return;
    const originals = new Map(before.nodes.map(node => [node.id, node]));
    const moved = ws.workflow.nodes.filter(node => {
      const original = originals.get(node.id);
      return original && (original.position.x !== node.position.x || original.position.y !== node.position.y);
    });
    if (moved.length < 2) return;
    const visibleMoved = moved.filter(node => visibleIds.has(node.id));
    if (!visibleMoved.length) return;
    // Show bulk Agent layout edits without changing the viewport during local dragging or undo.
    const frame = requestAnimationFrame(() => void flow.current?.fitView({ nodes: visibleMoved.map(node => ({ id: node.id })),
      padding: 0.2, maxZoom: 0.9, duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180 }));
    return () => cancelAnimationFrame(frame);
  }, [ws.workflow, previewing, visibleIds]);
  // Mirrors WorkflowRunner.create: every image/video node in scope submits one generation job.
  const runGenerations = ws.workflow.nodes.filter((node) => !node.data.referenceVersionId && !node.data.mediaArtifactId && visibleIds.has(node.id) && ['image', 'video', 'audio'].includes(node.data.kind));
  const confirmationGenerationCount = runQuote?.generations ?? runGenerations.filter(node => !runNodeId || node.id === runNodeId)
    .reduce((total, node) => total + (ws.state.configs[node.data.configId || '']?.candidateCount || node.data.generationDraft?.candidateCount || 1), 0);
  const runImageCount = runGenerations.filter((node) => node.data.kind === "image").length;
  const requestRun = () => {
    if (!ws.flush()) return;
    setRunNodeId(undefined);
    if (runGenerations.length) setConfirmingRun(true);
    else void runFlow("create", null);
  };
  const requestNodeRun = useCallback((nodeId: string, trigger: HTMLButtonElement) => {
    if (!ws.flush()) return;
    nodeRunTrigger.current = trigger;
    setRunNodeId(nodeId);
    setRunQuote(undefined);
    setConfirmingRun(true);
  }, [ws.flush]);
  const editNode = useCallback((nodeId: string) => ws.patch({ selectedNodeId: nodeId }), [ws.patch]);
  const restoreRunFocus = useRef(false);
  const cancelRunConfirmation = () => { restoreRunFocus.current = true; setConfirmingRun(false); };
  useEffect(() => {
    if (confirmingRun) confirmCancel.current?.focus();
    else if (restoreRunFocus.current) {
      restoreRunFocus.current = false;
      // React Flow applies the enabled node data in its next render.
      const frame = requestAnimationFrame(() => {
        const trigger = runNodeId ? nodeRunTrigger.current : runTrigger.current;
        if (trigger?.isConnected) trigger.focus();
        else if (runNodeId) canvas.current?.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(runNodeId)}"] .production-node`)?.focus();
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [confirmingRun, runNodeId]);
  useEffect(() => { setConfirmingRun(false); setRunNodeId(undefined); }, [ws.project?.id]);
  const proposalEdges = donoProposal && showProposedLayout ? donoProposal.edges : undefined;
  const connectionIds = useMemo(() => visibleConnectionIds(displayedTopology, displayedGraph.edges, {
    all: connectionMode === 'all' || ws.state.scope === 'shot', selected: [...selectedNodeIds],
    proposed: proposalEdges ? Object.keys(proposalEdges) : [],
  }), [displayedTopology, displayedGraph.edges, connectionMode, ws.state.scope, selectedNodeIds, proposalEdges]);
  const edges = useMemo(() => displayedGraph.edges.map((edge) => ({
    ...edge,
    ...(proposalEdges?.[edge.id] ? {
      className: `canvas-proposal-edge is-${proposalEdges[edge.id]}`,
      label: { added: '待连接', removed: '待断开', changed: '待修改' }[proposalEdges[edge.id]],
      style: { stroke: proposalEdges[edge.id] === 'removed' ? 'var(--wb-danger, #e08080)' : 'var(--wb-accent)', strokeDasharray: '7 5', strokeWidth: 2 },
      labelStyle: { fill: 'var(--wb-text)', fontSize: 11 }, labelBgStyle: { fill: 'var(--wb-panel)' },
    } : {}),
    hidden: !displayedIds.has(edge.source) || !displayedIds.has(edge.target) || !connectionIds.has(edge.id),
  })),
    [displayedGraph.edges, displayedIds, connectionIds, proposalEdges]);
  // Build lookup tables only when their source snapshots change, not on drag frames.
  const jobIndex = useMemo(() => {
    const latest = new Map<string | null, LocalJob>(), selected = new Map<string | null, LocalJob>(), active = new Map<string | null, LocalJob>();
    const ids = new Set<string>();
    for (const job of ws.jobs) {
      ids.add(job.id);
      if (!latest.has(job.nodeId)) latest.set(job.nodeId, job);
      if (job.selected && !selected.has(job.nodeId)) selected.set(job.nodeId, job);
      if (isActiveJob(job) && !active.has(job.nodeId)) active.set(job.nodeId, job);
    }
    return { latest, selected, active, ids };
  }, [ws.jobs]);
  const runIndex = useMemo(() => {
    const result = new Map<string, { run: WorkflowRun; node: WorkflowRunNode }>();
    for (const run of ws.workflowRuns) for (const node of run.nodes)
      if (!result.has(node.nodeId)) result.set(node.nodeId, { run, node });
    return result;
  }, [ws.workflowRuns]);
  const mediaIndex = useMemo(() => {
    const artifacts = new Map<string | null, LocalMedia>(), jobs = new Map<string | null, LocalMedia>();
    for (const media of ws.media) {
      if (!artifacts.has(media.artifact_id)) artifacts.set(media.artifact_id, media);
      if (media.status === 'ready' && !jobs.has(media.artifact_job_id)) jobs.set(media.artifact_job_id, media);
    }
    return { artifacts, jobs };
  }, [ws.media]);
  const shotsById = useMemo(() => new Map(ws.shots.map(shot => [shot.id, shot])), [ws.shots]);
  const inputsById = useMemo(() => new Map(ws.productionState?.nodes.map(node => [node.nodeId, node])), [ws.productionState]);
  const getNodeData = useMemo(() => {
    // Workflow edits are immutable. Cache content independently of position/selection.
    // Weak keys also release deleted nodes once history no longer retains their data.
    const cache = new WeakMap<LocalWorkflowNode['data'], Map<string, {
      shotId: string | null; donoState: 'preparing' | 'confirmation' | undefined; data: FlowNode['data'];
    }>>();
    return (node: LocalWorkflowNode, donoState: 'preparing' | 'confirmation' | undefined): FlowNode['data'] => {
      const entries = cache.get(node.data);
      const previous = entries?.get(node.id);
      if (previous && previous.shotId === node.shotId && previous.donoState === donoState) return previous.data;
      const inputState = inputsById.get(node.id);
      const job = jobIndex.selected.get(node.id) || jobIndex.latest.get(node.id);
      const activeJob = jobIndex.active.get(node.id);
      const execution = runIndex.get(node.id), nodeRun = execution?.run, runNode = execution?.node;
      const activeStatus = activeJob?.status || (nodeRun && ['queued', 'running'].includes(nodeRun.status) && runNode &&
        ['queued', 'running'].includes(runNode.status) && !jobIndex.ids.has(runNode.jobId || '') ? runNode.status : undefined);
      const config = node.data.configId
        ? (donoProposal && showProposedLayout && donoProposal.nodes[node.id] !== 'removed' ? donoProposal.configs[node.data.configId] : undefined) || ws.state.configs[node.data.configId]
        : undefined;
      const media = node.data.mediaArtifactId ? mediaIndex.artifacts.get(node.data.mediaArtifactId) : job ? mediaIndex.jobs.get(job.id) : undefined;
      const shot = node.shotId ? shotsById.get(node.shotId) : undefined;
      const selectedConnection = config?.connectionId || node.data.generationDraft?.connectionId;
      const defaultModel = selectedConnection ? connectionModels[node.data.kind]?.[selectedConnection] || ''
        : node.data.kind === 'audio' ? defaultModels.audio : node.data.kind === 'image' ? defaultModels.image : defaultModels.video;
      const data: FlowNode['data'] = {
        ...node.data,
        label: previewing ? node.data.label : shotNodeLabel(node, shot, config),
        layoutPreview: previewing,
        proposalState: donoProposal && showProposedLayout ? donoProposal.nodes[node.id] : undefined,
        donoState: activeStatus ? undefined : donoState,
        adoption: ws.adoptionFeedback?.nodeIds.includes(node.id) ? ws.adoptionFeedback.id : undefined,
        kindLabel: definitionFor(node.data)?.label || node.data.kindLabel,
        defaultModel,
        onRun: requestNodeRun,
        onEdit: editNode,
        runDisabled: previewing || runBusy || confirmingRun || Boolean(activeJob) || Boolean(nodeRun && ['queued', 'running', 'waiting_review'].includes(nodeRun.status)
          && runNode && !['succeeded', 'stopped', 'failed'].includes(runNode.status)),
        shotLabel: shot?.shotNumber,
        summary: node.data.mediaArtifactId ? '本地视频 · 项目素材' : node.data.referenceVersionId ? "本地图片 · 参考素材" : config
          ? `${config.model || defaultModel || '默认模型'}${config.kind === 'audio' ? '' : ` · ${config.aspectRatio}`}${config.kind === "video" ? ` · ${config.durationSeconds} 秒` : ""}`
          : "",
        prompt: config?.prompt || node.data.generationDraft?.prompt || "",
        emptyTitle: node.data.mediaArtifactId ? media?.status === 'failed' ? '视频预览失败' : '正在准备视频预览' : node.data.referenceVersionId ? "参考素材" : config?.prompt || node.data.generationDraft?.prompt
          ? node.data.kind === 'image' ? "等待生成图片" : node.data.kind === 'video' ? "等待生成视频" : node.data.kind === 'audio' ? "等待生成音频" : "等待上游媒体"
          : node.data.kind === 'review' ? "等待上游媒体" : "尚未配置",
        emptyMeta: node.data.mediaArtifactId ? media?.error || '已复制到当前项目' : node.data.referenceVersionId ? "已绑定本地素材" : config
          ? `${config.model || defaultModel || '默认模型'} · ${config.aspectRatio} · 点击节点编辑`
          : node.data.generationDraft ? "已保存草稿 · 点击节点补充配置" : "点击节点配置生成参数",
        previewUrl: node.data.mediaArtifactId ? media?.previewUrl || undefined : node.data.referenceVersionId ? `donocraft-asset://app/${ws.project?.sessionId}/${node.data.referenceVersionId}` :
          job?.kind === 'image' || job?.kind === 'audio' ? job.artifactPreviewUrl || undefined : media?.previewUrl || undefined,
        imagePreview: node.data.kind === "image",
        activity: node.data.referenceVersionId ? undefined : node.data.mediaArtifactId ? media && ['queued', 'processing'].includes(media.status) ? '准备视频预览' : undefined
          : activeStatus === 'queued' ? '排队中' : activeStatus === 'running' ? node.data.kind === 'image' ? '正在生成图片' : node.data.kind === 'video' ? '正在生成视频' : '正在生成配音'
          : activeStatus === 'reconciling' ? '核对远端任务状态' : undefined,
        executionStatus: isLocallyStopped(job) ? 'stopped' : activeStatus || (donoState === 'preparing' ? 'preparing' : donoState === 'confirmation' ? 'awaiting_confirmation' : runNode?.status || job?.status),
        inputChanges: inputState?.changes,
        execution: node.data.referenceVersionId || node.data.mediaArtifactId ? "素材" : isLocallyStopped(job) ? jobStatusLabel(job!) : activeStatus ? jobStatusLabels[activeStatus as keyof typeof jobStatusLabels] : donoState === 'preparing' ? 'Dono 正在准备' : donoState === 'confirmation' ? '等待确认' : inputState?.needsUpdate ? '旧产物 · 输入已变化 · 待更新' : runNode
          ? `${runNode.status === 'waiting_review' && !(runNode.kind === 'review' || runNode.review) ? '待选片' : runNodeStatusLabels[runNode.status]}${runNode.mediaInputs.length ? ` · ${runNode.mediaInputs.length} 个媒体来源` : ""}`
          : job
          ? `${jobStatusLabels[job.status]}${config && config.revision !== job.configRevision ? " · 输入已改" : ""}`
          : "未运行",
      };
      const next = entries || new Map();
      next.set(node.id, { shotId: node.shotId, donoState, data });
      if (!entries) cache.set(node.data, next);
      return data;
    };
  }, [jobIndex, runIndex, mediaIndex, shotsById, inputsById, ws.state.configs, ws.project?.sessionId,
    ws.adoptionFeedback, donoProposal, showProposedLayout, connectionModels, defaultModels, previewing,
    runBusy, confirmingRun, requestNodeRun, editNode]);
  const flowNodes = useMemo(() => new WeakMap<LocalWorkflowNode, FlowNode>(), []);
  const nodes: FlowNode[] = useMemo(() => displayedGraph.nodes.map(node => {
    const measured = measurements.get(node.id), selected = !previewing && selectedNodeIds.has(node.id), hidden = !displayedIds.has(node.id);
    const data = getNodeData(node, donoFeedback[node.id]);
    const previous = flowNodes.get(node);
    if (previous && previous.measured === measured && previous.selected === selected && previous.hidden === hidden && previous.data === data && previous.className === (locatedIds.includes(node.id) ? 'is-located' : '')) return previous;
    const next: FlowNode = { ...node, measured, selected, hidden, data, className: locatedIds.includes(node.id) ? 'is-located' : '' };
    flowNodes.set(node, next);
    return next;
  }), [displayedGraph.nodes, measurements, previewing, selectedNodeIds, displayedIds, getNodeData, donoFeedback, flowNodes, locatedIds]);
  const undo = () => {
    const previous = history.current.pop();
    if (previous) {
      future.current.push(snapshot());
      change(previous);
      const viewport = historyViewports.current.get(previous);
      if (viewport) requestAnimationFrame(() => void flow.current?.setViewport(viewport));
    }
  };
  const redo = () => {
    const next = future.current.pop();
    if (next) {
      history.current.push(snapshot()); change(next);
      const viewport = historyViewports.current.get(next);
      if (viewport) requestAnimationFrame(() => void flow.current?.setViewport(viewport));
    }
  };
  useEffect(() => {
    const viewport = ws.state.viewports[scopeKey];
    if (viewport) void flow.current?.setViewport(viewport);
  }, [scopeKey]);
  useEffect(() => {
    history.current = [];
    future.current = [];
  }, [ws.project?.id]);
  const locate = () => {
    const ids = selected
      ? [selected.id]
      : ws.workflow.nodes
          .filter((node) => node.shotId === ws.state.activeShotId)
          .map((node) => node.id);
    if (ids.length) {
      setLocatedIds(ids);
      setSelectedNodeIds(new Set(ids));
      void flow.current?.fitView({
        nodes: ids.map((id) => ({ id })),
        padding: 0.35,
        maxZoom: 1.2,
      });
    }
  };
  const add = (kind: WorkflowNodeKind, point?: { x: number; y: number }) => {
    if (!ws.project || previewing) return;
    saveHistory();
    const id = crypto.randomUUID();
    const config =
      ws.state.activeShotId && ["video", "image"].includes(kind)
        ? ws.configFor(ws.state.activeShotId, kind as "video" | "image")
        : undefined;
    let configId: string | null = null;
    if (config) {
      configId = ws.workflow.nodes.some(
        (node) => node.data.configId === config.id,
      )
        ? id
        : config.id;
      ws.patch((previous) => ({
        ...previous,
        configs: {
          ...previous.configs,
          [configId!]: {
            ...config,
            id: configId!,
            name: configId === id ? `${config.name} · 分支` : config.name,
          },
        },
      }));
    }
    const node: LocalWorkflowNode = {
      id,
      type: "media",
      shotId: ws.state.activeShotId || null,
      position: placeNode(point || flow.current?.screenToFlowPosition({
        x: (canvas.current?.getBoundingClientRect().x || 0) + (canvas.current?.clientWidth || 600) / 2,
        y: (canvas.current?.getBoundingClientRect().y || 0) + (canvas.current?.clientHeight || 400) / 2,
      }) || { x: 0, y: 0 }),
      data: {
        kind,
        kindLabel: kinds.find((item) => item.kind === kind)!.label,
        label: kinds.find((item) => item.kind === kind)!.label,
        meta: "",
        status: "待配置",
        configId,
        tone:
          kind === "script"
            ? "amber"
            : kind === "image"
              ? "cyan"
              : kind === "video"
                ? "blue"
                : "green",
      },
    };
    change({ ...ws.workflow, nodes: [...ws.workflow.nodes, node] });
    ws.patch({ selectedNodeId: id });
    setLibraryOpen(false);
  };
  const addPluginNode=(item:typeof pluginNodes[number])=>{
    if(!ws.project||!ws.canCreate)return;saveHistory();const id=crypto.randomUUID();
    change({...ws.workflow,nodes:[...ws.workflow.nodes,{id,type:'media',shotId:null,position:placeNode({x:400,y:220}),data:{kind:'extension',kindLabel:item.extension.title,label:item.extension.title,meta:'',status:'待运行',tone:'green',extension:item.extension,extensionConfig:item.extension.defaults}}]});
    ws.patch({selectedNodeId:id});setLibraryOpen(false);
  };
  const addFiles = async (sessionId: string, paths: string[], point?: { x: number; y: number }, external = false) => {
    if (previewing) { ws.setError('请先关闭整理预览，再添加素材'); return; }
    if (sessionId !== owner.current) { ws.setError("只能添加到当前项目"); return; }
    if (!paths.length || paths.length > 8 || paths.some(path => typeof path !== "string" || !path)) { ws.setError("每次最多添加 8 个图片或视频文件"); return; }
    if (graph.current.nodes.length + paths.length > 100) { ws.setError('画布最多容纳 100 个节点'); return; }
    if (importLock.current) return;
    importLock.current = true; setImporting(true); setDropActive(false); ws.setError("");
    const rect = canvas.current?.getBoundingClientRect();
    const position = flow.current?.screenToFlowPosition(point || { x: (rect?.x || 0) + (rect?.width || 600) / 2, y: (rect?.y || 0) + (rect?.height || 400) / 2 }) || { x: 0, y: 0 };
    try {
      const bridge = getDesktopBridge()!;
      const result = external ? await bridge.importCanvasFiles(sessionId, paths) : { items: [] as Awaited<ReturnType<typeof bridge.importCanvasFiles>>['items'], failures: [] as { name: string; error: string }[] };
      if (!external) for (const relative of paths) {
        const item = await bridge.importCanvasProjectMedia(sessionId, relative);
        if (owner.current !== sessionId) return;
        result.items.push(...item.items); result.failures.push(...item.failures);
      }
      if (owner.current !== sessionId) return;
      if (result.items.length) {
        if (graph.current.nodes.length + result.items.length > 100) throw new Error('画布最多容纳 100 个节点；素材已导入项目');
        saveHistory();
        const added: LocalWorkflowNode[] = [];
        for (const item of result.items) added.push({ id: crypto.randomUUID(), type: 'media', shotId: ws.state.activeShotId || null,
          position: placeNode(position, [...graph.current.nodes, ...added]), data: { kind: item.kind, kindLabel: item.kind === 'image' ? '图片素材' : '视频素材', label: item.name,
            meta: item.name, configId: null, ...(item.versionId ? { referenceVersionId: item.versionId } : {}), ...(item.artifactId ? { mediaArtifactId: item.artifactId } : {}), status: '素材', tone: item.kind === 'image' ? 'cyan' : 'blue' } });
        change({ ...graph.current, nodes: [...graph.current.nodes, ...added] });
        ws.patch({ selectedNodeId: added[added.length - 1].id });
        await ws.refresh();
      }
      if (result.failures.length) ws.setError(result.failures.map(item => `${item.name}：${item.error}`).join('；'));
    } catch (error) { if (owner.current === sessionId) ws.setError(error instanceof Error ? error.message : "素材添加失败"); }
    finally { importLock.current = false; if (owner.current === sessionId) setImporting(false); }
  };
  useEffect(() => {
    const request = ws.canvasFileRequest;
    if (!request) return;
    ws.setCanvasFileRequest(null);
    void addFiles(request.sessionId, [request.relativePath]);
  }, [ws.canvasFileRequest]);
  const validConnection = useCallback(
    (connection: { source: string; target: string; sourceHandle?: string | null; targetHandle?: string | null }) =>
      connectionError(graph.current.nodes, graph.current.edges, connection) === null,
    [],
  );
  const openContextMenu = (point: { x: number; y: number }) => {
    if (previewing || !ws.project || !flow.current || !contextMenu.current || !canvas.current) return;
    const menu = contextMenu.current;
    contextPoint.current = flow.current.screenToFlowPosition(point);
    setLibraryOpen(false); setPluginCommandsOpen(false);
    optionsMenu.current?.hidePopover();
    menu.showPopover();
    const bounds = canvas.current.getBoundingClientRect();
    menu.style.maxHeight = `${Math.min(bounds.bottom, innerHeight) - Math.max(bounds.top, 0) - 16}px`;
    const size = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(bounds.left + 8, Math.min(point.x, Math.min(bounds.right, innerWidth) - size.width - 8))}px`;
    menu.style.top = `${Math.max(bounds.top + 8, Math.min(point.y, Math.min(bounds.bottom, innerHeight) - size.height - 8))}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  };
  useEffect(() => {
    contextMenu.current?.hidePopover();
    const close = () => contextMenu.current?.hidePopover();
    const observer = new ResizeObserver(close);
    if (canvas.current) observer.observe(canvas.current);
    window.addEventListener('blur', close);
    return () => { observer.disconnect(); window.removeEventListener('blur', close); };
  }, [previewing, ws.project?.sessionId, scopeKey]);
  const viewScope = (<>
    <select
          value={ws.state.scope}
          onChange={(event) =>
            ws.patch({ scope: event.target.value as "all" | "shot" })
          }
          aria-label={t("流程范围")}
        >
          <option value="all">{t("全部流程")}</option>
          <option value="shot">{t("当前镜头")}</option>
        </select>
  </>);
  const primaryTools = (<>
        <button
          title={t("撤销")}
          aria-label={t("撤销")}
          disabled={!history.current.length}
          onClick={undo}
        >
          <Undo2 size={16} />
        </button>
        <button
          className="canvas-redo"
          title={t("重做")}
          aria-label={t("重做")}
          disabled={!future.current.length}
          onClick={redo}
        >
          <Redo2 size={16} />
        </button>
        <button title={t("定位当前对象")} aria-label={t("定位当前对象")} onClick={locate}>
          <LocateFixed size={16} />
        </button>
        <div className="canvas-pointer-modes" role="group" aria-label={t("画布操作模式")}>
          <button type="button" aria-label={t("抓手模式")} title={t("抓手：拖动空白移动画布")} aria-pressed={pointerMode === 'hand'} onClick={() => setPointerMode('hand')}><Hand size={17} aria-hidden="true" /></button>
          <button type="button" aria-label={t("框选模式")} title={t("框选：拖动空白选择节点")} aria-pressed={pointerMode === 'select'} onClick={() => setPointerMode('select')}><MousePointer2 size={17} aria-hidden="true" /></button>
        </div>
  </>);
  const connectionTools = (<>
        <select aria-label={t("连线显示")} title={t("关键连线保留镜头内制作连接；选中节点展开其参考与审核连线")} value={connectionMode}
          onChange={event => setConnectionMode(event.target.value as 'key' | 'all')}>
          <option value="key">{t("关键连线")}</option><option value="all">{t("全部连线")}</option>
        </select>
  </>);
  return (
    <div ref={canvas} tabIndex={0} aria-label={t("制作画布")} data-pointer-mode={previewing ? 'hand' : pointerMode} className={`production-canvas ${dropActive ? "is-file-drop" : ""}`} onPointerDownCapture={event => {
      const target = event.target as globalThis.Node;
      if (!optionsMenu.current?.contains(target) && !layoutTrigger.current?.contains(target)) optionsMenu.current?.hidePopover();
    }} onKeyDownCapture={event => {
      if (event.key === 'Escape' && optionsMenu.current?.matches(':popover-open')) {
        event.preventDefault(); event.stopPropagation(); optionsMenu.current.hidePopover(); layoutTrigger.current?.focus({ preventScroll: true });
      }
    }} onKeyDown={event => {
      if ((event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) &&
        (event.target === event.currentTarget || (event.target as Element).classList.contains('react-flow__pane'))) {
        event.preventDefault();
        const bounds = canvas.current!.getBoundingClientRect();
        openContextMenu({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 });
      }
      if (event.key === 'Escape' && donoProposal && !donoProposal.busy) {
        event.preventDefault(); event.stopPropagation(); donoProposal.onClose();
      }
    }} onDragOver={event => {
      if (!event.dataTransfer.types.includes(PROJECT_FILE_DRAG_TYPE) && !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.dataTransfer.dropEffect = importing || previewing || !ws.project ? 'none' : 'copy'; setDropActive(Boolean(ws.project) && !importing && !previewing);
    }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as globalThis.Node | null)) setDropActive(false); }} onDrop={event => {
      const payload = event.dataTransfer.getData(PROJECT_FILE_DRAG_TYPE);
      if (!payload && !event.dataTransfer.types.includes('Files')) return;
      event.preventDefault(); event.stopPropagation(); setDropActive(false);
      if (!ws.project || importing || previewing) return;
      try {
        if (!payload) {
          const bridge = getDesktopBridge()!;
          const sources = Array.from(event.dataTransfer.files).map(file => bridge.getPathForFile(file));
          void addFiles(ws.project.sessionId, sources, { x: event.clientX, y: event.clientY }, true);
          return;
        }
        const value = JSON.parse(payload);
        if (!Array.isArray(value.relativePaths)) throw new Error();
        void addFiles(value.sessionId, value.relativePaths, { x: event.clientX, y: event.clientY });
      } catch { ws.setError("项目文件拖拽信息无效，请重新拖入"); }
    }}>
      {(dropActive || importing) && <div className="canvas-file-drop-status" role="status">{importing ? t("正在导入素材") : t("添加图片或视频素材")}</div>}
      <div className="canvas-commandbar production-toolbar agent-work-heading merged-canvas-toolbar" aria-busy={runBusy}>
        {toolbarContext}
        <div className="canvas-run-controls" inert={previewing}>
        <button
          disabled={!ws.project}
          onClick={() => setLibraryOpen(!libraryOpen)}
          title={t("添加节点")}
          aria-label={t("添加节点")}
        >
          <Plus size={16} />
          <span>{t("添加")}</span></button>
        <button ref={runTrigger} className="canvas-run-trigger" disabled={!ws.project || runBusy || confirmingRun || Boolean(latestRun && ["queued", "running", "waiting_review"].includes(latestRun.status))} onClick={requestRun} title={t("运行流程")} aria-label={t("运行流程")}><Play size={16} /><span>{t("运行")}</span></button>
        {latestRun && ["queued", "running", "waiting_review"].includes(latestRun.status) && <button className="canvas-stop-run" disabled={runBusy} onClick={() => void runFlow("stop")} title={t("停止流程")}><CircleStop size={16} aria-hidden="true" /><span>{t("停止流程")}</span></button>}
        {latestRun && ["failed", "stopped", "changes_requested"].includes(latestRun.status) && <button disabled={runBusy} onClick={() => void runFlow("retry")} title={t("从冻结输入恢复流程")}><Redo2 size={16} aria-hidden="true" /><span>{t("恢复流程")}</span></button>}
        <button
          title={t("按制作关系整理")}
          aria-label={t("按制作关系整理")}
          disabled={!ws.workflow.nodes.length || layoutBusy}
          onClick={() => previewLayout(ws.state.scope === 'shot' ? 'shot' : 'all')}
        >
          <LayoutGrid size={16} />
          <span>{layoutBusy ? t("正在整理…") : t("按制作关系整理")}</span>
        </button>
        </div>
        {toolbarActions}
      </div>
      {confirmingRun && <section className="workflow-run-confirm" aria-labelledby="workflow-run-confirm-title" onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancelRunConfirmation(); } }}>
        <strong id="workflow-run-confirm-title">{t("确认运行")}{runNodeId ? ws.workflow.nodes.find(node => node.id === runNodeId)?.data.label || t("当前节点") : ws.state.scope === "all" ? t("全部流程") : t("当前镜头")}</strong>
        <dl>
          <div><dt>{t("生成任务")}</dt><dd>{confirmationGenerationCount} {t("个")}{runNodeId ? t(" · 当前节点") : ''}</dd></div>
        </dl>
        {ws.workflow.nodes.some(node=>node.data.extension&&['agent','driver'].includes(node.data.extension.execution.kind))&&<p>流程包含插件 Agent，将按插件预算调用当前模型，可能产生模型费用；下方媒体报价不包含语言模型调用。授权写入会记录在插件任务中。</p>}
        <div className="workflow-cost-quotes">
          {!runQuote && <p role="status">{t(runQuoteError) || t("正在估算费用…")}</p>}
          {runQuote?.jobs.map(job => <div key={job.nodeId}>
            <strong>{job.label} · {job.candidateCount || 1} {t("个候选 ·")}{t(providerCostLabel(job.provider))}</strong>
            <small>{job.provider.model}</small>
            {job.voice && <small>{t("音色")}{job.voice.name} · v{job.voice.revision} {t("· 起点")}{job.audioOffsetSeconds || 0}s</small>}
            <VideoReferenceSummary input={job} retained={Boolean(job.provider.videoCapabilities?.preservesVideoDuration && job.videoReference && (!job.videoTaskType || job.videoTaskType==='edit'))} />
            <GenerationCostDetails cost={job.provider.cost} />
          </div>)}
        </div>
        {runNodeId && runQuote && <ul className="workflow-confirm-sources" aria-label={t("本次节点输入")}>
          {runQuote.sources.map(source => <li key={source.nodeId}>{source.label} · {source.reused ? t("复用已有图片") : source.kind === 'script' ? t("项目剧本") : t("本地参考图")}</li>)}
        </ul>}
        {runQuote?.jobs.some(job => job.provider.sendsAssets) && <p>{t("参考素材会发送给远端模型供应商。")}</p>}
        <div className="workflow-review-actions">
          <button ref={confirmCancel} type="button" onClick={cancelRunConfirmation}>{t("取消")}</button>
          <button className="is-primary" type="button" disabled={runBusy || !runQuote || runQuote.jobs.some(job => job.provider.cost.details?.blocked)} onClick={() => void runFlow("create")}><BadgeCheck size={16} aria-hidden="true" />{t("确认提交")}{confirmationGenerationCount} {t("个任务")}</button>
        </div>
      </section>}
      {pluginError && <p className="canvas-plugin-error" role="alert">{t(pluginError)}</p>}
      {pluginProposal && <section className="canvas-plugin-proposal" aria-labelledby="canvas-plugin-proposal-title">
        <header>
          <strong id="canvas-plugin-proposal-title">{pluginProposal.title}</strong>
          <span>{pluginProposal.pluginName} · v{pluginProposal.version}</span>
        </header>
        <ul>{pluginProposal.summary.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
        {pluginProposal.note && <p>{pluginProposal.note}</p>}
        <div className="workflow-review-actions">
          <button type="button" disabled={pluginBusy} onClick={() => setPluginProposal(null)}>{t("放弃")}</button>
          <button type="button" className="is-primary" disabled={pluginBusy} onClick={() => void applyPluginProposal()}><BadgeCheck size={16} aria-hidden="true" />{t("应用修改")}</button>
        </div>
      </section>}
      {latestRun && (waitingReviewNode || t(latestRun.error ?? "")) && <section className="workflow-attention" aria-label={t("流程待处理")} aria-busy={runBusy}>
        {latestRun.error && <p className="workflow-run-message" role="status">{t(latestRun.error)}</p>}
        {waitingReviewNode && <div className="workflow-review-gate">
          <div>
            <strong>{t("人工审核 ·")}{waitingReviewNode.label}</strong>
            {waitingReviewNode.output && <pre style={{whiteSpace:'pre-wrap',maxHeight:180,overflow:'auto'}}>{waitingReviewNode.output.kind==='text'?waitingReviewNode.output.text:JSON.stringify(waitingReviewNode.output,null,2)}</pre>}
            <span>{waitingReviewNode.mediaInputs.length} {t("个上游媒体来源")}</span>
          </div>
          <label htmlFor="workflow-review-note">{t("审核说明")}<small>{t("退回时必填")}</small></label>
          <textarea id="workflow-review-note" value={reviewNote} maxLength={1000} disabled={runBusy} onChange={(event) => setReviewNote(event.target.value)} placeholder={t("填写修改要求或通过说明")} />
          <div className="workflow-review-actions">
            <button type="button" disabled={runBusy} onClick={() => void reviewFlow("changes_requested")}><MessageSquareWarning size={16} aria-hidden="true" />{t("退回修改")}</button>
            <button className="is-primary" type="button" disabled={runBusy} onClick={() => void reviewFlow("approved")}><BadgeCheck size={16} aria-hidden="true" />{t("审核通过")}</button>
          </div>
        </div>}
      </section>}
      <span className="sr-only" role="status" aria-live="polite">{t(runNotice)}</span>
      {donoProposal && <div className="canvas-layout-preview is-dono" role="region" tabIndex={-1} aria-label={t("Dono 画布方案预览")}>
        <LayoutGrid size={16} aria-hidden="true" /><span>{proposalStale ? t("画布已变化，请重新提出方案") : donoProposal.summary}
          {donoProposal.otherChanges > 0 && <small className="canvas-proposal-other">{t("同时应用")}{donoProposal.otherChanges} {t("项剧本 / 镜头 / 制作资料修改")}</small>}</span>
        <div className="canvas-layout-modes" role="group" aria-label={t("方案对照")}>
          <button type="button" aria-pressed={!showProposedLayout} onClick={() => setShowProposedLayout(false)}>{t("当前画布")}</button>
          <button type="button" aria-pressed={showProposedLayout} onClick={() => setShowProposedLayout(true)}>{t("拟议方案")}</button>
        </div>
        <button ref={layoutClose} type="button" title={t("关闭预览，保留待应用提案")} aria-label={t("关闭方案预览")} disabled={donoProposal.busy} onClick={donoProposal.onClose}><X size={16} /></button>
        <button type="button" disabled={donoProposal.busy} onClick={donoProposal.onDiscard}><Undo2 size={16} />{t("放弃方案")}</button>
        <button type="button" disabled={donoProposal.busy || proposalStale} onClick={donoProposal.onApply}><Check size={16} />{t("应用本轮")}</button>
        {showProposedLayout && <div className="canvas-proposal-legend" aria-label={t("方案标记")}><span data-proposal-state="added">{t("+ 待新增")}</span><span data-proposal-state="removed">{t("− 待删除")}</span><span data-proposal-state="changed">{t("待修改")}</span></div>}
      </div>}
      {layoutPreview && <div className="canvas-layout-preview" role="region" aria-label={t("整理预览")} onKeyDown={event => {
        if (event.key === 'Escape') { event.preventDefault(); cancelLayout(); }
      }}>
        <LayoutGrid size={16} aria-hidden="true" />
        <select aria-label={t("整理范围")} value={layoutPreview.scope} onChange={event => previewLayout(event.target.value as 'all' | 'shot' | 'node')}>
          <option value="all">{t("全部画布")}</option><option value="shot" disabled={!ws.state.activeShotId}>{t("当前镜头")}</option>
          <option value="node" disabled={!selected}>{t("当前节点")}</option>
        </select>
        <span>{layoutPreview.nodeCount} {t("个节点")}{layoutPreview.shotOrder.length ? ` · ${layoutPreview.shotOrder.map(id => ws.shots.find(shot => shot.id === id)?.shotNumber).join(' → ')}` : ''}</span>
        <button ref={layoutCancel} type="button" onClick={cancelLayout}><X size={16} />{t("取消")}</button>
        <button type="button" onClick={applyLayout} disabled={JSON.stringify(ws.workflow) !== JSON.stringify(layoutPreview.before)}><Check size={16} />{t("应用整理")}</button>
      </div>}
      <ReactFlow<FlowNode>
        proOptions={{ hideAttribution: true }}
        panOnDrag={previewing || pointerMode === 'hand' ? [0, 1, 2] : [1, 2]}
        onPaneContextMenu={event => { event.preventDefault(); openContextMenu({ x: event.clientX, y: event.clientY }); }}
        onMoveStart={event => { contextMenu.current?.hidePopover(); if (event) optionsMenu.current?.hidePopover(); }}
        selectionOnDrag={!previewing && pointerMode === 'select'}
        selectionMode={SelectionMode.Partial}
        panActivationKeyCode="Space"
        nodesDraggable={!previewing}
        nodesConnectable={!previewing}
        elementsSelectable={!previewing}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        nodeClickDistance={4}
        nodeDragThreshold={4}
        minZoom={0.1}
        maxZoom={10}
        deleteKeyCode={canvasDeleteKeys}
        onBeforeDelete={async ({ nodes, edges }) => {
          if (previewing) return false;
          if (canvas.current?.querySelector('.react-flow')?.contains(document.activeElement)) {
            requestRemove(nodes.map(node => node.id), edges.map(edge => edge.id));
          }
          return false;
        }}
        onInit={(instance) => {
          flow.current = instance;
          const viewport = ws.state.viewports[scopeKey];
          if (viewport) void instance.setViewport(viewport);
          else void instance.fitView({ maxZoom: 0.9, padding: 0.2 });
        }}
        onMoveEnd={(_event, viewport) => {
          // React Flow transforms the viewport during the gesture. Updating this
          // readout per frame would rebuild every controlled node unnecessarily.
          setZoom(viewport.zoom);
          if (previewing) return;
          ws.patch((previous) => ({
            ...previous,
            viewports: { ...previous.viewports, [scopeKey]: viewport },
          }));
        }}
        onNodeDragStart={() => saveHistory()}
        onSelectionDragStart={() => saveHistory()}
        onNodeClick={(event, node) => {
          if (previewing) return;
          if ((event.target as Element).closest('.react-flow__handle')) return;
          const original = ws.workflow.nodes.find(
            (item) => item.id === node.id,
          );
          if (original?.shotId)
            ws.openShot(original.shotId, original.data.configId || undefined);
          ws.patch({ selectedNodeId: node.id });
        }}
        onNodeDoubleClick={(event, node) => {
          if (previewing) return;
          if ((event.target as Element).closest('.react-flow__handle')) return;
          const original = ws.workflow.nodes.find(
            (item) => item.id === node.id,
          );
          if (original?.shotId) onOpenShot(original);
        }}
        onNodesChange={(changes) => {
          const selection = changes.filter(item => item.type === 'select');
          if (selection.length && !previewing) setSelectedNodeIds(previous => {
            const next = new Set(previous);
            for (const item of selection) { if (item.selected) next.add(item.id); else next.delete(item.id); }
            return next.size === previous.size && [...next].every(id => previous.has(id)) ? previous : next;
          });
          const dimensions = changes.filter((item) => item.type === "dimensions");
          if (dimensions.length) setMeasurements(previous => {
            const next = new Map(previous);
            for (const item of dimensions) {
              if (item.dimensions && (previous.get(item.id)?.width !== item.dimensions.width || previous.get(item.id)?.height !== item.dimensions.height)) next.set(item.id, item.dimensions);
            }
            return [...next].every(([id, size]) => previous.get(id) === size) ? previous : next;
          });
          const positions = changes.filter((item) => item.type === "position");
          if (!positions.length || previewing) return;
          const next = applyNodeChanges(positions, graph.current.nodes);
          const moved = graph.current.nodes.map((node, index) => {
            const position = next[index].position;
            return node.position.x === position.x && node.position.y === position.y ? node : { ...node, position };
          });
          if (moved.every((node, index) => node === graph.current.nodes[index])) return;
          change({
            ...graph.current,
            nodes: moved,
          });
        }}
        isValidConnection={validConnection}
        onConnect={(connection) => {
          if (previewing) return;
          if (!validConnection(connection)) return;
          saveHistory();
          change({
            ...graph.current,
            edges: addEdge(
              { ...connection, id: crypto.randomUUID() },
              graph.current.edges,
            ) as LocalWorkflow["edges"],
          });
        }}
      >
        <Background color="var(--wb-grid)" gap={24} />
        <Controls className="canvas-viewport-controls nopan nowheel" aria-label={t("画布工具")} position="bottom-center" showInteractive={false} showZoom={false} showFitView={false} orientation="horizontal">
        <div className="canvas-tool-controls" inert={previewing}>
        {primaryTools}
        {!compactToolbar && <>{viewScope}{connectionTools}</>}
        <button ref={layoutTrigger} className="canvas-options-trigger" type="button" popoverTarget={optionsId} title={t("更多画布工具")} aria-label={t("更多画布工具")}><MoreHorizontal size={18} /></button>
        <div ref={optionsMenu} id={optionsId} popover="auto" className="canvas-options" role="group" aria-label={t("画布工具")} onClick={event => {
          if ((event.target as Element).closest('button:not(:disabled)')) optionsMenu.current?.hidePopover();
        }}>
        {compactToolbar && <div className="canvas-secondary-tools">{viewScope}{connectionTools}</div>}
        <strong className="canvas-tool-group-label">{t("节点操作")}</strong>
        <button
          title={t("扩展命令")}
          aria-label={t("扩展命令")}
          disabled={!ws.project || (!pluginCommands.length && !pluginProposal && !pluginUndoId)}
          onClick={() => { setPluginCommandsOpen(value => !value); setPluginError(''); }}
        >
          <Puzzle size={16} />
          <span>{t("扩展命令")}</span>
        </button>
        {pluginUndoId && <button
          title={t("撤销扩展修改")}
          aria-label={t("撤销扩展修改")}
          disabled={pluginBusy}
          onClick={() => void undoPluginApplication()}
        >
          <Undo2 size={16} />
          <span>{t("撤销扩展修改")}</span>
        </button>}
        <button
          title={t("复制节点")}
          aria-label={t("复制节点")}
          disabled={!selected}
          onClick={() => {
            if (!selected) return;
            saveHistory();
            const id = crypto.randomUUID();
            const config = ws.state.configs[selected.data.configId || ""];
            if (config)
              ws.patch((previous) => ({
                ...previous,
                configs: {
                  ...previous.configs,
                  [id]: {
                    ...config,
                    id,
                    name: `${config.name.slice(0, 70)} · 副本`,
                    revision: 0,
                  },
                },
              }));
            change({
              ...ws.workflow,
              nodes: [
                ...ws.workflow.nodes,
                {
                  ...selected,
                  id,
                  position: placeNode({
                    x: selected.position.x + 40,
                    y: selected.position.y + 40,
                  }),
                  data: {
                    ...selected.data,
                    label: `${selected.data.label} · 副本`,
                    configId: config ? id : null,
                  },
                },
              ],
            });
            if (config && selected.shotId) ws.openShot(selected.shotId, id);
            ws.patch({ selectedNodeId: id });
          }}
        >
          <Copy size={16} />
          <span>{t("复制节点")}</span>
        </button>
        <button
          title={t("移除节点 (Delete / Backspace)")}
          aria-label={t("移除节点")}
          disabled={!selected}
          onClick={() => { if (selected) requestRemove([selected.id]); }}
        >
          <Trash2 size={16} />
          <span>{t("移除节点")}</span>
        </button>
        <strong className="canvas-tool-group-label">{t("视图")}</strong>
        <button type="button" onClick={() => void flow.current?.fitView({ padding: 0.2, maxZoom: 0.9 })}><LocateFixed size={16} /><span>{t("显示全部节点")}</span></button>
        <label>
          <input
            type="checkbox"
            checked={minimap}
            onChange={(event) => setMinimap(event.target.checked)}
          />
          {t("小地图")}</label>
        </div>
        </div>
        <div className="canvas-zoom-controls">
          <button type="button" className="react-flow__controls-button react-flow__controls-zoomout" aria-label={t("缩小画布")} title={t("缩小画布")} disabled={zoom <= 0.1} onClick={() => void flow.current?.zoomOut()}><Minus size={16} aria-hidden="true" /></button>
          <select className="canvas-zoom" aria-label={t("画布缩放")} title={t("画布缩放")} value={zoomPercent}
            onChange={event => void flow.current?.zoomTo(Number(event.target.value) / 100)}>
            {!zoomPresets.includes(zoomPercent) && <option value={zoomPercent}>{zoomPercent}%</option>}
            {zoomPresets.map(value => <option key={value} value={value}>{value}%</option>)}
          </select>
          <button type="button" className="react-flow__controls-button react-flow__controls-zoomin" aria-label={t("放大画布")} title={t("放大画布")} disabled={zoom >= 10} onClick={() => void flow.current?.zoomIn()}><Plus size={16} aria-hidden="true" /></button>
          <span className="canvas-viewport-divider" aria-hidden="true" />
          <button type="button" className="react-flow__controls-button react-flow__controls-fitview" aria-label={t("适配画布")} title={t("显示全部节点")} onClick={() => void flow.current?.fitView()}><Scan size={16} aria-hidden="true" /></button>
        </div>
        </Controls>
        {minimap && <MiniMap position="top-right" pannable zoomable nodeColor="var(--wb-raised)" maskColor="var(--wb-minimap-mask)" />}
      </ReactFlow>
      <div ref={contextMenu} popover="auto" className="canvas-context-menu" role="menu" aria-label={t("画布快捷操作")}
        onClick={event => {
          if ((event.target as Element).closest('button:not(:disabled)')) contextMenu.current?.hidePopover();
        }} onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Escape' || event.key === 'Tab') {
            if (event.key === 'Escape') event.preventDefault();
            contextMenu.current?.hidePopover(); canvas.current?.focus({ preventScroll: true });
            return;
          }
          if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }}>
        <span className="canvas-context-heading" role="presentation">{t("添加节点")}</span>
        {kinds.map(item => {
          const Icon = icons[item.kind];
          return <button key={item.kind} type="button" role="menuitem" onClick={() => add(item.kind, contextPoint.current)}><Icon size={16} aria-hidden="true" /><span>{item.label}</span><Plus size={14} aria-hidden="true" /></button>;
        })}
        {pluginNodes.map(item=><button key={item.id} role="menuitem" onClick={()=>addPluginNode(item)}><Puzzle size={16}/>{item.extension.title}</button>)}
        <hr role="separator" />
        <button type="button" role="menuitem" disabled={!history.current.length} onClick={undo}><Undo2 size={16} aria-hidden="true" />{t("撤销")}</button>
        <button type="button" role="menuitem" disabled={!future.current.length} onClick={redo}><Redo2 size={16} aria-hidden="true" />{t("重做")}</button>
        <button type="button" role="menuitem" disabled={!ws.workflow.nodes.length || layoutBusy} onClick={() => previewLayout(ws.state.scope === 'shot' ? 'shot' : 'all')}><LayoutGrid size={16} aria-hidden="true" />{t("按制作关系整理")}</button>
        <button type="button" role="menuitem" onClick={() => void flow.current?.fitView({ padding: 0.2, maxZoom: 0.9 })}><LocateFixed size={16} aria-hidden="true" />{t("显示全部节点")}</button>
        <hr role="separator" />
        <button type="button" role="menuitemcheckbox" aria-checked={pointerMode === 'hand'} onClick={() => setPointerMode('hand')}><Hand size={16} aria-hidden="true" /><span>{t("抓手模式")}</span>{pointerMode === 'hand' && <Check size={14} aria-hidden="true" />}</button>
        <button type="button" role="menuitemcheckbox" aria-checked={pointerMode === 'select'} onClick={() => setPointerMode('select')}><MousePointer2 size={16} aria-hidden="true" /><span>{t("框选模式")}</span>{pointerMode === 'select' && <Check size={14} aria-hidden="true" />}</button>
        <button type="button" role="menuitemcheckbox" aria-checked={minimap} onClick={() => setMinimap(value => !value)}><LayoutGrid size={16} aria-hidden="true" /><span>{t("小地图")}</span>{minimap && <Check size={14} aria-hidden="true" />}</button>
      </div>
      <dialog ref={deleteDialog} className="workbench-dialog canvas-delete-dialog" role="alertdialog"
        aria-labelledby="canvas-delete-title" aria-describedby="canvas-delete-description"
        onCancel={() => setPendingDelete(null)} onClose={() => setPendingDelete(null)}
        onKeyDown={event => event.stopPropagation()}>
        <header><h2 id="canvas-delete-title">{t("确认删除")}{deletingNodes.length > 1 ? t("这 {{value0}} 个节点", { value0: deletingNodes.length }) : t("节点")}{t("吗？")}</h2></header>
        <div className="dialog-body" id="canvas-delete-description">
          <p className="canvas-delete-names">{deletingNodes.map(node => node.data.label).join('、')}</p>
          <p>{t("节点、备注及未绑定的提示词和参数草稿将从画布移除")}{deletingEdgeCount ? t("，同时断开 {{value0}} 条连线", { value0: deletingEdgeCount }) : ''}。</p>
          <p>{t("项目镜头、已保存的生成方案、素材文件和历史生成记录会保留。删除后可通过画布工具栏撤销。")}</p>
        </div>
        <footer>
          <button type="button" autoFocus onClick={() => setPendingDelete(null)}>{t("取消")}</button>
          <button type="button" className="canvas-delete-confirm" disabled={!deletingNodes.length} onClick={() => {
            if (pendingDelete && pendingDelete.sessionId === ws.project?.sessionId) removeElements(deletingNodes.map(node => node.id), pendingDelete.edgeIds);
            setPendingDelete(null);
          }}><Trash2 size={15} aria-hidden="true" />{t("确认删除")}</button>
        </footer>
      </dialog>
      {!visibleIds.size && (
        <div className="canvas-empty">
          <Film size={26} />
          <strong>
            {ws.state.scope === "shot" ? t("此镜头尚未编排") : t("画布为空")}
          </strong>
          <button disabled={!ws.project} onClick={() => add("video")}>
            <Plus size={15} />
            {t("添加视频节点")}</button>
        </div>
      )}
      {libraryOpen && (
        <div className="node-library">
          <header>
            <strong>{t("添加节点")}</strong>
            <button
              title={t("关闭节点库")}
              aria-label={t("关闭节点库")}
              onClick={() => setLibraryOpen(false)}
            >
              <X size={16} />
            </button>
          </header>
          <label className="workbench-search">
            <Search size={14} />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("搜索节点类型")}
              aria-label={t("搜索节点类型")}
            />
          </label>
          {pluginNodes.filter(item=>item.extension.title.includes(query)).map(item=><button key={item.id} onClick={()=>addPluginNode(item)}>{item.extension.title}<Plus size={15}/></button>)}
          {kinds
            .filter((item) => item.label.includes(query))
            .map((item) => (
              <button key={item.kind} onClick={() => add(item.kind)}>
                {item.label}
                <Plus size={15} />
              </button>
            ))}
        </div>
      )}
      {pluginCommandsOpen && <div className="node-library canvas-plugin-library">
        <header>
          <strong>{t("扩展命令")}</strong>
          <button title={t("关闭扩展命令")} aria-label={t("关闭扩展命令")} onClick={() => setPluginCommandsOpen(false)}><X size={16} /></button>
        </header>
        {pluginCommands.length ? pluginCommands.map(command => <button key={command.id} disabled={pluginBusy} onClick={() => void previewPluginCommand(command)}>
          <span><strong>{command.title}</strong><small>{command.pluginName} · v{command.version}</small></span>
          <Puzzle size={15} />
        </button>) : <p className="canvas-plugin-empty">{t("没有可用的扩展命令")}</p>}
      </div>}
    </div>
  );
}

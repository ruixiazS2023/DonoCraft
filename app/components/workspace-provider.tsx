"use client";
import { useOfficialWorkbench } from './official-workbench-provider';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  GenerationConfig,
  GenerationProviderInfo,
  AgentRun,
  getDesktopBridge,
  LocalJob,
  LocalMedia,
  LocalProject,
  LocalShot,
  LocalWorkflow,
  MemoryItem,
  PluginInfo,
  UserMemoryItem,
  WorkflowRun,
  ProductionState,
  WorkspaceState,
  QueueSettingsState,
} from "../lib/desktop-bridge";
import type { ProductionContextSnapshot } from '../lib/production-context';
import { agentFeedbackStorageKey, defaultFeedbackPreferences, parseAgentFeedbackPreferences, type AgentFeedbackPreferences } from '../lib/agent-feedback';
import { playCompletionSound } from '../lib/completion-sound';
import { reuseRecords, jobVersionLabel } from '../lib/list-snapshots';
import { createRefreshQueue, workspacePollDelay } from '../lib/refresh-queue';
import { isActiveJob } from '../lib/agent-feedback';
import { themeStorageKey, type Theme } from '../lib/theme';
import { reuseWorkflowSnapshot, reuseWorkspaceSnapshot } from '../lib/workspace-snapshots';

export type SettingsSection = 'models' | 'appearance' | 'preferences' | 'generation' | 'feedback' | 'updates';

const initialWorkspace: WorkspaceState = {
  version: 1,
  revision: 0,
  script: "",
  fileName: "",
  scriptRanges: {},
  scriptEntities: {},
  descriptions: {},
  reviewNotes: {},
  configs: {},
  activeShotId: "",
  activeConfigId: "",
  module: "production",
  view: "shot",
  resourceTab: "shots",
  search: "",
  shotFilter: "all",
  previews: {},
  comparisons: {},
  playheads: {},
  selectedNodeId: "",
  scope: "all",
  viewports: {},
  focus: false,
  resourcesOpen: true,
  inspectorOpen: true,
  versionsOpen: true,
  configSelections: {},
  panelSizes: { resources: 232, inspector: 304, versions: 136 },
  shotOrder: [],
  currentCut: null,
  storyboardNotes: {},
  cutAudio: {},
  cutTrims: {},
  cutChecks: {},
};

// IPC snapshots are JSON project data. Preserve identity on unchanged polls so
// consumers (including an open settings dialog) do not redraw every 1.8 seconds.
function unchangedSnapshot<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}

function useWorkspaceState() {
  const workbench = useOfficialWorkbench();
  const [project, setProject] = useState<LocalProject | null>(null);
  const pluginSession = useRef<string | null>(null);
  pluginSession.current = project?.sessionId || null;
  const [state, setState] = useState<WorkspaceState>(initialWorkspace);
  const [sourceShots, setShots] = useState<LocalShot[]>([]);
  const [jobs, setJobs] = useState<LocalJob[]>([]);
  const [media, setMedia] = useState<LocalMedia[]>([]);
  const [workflow, setWorkflow] = useState<LocalWorkflow>({
    nodes: [],
    edges: [],
  });
  const [workflowRuns, setWorkflowRuns] = useState<WorkflowRun[]>([]);
  const [queueSettings, setQueueSettings] = useState<QueueSettingsState | null>(null);
  const [productionState, setProductionState] = useState<ProductionState | null>(null);
  const [agentRuns, setAgentRuns] = useState<AgentRun[]>([]);
  // null: the memory list could not be read this time; the view says so instead of showing an empty list.
  const [memories, setMemories] = useState<MemoryItem[] | null>([]);
  // The user's own preferences: application level, the same in every project. null: could not be read.
  const [userMemories, setUserMemories] = useState<UserMemoryItem[] | null>([]);
  // The user's local plugins, application level like preferences. null: could not be read.
  const [plugins, setPlugins] = useState<PluginInfo[] | null>([]);
  const [provider, setProvider] = useState<GenerationProviderInfo>();
  const [contextSnapshot, setContextSnapshot] = useState<ProductionContextSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection | null>(null);
  const [theme, setTheme] = useState<Theme>('dark');
  const [themeSettingsError, setThemeSettingsError] = useState('');
  const [globalSettingsLoading, setGlobalSettingsLoading] = useState(true);
  const [feedbackPreferences, setFeedbackPreferences] = useState(defaultFeedbackPreferences);
  const soundEnabled = useRef(feedbackPreferences.completionSound);
  const [feedbackSettingsError, setFeedbackSettingsError] = useState('');
  const [modelSettingsRevision, setModelSettingsRevision] = useState(0);
  const [canvasFileRequest, setCanvasFileRequest] = useState<{ id: string; sessionId: string; relativePath: string } | null>(null);
  const [resourceRequest, setResourceRequest] = useState<{
    id: string;
    jobId?: string; versionId?: string;
    kind: "asset" | "media" | "script" | "new-shot" | "storyboard" | "image-generator" | "agent" | "canvas" | "shot" | "properties" | "files" | "shots" | "review" | "delivery" | "tasks";
  } | null>(null);
  const [locateNodeId, setLocateNodeId] = useState("");
  const [adoptionFeedback, setAdoptionFeedback] = useState<{ id: number; takeIds: string[]; nodeIds: string[]; shotIds: string[] } | null>(null);
  const adoptedSnapshot = useRef<{ projectId: string; ids: Set<string> } | null>(null);
  const [error, setError] = useState("");
  const [saveStatus, setSaveStatus] = useState<
    "saved" | "dirty" | "saving" | "error"
  >("saved");
  const current = useRef({
    project,
    state,
    workflow,
    dirty: false,
    graphDirty: false,
    loaded: false,
  });
  // Authoritative IPC baselines stay separate from shared rendering snapshots:
  // graph saves compare their serialized key order as well as their values.
  const base = useRef<WorkspaceState | null>(null);
  const graphBase = useRef<LocalWorkflow | null>(null);
  const generation = useRef(0);
  const refreshSequence = useRef(0);
  // Sharing equal snapshots preserves identity, so identity alone cannot reject
  // a graph read that started before an edit or a successful save.
  const graphVersion = useRef(0);
  const globalRefreshSequence = useRef(0);
  const openSettings = useCallback((section: SettingsSection = 'models') => setSettingsSection(section), []);
  const closeSettings = useCallback(() => setSettingsSection(null), []);
  useEffect(() => {
    setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  }, []);
  const saveTheme = useCallback((next: Theme) => {
    document.documentElement.dataset.theme = next;
    setTheme(next);
    try {
      localStorage.setItem(themeStorageKey, next);
      setThemeSettingsError('');
    } catch { setThemeSettingsError('主题已切换，但未能保存到本机；重启后可能恢复原主题。'); }
  }, []);
  useEffect(() => {
    try {
      const saved = parseAgentFeedbackPreferences(localStorage.getItem(agentFeedbackStorageKey));
      soundEnabled.current = saved.completionSound;
      setFeedbackPreferences(saved);
    }
    catch { setFeedbackSettingsError('反馈偏好读取失败，已使用默认设置'); }
  }, []);
  // Live terminal events only: route/project switches and historical refreshes never replay the chime.
  useEffect(() => getDesktopBridge()?.onAgentProgress(update => {
    if (update.progress === null && update.status === 'completed' && soundEnabled.current) void playCompletionSound();
  }), []);
  const saveFeedbackPreferences = useCallback((change: Partial<AgentFeedbackPreferences>) => {
    const next = { ...feedbackPreferences, ...change };
    soundEnabled.current = next.completionSound;
    setFeedbackPreferences(next);
    try {
      localStorage.setItem(agentFeedbackStorageKey, JSON.stringify(next));
      setFeedbackSettingsError('');
    } catch { setFeedbackSettingsError('反馈偏好未能保存到本机'); }
  }, [feedbackPreferences]);
  const readGlobalSettings = useCallback(async () => {
    const request = ++globalRefreshSequence.current;
    const sessionId = pluginSession.current;
    const bridge = getDesktopBridge();
    const [nextUserMemories, nextPlugins] = bridge ? await Promise.all([
      bridge.listUserMemories().catch(() => { setError('用户记忆读取失败，已保留上次内容'); return undefined; }),
      bridge.listPlugins(sessionId).catch(() => { setError('插件列表读取失败，已保留上次内容'); return undefined; }),
    ]) : [undefined, undefined];
    if (request !== globalRefreshSequence.current || pluginSession.current !== sessionId) return;
    if (nextUserMemories !== undefined) setUserMemories(previous => unchangedSnapshot(previous, nextUserMemories));
    if (nextPlugins !== undefined) setPlugins(previous => unchangedSnapshot(previous, nextPlugins));
    setGlobalSettingsLoading(false);
  }, []);
  const refreshGlobalSettings = useMemo(() => createRefreshQueue(readGlobalSettings, () => 0), [readGlobalSettings]);
  useEffect(() => {
    void refreshGlobalSettings();
    return () => { globalRefreshSequence.current++; };
  }, [refreshGlobalSettings, project?.sessionId]);

  const patch = useCallback(
    (
      change:
        | Partial<WorkspaceState>
        | ((previous: WorkspaceState) => WorkspaceState),
    ) => {
      if (!current.current.loaded) return;
      const previous = current.current.state;
      let next =
        typeof change === "function"
          ? change(previous)
          : { ...previous, ...change };
      if (typeof window !== 'undefined' && window.innerWidth <= 800 && next.resourcesOpen && next.inspectorOpen) {
        next = !previous.resourcesOpen ? { ...next, inspectorOpen: false } : { ...next, resourcesOpen: false };
      }
      if (JSON.stringify(next) === JSON.stringify(previous)) return;
      current.current.state = next;
      current.current.dirty = true;
      setState(next);
      setSaveStatus("dirty");
    },
    [],
  );
  const updateWorkflow = useCallback((next: LocalWorkflow) => {
    if (!current.current.loaded) return;
    graphVersion.current++;
    current.current.workflow = next;
    current.current.graphDirty = true;
    setWorkflow(next);
    setSaveStatus("dirty");
  }, []);
  // Rendering reuses objects; IPC conflict checks need the authoritative key order.
  const workflowSnapshot = useCallback(() => ({ workflow: current.current.workflow, base: graphBase.current }), []);
  const reloadWorkflow = useCallback(async () => {
    const active = current.current.project;
    if (!active || !current.current.loaded) return;
    const discarded = current.current.workflow;
    const version = graphVersion.current;
    try {
      const incoming = await getDesktopBridge()!.getWorkflow(active.sessionId);
      if (current.current.project?.sessionId !== active.sessionId || graphVersion.current !== version || current.current.workflow !== discarded) return;
      const graph = reuseWorkflowSnapshot(discarded, incoming);
      graphVersion.current++;
      current.current.workflow = graph;
      current.current.graphDirty = false;
      graphBase.current = incoming;
      setWorkflow(graph);
      setSaveStatus(current.current.dirty ? "dirty" : "saved");
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "画布读取失败，请重试");
    }
  }, []);
  const flush = useCallback(() => {
    const value = current.current;
    if (!value.loaded || !value.project || (!value.dirty && !value.graphDirty))
      return true;
    try {
      const bridge = getDesktopBridge()!;
      setSaveStatus("saving");
      if (value.dirty) {
        const saved = bridge.writeWorkspace(value.project.sessionId, value.state, base.current,
          value.graphDirty ? { workflow: value.workflow, base: graphBase.current } : undefined);
        graphVersion.current++;
        value.state = reuseWorkspaceSnapshot(value.state, saved.workspace);
        base.current = saved.workspace;
        value.dirty = false;
        value.workflow = reuseWorkflowSnapshot(value.workflow, saved.workflow);
        graphBase.current = saved.workflow;
        value.graphDirty = false;
        setState(value.state);
        setWorkflow(value.workflow);
        if (saved.conflicts) setError(`你和 Agent 改了同一处，已保留你的 ${saved.conflicts} 处修改`);
      }
      if (value.graphDirty) {
        const saved = bridge.writeWorkflow(
          value.project.sessionId,
          value.workflow,
          graphBase.current,
        );
        value.workflow = reuseWorkflowSnapshot(value.workflow, saved);
        graphVersion.current++;
        graphBase.current = saved;
        value.graphDirty = false;
        setWorkflow(value.workflow);
      }
      setSaveStatus("saved");
      return true;
    } catch (cause) {
      setSaveStatus("error");
      setError(cause instanceof Error ? cause.message : "保存失败，请重试");
      return false;
    }
  }, []);

  // Agent turns write shots in the main process; a change in the runs means the workspace may have moved on.
  const agentRunsSignature = useRef("");
  const activeRefresh = useRef(false);
  const projectReadError = useRef("");
  const readProject = useCallback(async () => {
    const active = current.current.project;
    const epoch = generation.current;
    const request = ++refreshSequence.current;
    if (!active || !current.current.loaded) return;
    const bridge = getDesktopBridge()!;
    try {
      const reads = await Promise.allSettled([
        bridge.listShots(active.sessionId), bridge.listJobs(active.sessionId), bridge.listMedia(active.sessionId),
        bridge.listAgentRuns(active.sessionId), bridge.listMemories(active.sessionId), bridge.getQueueSettings(active.sessionId),
        bridge.listWorkflowRuns(active.sessionId), bridge.getProductionState(active.sessionId),
      ] as const);
      if (epoch !== generation.current || request !== refreshSequence.current) return;
      const failures: string[] = [];
      const retainFailure = (label: string, reason: unknown) => {
        const message = reason instanceof Error ? reason.message : '';
        const code = /\b(?:SQLITE_[A-Z_]+|EACCES|ENOSPC|EROFS|EDQUOT|EIO|EBUSY)\b/.exec(message)?.[0];
        failures.push(`${label}读取失败，保留上次内容${code ? `（${code}）` : ''}`);
      };
      const labels = ['镜头', '生成任务', '媒体', 'Dono记录', '项目记忆', '队列设置', '流程记录', '制作状态'];
      reads.forEach((read, index) => { if (read.status === 'rejected') retainFailure(labels[index], read.reason); });
      const valueOf = <T,>(read: PromiseSettledResult<T>): T | undefined => read.status === 'fulfilled' ? read.value : undefined;
      const nextShots = valueOf(reads[0]), result = valueOf(reads[1]), mediaResult = valueOf(reads[2]), nextAgentRuns = valueOf(reads[3]);
      const nextMemories = valueOf(reads[4]), nextQueueSettings = valueOf(reads[5]), nextWorkflowRuns = valueOf(reads[6]), nextProductionState = valueOf(reads[7]);
      activeRefresh.current = failures.length > 0 || Boolean(result?.jobs.some(isActiveJob) || nextAgentRuns?.some(run => run.status === 'running') || mediaResult?.items.some(item => ['queued', 'processing'].includes(item.status)));
      if (nextShots !== undefined) setShots(previous => unchangedSnapshot(previous, nextShots));
      if (result !== undefined) { setJobs(previous => reuseRecords(previous, result.jobs)); setProvider(previous => unchangedSnapshot(previous, result.provider)); }
      if (mediaResult !== undefined) setMedia(previous => unchangedSnapshot(previous, mediaResult.items));
      if (nextAgentRuns !== undefined) {
        setAgentRuns(previous => unchangedSnapshot(previous, nextAgentRuns));
        const signature = nextAgentRuns.map(run => `${run.id}:${run.updatedAt}`).join();
        if (signature !== agentRunsSignature.current) {
          agentRunsSignature.current = signature;
          void refreshGlobalSettings();
        }
      }
      // Agent writes the workspace and graph in separate stores. Read both on every
      // refresh so a newly-created node is visible even when the run signature did
      // not change (for example after a resumed or externally-triggered turn).
      // Unsaved local edits are never overwritten; the next save merges them onto
      // the newer state.
      if (!current.current.dirty) {
        const readFrom = current.current.state;
        try {
          const next = await bridge.readWorkspaceAsync(active.sessionId);
          if (epoch !== generation.current || request !== refreshSequence.current) return;
          if (!current.current.dirty && current.current.state === readFrom && next.revision > readFrom.revision) {
            const shared = reuseWorkspaceSnapshot(readFrom, next);
            current.current.state = shared;
            base.current = next;
            setState(shared);
          }
        } catch (reason) { retainFailure('工作区', reason); }
      }
      if (!current.current.graphDirty) {
        const readFrom = current.current.workflow;
        const version = graphVersion.current;
        try {
          const graph = await bridge.getWorkflow(active.sessionId);
          if (epoch !== generation.current || request !== refreshSequence.current) return;
          // A local edit may already have been saved while this read was in flight.
          if (!current.current.graphDirty && graphVersion.current === version && current.current.workflow === readFrom) {
            const shared = reuseWorkflowSnapshot(readFrom, graph);
            // Saving compares the authoritative JSON snapshot, including key
            // order. Keep it separate from objects shared for UI rendering.
            graphBase.current = graph;
            if (shared !== readFrom) {
              graphVersion.current++;
              current.current.workflow = shared;
              setWorkflow(shared);
            }
          }
        } catch (reason) { retainFailure('制作画布', reason); }
      }
      if (epoch !== generation.current || request !== refreshSequence.current) return;
      if (nextMemories !== undefined) setMemories(previous => unchangedSnapshot(previous, nextMemories));
      if (nextQueueSettings !== undefined) setQueueSettings(previous => unchangedSnapshot(previous, nextQueueSettings));
      if (nextWorkflowRuns !== undefined) setWorkflowRuns(previous => unchangedSnapshot(previous, nextWorkflowRuns));
      if (nextProductionState !== undefined) setProductionState(previous => unchangedSnapshot(previous, nextProductionState));
      if (result?.error) failures.push(result.error);
      if (mediaResult?.error) failures.push(mediaResult.error);
      const message = failures.join('；');
      const previousReadError = projectReadError.current;
      projectReadError.current = message;
      if (message) activeRefresh.current = true;
      // A successful read clears its own obsolete warning, while an unrelated
      // save/action error remains visible until handled by that operation/user.
      setError(previous => message || (previous === previousReadError ? '' : previous));
    } catch {
      if (epoch === generation.current && request === refreshSequence.current) {
        projectReadError.current = '项目数据读取失败，已保留上次内容，请重试';
        activeRefresh.current = true;
        setError(projectReadError.current);
      }
    }

  }, [refreshGlobalSettings]);
  const refresh = useMemo(() => createRefreshQueue(readProject, () => generation.current), [readProject]);

  useEffect(() => {
    let alive = true;
    let changed = false;
    const bridge = getDesktopBridge();
    const load = async (active: LocalProject | null) => {
      const epoch = ++generation.current;
      graphVersion.current++;
      base.current = null;
      graphBase.current = null;
      agentRunsSignature.current = "";
      activeRefresh.current = false;
      projectReadError.current = '';
      current.current = {
        project: active,
        state: initialWorkspace,
        workflow: { nodes: [], edges: [] },
        dirty: false,
        graphDirty: false,
        loaded: false,
      };
      setProject(active);
      setLoading(true);
      setShots([]);
      setJobs([]);
      setMedia([]);
      setWorkflowRuns([]);
      setQueueSettings(null);
      setProductionState(null);
      setAgentRuns([]);
      setMemories([]);
      setResourceRequest(null);
      setContextSnapshot(null);
      setLocateNodeId("");
      setError(active?.warning || "");
      setState(initialWorkspace);
      setWorkflow({ nodes: [], edges: [] });
      if (!active || !bridge) {
        setLoading(false);
        return;
      }
      try {
        const [restored, graph] = await Promise.all([bridge.readWorkspaceAsync(active.sessionId), bridge.getWorkflow(active.sessionId)]);
        if (!alive || epoch !== generation.current) return;
        base.current = restored;
        graphBase.current = graph;
        current.current = {
          project: active,
          state: restored,
          workflow: graph,
          dirty: false,
          graphDirty: false,
          loaded: true,
        };
        setState(restored);
        setWorkflow(graph);
        setSaveStatus("saved");
        await refresh();
      } catch (cause) {
        if (epoch === generation.current) {
          setError(cause instanceof Error ? cause.message : "工作区读取失败");
          setSaveStatus("error");
        }
      } finally {
        if (alive && epoch === generation.current) setLoading(false);
      }
    };
    const unsubscribe = bridge?.onProjectChanged((active) => {
      changed = true;
      void load(active);
    });
    if (bridge)
      void bridge
        .getActiveProject()
        .then((active) => {
          if (alive && !changed) void load(active);
        })
        .catch(() => {
          setLoading(false);
          setError("无法读取项目");
        });
    else setLoading(false);
    const save = (event: Event) => {
      if (!flush()) {
        event.preventDefault();
        if (event.type === "beforeunload")
          (event as BeforeUnloadEvent).returnValue = "";
      }
    };
    const navigate = (event: MouseEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("a[href]") &&
        !flush()
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", save);
    window.addEventListener("donocraft:flush-draft", save);
    document.addEventListener("click", navigate, true);
    let timer: ReturnType<typeof setTimeout>;
    let eventTimer: ReturnType<typeof setTimeout> | undefined;
    let globalReadAt = Date.now();
    const poll = async () => {
      await refresh();
      if (!alive) return;
      if (!document.hidden && Date.now() - globalReadAt >= 30000) {
        globalReadAt = Date.now(); void refreshGlobalSettings();
      }
      timer = setTimeout(poll, workspacePollDelay(activeRefresh.current, document.hidden));
    };
    const requestRefresh = () => {
      if (eventTimer !== undefined) return;
      eventTimer = setTimeout(() => { eventTimer = undefined; void refresh(); }, 100);
    };
    const resume = () => { if (!document.hidden) { requestRefresh(); void refreshGlobalSettings(); globalReadAt = Date.now(); } };
    const unsubscribeChanges = bridge?.onWorkspaceChanged(change => {
      if (change.settings) { void refreshGlobalSettings(); globalReadAt = Date.now(); }
      if (change.projectId === current.current.project?.id) requestRefresh();
    });
    const unsubscribeProgress = bridge?.onAgentProgress(update => {
      if (update.projectId === current.current.project?.id && (update.progress === null || !activeRefresh.current)) requestRefresh();
    });
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    timer = setTimeout(poll, 1800);
    return () => {
      alive = false;
      generation.current++;
      unsubscribe?.();
      clearTimeout(timer); clearTimeout(eventTimer);
      unsubscribeChanges?.(); unsubscribeProgress?.();
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      window.removeEventListener("beforeunload", save);
      window.removeEventListener("donocraft:flush-draft", save);
      document.removeEventListener("click", navigate, true);
    };
  }, [flush, refresh, refreshGlobalSettings]);
  useEffect(() => {
    if (saveStatus !== "dirty") return;
    const timer = window.setTimeout(flush, 300);
    return () => window.clearTimeout(timer);
  }, [state, workflow, saveStatus, flush]);

  const configFor = useCallback(
    (shotId: string, kind: "image" | "video" | "audio" = "video") => {
      const key = `${shotId}:${kind}`;
      return (
        current.current.state.configs[key] ||
        ({
          id: key,
          shotId,
          kind,
          name: kind === 'audio' ? '配音配置' : kind === "video" ? "视频配置" : "首帧配置",
          prompt: "",
          model: "",
          aspectRatio: "16:9",
          durationSeconds: 8,
          seed: "",
          parentJobId: null,
          changeNote: "",
          revision: 0,
        } as GenerationConfig)
      );
    },
    [],
  );
  const openShot = useCallback(
    (shotId: string, configId?: string) => {
      const preferred = configId || current.current.state.configSelections[shotId];
      const requested = preferred
        ? current.current.state.configs[preferred]
        : undefined;
      const config =
        requested?.shotId === shotId ? requested : configFor(shotId);
      const canPersistConfig = workbench.mode === 'default';
      const viewConfigId = canPersistConfig || current.current.state.configs[config.id] ? config.id : '';
      patch((previous) => ({
        ...previous,
        activeShotId: shotId,
        activeConfigId: viewConfigId,
        configSelections: viewConfigId ? { ...previous.configSelections, [shotId]: viewConfigId } : previous.configSelections,
        selectedNodeId:
          current.current.workflow.nodes.find(
            (node) =>
              node.shotId === shotId && node.data.configId === config.id,
          )?.id || "",
        configs: canPersistConfig ? { ...previous.configs, [config.id]: config } : previous.configs,
      }));
    },
    [configFor, patch, workbench.mode],
  );
  const bindNodeShot = useCallback((nodeId: string, shotId: string) => {
    const graph = current.current.workflow;
    const node = graph.nodes.find(item => item.id === nodeId);
    if (!node || node.shotId === (shotId || null)) return;
    const generation = !node.data.referenceVersionId && !node.data.mediaArtifactId && ['image', 'video', 'audio'].includes(node.data.kind);
    const existing = node.data.configId ? current.current.state.configs[node.data.configId] : undefined;
    const draft = existing ? { prompt: existing.prompt, model: existing.model, aspectRatio: existing.aspectRatio,
      durationSeconds: existing.durationSeconds, candidateCount: existing.candidateCount,
      referenceVersionIds: existing.referenceVersionIds, referenceRoles: existing.referenceRoles,
      voiceProfileId: existing.voiceProfileId, audioOffsetSeconds: existing.audioOffsetSeconds,
      videoTaskType: existing.videoTaskType, generateAudio: existing.generateAudio, negativePrompt: existing.negativePrompt, shotMode: existing.shotMode, multiShots: existing.multiShots, additionalVideoArtifactIds: existing.additionalVideoArtifactIds, additionalAudioArtifactIds: existing.additionalAudioArtifactIds, resolution: existing.resolution, connectionId: existing.connectionId, referenceAudioArtifactId: existing.referenceAudioArtifactId, videoProviderId: existing.videoProviderId, videoInputMode: existing.videoInputMode, referenceVideoArtifactId: existing.referenceVideoArtifactId } : node.data.generationDraft;
    const base = generation && shotId ? configFor(shotId, node.data.kind as 'image' | 'video' | 'audio') : undefined;
    const owned = current.current.state.configs[nodeId];
    const configId = owned && owned.shotId !== shotId ? crypto.randomUUID() : nodeId;
    const config = base ? { ...base, ...draft, id: configId,
      revision: (current.current.state.configs[configId]?.revision ?? base.revision) + 1 } : undefined;
    if (config) patch(previous => ({ ...previous, configs: { ...previous.configs, [config.id]: config } }));
    const { generationDraft: _draft, ...data } = node.data;
    updateWorkflow({ ...graph, nodes: graph.nodes.map(item => item.id === nodeId
      ? { ...item, shotId: shotId || null, data: { ...data, configId: config?.id || null,
        ...(!config && generation && draft ? { generationDraft: draft } : {}) } } : item) });
  }, [configFor, patch, updateWorkflow]);
  const updateConfig = useCallback(
    (config: GenerationConfig, change: Partial<GenerationConfig>) => {
      patch((previous) => {
        const latest = previous.configs[config.id] || config;
        return {
          ...previous,
          configs: {
            ...previous.configs,
            [config.id]: {
              ...latest,
              ...change,
              revision: latest.revision + 1,
            },
          },
        };
      });
    },
    [patch],
  );
  const acceptWorkspace = useCallback((next: WorkspaceState, sessionId?: string) => {
    if (!current.current.loaded || !current.current.project || (sessionId && current.current.project.sessionId !== sessionId)) return;
    // Unsaved edits are saved now, merged onto the newer state.
    if (sessionId && current.current.dirty) { flush(); return; }
    if (sessionId && current.current.state.revision > next.revision) return;
    const shared = reuseWorkspaceSnapshot(current.current.state, next);
    current.current.state = shared;
    base.current = next;
    current.current.dirty = false;
    setState(shared);
    setSaveStatus("saved");
  }, [flush]);
  const shots = useMemo(() => {
    const order = new Map(state.shotOrder.map((id, index) => [id, index]));
    return [...sourceShots].sort((left, right) => (order.get(left.id) ?? Infinity) - (order.get(right.id) ?? Infinity) || left.shotNumber.localeCompare(right.shotNumber, undefined, { numeric: true }));
  }, [sourceShots, state.shotOrder]);
  const visibleShots = useMemo(() => shots.filter((shot) => `${shot.shotNumber} ${shot.title}`.toLowerCase().includes(state.search.toLowerCase()) && (state.shotFilter === 'all' || shot.status === state.shotFilter)), [shots, state.search, state.shotFilter]);
  const cutShots = useMemo(() => (state.currentCut || []).flatMap(id => {
    const shot = sourceShots.find(item => item.id === id);
    return shot ? [shot] : [];
  }), [state.currentCut, sourceShots]);
  const navigationShots = state.currentCut?.includes(state.activeShotId) ? cutShots : visibleShots;
  const activeShotIndex = navigationShots.findIndex((shot) => shot.id === state.activeShotId);
  const stepShot = useCallback((direction: -1 | 1) => {
    const next = navigationShots[activeShotIndex + direction];
    if (activeShotIndex >= 0 && next && flush()) openShot(next.id);
  }, [navigationShots, activeShotIndex, flush, openShot]);
  useEffect(() => {
    if (loading || !project) { adoptedSnapshot.current = null; setAdoptionFeedback(null); return; }
    const selected = [
      ...jobs.filter(job => job.selected).map(job => ({ id: job.id, shotId: job.shotId, nodeId: job.nodeId })),
      ...media.filter(item => item.artifact_selected_at && !item.artifact_job_id && item.artifact_id)
        .map(item => ({ id: item.artifact_id!, shotId: item.artifact_shot_id, nodeId: undefined })),
    ];
    const previous = adoptedSnapshot.current;
    adoptedSnapshot.current = { projectId: project.id, ids: new Set(selected.map(take => take.id)) };
    if (previous?.projectId !== project.id) return;
    const added = selected.filter(take => !previous.ids.has(take.id));
    if (!added.length) return;
    setAdoptionFeedback({ id: Date.now(), takeIds: added.map(take => take.id),
      nodeIds: added.flatMap(take => take.nodeId ? [take.nodeId] : []), shotIds: added.flatMap(take => take.shotId ? [take.shotId] : []) });
    patch(previous => ({ ...previous, previews: { ...previous.previews,
      ...Object.fromEntries(added.filter(take => take.shotId).map(take => [take.shotId, take.id])) } }));
  }, [jobs, media, project?.id, loading, patch]);
  useEffect(() => {
    if (!adoptionFeedback) return;
    const timer = window.setTimeout(() => setAdoptionFeedback(null), 1800);
    return () => window.clearTimeout(timer);
  }, [adoptionFeedback]);
  const modelSettingsChanged = useCallback(() => { setModelSettingsRevision(value => value + 1); void refresh(); }, [refresh]);
  return {
    project,
    state,
    shots,
    cutShots,
    jobs,
    media,
    workflow,
    workflowRuns,
    productionState,
    queueSettings,
    agentRuns,
    memories,
    userMemories,
    plugins,
    provider,
    contextSnapshot,
    setContextSnapshot,
    loading,
    settingsSection,
    pluginsOpen, setPluginsOpen,
    canCreate: workbench.mode === 'default',
    theme,
    saveTheme,
    themeSettingsError,
    openSettings,
    closeSettings,
    globalSettingsLoading,
    refreshGlobalSettings,
    feedbackPreferences,
    feedbackSettingsError,
    saveFeedbackPreferences,
    modelSettingsRevision,
    canvasFileRequest,
    setCanvasFileRequest,
    modelSettingsChanged,
    error,
    saveStatus,
    patch,
    flush,
    refresh,
    setError,
    updateWorkflow,
    reloadWorkflow,
    workflowSnapshot,
    configFor,
    bindNodeShot,
    openShot,
    updateConfig,
    acceptWorkspace,
    visibleShots,
    activeShotIndex,
    navigationShotCount: navigationShots.length,
    stepShot,
    resourceRequest,
    setResourceRequest,
    locateNodeId,
    setLocateNodeId,
    adoptionFeedback,
  };
}

const WorkspaceContext = createContext<ReturnType<
  typeof useWorkspaceState
> | null>(null);
type GenerationResultsState = Pick<ReturnType<typeof useWorkspaceState>,
  'project' | 'jobs' | 'shots' | 'workflowRuns' | 'adoptionFeedback' | 'flush' | 'refresh' | 'setError'>;
const GenerationResultsContext = createContext<GenerationResultsState | null>(null);
type Workspace = ReturnType<typeof useWorkspaceState>;
type SettingsState = Pick<Workspace, 'project' | 'settingsSection' | 'theme' | 'saveTheme' | 'themeSettingsError' | 'openSettings' | 'closeSettings' | 'globalSettingsLoading' | 'refreshGlobalSettings' | 'feedbackPreferences' | 'feedbackSettingsError' | 'saveFeedbackPreferences' | 'modelSettingsChanged' | 'plugins' | 'userMemories' | 'memories' | 'refresh'> ;
const QueueSnapshotContext = createContext<QueueSettingsState | null>(null);
export function useQueueSnapshot() { return useContext(QueueSnapshotContext); }
const SettingsContext = createContext<SettingsState | null>(null);
export function useSettingsState() {
  const value = useContext(SettingsContext);
  if (!value) throw new Error("WorkspaceProvider missing");
  return value;
}
type ShellState = Pick<Workspace, 'pluginsOpen' | 'setPluginsOpen' | 'project' | 'jobs' | 'shots' | 'media' | 'provider' | 'loading' | 'error' | 'saveStatus' | 'settingsSection' | 'openSettings' | 'activeShotIndex' | 'navigationShotCount' | 'stepShot' | 'resourceRequest' | 'setResourceRequest' | 'setLocateNodeId' | 'flush' | 'openShot' | 'patch' | 'refresh' | 'setError'> & { state: Pick<WorkspaceState, 'activeShotId' | 'selectedNodeId' | 'focus' | 'configs'>; workflow: { nodes: { id: string; shotId: string | null; data: { label: string; configId?: string | null } }[] } };
const ShellContext = createContext<ShellState | null>(null);
export function useShellState() {
  const value = useContext(ShellContext);
  if (!value) throw new Error("WorkspaceProvider missing");
  return value;
}
export function WorkspaceProvider({ children }: { children: React.ReactNode }) {
  const ws = useWorkspaceState();
  const settings = useMemo(() => ({
    project: ws.project, settingsSection: ws.settingsSection, theme: ws.theme, saveTheme: ws.saveTheme, themeSettingsError: ws.themeSettingsError, openSettings: ws.openSettings, closeSettings: ws.closeSettings, globalSettingsLoading: ws.globalSettingsLoading, refreshGlobalSettings: ws.refreshGlobalSettings, feedbackPreferences: ws.feedbackPreferences, feedbackSettingsError: ws.feedbackSettingsError, saveFeedbackPreferences: ws.saveFeedbackPreferences, modelSettingsChanged: ws.modelSettingsChanged, plugins: ws.plugins, userMemories: ws.userMemories, memories: ws.memories, refresh: ws.refresh
  }), [ws.project, ws.settingsSection, ws.theme, ws.saveTheme, ws.themeSettingsError, ws.openSettings, ws.closeSettings, ws.globalSettingsLoading, ws.refreshGlobalSettings, ws.feedbackPreferences, ws.feedbackSettingsError, ws.saveFeedbackPreferences, ws.modelSettingsChanged, ws.plugins, ws.userMemories, ws.memories, ws.refresh]);
  // Search and task navigation need identity/labels, never graph coordinates.
  const previousNodes = useRef<ShellState['workflow']['nodes']>([]);
  const nextNodes = ws.workflow.nodes.map(node => ({ id: node.id, shotId: node.shotId, data: { label: node.data.label, configId: node.data.configId } }));
  if (nextNodes.length !== previousNodes.current.length || nextNodes.some((node, i) => {
    const before = previousNodes.current[i];
    return !before || node.id !== before.id || node.shotId !== before.shotId || node.data.label !== before.data.label || node.data.configId !== before.data.configId;
  })) previousNodes.current = nextNodes;
  const shellWorkflow = useMemo(() => ({ nodes: previousNodes.current }), [previousNodes.current]);
  const shellState = useMemo(() => ({ activeShotId: ws.state.activeShotId, selectedNodeId: ws.state.selectedNodeId, focus: ws.state.focus, configs: ws.state.configs }),
    [ws.state.activeShotId, ws.state.selectedNodeId, ws.state.focus, ws.state.configs]);
  const shell = useMemo(() => ({
    pluginsOpen: ws.pluginsOpen, setPluginsOpen: ws.setPluginsOpen, project: ws.project, jobs: ws.jobs, shots: ws.shots, media: ws.media, provider: ws.provider, loading: ws.loading, error: ws.error, saveStatus: ws.saveStatus, settingsSection: ws.settingsSection, openSettings: ws.openSettings, activeShotIndex: ws.activeShotIndex, navigationShotCount: ws.navigationShotCount, stepShot: ws.stepShot, resourceRequest: ws.resourceRequest, setResourceRequest: ws.setResourceRequest, setLocateNodeId: ws.setLocateNodeId, flush: ws.flush, openShot: ws.openShot, patch: ws.patch, refresh: ws.refresh, setError: ws.setError, state: shellState, workflow: shellWorkflow
  }), [ws.pluginsOpen, ws.setPluginsOpen, ws.project, ws.jobs, ws.shots, ws.media, ws.provider, ws.loading, ws.error, ws.saveStatus, ws.settingsSection, ws.openSettings, ws.activeShotIndex, ws.navigationShotCount, ws.stepShot, ws.resourceRequest, ws.setResourceRequest, ws.setLocateNodeId, ws.flush, ws.openShot, ws.patch, ws.refresh, ws.setError, shellState, shellWorkflow]);
  // Node positions, selection and save status do not change generation results.
  const results = useMemo(() => ({
    project: ws.project, jobs: ws.jobs, shots: ws.shots, workflowRuns: ws.workflowRuns,
    adoptionFeedback: ws.adoptionFeedback, flush: ws.flush, refresh: ws.refresh, setError: ws.setError,
  }), [ws.project, ws.jobs, ws.shots, ws.workflowRuns, ws.adoptionFeedback, ws.flush, ws.refresh, ws.setError]);
  return (
    <WorkspaceContext.Provider value={ws}>
      <QueueSnapshotContext.Provider value={ws.queueSettings}><SettingsContext.Provider value={settings}><ShellContext.Provider value={shell}>
        <GenerationResultsContext.Provider value={results}>{children}</GenerationResultsContext.Provider>
      </ShellContext.Provider></SettingsContext.Provider></QueueSnapshotContext.Provider>
    </WorkspaceContext.Provider>
  );
}
export function useGenerationResultsState() {
  const value = useContext(GenerationResultsContext);
  if (!value) throw new Error("WorkspaceProvider missing");
  return value;
}
export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("WorkspaceProvider missing");
  return value;
}
export const shotStatusLabels: Record<string, string> = {
  draft: "制作中",
  review: "待审核",
  approved: "已通过",
  changes_requested: "需修改",
};
export function versionLabel(job: LocalJob, jobs: LocalJob[]) {
  return jobVersionLabel(job, jobs);
}

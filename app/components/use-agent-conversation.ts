"use client";

import { objectReferenceKey, MAX_OBJECT_REFERENCES, type AgentObjectReference } from '../../shared/agent-object-references.cjs';
import { agentVideoCapability } from '../../shared/agent-video-capabilities.cjs';
import { OBJECT_REFERENCE_EVENT, parseObjectReferenceDrop } from '../lib/agent-object-drag';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AgentInbox, AgentDelivery, AgentAttachment, AgentCard, AgentConfirmationCard, AgentTarget, AgentMode, AgentRemembered, AgentRun, AgentThread, AgentTurn, AgentTurnProgress, LocalJob, ProviderSettings } from '../lib/desktop-bridge';
import type { GenerationParameterChanges } from '../../shared/generation-confirmation.cjs';
import { getDesktopBridge } from '../lib/desktop-bridge';
import type { AgentWorkspaceState } from '../lib/agent-workspace-state';
import { agentStorageKey, emptyAgentWorkspace, NEW_THREAD, parseAgentWorkspace, threadTimeline } from '../lib/agent-workspace-state';
import { useWorkspace } from './workspace-provider';
import { createBufferedDraft } from '../lib/buffered-draft';
import { reuseRecords } from '../lib/list-snapshots';
import { batchCardLabel, type AgentBatchCard } from '../lib/agent-batch';

const agentModeStorageKey = 'donocraft:agent-mode';
const parseMode = (value: string | null): AgentMode => value === 'plan' || value === 'ask' ? value : 'auto';
const errorMessage = (cause: unknown, fallback: string) => cause instanceof Error
  ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : fallback;

// One continuous conversation per thread, like a chat: the user sends a message at any time, a new message
// queues by default or steers the current turn; each turn's writes can be undone. Generation only happens from a card
// the user confirms.
export function useAgentConversation() {
  const ws = useWorkspace();
  const sessionId = ws.project!.sessionId;
  const projectId = ws.project!.id;
  const key = agentStorageKey(projectId);
  const [ui, setUi] = useState<AgentWorkspaceState>(emptyAgentWorkspace);
  const current = useRef(ui);
  const mounted = useRef(false);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState('');
  const [settings, setSettings] = useState<ProviderSettings>();
  const [changingModel, setChangingModel] = useState(false);
  const changingModelRef = useRef(false);
  const [mode, setModeState] = useState<AgentMode>('auto');
  const [busy, setBusy] = useState('');
  const busyRef = useRef(false);
  const [editingGenerationIds, setEditingGenerationIds] = useState<string[]>([]);
  const setGenerationEditing = useCallback((id: string, editing: boolean) => {
    setEditingGenerationIds(previous => editing ? previous.includes(id) ? previous : [...previous, id] : previous.filter(item => item !== id));
  }, []);
  // Errors and notices belong to the thread they happened in.
  const [message, setMessage] = useState<{ thread: string; error?: string; notice?: string }>();
  const [threads, setThreads] = useState<AgentThread[]>();
  const [inbox, setInbox] = useState<AgentInbox[]>([]);
  const [runs, setRuns] = useState<{ thread: string; list: AgentRun[] }>();
  // The message on its way to the main process, shown at once in the transcript.
  const [pending, setPending] = useState<{ thread: string; text: string; attachments: AgentAttachment[]; references: AgentObjectReference[]; replacing?: boolean }>();
  const sending = useRef(false);
  const [attaching, setAttaching] = useState(false);
  const attachingRef = useRef(false);
  // Pushed turn progress for this project, newer than the last polled run.
  const [live, setLive] = useState<Record<string, AgentTurnProgress>>({});
  const loadSequence = useRef(0);
  const threadKey = ui.threadId || NEW_THREAD;

  useEffect(() => {
    mounted.current = true;
    let restored = emptyAgentWorkspace();
    try {
      const saved = window.localStorage.getItem(key);
      if (saved) restored = parseAgentWorkspace(saved);
    } catch { setStorageError('本机草稿读取失败，原存储未清除。'); }
    current.current = restored;
    setUi(restored);
    try { setModeState(parseMode(window.localStorage.getItem(agentModeStorageKey))); } catch { /* keep auto */ }
    setReady(true);
    return () => { mounted.current = false; };
  }, [key]);

  useEffect(() => {
    let active = true;
    void getDesktopBridge()!.getProviderSettings().then(value => {
      if (active) setSettings(value);
    }).catch(() => { if (active) setMessage({ thread: current.current.threadId || NEW_THREAD, error: '模型配置读取失败' }); });
    return () => { active = false; };
  }, [key, ws.modelSettingsRevision]);

  const draftBuffer = useMemo(() => createBufferedDraft<AgentWorkspaceState>(
    value => window.localStorage.setItem(key, JSON.stringify(value)),
    ok => setStorageError(ok ? '' : '本机草稿保存失败，关闭窗口后可能丢失输入。'),
  ), [key]);
  const save = useCallback((change: (previous: AgentWorkspaceState) => AgentWorkspaceState, deferred = false) => {
    const next = change(current.current);
    current.current = next;
    setUi(next);
    return draftBuffer.save(next, deferred);
  }, [draftBuffer]);
  useEffect(() => {
    const flush = (event: Event) => {
      if (!draftBuffer.flush()) { event.preventDefault(); if (event.type === 'beforeunload') (event as BeforeUnloadEvent).returnValue = ''; }
    };
    const navigate = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('a[href]') && !draftBuffer.flush()) { event.preventDefault(); event.stopPropagation(); }
    };
    const hide = () => { if (document.hidden) draftBuffer.flush(); };
    window.addEventListener('beforeunload', flush);
    window.addEventListener('donocraft:flush-draft', flush);
    document.addEventListener('click', navigate, true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      draftBuffer.flush();
      window.removeEventListener('beforeunload', flush);
      window.removeEventListener('donocraft:flush-draft', flush);
      document.removeEventListener('click', navigate, true);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [draftBuffer]);

  // The thread list and the open thread are re-read whenever the project's runs change; the workspace
  // provider polls those, so a turn's activity and a card's job status stay current.
  const signature = `${ws.agentRuns.length}:${ws.agentRuns.reduce((latest, run) => run.updatedAt > latest ? run.updatedAt : latest, '')}`;
  const load = useCallback(async () => {
    const request = ++loadSequence.current;
    const threadId = current.current.threadId;
    const bridge = getDesktopBridge()!;
    try {
      const [nextThreads, nextInbox] = await Promise.all([bridge.listAgentThreads(sessionId), bridge.listAgentInbox(sessionId)]);
      const list = threadId && nextThreads.some(thread => thread.id === threadId) ? await bridge.listAgentRuns(sessionId, threadId) : [];
      if (!mounted.current || request !== loadSequence.current) return;
      setThreads(previous => reuseRecords(previous || [], nextThreads));
      setInbox(previous => reuseRecords(previous, nextInbox));
      if (threadId && !nextThreads.some(thread => thread.id === threadId)) { save(previous => ({ ...previous, threadId: null })); return; }
      setRuns(previous => ({ thread: threadId || NEW_THREAD, list: reuseRecords(previous?.thread === (threadId || NEW_THREAD) ? previous.list : [], list) }));
    } catch {
      if (mounted.current && request === loadSequence.current) setMessage({ thread: current.current.threadId || NEW_THREAD, error: '对话记录读取失败' });
    }
  }, [sessionId, save]);
  useEffect(() => { if (ready) void load(); }, [ready, load, ui.threadId, signature]);

  useEffect(() => { if (!ready || !inbox.length) return; const timer = window.setInterval(() => void load(), 1200); return () => window.clearInterval(timer); }, [ready, inbox.length, load]);

  const refresh = useRef(ws.refresh);
  refresh.current = ws.refresh;
  useEffect(() => getDesktopBridge()!.onAgentProgress(({ projectId: from, runId, progress }) => {
    if (from !== projectId) return;
    // The turn ended: its final record arrives with the refresh.
    setLive(previous => {
      const next = { ...previous };
      if (progress) next[runId] = progress;
      return next;
    });
    if (!progress) { void load(); void refresh.current(); }
  }), [projectId, load]);

  const history = useRef<ReturnType<typeof threadTimeline>>([]);
  const baseTimeline = useMemo(() => {
    history.current = threadTimeline(runs?.thread === threadKey ? runs.list : [], history.current);
    return history.current;
  }, [runs, threadKey]);
  const timeline = useMemo(() => baseTimeline.map(entry => entry.turn.status === 'running' && live[entry.turn.id]
    ? { ...entry, turn: { ...entry.turn, progress: live[entry.turn.id] } } : entry), [baseTimeline, live]);
  useEffect(() => {
    setLive(previous => {
      const ended = baseTimeline.filter(entry => entry.turn.status !== 'running' && previous[entry.turn.id]);
      if (!ended.length) return previous;
      const next = { ...previous }; for (const entry of ended) delete next[entry.turn.id]; return next;
    });
  }, [baseTimeline]);
  const runningTurn = timeline.find(entry => entry.turn.status === 'running')?.turn;
  // The Agent runs one turn per project; messages in another thread wait for it.
  const elsewhereRunning = threads?.find(thread => thread.running && thread.id !== ui.threadId) ?? null;
  const draft = ui.drafts[threadKey] ?? '';
  const attachments = ui.attachments[threadKey] ?? [];
  const videoCapability = settings?.agent.videoCapability ?? agentVideoCapability(settings?.agent);
  const references = ui.references[threadKey] ?? [];
  const target = ui.targets[threadKey] ?? null;
  const setTarget = (value: AgentTarget | null) => save(previous => {
    const targets = { ...previous.targets };
    const key = previous.threadId || NEW_THREAD;
    if (value) targets[key] = value; else delete targets[key];
    return { ...previous, targets };
  });
  const modifyResult = (job: LocalJob) => {
    if (!ready || sending.current || !job.shotId || !ws.shots.some(shot => shot.id === job.shotId)) return;
    setTarget({ type: 'shot', id: job.shotId, jobId: job.id });
    document.getElementById('agent-input')?.focus();
  };

  const setDraft = (value: string) => save(previous => ({ ...previous, drafts: { ...previous.drafts, [previous.threadId || NEW_THREAD]: value } }), true);
  const selectThread = (id: string | null) => {
    if (id === current.current.threadId || !draftBuffer.flush()) return;
    save(previous => ({ ...previous, threadId: id }));
    setMessage(undefined);
  };

  const attachFiles = async (files?: File[], projectDrop?: string) => {
    if (!ready || attachingRef.current || sending.current) return;
    const from = threadKey;
    if ((current.current.attachments[from]?.length || 0) >= 8) {
      setMessage({ thread: from, error: '每条消息最多添加 8 个附件，请先移除一些' });
      return;
    }
    attachingRef.current = true; setAttaching(true); setMessage(undefined);
    try {
      const bridge = getDesktopBridge()!;
      const sources = files?.map(file => bridge.getPathForFile(file));
      if (sources?.some(source => !source)) throw new Error('只能拖入本地文件，网页图片请先保存到本地');
      let paths: string[] | undefined;
      if (projectDrop !== undefined) {
        let payload;
        try { payload = JSON.parse(projectDrop); } catch { throw new Error('项目文件拖拽信息无效，请重新拖入'); }
        if (!payload || payload.sessionId !== sessionId) throw new Error('只能添加当前项目的文件，请重新从项目文件中拖入');
        if (!Array.isArray(payload.relativePaths) || !payload.relativePaths.length || payload.relativePaths.length > 8 || payload.relativePaths.some((value: unknown) => typeof value !== 'string')) throw new Error('项目文件拖拽信息无效，请重新拖入');
        paths = payload.relativePaths;
      }
      const result = paths ? await bridge.attachAgentProjectFiles(sessionId, paths) : await bridge.attachAgentFiles(sessionId, sources);
      if (!mounted.current || !result) return;
      const failures = result.failures.map(item => `${item.name}：${item.error}`);
      save(previous => {
        const next = [...(previous.attachments[from] || [])];
        let total = next.filter(file => file.kind !== 'video').reduce((sum, file) => sum + file.size, 0);
        let videoTotal = next.filter(file => file.kind === 'video').reduce((sum, file) => sum + file.size, 0);
        for (const file of result.attachments) {
          if (next.some(item => item.relativePath === file.relativePath)) continue;
          if (next.length >= 8) { failures.push(`${file.name}：每条消息最多添加 8 个附件，请先移除一些`); continue; }
          const video = file.kind === 'video';
          if (video ? videoTotal + file.size > 200 * 1024 * 1024 : total + file.size > 20 * 1024 * 1024) {
            failures.push(`${file.name}：${video ? '视频附件总大小不能超过200MB' : '附件总大小不能超过 20 MB'}`); continue;
          }
          next.push(file);
          if (video) videoTotal += file.size; else total += file.size;
        }
        return { ...previous, attachments: { ...previous.attachments, [from]: next } };
      });
      if (failures.length) setMessage({ thread: from, error: failures.join('；') });
    } catch (cause) {
      if (mounted.current) setMessage({ thread: from, error: errorMessage(cause, '附件添加失败') });
    } finally {
      attachingRef.current = false;
      if (mounted.current) setAttaching(false);
    }
  };
  const removeAttachment = (relativePath: string) => save(previous => ({ ...previous, attachments: { ...previous.attachments,
    [previous.threadId || NEW_THREAD]: (previous.attachments[previous.threadId || NEW_THREAD] || []).filter(file => file.relativePath !== relativePath) } }));

  const addReferences = useCallback((raw: string) => {
    const from = current.current.threadId || NEW_THREAD;
    if (!mounted.current || sending.current) return;
    try {
      const incoming = parseObjectReferenceDrop(raw, sessionId, projectId);
      save(previous => {
        const next = new Map((previous.references[from] || []).map(ref => [objectReferenceKey(ref), ref]));
        for (const ref of incoming) next.set(objectReferenceKey(ref), ref);
        if (next.size > MAX_OBJECT_REFERENCES) throw new Error(`每条消息最多引用 ${MAX_OBJECT_REFERENCES} 个对象`);
        return { ...previous, references: { ...previous.references, [from]: [...next.values()] } };
      });
      setMessage(undefined);
      document.getElementById('agent-input')?.focus();
    } catch (cause) { setMessage({ thread: from, error: errorMessage(cause, '引用添加失败') }); }
  }, [save, sessionId, projectId]);
  useEffect(() => {
    const add = (event: Event) => { const detail = (event as CustomEvent).detail; if (typeof detail === 'string') addReferences(detail); };
    window.addEventListener(OBJECT_REFERENCE_EVENT, add);
    return () => window.removeEventListener(OBJECT_REFERENCE_EVENT, add);
  }, [addReferences]);
  const removeReference = (key: string) => save(previous => ({ ...previous, references: { ...previous.references,
    [previous.threadId || NEW_THREAD]: (previous.references[previous.threadId || NEW_THREAD] || []).filter(ref => objectReferenceKey(ref) !== key) } }));

  // The composer empties as soon as the message is sent; if it could not be sent, the text comes back.
  // A plan the user chose to have carried out is sent the same way, in auto mode, without touching the draft.
  const deliver = (text: string, input: { mode: AgentMode; planRunId?: string; delivery?: AgentDelivery }, fromDraft: boolean, edited?: { runId: string; steeringId?: string }) => {
    if (changingModelRef.current || sending.current || attachingRef.current || !ready || !text || !settings?.agent.configured || !ws.flush() || !draftBuffer.flush()) return;
    const from = threadKey;
    const threadId = current.current.threadId;
    const files = fromDraft ? current.current.attachments[from] || [] : [];
    const refs = fromDraft ? current.current.references[from] || [] : [];
    sending.current = true;
    if (fromDraft) save(previous => ({ ...previous, drafts: { ...previous.drafts, [from]: '' }, attachments: { ...previous.attachments, [from]: [] }, references: { ...previous.references, [from]: [] } }));
    setPending({ thread: from, text, attachments: files, references: refs, replacing: Boolean(edited) });
    setMessage(undefined);
    return (async () => {
      try {
        const result = await getDesktopBridge()!.sendAgentMessage(sessionId, { threadId, text, collaboration: 'single', target: input.delivery === 'steer' ? runningTurn?.input.target : target, ...(edited ? { replaceRunId: edited.runId, steeringId: edited.steeringId } : {}), attachments: files.map(file => file.relativePath), references: refs, ...input });
        if (!mounted.current) return;
        // A new conversation becomes the open one, unless the user moved elsewhere meanwhile.
        if (!threadId && current.current.threadId === null) save(previous => {
          const targets = { ...previous.targets };
          if (targets[NEW_THREAD]) { targets[result.threadId] = targets[NEW_THREAD]; delete targets[NEW_THREAD]; }
          return { ...previous, threadId: result.threadId, targets };
        });
        if (files.some(file => file.kind === 'video')) await getDesktopBridge()!.getProviderSettings().then(value => { if (mounted.current) setSettings(value); }).catch(() => {});
        await load();
        await ws.refresh();
        return true;
      } catch (cause) {
        if (!mounted.current) return;
        if (fromDraft) save(previous => ({ ...previous, drafts: { ...previous.drafts, [from]: previous.drafts[from] || text },
          attachments: { ...previous.attachments, [from]: files }, references: { ...previous.references, [from]: refs } }));
        setMessage({ thread: from, error: errorMessage(cause, '消息没有发出去') });
        return false;
      } finally {
        sending.current = false;
        if (mounted.current) setPending(undefined);
      }
    })();
  };
  const changeModel = async (model: string, profileId: string) => {
    if (changingModelRef.current || sending.current) return false;
    changingModelRef.current = true;
    setChangingModel(true);
    try {
      const value = await getDesktopBridge()!.setAgentModel(model, profileId);
      if (mounted.current) setSettings(value);
      return true;
    } catch (cause) {
      throw new Error(errorMessage(cause, '模型切换失败'));
    } finally {
      changingModelRef.current = false;
      if (mounted.current) setChangingModel(false);
    }
  };
  const send = (delivery: AgentDelivery = 'queue') => deliver(draft.trim() || (references.length ? '请查看这些引用的内容和关联关系，提出下一步建议。' : attachments.length ? '请查看这些附件，概括内容并提出下一步建议。' : ''), { mode: delivery === 'steer' ? runningTurn?.input.mode || mode : mode, delivery }, true);
  const carryOut = (plan: AgentTurn) => deliver('按这个方案做', { mode: 'auto', planRunId: plan.id }, false);
  // The mode is the user's, not the project's: a new thread or project starts in the last one chosen.
  const setMode = (next: AgentMode) => {
    setModeState(next);
    try { window.localStorage.setItem(agentModeStorageKey, next); } catch { /* the mode stays for this session */ }
  };

  // Async responses must never write their notice into a different thread.
  const execute = async (name: string, action: () => Promise<string | void>) => {
    if (busyRef.current) return { ok: false, error: '有操作正在进行，请稍后重试' };
    const thread = threadKey;
    busyRef.current = true; setBusy(name); setMessage(undefined);
    try {
      const notice = await action();
      if (!mounted.current) return { ok: false, error: '工作区已关闭' };
      if (notice) setMessage({ thread, notice });
      await ws.refresh();
      if (name === 'memory' || name === 'plugin') await ws.refreshGlobalSettings();
      await load();
      return { ok: true, error: '' };
    } catch (cause) {
      const reason = errorMessage(cause, 'Agent 操作失败');
      const error = name === 'undo' && /之后.*修改|修改后.*改过/.test(reason)
        ? `${reason}；当前内容未改动。请先撤销后续对同一内容的修改，再重试。` : reason;
      if (name.endsWith('-many')) {
        try { await ws.refresh(); await load(); } catch { /* retain the operation error */ }
      }
      if (mounted.current) setMessage({ thread, error });
      return { ok: false, error };
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy('');
    }
  };
  const renameThread = (id: string, title: string) => execute('rename-thread', async () => {
    await getDesktopBridge()!.renameAgentThread(sessionId, id, title);
  });
  const deleteThread = (id: string) => execute('delete-thread', async () => {
    if (sending.current || attachingRef.current) throw new Error('请等待消息或附件处理完成后再删除对话');
    await getDesktopBridge()!.deleteAgentThread(sessionId, id);
    const remaining = await getDesktopBridge()!.listAgentThreads(sessionId);
    save(previous => {
      const next = { ...previous, threadId: previous.threadId === id ? remaining[0]?.id ?? null : previous.threadId,
        drafts: { ...previous.drafts }, attachments: { ...previous.attachments }, references: { ...previous.references }, targets: { ...previous.targets } };
      delete next.drafts[id]; delete next.attachments[id]; delete next.references[id]; delete next.targets[id];
      return next;
    });
    return;
  });
  const fork = (turn: AgentTurn) => void execute('fork', async () => {
    const result = await getDesktopBridge()!.forkAgentThread(sessionId, turn.id);
    selectThread(result.threadId);
  });
  const steerQueued = (entry: AgentInbox) => void execute('queue', async () => { await getDesktopBridge()!.steerAgentInbox(sessionId, entry.id); });
  const resumeQueued = (entry: AgentInbox) => void execute('queue', async () => { await getDesktopBridge()!.resumeAgentInbox(sessionId, entry.id); });
  const cancelQueued = (entry: AgentInbox) => void execute('queue', async () => {
    await getDesktopBridge()!.takeAgentInbox(sessionId, entry.id);
  });
  const editMessage = (text: string, runId: string, steeringId?: string) => deliver(text.trim(), { mode, delivery: 'queue' }, false, { runId, steeringId });
  const editQueued = (entry: AgentInbox) => void execute('queue', async () => {
    if (current.current.drafts[threadKey]?.trim() || current.current.attachments[threadKey]?.length || current.current.references[threadKey]?.length) throw new Error('请先发送或清空当前草稿，再编辑排队消息');
    const input = await getDesktopBridge()!.takeAgentInbox(sessionId, entry.id);
    save(previous => { const targets = { ...previous.targets }; if (input.target) targets[threadKey] = input.target; else delete targets[threadKey];
      return { ...previous, drafts: { ...previous.drafts, [threadKey]: input.text }, targets, references: { ...previous.references, [threadKey]: input.references || [] }, attachments: { ...previous.attachments, [threadKey]: input.attachmentRefs || [] } }; });
    if (input.mode) setMode(input.mode);
    document.getElementById('agent-input')?.focus();
  });
  const confirm = (card: AgentConfirmationCard) => void execute('confirm', async () => {
    if (!ws.flush()) throw new Error('工作区尚未保存，请保存后再确认');
    await getDesktopBridge()!.confirmAgentRun(sessionId, card.id, card.kind === 'generate' || card.kind === 'revise' ? card.input.parameterRevision : undefined);
    return card.kind === 'export' ? '已启动本地成片导出' : '生成任务已提交';
  });
  const processMany = (cards: AgentBatchCard[], operation: 'confirm' | 'void') => void execute(`${operation}-many`, async () => {
    if (operation === 'confirm' && cards.some(card => editingGenerationIds.includes(card.id))) throw new Error('请先保存或取消正在编辑的生成参数');
    if (operation === 'confirm' && !ws.flush()) throw new Error('工作区尚未保存，请保存后再确认');
    const result = await getDesktopBridge()!.processAgentBatch(sessionId, operation, cards.map(card => ({ id: card.id,
      ...(card.kind === 'workflow' ? {} : { expectedRevision: card.input.parameterRevision }) })));
    const verb = operation === 'confirm' ? '提交' : '作废';
    const notice = `已${verb} ${result.processed.length} 个任务`;
    if (result.failures.length) {
      throw new Error(`${notice}；${result.failures.length} 个未${verb}：${result.failures.map(item =>
        `${batchCardLabel(cards.find(card => card.id === item.id)!)}：${item.error}`).join('；')}`);
    }
    return notice;
  });
  const confirmMany = (cards: AgentBatchCard[]) => processMany(cards, 'confirm');
  const updateGenerationParameters = (card: AgentCard, changes: GenerationParameterChanges) => execute('parameters', async () => {
    if (!ws.flush()) throw new Error('工作区尚未保存，请保存后再调整参数');
    await getDesktopBridge()!.updateAgentGenerationParameters(sessionId, card.id, card.input.parameterRevision, changes);
    return '参数已保存，费用已更新，等待确认生成';
  });
  const stop = (run: AgentRun) => void execute('stop', async () => {
    await getDesktopBridge()!.stopAgentRun(sessionId, run.id);
    if (run.kind === 'export') return run.linkedJobId ? '本地合成已取消' : '导出确认已作废';
    if (run.kind !== 'turn') return run.linkedJobId ? 'Dono 已停止跟进，已提交的生成任务继续独立运行' : '已作废，没有提交';
  });
  const stopMany = (cards: AgentBatchCard[]) => processMany(cards, 'void');
  const revealExport = (card: AgentConfirmationCard) => void execute('reveal', async () => {
    await getDesktopBridge()!.revealVideoExport(sessionId, card.id);
  });
  const undoTurn = (turn: AgentTurn) => {
    if (!ws.flush()) return;
    void execute('undo', async () => {
      const result = await getDesktopBridge()!.undoAgentTurn(sessionId, turn.id);
      ws.acceptWorkspace(result.workspace, sessionId);
      const changes = turn.output?.changes || [];
      const types = [changes.some(change => ['created', 'updated'].includes(change.type)) && '镜头', changes.some(change => change.type === 'script') && '剧本', changes.some(change => change.type === 'canvas') && '画布', changes.some(change => change.type === 'production') && '制作资料'];
      return `已撤销这一轮对${types.filter(Boolean).join('和')}的修改`;
    });
  };
  // An ask turn's proposal is written only on the user's click, against the project as it is now.
  const continueAppliedTurn = (turn: AgentTurn) => void execute('continue', async () => {
    if (!ws.flush()) throw new Error('工作区尚未保存，请先保存');
    await getDesktopBridge()!.continueAppliedAgentTurn(sessionId, turn.id);
    return 'Dono 正在继续处理；生成仍需确认';
  });
  const applyTurn = (turn: AgentTurn, continueAfterApply = false) => {
    if (!ws.flush()) return;
    void execute('apply', async () => {
      const result = await getDesktopBridge()!.applyAgentTurn(sessionId, turn.id);
      ws.acceptWorkspace(result.workspace, sessionId);
      if (continueAfterApply) {
        try { await getDesktopBridge()!.continueAppliedAgentTurn(sessionId, turn.id); }
        catch (cause) { throw new Error(`修改已应用，可以撤销；继续处理未启动：${errorMessage(cause, '请重试继续处理')}`); }
        return '修改已应用，Dono 正在继续处理；生成仍需确认';
      }
      return '已应用这一轮的修改，可以撤销';
    });
  };
  const discardTurn = (turn: AgentTurn) => void execute('discard', async () => {
    await getDesktopBridge()!.discardAgentTurn(sessionId, turn.id);
    return '已放弃，项目没有改动';
  });
  const cancelJob = (jobId: string) => void execute('cancel', async () => {
    const result = await getDesktopBridge()!.cancelJob(sessionId, jobId);
    return result?.message || '任务已结束';
  });
  const retryWorkflow = (id: string) => void execute('retry', async () => { await getDesktopBridge()!.retryWorkflowRun(sessionId, id); return '已恢复失败步骤，成功节点保留'; });
  const cancelWorkflow = (id: string) => void execute('cancel', async () => { await getDesktopBridge()!.cancelWorkflowRun(sessionId, id); return '已停止流程；已提交的任务独立继续，可在当前对话取消'; });
  const reviewWorkflow = (id: string, nodeId: string, decision: 'approved' | 'changes_requested', note: string) => void execute('review', async () => {
    await getDesktopBridge()!.reviewWorkflowRun(sessionId, id, nodeId, { decision, note }); return decision === 'approved' ? '审核通过，继续流程' : '已退回，修改意见已保存';
  });
  // Memory is written automatically; undo removes it and brings back what it replaced.
  const undoMemory = (item: AgentRemembered) => void execute('memory', async () => {
    await getDesktopBridge()!.undoMemory(sessionId, item.scope, item.id);
    return '已撤销，这条不再记住';
  });
  // A drafted plugin is installed or set aside only on the user's click on its card.
  const installPlugin = (id: string, version: string) => void execute('plugin', async () => {
    await getDesktopBridge()!.installPlugin(sessionId, id, version);
    return '已安装并启用，下一轮起 Dono 可以用它';
  });
  const rejectPlugin = (id: string, version: string) => void execute('plugin', async () => {
    await getDesktopBridge()!.rejectPlugin(sessionId, id, version);
    return '已放弃这个插件草稿';
  });

  const turnImplementations = { cancelJob, fork, carryOut, undoMemory, discardTurn, applyTurn, undoTurn, continueAppliedTurn, stopMany, confirmMany, rejectPlugin, installPlugin, stop, confirm, revealExport, updateGenerationParameters, modifyResult, setDraft, editMessage, reviewWorkflow, cancelWorkflow, retryWorkflow, setGenerationEditing };
  const turnActionRef = useRef(turnImplementations);
  useLayoutEffect(() => { turnActionRef.current = turnImplementations; });
  const turnActions = useMemo(() => ({
    cancelJob: (...args: Parameters<typeof cancelJob>) => turnActionRef.current.cancelJob(...args),
    fork: (...args: Parameters<typeof fork>) => turnActionRef.current.fork(...args),
    carryOut: (...args: Parameters<typeof carryOut>) => turnActionRef.current.carryOut(...args),
    undoMemory: (...args: Parameters<typeof undoMemory>) => turnActionRef.current.undoMemory(...args),
    discardTurn: (...args: Parameters<typeof discardTurn>) => turnActionRef.current.discardTurn(...args),
    applyTurn: (...args: Parameters<typeof applyTurn>) => turnActionRef.current.applyTurn(...args),
    undoTurn: (...args: Parameters<typeof undoTurn>) => turnActionRef.current.undoTurn(...args),
    continueAppliedTurn: (...args: Parameters<typeof continueAppliedTurn>) => turnActionRef.current.continueAppliedTurn(...args),
    stopMany: (...args: Parameters<typeof stopMany>) => turnActionRef.current.stopMany(...args),
    confirmMany: (...args: Parameters<typeof confirmMany>) => turnActionRef.current.confirmMany(...args),
    rejectPlugin: (...args: Parameters<typeof rejectPlugin>) => turnActionRef.current.rejectPlugin(...args),
    installPlugin: (...args: Parameters<typeof installPlugin>) => turnActionRef.current.installPlugin(...args),
    stop: (...args: Parameters<typeof stop>) => turnActionRef.current.stop(...args),
    confirm: (...args: Parameters<typeof confirm>) => turnActionRef.current.confirm(...args),
    revealExport: (...args: Parameters<typeof revealExport>) => turnActionRef.current.revealExport(...args),
    updateGenerationParameters: (...args: Parameters<typeof updateGenerationParameters>) => turnActionRef.current.updateGenerationParameters(...args),
    modifyResult: (...args: Parameters<typeof modifyResult>) => turnActionRef.current.modifyResult(...args),
    setDraft: (...args: Parameters<typeof setDraft>) => turnActionRef.current.setDraft(...args),
    editMessage: (...args: Parameters<typeof editMessage>) => turnActionRef.current.editMessage(...args),
    reviewWorkflow: (...args: Parameters<typeof reviewWorkflow>) => turnActionRef.current.reviewWorkflow(...args),
    cancelWorkflow: (...args: Parameters<typeof cancelWorkflow>) => turnActionRef.current.cancelWorkflow(...args),
    retryWorkflow: (...args: Parameters<typeof retryWorkflow>) => turnActionRef.current.retryWorkflow(...args),
    setGenerationEditing: (...args: Parameters<typeof setGenerationEditing>) => turnActionRef.current.setGenerationEditing(...args),
  }), []);
  const turnState = useMemo(() => ({ ...turnActions, ready: ready, settings: settings, busy: busy, sending: Boolean(pending), editingGenerationIds: editingGenerationIds, feedbackPreferences: ws.feedbackPreferences, hasRunningTurn: Boolean(runningTurn) || Boolean(elsewhereRunning) }),
    [turnActions, ready, settings, busy, Boolean(pending), editingGenerationIds, ws.feedbackPreferences, Boolean(runningTurn) || Boolean(elsewhereRunning)]);
  const shown = message?.thread === threadKey ? message : undefined;
  return {
    turnState, ready, settings, changingModel, changeModel, storageError, busy, editingGenerationIds, setGenerationEditing, revealExport, error: shown?.error || '', notice: shown?.notice || '',
    threads: threads || [], threadsLoaded: Boolean(threads), threadId: ui.threadId, thread: threads?.find(thread => thread.id === ui.threadId),
    inbox: inbox.filter(entry => entry.threadId === ui.threadId), fork, cancelQueued, editQueued, steerQueued, resumeQueued, timeline, runningTurn, elsewhereRunning, pending: pending?.thread === threadKey && !pending.replacing ? pending.text : null,
    pendingAttachments: pending?.thread === threadKey ? pending.attachments : [], sending: Boolean(pending), draft, attachments, attaching,
    references, addReferences, removeReference, pendingReferences: pending?.thread === threadKey ? pending.references : [],
    checkingVideo: Boolean(pending?.thread === threadKey && pending.attachments.some(file => file.kind === 'video') && videoCapability.status !== 'supported'),
    attachFiles, removeAttachment,
    feedbackPreferences: ws.feedbackPreferences, mode, setMode, target, setTarget, modifyResult, setDraft, selectThread, renameThread, deleteThread, send, carryOut, confirm, confirmMany, updateGenerationParameters, stop, stopMany, undoTurn, applyTurn, continueAppliedTurn, discardTurn, cancelJob, retryWorkflow, cancelWorkflow, reviewWorkflow, undoMemory, installPlugin, rejectPlugin,
  };
}
export type AgentConversationState = ReturnType<typeof useAgentConversation>;

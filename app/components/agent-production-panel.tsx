"use client";
import { PluginPackageInspector } from './plugin-package-inspector';
import { VideoReferenceSummary } from './video-reference-summary';

import { useUiTranslation } from "./ui-language-provider";
import { DonoIcon } from "./dono-icon";
import { DonoOrbit } from './dono-orbit';
import type { FloatingDonoControls } from './use-floating-dono';
import { AgentObjectCards, AgentObjectLink } from './agent-object-cards';
import { OBJECT_REFERENCE_DRAG_TYPE } from '../lib/agent-object-drag';
import { PROJECT_FILE_DRAG_TYPE } from "../lib/project-file-drag";
import { AgentModelPicker } from "./agent-model-picker";
import { AgentCommandMenu, type AgentCommand } from './agent-command-menu';
import { Maximize2, Minimize2, ArrowRight, ArrowUp, Check, CircleAlert, CircleStop, Clock, Crosshair, Copy, Download, FileText, Film, FolderOpen, ListChecks, LoaderCircle, PanelsTopLeft, Pencil, Play, Plus, Puzzle, Save, Settings2, ShieldCheck, Split, Undo2, X } from 'lucide-react';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { getDesktopBridge } from '../lib/desktop-bridge';
import type { AgentActivity, AgentAttachment, AgentCard, AgentConfirmationCard, AgentExportCard, AgentWorkflowCard, AgentChange, AgentContextSnapshot, AgentMode, AgentTurn, GenerationConfig, LocalJob } from '../lib/desktop-bridge';
import type { ThreadEntry } from '../lib/agent-workspace-state';
import { canvasProposal, changeLines, elapsedLabel, scriptEditRanges, scriptEdits } from '../lib/agent-workspace-state';
import type { AgentFeedbackDetail, AgentFeedbackPreferences } from '../lib/agent-feedback';
import { agentFeedback, cardStatusLabels, delayedFeedbackPhases, donoPresence, isActiveJob, isLocallyStopped, jobStatusLabel, turnCompanionCopy, turnProgressLabel, turnStatusLabels } from '../lib/agent-feedback';
import { providerCostLabel as costLabel } from '../lib/provider-labels';
import { GenerationCostDetails, GenerationUsageReceipt } from './generation-cost';
import type { GenerationUsageCost } from '../lib/desktop-bridge';
import { useWorkspace, versionLabel } from './workspace-provider';
import type { AgentConversationState } from './use-agent-conversation';
import { RememberedBar } from './agent-memory-panel';
import { permissionLabels } from './agent-plugins-panel';
import { agentOperations } from '../lib/agent-execution';
import { AgentMarkdown } from './agent-markdown';
import { GenerationResults } from './generation-results';
import { generationParameterChangesSchema } from '../../shared/generation-confirmation.cjs';
import { pendingGenerationBatches, batchSummary, batchCardLabel, type AgentBatchCard } from '../lib/agent-batch';

const modeLabels: Record<AgentMode, string> = { plan: '只提建议', ask: '修改前确认', auto: '允许直接修改' };
const modeDescriptions: Record<AgentMode, string> = {
  plan: '分析项目并制定方案，不修改项目内容。',
  ask: '提出修改建议，确认后应用到项目。',
  auto: '直接修改项目，可按轮撤销；付费生成仍需确认。',
};
const clock = (iso: string, language: string) => new Date(iso).toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });

// What the turn was shown, from its context snapshot: counts only.
function contextNote(context: AgentContextSnapshot | undefined) {
  if (!context) return '';
  return [
    context.scriptCharacters !== undefined && `剧本 ${context.scriptCharacters} 字`,
    context.shotCount !== undefined && `镜头 ${context.shotCount} 个`,
    context.conversationStatus === 'unavailable' ? '最近对话读取失败，本次未参考'
      : context.conversationCount || context.conversationSummarized ? `最近对话 ${context.conversationCount || 0} 条${context.conversationSummarized ? ' + 更早摘要' : ''}` : '',
    context.preferenceStatus === 'unavailable' ? '你的偏好读取失败，本次未参考' : context.preferenceCount ? `你的偏好 ${context.preferenceCount} 条` : '',
    context.settingsRevision ? `项目设定 rev ${context.settingsRevision}` : '',
    context.memoryStatus === 'unavailable' ? '项目记忆读取失败，本次未使用记忆' : context.memoryCount ? `项目记忆 ${context.memoryCount} 条` : '',
    context.focusShots?.length ? `重点 ${context.focusShots.map(shot => shot.ref).join('、')}` : '',
    context.objectReferences?.length ? `对象 ${context.objectReferences.length} 个` : '',
    context.attachmentRefs?.length ? `附件 ${context.attachmentRefs.length} 个${context.attachmentRefs.some(file => file.truncated) ? ' · 文本有截断' : ''}` : '',
    left(context.budget),
  ].filter(Boolean).join(' · ');
}

// What did not fit, so "it did not see it" can be told apart from "it ignored it".
function left(budget: AgentContextSnapshot['budget']) {
  if (!budget) return '';
  const { dropped } = budget;
  const parts = [
    dropped.conversation && `${dropped.conversation} 条较早的对话`,
    dropped.memory && `${dropped.memory} 条记忆`,
    dropped.preferences && `${dropped.preferences} 条偏好`,
  ].filter(Boolean);
  return parts.length ? `另有${parts.join('、')}没放进上下文` : '';
}

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

// Kept outside the live region so the ticking elapsed time is never announced.
function FeedbackDetail({ detail, busy, onCancel }: { detail: AgentFeedbackDetail; busy: boolean; onCancel: (jobId: string) => void }) {
  const { t, language } = useUiTranslation();
  const active = detail.cancellable;
  const now = useNow(active);
  return <details className="agent-feedback-detail">
    <summary>{t("查看详细进度")}</summary>
    <dl>
      <div><dt>{t("任务")}</dt><dd><code>{detail.jobId.slice(0, 8)}</code></dd></div>
      <div><dt>{t("状态")}</dt><dd>{detail.jobLabel}</dd></div>
      <div><dt>Provider</dt><dd>{[detail.provider, detail.model].filter(Boolean).join(' · ')}</dd></div>
      {active && <div><dt>{t("已等待")}</dt><dd>{elapsedLabel(detail.startedAt, now)}</dd></div>}
    </dl>
    {active && <button onClick={() => onCancel(detail.jobId)} disabled={busy}><CircleStop size={15} />{t("取消生成任务")}</button>}
  </details>;
}

const activityIcons: Record<AgentActivity['status'], ReactNode> = {
  running: <LoaderCircle size={13} className="spin" aria-hidden="true" />,
  completed: <Check size={13} aria-hidden="true" />,
  waiting: <Clock size={13} aria-hidden="true" />,
  failed: <CircleAlert size={13} aria-hidden="true" />,
};

// What the Agent did in this turn, one line per tool call.
function ActivityList({ turn }: { turn: AgentTurn }) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const operations = agentOperations(turn, ws.shots);
  if (!operations.length) return null;
  const list = <ul className="agent-activity" aria-label={t("Dono 的操作")}>{operations.map((item, index) =>
    <li key={item.callId || index} className={`is-${item.status}`}>{activityIcons[item.status]}
      <details><summary>{t(item.label)}</summary><code className="agent-tool-id">{item.tool}</code>{item.detail && <small>{t(item.detail)}</small>}
        {item.nodeIds?.map(id => <AgentObjectLink key={id} reference={{ kind: 'node', id }} />)}</details>
    </li>)}</ul>;
  return turn.status === 'completed' && operations.every(item => item.status === 'completed')
    ? <details className="agent-operation-history"><summary>{t("操作记录")} · {operations.length}</summary>{list}</details> : list;
}

// The running turn's stage and elapsed time. The composer's live region is not used for this: the stage line is
// announced once per change, the ticking time stays silent.
function RunningState({ turn, preferences }: { turn: AgentTurn; preferences: AgentFeedbackPreferences }) {
  const { t, language } = useUiTranslation();
  const now = useNow(true);
  const companion = turnCompanionCopy(turn, preferences, now);
  const note = contextNote(turn.input.context);
  return <div className="agent-running">
    <div className="agent-inline-state">
      <span role="status">{turnProgressLabel(turn.progress)}</span>
      <span aria-hidden="true">{t("已用时")}{elapsedLabel(turn.progress?.startedAt || turn.createdAt, now)}</span>
    </div>
    {companion && <p className="agent-turn-companion" aria-hidden="true">{companion.replace(/[。.!！…]+$/, '')}<span className="agent-wait-dots"><span>.</span><span>.</span><span>.</span></span></p>}
    {note && <details className="agent-context-detail"><summary>{t("参考资料")}</summary><small className="agent-thread-meta">{note}</small></details>}
  </div>;
}

// onScript opens the script, with the given passage selected.
type Open = { onResult: (shotId: string, jobId?: string) => void; onScript: (range?: { start: number; end: number }) => void; onCanvas: () => void; onCanvasProposal?: (turn: AgentTurn) => void };

function AttachmentList({ files, sessionId, onRemove }: { files: AgentAttachment[]; sessionId: string; onRemove?: (path: string) => void }) {
  const { t, language } = useUiTranslation();
  if (!files.length) return null;
  return <ul className="agent-attachments" aria-label={onRemove ? t("待发送附件") : t("消息附件")}>{files.map(file => <li key={file.relativePath} className={file.kind === 'video' ? 'is-video' : undefined}>
    {file.kind === 'image' ? <img src={`donocraft-file://app/${sessionId}?${new URLSearchParams({ path: file.relativePath })}`} alt={file.name} /> : file.kind === 'video' ? <video controls muted preload="metadata" src={`donocraft-file://app/${sessionId}?${new URLSearchParams({ path: file.relativePath })}`} aria-label={file.name} /> : <FileText size={24} aria-hidden="true" />}
    <span title={file.name}><strong>{file.name}</strong><small>{file.size < 1024 * 1024 ? `${Math.ceil(file.size / 1024)} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`}{file.kind === 'video' ? ` · ${file.duration?.toFixed(1)}s · ${file.width}×${file.height}` : ''}{file.truncated ? t(" · 文本已截断") : ''}</small></span>
    {onRemove && <button type="button" className="agent-attachment-remove" aria-label={t("移除附件 {{value0}}", { value0: file.name })} title={t("移除附件")} onClick={() => onRemove(file.relativePath)}><X size={14} aria-hidden="true" /></button>}
  </li>)}</ul>;
}

function MessageCopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useUiTranslation();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  return <>
    <button type="button" aria-label={t(label)} title={t(copied ? "已复制" : label)} disabled={!text} onMouseLeave={() => setCopied(false)} onBlur={() => setCopied(false)} onClick={async () => {
      try { const bridge = getDesktopBridge(); if (bridge) await bridge.writeClipboardText(text); else await navigator.clipboard.writeText(text); setCopied(true); setCopyError(false); } catch { setCopied(false); setCopyError(true); }
    }}>{copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}</button>
    <span className={copyError ? 'agent-inline-error' : 'visually-hidden'} role="status">{t(copyError ? "复制失败" : copied ? "已复制" : "")}</span>
  </>;
}

function UserMessage({ text, createdAt, files, references, sessionId, label, steering = false, canEdit, onSend }: {
  text: string; createdAt: string; files: AgentAttachment[]; references: AgentTurn['input']['references']; sessionId: string;
  label?: string; steering?: boolean; canEdit: boolean; onSend: (text: string) => Promise<boolean | undefined> | undefined;
}) {
  const { t, language } = useUiTranslation();
  const [editing, setEditing] = useState(false);
  const [editedText, setEditedText] = useState(text);
  const [submitting, setSubmitting] = useState(false);
  const [editError, setEditError] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const cancel = () => { setEditing(false); setEditError(false); requestAnimationFrame(() => editButton.current?.focus()); };
  return <div className={`agent-user-message${editing ? ' is-editing' : ''}`}>
    <article className={`agent-turn is-user${steering ? ' agent-steering' : ''}`}>
      {label && <header><span className="agent-mode-tag">{t(label)}</span></header>}
      {editing ? <form className="agent-message-editor" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!submitting) cancel(); } }} onSubmit={async event => {
        event.preventDefault(); if (submitting || !editedText.trim()) return;
        setSubmitting(true); setEditError(false);
        try { if (await onSend(editedText)) setEditing(false); else setEditError(true); }
        catch { setEditError(true); } finally { setSubmitting(false); }
      }}>
        <textarea aria-label={t("编辑消息内容")} value={editedText} onChange={event => setEditedText(event.target.value)} maxLength={4000} autoFocus disabled={submitting} aria-invalid={editError} />
        {editError && <p className="agent-inline-error" role="alert">{t("消息没有发出去，请重试")}</p>}
        <AgentObjectCards references={references || []} /><AttachmentList files={files} sessionId={sessionId} />
        <div className="agent-message-editor-actions"><button type="button" disabled={submitting} onClick={cancel}>{t("取消")}</button><button type="submit" className="primary" disabled={!canEdit || submitting || !editedText.trim()}>{t(submitting ? "发送中" : "发送")}</button></div>
      </form> : <><p>{text}</p><AgentObjectCards references={references || []} /><AttachmentList files={files} sessionId={sessionId} /></>}
    </article>
    {!editing && <div className="agent-message-actions">
      <time dateTime={createdAt}>{clock(createdAt, language)}</time>
      <MessageCopyButton text={text} label="复制消息" />
      <button type="button" aria-label={t("编辑消息")} title={t("编辑并重新生成")} ref={editButton} disabled={!canEdit} onClick={() => { setEditedText(text); setEditError(false); setEditing(true); }}><Pencil size={15} aria-hidden="true" /></button>
    </div>}
  </div>;
}

const TurnView = memo(function TurnView({ entry, task, sessionId, carried, continuing, onResult, onScript, onCanvas, onCanvasProposal }: { entry: ThreadEntry; task: AgentConversationState['turnState']; sessionId: string; carried: boolean; continuing: boolean } & Open) {
  const { t, language } = useUiTranslation();
  const { turn, cards } = entry;
  const busy = Boolean(task.busy);
  const running = turn.status === 'running';
  const output = turn.output;
  const reply = running ? turn.progress?.reply || '' : output?.reply || '';
  const plan = turn.input.mode === 'plan';
  // An ask turn's writes wait here until the user applies or discards them; once applied they are the turn's changes.
  const proposed = turn.input.mode === 'ask' && !output?.applied && output?.pending?.length ? output.pending.flatMap(op => op.changes) : null;
  const continuationBusy = busy || task.sending || task.hasRunningTurn;
  const batches = pendingGenerationBatches(cards);
  const batchedIds = new Set(batches.flatMap(batch => batch.map(card => card.id)));
  return <div className="agent-exchange">
    <UserMessage text={turn.goal} createdAt={turn.createdAt} sessionId={sessionId} files={turn.input.originalAttachments || turn.input.attachments || []} references={turn.input.originalReferences || turn.input.references}
      label={turn.input.inheritedFrom ? '分叉上下文' : undefined} canEdit={task.ready && !busy && !task.sending && !task.hasRunningTurn}
      onSend={text => task.editMessage(text, turn.id)} />
    {(turn.input.steering || []).map(item => <UserMessage key={item.id} text={item.text} createdAt={item.createdAt} sessionId={sessionId} files={item.attachments} references={item.references} label="本轮引导" steering canEdit={task.ready && !busy && !task.sending && !task.hasRunningTurn}
      onSend={text => task.editMessage(text, turn.id, item.id)} />)}
    <article className="agent-turn is-assistant"><header><DonoIcon size={20} spinning={running} aria-hidden="true" />Dono
      {!running && turn.status !== 'completed' && <span className={`agent-task-status is-${turn.status}`}>{turn.input.inheritedFrom && turn.status === 'interrupted' ? t("分叉时尚未完成") : turnStatusLabels[turn.status]}</span>}</header>
      <ActivityList turn={turn} />
      {running && <RunningState turn={turn} preferences={task.feedbackPreferences} />}
      {reply && (plan && !running ? <section className="agent-plan" aria-label={t("执行方案")}>
        <header><ListChecks size={14} aria-hidden="true" /><span>{carried ? t("已按这个方案执行") : t("方案 · 还没有改动项目")}</span></header>
        <AgentMarkdown onReveal={onCanvas}>{reply}</AgentMarkdown>
        {turn.status === 'completed' && !carried && <div className="agent-plan-actions">
          <button type="button" className="primary" onClick={() => task.carryOut(turn)} disabled={!task.ready || task.sending || !task.settings?.agent.configured}><Play size={14} />{t("按这个做")}</button>
        </div>}
      </section> : <AgentMarkdown onReveal={onCanvas}>{reply}</AgentMarkdown>)}
      {output && output.remembered.length > 0 && <RememberedBar remembered={output.remembered} busy={busy} onUndo={task.undoMemory} />}
      {proposed ? <ChangeList changes={proposed} label={t("待应用的修改")} className={output?.discarded ? 'is-undone' : 'is-pending'} proposed onResult={onResult} onScript={onScript} onCanvas={onCanvas}
        canvasPreview={canvasProposal(turn)?.summary} onPreview={onCanvasProposal && (() => onCanvasProposal(turn))}
        title={output?.discarded ? t("已放弃，项目没有改动") : running ? t("正在提出修改 · 还没有写入项目") : t("待应用 · 还没有写入项目")}>
        {!output?.discarded && !running && <>
          <button type="button" onClick={() => task.discardTurn(turn)} disabled={busy}><X size={13} />{t("放弃")}</button>
          <button type="button" onClick={() => task.applyTurn(turn)} disabled={busy}>{t("仅应用")}</button>
          <button type="button" className="primary" onClick={() => task.applyTurn(turn, true)} disabled={continuationBusy || !task.settings?.agent.configured}><Check size={13} />{t("应用并继续")}</button></>}
      </ChangeList> : <ChangeList changes={output?.changes || []} label={t("这一轮的修改")} className={output?.undone ? 'is-undone' : ''} onResult={onResult} onScript={onScript} onCanvas={onCanvas}
        title={output?.undone ? t("这一轮的修改已撤销") : t("已写入项目")}>
        {!output?.undone && !running && <button type="button" onClick={() => task.undoTurn(turn)} disabled={busy}><Undo2 size={13} />{t("撤销这一轮的修改")}</button>}
        {output?.applied && !output.undone && !continuing && <button type="button" onClick={() => task.continueAppliedTurn(turn)} disabled={continuationBusy || !task.settings?.agent.configured}><Play size={13} />{t("继续处理")}</button>}
      </ChangeList>}
      {output?.pluginDrafts?.map(draft => <PluginDraftCard key={`${draft.id}@${draft.version}`} id={draft.id} version={draft.version} task={task} />)}
      {turn.error && (turn.status === 'failed'
        ? <p className="agent-inline-error" role="alert">{t(turn.error)}</p>
        : <p className="agent-inline-note">{t(turn.error)}</p>)}
      <footer className="agent-message-actions agent-reply-actions">
        <MessageCopyButton text={reply} label="复制回复" />
        <button type="button" aria-label={t("从这一轮分叉")} title={t("复制到这一轮的对话；分支共用当前项目")} disabled={busy || task.sending} onClick={() => task.fork(turn)}><Split size={15} className="agent-reply-fork" aria-hidden="true" /></button>
        <time dateTime={turn.completedAt || turn.updatedAt}>{clock(turn.completedAt || turn.updatedAt, language)}</time>
      </footer>
    </article>
    {batches.map(batch => <BatchConfirmationBar key={batch[0].kind === 'workflow' ? 'workflow' : 'generate'} cards={batch} task={task} running={running} />)}
    {cards.map(card => <CardView key={card.id} card={card} task={task} batched={batchedIds.has(card.id)} onResult={onResult} onScript={onScript} onCanvas={onCanvas} />)}
  </div>;
});

function BatchConfirmationBar({ cards, task, running }: { cards: AgentBatchCard[]; task: AgentConversationState['turnState']; running: boolean }) {
  const { t, language } = useUiTranslation();
  const summary = batchSummary(cards);
  const busy = Boolean(task.busy) || task.sending || running;
  return <section className="agent-batch-confirmation" aria-label={t("本轮批量确认")}>
    <div className="agent-batch-confirmation-copy">
      <strong>{cards.length} {t("个")}{summary.kind}{t("任务 ·")}{summary.generations} {t("次生成")}</strong>
      <span>{summary.cost}</span>
      {summary.blocked && <span className="agent-inline-error">{t("部分任务超出预算或无法报价")}</span>}
    </div>
    <div className="agent-confirm-buttons">
      <button type="button" disabled={busy} onClick={() => task.stopMany(cards)}><X size={15} aria-hidden="true" />{t("全部作废")}</button>
      <button type="button" className="primary" disabled={busy || summary.blocked || summary.generations > 20 || cards.some(card => task.editingGenerationIds.includes(card.id))} onClick={() => task.confirmMany(cards)}>{task.busy === 'confirm-many' ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Check size={15} aria-hidden="true" />}{t("确认全部")}</button>
    </div>
  </section>;
}

// A plugin version the Agent drafted and tested on the sample project. It becomes one of the Agent's tools only when
// the user installs it here.
function PluginDraftCard({ id, version, task }: { id: string; version: string; task: AgentConversationState['turnState'] }) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const busy = Boolean(task.busy);
  const plugin = ws.plugins?.find(item => item.id === id);
  const draft = plugin?.versions.find(item => item.version === version);
  if (!draft) return <section className="agent-plugin-draft" aria-label={t("插件草稿")}>
    <header><Puzzle size={14} aria-hidden="true" /><span>{t("插件草稿 ·")}{id} v{version}</span></header>
    <p className="agent-inline-note">{ws.plugins ? t("这个插件已经删除了") : t("插件信息读取失败，稍后再看")}</p>
  </section>;
  const test = draft.test;
  const failures = test?.results.filter(result => !result.passed) || [];
  const permissions = [...new Set([...draft.tools, ...draft.commands, ...draft.views].flatMap(item => item.permissions))];
  const state = draft.status === 'installed' ? (draft.enabled ? '已安装并启用' : '已安装，现在没有启用')
    : draft.status === 'rejected' ? '已放弃' : draft.status === 'test_failed' ? '没有通过测试，不能安装' : draft.status === 'draft' ? '还没有测试' : '测试通过，等你决定';
  return <section className={`agent-plugin-draft is-${draft.status}`} aria-label={t("插件草稿")}>
    <header><Puzzle size={14} aria-hidden="true" />
      <span>{t("插件草稿 ·")}<strong>{draft.name}</strong> v{draft.version}{draft.previous && t("（升级自 v{{value0}}）", { value0: draft.previous })}</span></header>
    {draft.description && <p>{draft.description}</p>}
    <dl>
      <dt>{t("工具")}</dt><dd>{draft.tools.map(tool => tool.title).join('、')}</dd>
      <dt>{t('视图')}</dt><dd>{draft.views.map(view => view.title).join('、') || '—'}</dd>
      <dt>{t('工作区')}</dt><dd>{draft.workspaces.map(workspace => workspace.title).join('、') || '—'}</dd>
      <dt>{t("需要")}</dt><dd>{permissions.length ? permissions.map(permission => permissionLabels[permission] || permission).join('；') : t("不读取项目，只处理 Dono 给它的内容")}</dd>
      <dt>{t("测试")}</dt><dd>{test ? t(draft.views.length ? "代码与示例校验 {{value0}}/{{value1}} 通过；请预览交互" : "在示例项目上 {{value0}}/{{value1}} 通过", { value0: test.passed, value1: test.total }) : t("还没有测试")}</dd>
    </dl>
    {failures.length > 0 && <ul className="agent-plugin-failures">{failures.map((failure, index) => <li key={index}>{failure.tool}：{t(failure.error ?? "") || t("没有通过")}</li>)}</ul>}
    <footer>
      <span role="status">{t(state)}</span>
      <PluginPackageInspector id={id} version={version} />
      {['draft', 'tested', 'test_failed'].includes(draft.status) && <button type="button" onClick={() => task.rejectPlugin(id, version)} disabled={busy}><X size={13} />{t("放弃")}</button>}
      {draft.status === 'tested' && <button type="button" className="primary" onClick={() => task.installPlugin(id, version)} disabled={busy}><Check size={13} />{t("安装并启用")}</button>}
    </footer>
  </section>;
}

// What a turn changed, or proposes to change: the shots, each opening in the workspace, and the script edits in place,
// each jumping to where it is in the script. A shot only proposed, or created and then undone, does not exist and does
// not open; nor does an edit not written, or taken back.
function ChangeList({ changes, label, title, className, proposed = false, onResult, onScript, onCanvas, children, canvasPreview, onPreview }: { changes: AgentChange[]; label: string; title: string; className: string; proposed?: boolean; children: ReactNode; canvasPreview?: string; onPreview?: () => void } & Open) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const lines = changeLines(changes);
  const edits = scriptEdits(changes);
  const canvas = changes.filter(change => change.type === 'canvas').flatMap(change => change.summary);
  const production = changes.filter(change => change.type === 'production').flatMap(change => change.summary);
  const configurations = changes.filter(change => change.type === 'production').flatMap(change => change.entries)
    .filter(entry => entry.field === 'configs' && entry.after && typeof entry.after === 'object' && 'prompt' in entry.after && typeof entry.after.prompt === 'string')
    .map(entry => ({ key: entry.key, config: entry.after as GenerationConfig, before: entry.before as GenerationConfig | null }));
  const cut = changes.filter(change => change.type === 'production').flatMap(change => change.entries)
    .filter(entry => entry.field === 'currentCut').at(-1);
  const cutIds = Array.isArray(cut?.after) ? cut.after as string[] : null;
  const shotTitle = (id: string) => {
    const current = ws.shots.find(shot => shot.id === id);
    if (current) return `${current.shotNumber} · ${current.title}`;
    for (const change of changes.slice().reverse()) if ((change.type === 'created' || change.type === 'updated') && change.shotId === id && change.after.title) return change.after.title;
    return ws.shots.find(shot => shot.id === id)?.title || '镜头';
  };
  if (!lines.length && !edits.length && !canvas.length && !production.length) return null;
  const gone = proposed || className === 'is-undone';
  const ranges = gone ? [] : scriptEditRanges(changes, ws.state.script);
  return <section className={`agent-changes ${className}`} aria-label={t(label)}>
    <header><Film size={14} aria-hidden="true" /><span>{title}</span></header>
    {lines.length > 0 && <ul>{lines.map(line => <li key={line.shotId}>
      <button type="button" onClick={() => onResult(line.shotId)} disabled={(gone && line.created) || !ws.shots.some(shot => shot.id === line.shotId)}>
        <strong>{shotTitle(line.shotId)}</strong><span>{t(line.label)}</span><ArrowRight size={13} aria-hidden="true" /></button>
    </li>)}</ul>}
    {edits.length > 0 && <div className="agent-script-edits">
      <button type="button" onClick={() => onScript(ranges.find(Boolean) || undefined)}><FileText size={13} aria-hidden="true" /><span>{t("剧本 ·")}{edits.length} {t("处")}</span><ArrowRight size={13} aria-hidden="true" /></button>
      <ol>{edits.map((edit, index) => {
        const shown = <>
          {edit.lead && <span className="agent-script-context">…{edit.lead}</span>}
          {edit.before && <del><span className="visually-hidden">{t("原文：")}</span>{edit.before}</del>}
          {edit.after && <ins><span className="visually-hidden">{t("新文：")}</span>{edit.after}</ins>}
          {edit.trail && <span className="agent-script-context">{edit.trail}…</span>}
        </>;
        const range = ranges[index];
        return <li key={index}>{range
          ? <button type="button" className="agent-script-edit-jump" title={t("跳到剧本里的这一处")} onClick={() => onScript(range)}>{shown}</button>
          : shown}</li>;
      })}</ol>
    </div>}
    {canvas.length > 0 && <div className="agent-script-edits">
      <button type="button" onClick={canvasPreview && onPreview ? onPreview : onCanvas}><PanelsTopLeft size={13} aria-hidden="true" /><span>{canvasPreview ? t("预览画布 · {{value0}}", { value0: canvasPreview }) : t("制作画布 · {{value0}} 处", { value0: canvas.length })}</span><ArrowRight size={13} aria-hidden="true" /></button>
      <details><summary>{t("画布变更明细")}</summary><ol>{canvas.map((item, index) => <li key={index}>{item}</li>)}</ol></details>
    </div>}
    {production.length > 0 && <div className="agent-script-edits agent-production-changes">
      {cutIds && <div className="agent-cut-change" aria-label={t("成片清单变更")}><strong>{t("{{value0}}成片清单 · {{value1}} 镜", { value0: proposed ? t("拟应用") : className === "is-undone" ? t("已撤销") : t("已保存"), value1: cutIds.length })}</strong>
        <ol>{cutIds.map(id => <li key={id}><button type="button" onClick={() => onResult(id)}>{shotTitle(id)}</button></li>)}</ol>
        <p>{t("按以上顺序；范围外镜头与历史素材保留。")}</p></div>}
      <details><summary>{t("制作资料 ·")}{production.length} {t("项")}</summary>
        {configurations.length > 0 && <p className="agent-config-policy">{className === 'is-undone' ? t("本轮修改未生效，当前方案未使用这些修改；") : proposed ? t("应用后替换这些节点的当前方案；") : t("这些节点已使用本轮方案；")}{t("旧提示词可在下方对照，旧素材保留在历史候选中。输入变化的旧产物需更新后才能作为新方案导出。")}</p>}
        <ol>{production.map((item, index) => <li key={index}>{item.replace(/\bS\d{1,3}\b/g, number => ws.shots.find(shot => shot.shotNumber === number)?.title || number)}</li>)}</ol>
        {configurations.map(({ key, config, before }, index) => <details key={`${key}:${index}`} className="agent-config-change">
          <summary>{shotTitle(config.shotId)} · {config.kind === 'image' ? t("首帧 / 图片") : config.kind === 'audio' ? t("独立配音") : t("视频")}{config.kind !== 'image' && <> · {config.kind === 'audio' ? t("预计 ") : ''}{config.durationSeconds} {t("秒")}{before && before.durationSeconds !== config.durationSeconds ? t("（原 {{value0}} 秒）", { value0: before.durationSeconds }) : ''}</>}</summary>
          <p>{config.model || t("沿用当前默认模型")}{config.kind !== 'audio' && <> · {config.aspectRatio}</>} · {config.candidateCount || 1} {t("个候选")}</p>
          {config.kind === 'audio' && <p>{t("镜头内")}{config.audioOffsetSeconds ?? 0} {t("秒开始 ·")}{config.voiceProfileId ? t("已指定音色") : t("未选音色，生成前需指定")}</p>}
          {config.kind === 'video' && <p>{t("输入：")}{config.videoInputMode === 'first_frame' ? t("首帧") : config.videoInputMode === 'first_last_frame' ? t("首尾帧") : config.videoInputMode === 'reference' ? t("参考图") : config.videoInputMode === 'video' ? t("视频生视频") : t("文字")}</p>}
          {before && <details><summary>{t("原提示词")}</summary><p className="agent-config-prompt">{before.prompt}</p></details>}
          <strong>{proposed ? t("拟应用提示词") : t("本轮保存的提示词")}</strong>
          <p className="agent-config-prompt">{config.prompt}</p>
        </details>)}
      </details>
      {!configurations.length && !cutIds && <button type="button" onClick={() => onScript()}><FileText size={13} aria-hidden="true" />{t("查看项目制作资料")}<ArrowRight size={13} aria-hidden="true" /></button>}
    </div>}
    <footer className="agent-changes-actions">{children}</footer>
  </section>;
}

// One paid generation the Agent prepared. Nothing is submitted until the user confirms here.
function CardView(props: { card: AgentConfirmationCard; task: AgentConversationState['turnState']; batched: boolean } & Open) {
  return props.card.kind === 'export' ? <ExportCardView card={props.card} task={props.task} /> :
    props.card.kind === 'workflow' ? <WorkflowCardView {...props} card={props.card} /> : <GenerationCardView {...props} card={props.card} />;
}

function ExportCardView({ card, task }: { card: AgentExportCard; task: AgentConversationState['turnState'] }) {
  const { t, language } = useUiTranslation();
  const preview = card.input.preview;
  const state = card.output?.export;
  const busy = Boolean(task.busy);
  const running = card.status === 'submitted' || card.status === 'waiting';
  const phases = { choosing: '选择保存位置', staging: '核对视频源文件', encoding: `正在合成镜头 ${state?.currentClip || 0} / ${state?.clipCount || preview.clips.length}`,
    assembling: '正在合并成片', publishing: '正在保存成片' };
  return <article className={`agent-card is-${card.status}`} aria-label={t("成片导出")}>
    <header><Download size={14} aria-hidden="true" /><span>{t("成片导出")}</span><span className="agent-task-status">{t(cardStatusLabels[card.status])}</span></header>
    <dl className="agent-export-specs"><div><dt>{t("规格")}</dt><dd>{preview.width} × {preview.height} · {preview.fps} fps · {preview.options.includeAudio ? t("保留声音") : t("静音")}</dd></div>
      <div><dt>{t("时长")}</dt><dd>{preview.clips.length} {t("个镜头 ·")}{preview.duration.toFixed(1)} {t("秒")}</dd></div><div><dt>{t("费用")}</dt><dd>{t("本地合成 · 无模型费用")}</dd></div></dl>
    <details className="agent-request-preview"><summary>{t("镜头顺序与采用版本")}</summary><ol className="agent-workflow-steps">{preview.clips.map(clip =>
      <li key={clip.shotId}><strong>{clip.number} · {clip.title}</strong><small>{clip.playbackDuration.toFixed(1)} {t("秒 ·")}{clip.artifactId.slice(0, 8)}</small></li>)}</ol></details>
    {card.status === 'awaiting_confirmation' && <section className="agent-submit-confirmation" aria-label={t("导出确认")}>
      <div className="agent-confirm-buttons"><button disabled={busy} onClick={() => task.stop(card)}>{t("作废")}</button>
        <button className="primary" disabled={busy} onClick={() => task.confirm(card)}><Download size={15} />{t("选择位置并导出")}</button></div>
    </section>}
    {running && <div className="agent-feedback" role="status"><strong>{state?.phase ? phases[state.phase] : t("准备合成")}</strong>
      <button disabled={busy || state?.phase === 'choosing'} onClick={() => task.stop(card)}><CircleStop size={14} />{t("取消合成")}</button></div>}
    {card.error && <p className="agent-inline-error">{t(card.error)}</p>}
    {card.status === 'cancelled' && !t(card.error ?? "") && <p>{t("合成已取消")}</p>}
    {card.status === 'succeeded' && state?.result && <div className="agent-feedback" role="status">
      <strong>{t("已合成")}{state.result.shotCount} {t("个镜头")}</strong><span className="agent-export-path" title={state.result.videoPath}>{state.result.videoPath}</span>
      <button disabled={busy} onClick={() => task.revealExport(card)}><FolderOpen size={14} />{t("在文件夹中显示")}</button></div>}
  </article>;
}
function GenerationConfirmation({ card, task, batched }: { card: AgentCard; task: AgentConversationState['turnState']; batched: boolean }) {
  const { t, language } = useUiTranslation();
  const { jobInput: input, provider } = card.input;
  const busy = Boolean(task.busy) || task.sending;
  const audio = input.kind === 'audio';
  const retainedVideo = provider.videoCapabilities?.preservesVideoDuration && Boolean(input.videoReference) && (!input.videoTaskType || input.videoTaskType==='edit');
  const initial = { prompt: input.prompt || '', aspectRatio: input.aspectRatio || '16:9', durationSeconds: String(input.durationSeconds || 4), seed: input.seed == null ? '' : String(input.seed) };
  const [editing, setEditing] = useState(false);
  const { setGenerationEditing } = task;
  useEffect(() => {
    setGenerationEditing(card.id, editing);
    return () => setGenerationEditing(card.id, false);
  }, [card.id, editing, setGenerationEditing]);
  const [draft, setDraft] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState('');
  const alert = useRef<HTMLParagraphElement>(null);
  const fieldId = (field: string) => `generation-${card.id}-${field}`;
  const validate = () => {
    const parsed = generationParameterChangesSchema.safeParse(audio ? { prompt: draft.prompt } : {
      prompt: draft.prompt, aspectRatio: draft.aspectRatio, seed: draft.seed.trim() ? /^\d+$/.test(draft.seed) ? Number(draft.seed) : NaN : null,
      ...(input.kind === 'video' ? { durationSeconds: Number(draft.durationSeconds) } : {}),
    });
    setErrors(parsed.success ? {} : Object.fromEntries(parsed.error.issues.map(issue => [String(issue.path[0] || 'prompt'), issue.message])));
    return parsed;
  };
  const validateOnBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.relatedTarget?.closest('button')) validate();
  };
  const error = (field: string) => errors[field] ? <span id={`${fieldId(field)}-error`} className="agent-parameter-error">{t(errors[field])}</span> : null;
  return <section className="agent-submit-confirmation" aria-label={t("生成确认")}>
    <div className="agent-confirmation-heading"><strong>{t("本次生成")}</strong>
      {!editing && <button type="button" title={t("调整生成参数")} aria-label={t("调整生成参数")} disabled={busy} onClick={() => { setDraft(initial); setErrors({}); setFailure(''); setEditing(true); }}><Pencil size={15} aria-hidden="true" /></button>}
    </div>
    <dl><div><dt>{t("范围")}</dt><dd>{card.input.scope}</dd></div><div><dt>{t("模型")}</dt><dd>{provider.model || card.model}</dd></div><div><dt>{t("次数")}</dt><dd>1</dd></div><div><dt>{t("费用")}</dt><dd>{editing ? t("待保存后核算") : t(costLabel(provider))}</dd></div>
      <div><dt>{t("输入")}</dt><dd>{audio ? t("{{value0}} · 起点 {{value1}}s", { value0: input.voice?.name || t("固定音色"), value1: input.audioOffsetSeconds || 0 }) : t("{{value0}}{{value1}} · {{value2}} 张参考", { value0: input.aspectRatio, value1: input.kind === 'video' ? retainedVideo ? ` · ${t('保留输入视频时长')}` : t(" · {{value0}} 秒", { value0: input.durationSeconds }) : '', value2: input.assetRefs?.length || 0 })}</dd></div></dl>
    {!editing && <GenerationCostDetails cost={provider.cost} />}
    {input.assetRefs?.length ? <div className="agent-confirmation-references" aria-label={t("本次参考")}>{input.assetRefs.map(ref => <div key={ref.versionId}><AgentObjectLink reference={{ kind: 'asset', id: ref.assetId, versionId: ref.versionId }} label={`${ref.name} · V${ref.version}`} /><small>{ref.usage || 'general'}</small></div>)}</div> : null}
    <VideoReferenceSummary input={input} retained={Boolean(retainedVideo)} />
    {editing ? <form className="agent-parameter-editor" aria-label={t("生成参数调整")} noValidate onSubmit={async event => {
      event.preventDefault();
      const parsed = validate();
      if (!parsed.success) { requestAnimationFrame(() => document.getElementById(fieldId(String(parsed.error.issues[0].path[0] || 'prompt')))?.focus()); return; }
      setFailure('');
      const result = await task.updateGenerationParameters(card, parsed.data);
      if (result.ok) setEditing(false);
      else { setFailure(result.error); requestAnimationFrame(() => alert.current?.focus()); }
    }}>
      <fieldset disabled={busy}>
        <div className="agent-parameter-field"><label htmlFor={fieldId('prompt')}>{audio ? t("台词文本") : t("生成内容")}</label><textarea id={fieldId('prompt')} value={draft.prompt} maxLength={4000} autoFocus
          aria-invalid={Boolean(errors.prompt)} aria-describedby={errors.prompt ? `${fieldId('prompt')}-error` : undefined}
          onBlur={validateOnBlur} onChange={event => setDraft({ ...draft, prompt: event.target.value })} />{error('prompt')}</div>
        {!audio && <div className="agent-parameter-fields">
          <div className="agent-parameter-field"><label htmlFor={fieldId('aspectRatio')}>{t("画幅")}</label><select id={fieldId('aspectRatio')} value={draft.aspectRatio} onChange={event => setDraft({ ...draft, aspectRatio: event.target.value as typeof draft.aspectRatio })}>
            <option value="16:9">16:9</option><option value="9:16">9:16</option><option value="1:1">1:1</option>
          </select></div>
          {input.kind === 'video' && !retainedVideo && <div className="agent-parameter-field"><label htmlFor={fieldId('durationSeconds')}>{t("时长（秒）")}</label><input id={fieldId('durationSeconds')} type="number" min={2} max={30} step={1} value={draft.durationSeconds}
            aria-invalid={Boolean(errors.durationSeconds)} aria-describedby={errors.durationSeconds ? `${fieldId('durationSeconds')}-error` : undefined}
            onBlur={validateOnBlur} onChange={event => setDraft({ ...draft, durationSeconds: event.target.value })} />{error('durationSeconds')}</div>}
          <div className="agent-parameter-field"><label htmlFor={fieldId('seed')}>{t("种子")}</label><input id={fieldId('seed')} type="text" inputMode="numeric" placeholder={t("随机")} value={draft.seed}
            aria-invalid={Boolean(errors.seed)} aria-describedby={errors.seed ? `${fieldId('seed')}-error` : undefined}
            onBlur={validateOnBlur} onChange={event => setDraft({ ...draft, seed: event.target.value })} />{error('seed')}</div>
        </div>}
      </fieldset>
      {failure && <p ref={alert} className="agent-inline-error" role="alert" tabIndex={-1}>{failure}</p>}
      <div className="agent-confirm-buttons"><button type="button" disabled={busy} onClick={() => setEditing(false)}><X size={15} aria-hidden="true" />{t("取消")}</button>
        <button type="submit" className="primary" disabled={busy}>{task.busy === 'parameters' ? <LoaderCircle size={15} className="spin" aria-hidden="true" /> : <Save size={15} aria-hidden="true" />}{t("保存参数并更新费用")}</button></div>
    </form> : <>
      <details className="agent-request-preview"><summary>{t("生成内容与参考")}</summary><p>{input.prompt}</p>{input.seed != null && !audio && <p>{t("种子")}{input.seed}</p>}</details>
      <div className="agent-confirm-buttons"><button type="button" onClick={() => task.stop(card)} disabled={busy}>{t("作废")}</button>
        <button type="button" className={batched ? undefined : "primary"} onClick={() => task.confirm(card)} disabled={busy || provider.cost.details?.blocked}><Check size={15} aria-hidden="true" />{provider.id === 'local-demo' ? t("确认运行演示") : card.kind === 'revise' ? t("确认提交修改版") : t("确认生成")}</button></div>
    </>}
  </section>;
}

function GenerationCardView({ card, task, onResult, batched }: { card: AgentCard; batched: boolean; task: AgentConversationState['turnState']; onResult: (shotId: string, jobId?: string) => void }) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const busy = Boolean(task.busy);
  const job = card.linkedJobId ? ws.jobs.find(item => item.id === card.linkedJobId) : null;
  const feedback = useCardFeedback(card, job, task.feedbackPreferences);
  const { shot, provider } = card.input;
  const kindLabel = { image: '图片', video: '视频', audio: '配音' }[card.input.jobInput.kind];
  const following = card.status === 'submitted' || card.status === 'waiting';
  const outcome = card.error || (card.status === 'succeeded' && !job?.artifactPreviewUrl ? (provider.id === 'local-demo' ? '演示完成，未生成媒体文件。' : '生成完成，结果已登记。') : null);
  return <article className={`agent-card is-${card.status}`}>
    <header><Film size={14} aria-hidden="true" /><span>{t(kindLabel)}{card.kind === 'revise' ? t("修改版") : t("生成")} · <AgentObjectLink reference={{ kind: 'shot', id: shot.id }} /></span>
      <span className={`agent-task-status is-${card.status}`}>{t(cardStatusLabels[card.status])}</span></header>
    {feedback && !['awaiting_confirmation', 'succeeded'].includes(feedback.phase) && <div className="agent-feedback" role="status" aria-live="polite" aria-atomic="true">
      <strong>{t(feedback.factualLabel)}</strong>
      {feedback.flavorLabel && <span>{t(feedback.flavorLabel)}</span>}
    </div>}
    {card.status === 'awaiting_confirmation' ? <GenerationConfirmation key={`${card.id}:${card.input.parameterRevision}`} card={card} task={task} batched={batched} /> : <>
      {outcome && (card.status === 'failed' ? <p className="agent-inline-error">{outcome}</p> : <p className="agent-inline-note">{outcome}</p>)}
      {job ? <GenerationResults jobs={[job]} busy={busy || task.sending} onModify={task.modifyResult} /> : card.linkedJobId && <p className="agent-inline-note">{t("原生成记录已不可用")}</p>}
      <div className="agent-card-actions">
        {following && <button onClick={() => task.stop(card)} disabled={busy}><CircleStop size={15} />{t("停止跟进")}</button>}
        {card.status === 'failed' && <button onClick={() => task.setDraft(`请检查 ${shot.number} 的失败原因，并重新准备一次${t(kindLabel)}生成确认。`)} disabled={busy}><ArrowRight size={14} />{t("重新准备")}</button>}
      </div>
      {job && <AgentObjectLink reference={{ kind: 'job', id: job.id }} />}
      <GenerationUsageReceipt billing={job?.result?.billing as GenerationUsageCost | undefined} />
    </>}
    {feedback?.detail && <FeedbackDetail detail={feedback.detail} busy={busy} onCancel={task.cancelJob} />}
  </article>;
}

const workflowLabels: Record<string, string> = { pending: '未开始', queued: '排队', running: '执行中', waiting_review: '待审核', succeeded: '完成', failed: '失败', stopped: '停止', detached: '独立继续', changes_requested: '已退回' };
function WorkflowCardView({ card, task, onResult, onCanvas, batched }: { card: AgentWorkflowCard; batched: boolean; task: AgentConversationState['turnState'] } & Open) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const [note, setNote] = useState('');
  const run = ws.workflowRuns.find(run => run.id === card.linkedJobId);
  const busy = Boolean(task.busy);
  const prepared = card.input.workflow;
  const ownNode = prepared.scope === 'node' ? run?.nodes.find(node => node.nodeId === prepared.nodeId) : undefined;
  const visibleNodes = run?.nodes.filter(node => prepared.scope !== 'node' || prepared.nodes.some(input => input.id === node.nodeId));
  const statusLabel = (node: NonNullable<typeof ownNode>) => isLocallyStopped(ws.jobs.find(job => job.id === node.jobId)) ? '本地已停止 · 远端待核对'
    : node.status === 'waiting_review' && !((node.kind === 'review' || node.review) || node.review) ? '待选片' : workflowLabels[node.status];
  return <article className={`agent-card is-${card.status}`} aria-label={t("画布流程")}>
    <header><PanelsTopLeft size={14} /><span>{t("制作流程 ·")}{t(batchCardLabel(card))}</span><span className="agent-task-status">{ownNode ? t(statusLabel(ownNode)) : run ? run.status === 'waiting_review' && run.nodes.some(node => node.status === 'waiting_review' && !((node.kind === 'review' || node.review) || node.review)) ? t("待选片") : t(workflowLabels[run.status]) : t(cardStatusLabels[card.status] ?? "")}</span></header>
    {card.status === 'awaiting_confirmation' ? <section className="agent-submit-confirmation" aria-label={t("流程确认")}>
      <p>{prepared.nodes.length} {t("个节点 ·")}{prepared.generations} {t("次生成")}</p>
      <ol className="agent-workflow-steps">{prepared.jobs.map(job => <li key={job.nodeId}>
        <strong><AgentObjectLink reference={{ kind: 'node', id: job.nodeId }} /> · {job.kind === 'audio' ? t("配音") : job.kind === 'image' ? t("图片") : t("视频")} · {job.candidateCount || 1} {t("个候选")}</strong>
        <span>{job.model || job.provider.model}{job.kind !== 'audio' ? ` · ${job.aspectRatio}` : ''}{job.kind === 'video' ? job.provider.videoCapabilities?.preservesVideoDuration && job.videoReference && (!job.videoTaskType || job.videoTaskType==='edit') ? ` · ${t('保留输入视频时长')}` : t(" · {{value0}} 秒", { value0: job.durationSeconds }) : ''}</span>
        {job.voice && <small>{job.voice.name} {t("· 音色 v")}{job.voice.revision} {t("· 起点")}{job.audioOffsetSeconds || 0}s</small>}
        <VideoReferenceSummary input={job} retained={Boolean(job.provider.videoCapabilities?.preservesVideoDuration && job.videoReference && (!job.videoTaskType || job.videoTaskType==='edit'))} />
        <span>{t(costLabel(job.provider))}</span><GenerationCostDetails cost={job.provider.cost} />
        {job.kind !== 'audio' && <small>{job.references.length} {t("张已有参考")}{prepared.edges.some(edge => edge.target === job.nodeId && edge.mediaKind === 'image') ? t(" · 使用上游图片产物") : ''}</small>}
        <div className="agent-confirmation-references">{job.references.map((reference, index) => <div key={index}><AgentObjectLink reference={{ kind: 'asset', id: reference.assetId, versionId: reference.versionId }} label={`${reference.name} · V${reference.version}`} showDetail /><small>{reference.usage}</small></div>)}</div><details className="agent-request-preview"><summary>{t("生成内容与参考")}</summary><p>{job.prompt}</p></details>
      </li>)}</ol>
      <div className="agent-confirm-buttons"><button disabled={busy} onClick={() => task.stop(card)}>{t("作废")}</button><button className={batched ? undefined : "primary"} disabled={busy || prepared.jobs.some(job => job.provider.cost.details?.blocked)} onClick={() => task.confirm(card)}><Check size={15} />{t("确认运行")}{prepared.generations} {t("次生成")}</button></div>
    </section> : <>
      {(ownNode ? t(ownNode.error ?? "") : t(run?.error ?? "") || t(card.error ?? "")) && <p className="agent-inline-error">{ownNode ? t(ownNode.error ?? "") : t(run?.error ?? "") || t(card.error ?? "")}</p>}
      <ol className="agent-workflow-steps">{run && visibleNodes?.map(node => {
        const job = ws.jobs.find(job => job.id === node.jobId);
        return <li key={node.nodeId}><strong>{node.label} · {t(statusLabel(node))}</strong>{node.error && <span className="agent-inline-error">{t(node.error)}</span>}
          {job && isActiveJob(job) && <button disabled={busy} onClick={() => task.cancelJob(job.id)}><CircleStop size={13} />{t("停止生成")}</button>}
          {job && ['image', 'video', 'audio'].includes(node.kind || '') && <GenerationResults
            jobs={job.workflowRunId === run.id ? ws.jobs.filter(item => item.workflowRunId === run.id && item.nodeId === node.nodeId).sort((a, b) => (a.candidateIndex || 0) - (b.candidateIndex || 0)) : [job]}
            workflow={{ runId: run.id, nodeId: node.nodeId }} busy={busy || task.sending} onModify={task.modifyResult} />}
          <GenerationUsageReceipt billing={job?.result?.billing as GenerationUsageCost | undefined} />
          {node.jobId ? <AgentObjectLink reference={{ kind: 'job', id: node.jobId }} /> : <AgentObjectLink reference={{ kind: 'node', id: node.nodeId }} />}
          {node.status === 'waiting_review' && (node.kind === 'review' || node.review) && <div className="agent-workflow-review"><label>{t("修改意见")}<input aria-label={t("流程审核修改意见")} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} /></label>
            <button disabled={busy || !note.trim()} onClick={() => task.reviewWorkflow(run.id, node.nodeId, 'changes_requested', note)}>{t("退回")}</button><button disabled={busy} onClick={() => task.reviewWorkflow(run.id, node.nodeId, 'approved', '')}><Check size={13} />{t("审核通过")}</button></div>}
        </li>;
      })}</ol>
      {run && ['queued', 'running', 'waiting_review'].includes(run.status) && <button disabled={busy} onClick={() => task.cancelWorkflow(run.id)}><CircleStop size={14} />{t("停止流程")}</button>}
      {run && ['failed', 'stopped', 'changes_requested'].includes(run.status) && <details className="agent-request-preview"><summary>{t("恢复失败步骤")}</summary><p>{t("保留成功节点，继续原方案；重试生成可能再次产生费用，以供应商账单为准。")}</p><button disabled={busy} onClick={() => task.retryWorkflow(run.id)}>{t("确认恢复原流程")}</button></details>}
    </>}
    <button className="agent-object-link" onClick={onCanvas}><PanelsTopLeft size={14} />{t("查看画布")}<ArrowRight size={13} /></button>
  </article>;
}

// Companion copy for phases that often resolve quickly waits briefly, so it does not flash.
function useCardFeedback(card: AgentCard, job: LocalJob | null | undefined, preferences: AgentFeedbackPreferences) {
  const base = agentFeedback(card, job, preferences);
  const phaseKey = base ? `${card.id}:${base.phase}` : '';
  const delayed = Boolean(base && delayedFeedbackPhases.has(base.phase));
  const [settled, setSettled] = useState('');
  useEffect(() => {
    if (!delayed) return;
    const timer = window.setTimeout(() => setSettled(phaseKey), 650);
    return () => window.clearTimeout(timer);
  }, [phaseKey, delayed]);
  return base && delayed && settled !== phaseKey ? { ...base, flavorLabel: null } : base;
}

export function AgentProductionPanel({ navigationToggle, task, intro = false, onEnterWorkspace, onResult, onScript, onCanvas, onCanvasProposal, fullscreen = false, onFullscreen, floating = false, onMinimize, floatingControls, mediaFullscreen = false }: { mediaFullscreen?: boolean; navigationToggle?: ReactNode; floatingControls?: FloatingDonoControls; floating?: boolean; onMinimize?: () => void; task: AgentConversationState; intro?: boolean; onEnterWorkspace?: () => void; fullscreen?: boolean; onFullscreen?: () => void } & Open) {
  const { t, language } = useUiTranslation();
  const ws = useWorkspace();
  const { settings, timeline, runningTurn, thread } = task;
  const openRef = useRef({ onResult, onScript, onCanvas, onCanvasProposal });
  useLayoutEffect(() => { openRef.current = { onResult, onScript, onCanvas, onCanvasProposal }; });
  const turnOpen = useMemo(() => ({
    onResult: (...args: Parameters<Open['onResult']>) => openRef.current.onResult(...args),
    onScript: (...args: Parameters<Open['onScript']>) => openRef.current.onScript(...args),
    onCanvas: () => openRef.current.onCanvas(),
    onCanvasProposal: (turn: AgentTurn) => openRef.current.onCanvasProposal?.(turn),
  }), []);
  const priorActions = useMemo(() => ({
    plans: new Set(timeline.map(entry => entry.turn.input.planRunId).filter(Boolean)),
    applied: new Set(timeline.filter(entry => ['running', 'completed'].includes(entry.turn.status)).map(entry => entry.turn.input.appliedRunId).filter(Boolean)),
  }), [timeline]);
  const transcript = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [inputFocused, setInputFocused] = useState(false);
  const [inputComposing, setInputComposing] = useState(false);
  const [commandCursor, setCommandCursor] = useState({ start: 0, end: 0 });
  const [dismissedCommand, setDismissedCommand] = useState<string | null>(null);
  const [escapedCommand, setEscapedCommand] = useState<string | null>(null);
  const [commandIndex, setCommandIndex] = useState(0);
  // Only a single slash at the start of a single-line draft is a command. URLs/paths and prose remain text.
  const commandMatch = /[\r\n]/.test(task.draft) ? null : /^\/([^\s/]*)(?:[ \t]+([^\r\n]*))?$/.exec(task.draft);
  const commandPending = Boolean(commandMatch && escapedCommand !== task.draft);
  const commandOpen = commandPending && dismissedCommand !== task.draft && inputFocused && !inputComposing && commandCursor.start === commandCursor.end && commandCursor.start > 0;
  const resources = (kind: Parameters<typeof ws.setResourceRequest>[0]) => { onEnterWorkspace?.(); ws.setResourceRequest(kind); };
  const noShot = !ws.state.activeShotId ? '先选择一个镜头' : undefined;
  const commands: AgentCommand[] = [
    { id: 'write', label: '写剧本', description: '一起确定题材、人物和故事', icon: Pencil, prompt: '帮我写一段剧本，先一起确定题材和人物。' },
    { id: 'shots', label: '按剧本拆分镜', description: '拆分镜头并关联对应段落', icon: Film, prompt: '根据当前剧本拆分镜，关联对应段落。' },
    { id: 'check', label: '检查连贯性', description: '检查角色、场景和镜头的连续性', icon: ListChecks, prompt: '检查当前镜头的连贯性，先告诉我问题。' },
    { id: 'organize', label: '整理制作资料', description: '整理剧本里的角色、场景和道具', icon: FolderOpen, prompt: '根据当前剧本整理角色、场景和道具，保留原文来源，并关联已有镜头。' },
    { id: 'canvas', label: '打开画布', description: '查看制作关系与节点', icon: PanelsTopLeft, run: onCanvas },
    { id: 'script', label: '打开项目剧本', description: '编辑剧本和选区关联', icon: FileText, run: () => onScript() },
    { id: 'files', label: '打开项目文件', description: '查看、导入和引用项目素材', icon: FolderOpen, run: () => resources({ id: '', kind: 'files' }) },
    { id: 'new-shot', label: '新建镜头', description: '填写镜头名称与描述', icon: Plus, run: () => resources({ id: '', kind: 'new-shot' }) },
    { id: 'storyboard', label: '打开分镜板', description: '故事板画面、镜头标注与顺序', icon: Film, run: () => resources({ id: '', kind: 'storyboard' }) },
    { id: 'config', label: '打开生成设置', description: '管理生成方案与完整输入', icon: Settings2, disabled: noShot, run: () => resources({ id: ws.state.activeShotId, kind: 'properties' }) },
    { id: 'review', label: '审核当前镜头', description: '检查采用产物与审核意见', icon: Check, disabled: noShot, run: () => resources({ id: ws.state.activeShotId, kind: 'review' }) },
    { id: 'export', label: '打开导出清单', description: '查看原片与成片导出', icon: Download, run: () => resources({ id: '', kind: 'delivery' }) },
    { id: 'image', label: '生成项目图片', description: '打开项目图片生成工具', icon: Plus, run: () => resources({ id: '', kind: 'image-generator' }) },
    { id: 'new', label: '新对话', description: '开始新对话，保留历史记录', icon: Plus, disabled: task.sending ? '正在发送，请稍后' : undefined, run: () => task.selectThread(null) },
    { id: 'plan', label: '切换只提建议', description: '先分析并给出方案', icon: ListChecks, run: () => task.setMode('plan') },
    { id: 'ask', label: '切换修改前确认', description: '修改先交给你确认', icon: ShieldCheck, run: () => task.setMode('ask') },
    { id: 'auto', label: '切换允许直接修改', description: '直接修改项目；付费生成仍需确认', icon: Play, run: () => task.setMode('auto') },
    { id: 'settings', label: '打开模型设置', description: '配置 Dono 与生成模型', icon: Settings2, run: () => ws.openSettings('models') },
    { id: 'plugins', label: '管理插件', description: '管理已安装的插件与命令', icon: Puzzle, run: () => ws.setPluginsOpen(true) },
  ];
  const commandQuery = (commandMatch?.[1] || '').toLowerCase();
  const commandOptions = commands.filter(command => `${command.id} ${command.label} ${t(command.label)} ${command.description} ${t(command.description)}`.toLowerCase().includes(commandQuery));
  const activeCommand = commandOptions[commandIndex] && !commandOptions[commandIndex].disabled ? commandIndex : commandOptions.findIndex(command => !command.disabled);
  const updateCommandCursor = (element: HTMLTextAreaElement) => setCommandCursor({ start: element.selectionStart, end: element.selectionEnd });
  const chooseCommand = (command: AgentCommand) => {
    if (command.disabled || !task.ready || !ws.flush()) return;
    const argument = commandMatch?.[2]?.trim() || '';
    const nextDraft = command.prompt ? `${t(command.prompt)}${argument ? `\n${argument}` : ''}` : argument;
    if (nextDraft.length > 4000) { ws.setError('命令展开后超过 4000 字，请缩短补充内容再试'); return; }
    task.setDraft(nextDraft);
    setDismissedCommand(null); setEscapedCommand(null); setCommandIndex(0);
    command.run?.();
    // Settings and new-shot commands hand focus to their native modal.
    if (!['settings', 'plugins', 'new-shot'].includes(command.id)) requestAnimationFrame(() => composer.current?.focus());
  };
  const composerArea = useRef<HTMLDivElement>(null);
  const previousLayout = useRef<{ intro: boolean; box: DOMRect } | null>(null);
  const composerMotion = useRef<Animation | null>(null);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    const element = composerArea.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    const previous = previousLayout.current;
    if (previous?.intro && !intro && box.width && box.height && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      composerMotion.current?.cancel();
      composerMotion.current = element.animate([
        { transform: `translate(${previous.box.x - box.x}px, ${previous.box.y - box.y}px) scale(${previous.box.width / box.width}, ${previous.box.height / box.height})` },
        { transform: 'none' },
      ], { duration: 620, easing: 'cubic-bezier(.22,1,.36,1)' });
      setMoving(true);
      composerMotion.current.onfinish = () => setMoving(false);
    }
    previousLayout.current = { intro, box };
  });
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const reduce = () => { if (preference.matches) { composerMotion.current?.cancel(); setMoving(false); } };
    preference.addEventListener('change', reduce);
    return () => { preference.removeEventListener('change', reduce); composerMotion.current?.cancel(); };
  }, []);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const busy = Boolean(task.busy);
  const last = timeline.at(-1);
  const presence = donoPresence({ turn: runningTurn || last?.turn, cards: timeline.flatMap(entry => entry.cards),
    jobs: ws.jobs, runs: ws.workflowRuns, pending: Boolean(task.pending), error: Boolean(task.error) });
  const canSend = ws.canCreate && task.ready && Boolean(settings?.agent.configured) && Boolean(task.draft.trim() || task.attachments.length || task.references.length) && !task.sending && !task.attaching && !task.changingModel && !commandPending;
  const inputContext = runningTurn ? 'Enter 排队发送；补充给本轮会在当前轮处理，沿用本轮模型与权限' : task.elsewhereRunning ? `「${task.elsewhereRunning.title}」正在进行，新消息将排队` : `${ws.project?.name} · ${thread ? thread.title : '新对话'}`;
  const target = task.target;
  const targetShot = target?.type === 'shot' ? ws.shots.find(shot => shot.id === target.id) : null;
  const targetJob = target?.type === 'shot' && target.jobId ? ws.jobs.find(job => job.id === target.jobId) : null;
  const scopeLabel = target?.type === 'script' ? `剧本选区 · ${target.end - target.start} 字` : targetShot ? `${targetShot.shotNumber} · ${targetJob ? `${versionLabel(targetJob, ws.jobs)} ${targetJob.kind === 'image' ? '图片' : '视频'}` : target?.type === 'shot' && target.jobId ? '指定版本已不可用' : targetShot.title}` : '指定镜头已不可用';
  useEffect(() => {
    dragDepth.current = 0; setDragging(false);
    setDismissedCommand(null); setEscapedCommand(null); setCommandIndex(0); setInputComposing(false);
  }, [task.threadId]);
  useEffect(() => {
    follow.current = true;
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [task.threadId]);
  useEffect(() => {
    if (follow.current && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [timeline.length, last?.turn.updatedAt, last?.turn.progress?.reply.length, last?.turn.progress?.activity.length, last?.cards.length, task.pending, task.notice, floating]);
  const submit = () => {
    if (!canSend) return;
    follow.current = true;
    onEnterWorkspace?.();
    task.send();
  };
  const starters = [
    ws.state.script.trim() ? ['完善现有剧本', '请阅读当前剧本，先指出需要完善的地方并给出建议。'] : ['写一段剧本', '帮我写一段剧本，先一起确定题材和人物。'],
    ws.shots.length ? ['梳理镜头制作进度', '检查现有镜头、素材和生成结果，列出下一步制作建议，先不要生成。'] : ws.state.script.trim() ? ['按剧本拆分镜', '根据当前剧本拆分镜，关联对应段落。'] : ['规划第一组镜头', '先与我确定故事目标，再规划第一组镜头，先不要生成。'],
    ws.shots.length ? ['检查镜头连贯性', '检查当前镜头的连贯性，先告诉我问题。'] : (ws.media.length > 0 || Object.values(ws.state.scriptEntities).some(entity => entity.reference || entity.referenceImages?.length) || ws.workflow.nodes.some(node => node.data.referenceVersionId || node.data.mediaArtifactId)) ? ['围绕已有素材构思', '查看项目已有素材，帮我构思适合的故事与镜头，先不要生成。'] : ['准备制作素材', '根据我的创作目标，列出需要准备的角色、场景与参考素材，先不要生成。'],
  ];
  const starterButtons = starters.map(([label, text]) => <button type="button" key={label} onClick={() => { task.setDraft(t(text)); composer.current?.focus(); }}>{t(label)}<ArrowRight size={14} aria-hidden="true" /></button>);

  return <section id="dono-conversation" popover={mediaFullscreen && floating ? 'manual' : undefined} role={floating ? 'dialog' : undefined} className={`agent-conversation${moving ? ' composer-entering' : ''}`} aria-label="Dono" aria-busy={busy} data-dono-state={presence.state} data-floating-empty={floating ? !timeline.length && !task.pending : undefined} data-floating-manipulating={floating ? floatingControls?.manipulating : undefined}>
    {intro && <div className="creation-project-intro"><DonoOrbit /><p className="creation-eyebrow">{ws.project?.name} {t("· 创作起点")}</p><h1>{t("从一个想法，")}<span>{t("到你的作品。")}</span></h1><p className="creation-description">{t("说说你想做什么，Dono 陪你从第一步开始。")}</p></div>}
    <header className="agent-conversation-heading" {...(floating ? floatingControls?.titleBar : {})}>
      {navigationToggle}
      <div className="agent-conversation-title">{floating ? <DonoIcon size={15} aria-hidden="true" /> : <span className="agent-heading-avatar" aria-hidden="true"><DonoIcon size={18} /></span>}<h1 className="agent-task-status" title={thread?.title}>{floating ? 'Dono' : thread ? thread.title : t("新对话")}</h1>{thread?.forked && <span className="agent-fork-marker" role="img" aria-label={t("分叉对话")} title={t("分叉对话")}><Split size={14} aria-hidden="true" /></span>}</div>
      <span className="agent-presence-label" role="status" title={t(presence.label)}>{(presence.state === 'thinking' || presence.state === 'working') && <LoaderCircle size={12} className="spin" aria-hidden="true" />}<span>{t(presence.label)}</span></span>
      {onMinimize ? <button type="button" className="agent-new-conversation" aria-label={t("收起 Dono")} title={t("收起 Dono")} onClick={onMinimize}><Minimize2 size={17} /></button> : onFullscreen && <button type="button" className="agent-new-conversation" aria-label={fullscreen ? t("退出对话全屏") : t("对话全屏")} title={fullscreen ? t("退出对话全屏（Escape）") : t("对话全屏")} onClick={onFullscreen}>{fullscreen ? <Minimize2 size={17} /> : <Maximize2 size={17} />}</button>}
      {thread && <button type="button" className="agent-new-conversation" title={t("新对话")} aria-label={t("新对话")} onClick={() => { task.selectThread(null); composer.current?.focus(); }}><Plus size={17} aria-hidden="true" /></button>}
    </header>
    <div className="agent-transcript" ref={transcript} onScroll={() => {
      const element = transcript.current;
      if (element) follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
    }}>
      {!intro && !timeline.length && !task.pending && <div className="agent-start-state"><DonoIcon size={48} aria-hidden="true" /><h2>{t("想做点什么？")}</h2><span>{ws.project?.name}</span><div className="agent-start-actions">{starterButtons}</div></div>}
      {timeline.map(entry => <TurnView key={entry.turn.id} entry={entry} task={task.turnState} sessionId={ws.project!.sessionId} carried={priorActions.plans.has(entry.turn.id)} continuing={priorActions.applied.has(entry.turn.id)} {...turnOpen} />)}
      {task.pending && <div className="agent-exchange">
        <article className="agent-turn is-user"><p>{task.pending}</p><AgentObjectCards references={task.pendingReferences} /><AttachmentList files={task.pendingAttachments} sessionId={ws.project!.sessionId} /></article>
        {!runningTurn && <p className="agent-inline-note" role="status"><DonoIcon size={18} spinning aria-hidden="true" />{t(task.checkingVideo ? "正在准备视频附件…" : "正在发送…")}</p>}
      </div>}
    </div>
    <div className="agent-composer-area" ref={composerArea}>
      {task.inbox.length > 0 && <section className="agent-message-queue" aria-label={t("待发消息")}><header><strong>{t("待发消息 ·")}{task.inbox.length}</strong><span>{t("依次发送 · 使用届时选择的模型")}</span></header>{task.inbox.map(entry => <div key={entry.id} className="agent-queued-message"><span title={entry.input.text}>{entry.input.text}<small>{t(entry.error ?? "") || (entry.status === 'dispatching' ? t("正在启动…") : t("当前轮结束后发送"))}{entry.input.attachments?.length ? t(" · {{value0}} 个附件", { value0: entry.input.attachments.length }) : ''}{entry.input.references?.length ? t(" · {{value0}} 个引用", { value0: entry.input.references.length }) : ''}</small></span>{entry.status === 'paused' && <button type="button" disabled={busy} onClick={() => task.resumeQueued(entry)}>{t("重新发送")}</button>}{runningTurn && entry.status !== 'dispatching' && <button type="button" disabled={busy} onClick={() => task.steerQueued(entry)}>{t("补充给本轮")}</button>}<button type="button" disabled={busy || entry.status === 'dispatching'} onClick={() => task.editQueued(entry)} aria-label={t("编辑排队消息：{{value0}}", { value0: entry.input.text })}>{t("编辑")}</button><button type="button" disabled={busy || entry.status === 'dispatching'} onClick={() => task.cancelQueued(entry)} aria-label={t("取消排队消息：{{value0}}", { value0: entry.input.text })}><X size={13} /></button></div>)}</section>}
      {task.storageError && <p className="agent-inline-error" role="alert">{t(task.storageError)}</p>}
      {task.error && <p className="agent-inline-error" role="alert">{t(task.error)}</p>}
      {task.notice && <p className="agent-inline-note" role="status">{t(task.notice)}</p>}
      {settings && !settings.agent.configured && <button type="button" className="agent-config-link" onClick={() => ws.openSettings('models')}><Settings2 size={15} />{t("配置 Dono 模型")}<ArrowRight size={14} /></button>}
      <label htmlFor="agent-input" className="visually-hidden">{t("消息")}</label>
      <span className="visually-hidden" id="agent-input-context">{t(inputContext)}</span>
      <span className="visually-hidden" id="agent-command-hint">{t("输入 / 查看快捷命令，方向键选择，回车确认，Escape 关闭。")}</span>
      <form className={`agent-composer ${dragging ? 'is-dragging' : ''}`} onSubmit={event => { event.preventDefault(); submit(); }}
        onDragEnter={event => { if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(PROJECT_FILE_DRAG_TYPE) && !event.dataTransfer.types.includes(OBJECT_REFERENCE_DRAG_TYPE)) return; event.preventDefault(); dragDepth.current += 1; setDragging(true); }}
        onDragOver={event => { if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(PROJECT_FILE_DRAG_TYPE) || event.dataTransfer.types.includes(OBJECT_REFERENCE_DRAG_TYPE)) { event.preventDefault(); event.dataTransfer.dropEffect = task.attaching || task.sending ? 'none' : 'copy'; } }}
        onDragLeave={event => { event.preventDefault(); dragDepth.current = Math.max(0, dragDepth.current - 1); if (!dragDepth.current) setDragging(false); }}
        onDrop={event => { if (!event.dataTransfer.types.includes('Files') && !event.dataTransfer.types.includes(PROJECT_FILE_DRAG_TYPE) && !event.dataTransfer.types.includes(OBJECT_REFERENCE_DRAG_TYPE)) return; event.preventDefault(); dragDepth.current = 0; setDragging(false); if (event.dataTransfer.types.includes(OBJECT_REFERENCE_DRAG_TYPE)) task.addReferences(event.dataTransfer.getData(OBJECT_REFERENCE_DRAG_TYPE)); else if (event.dataTransfer.types.includes(PROJECT_FILE_DRAG_TYPE)) void task.attachFiles(undefined, event.dataTransfer.getData(PROJECT_FILE_DRAG_TYPE)); else void task.attachFiles(Array.from(event.dataTransfer.files)); }}>
        {target && <div className="agent-target-row" role="group" aria-label={t("本轮编辑对象")}><Crosshair size={14} aria-hidden="true" /><span title={t("仅编辑：{{value0}}", { value0: scopeLabel })}>{t(scopeLabel)}</span><button type="button" aria-label={t("取消局部编辑")} title={t("取消局部编辑，恢复项目上下文")} onClick={() => task.setTarget(null)}><X size={13} /></button></div>}
        <AgentObjectCards references={task.references} onRemove={task.removeReference} />
        <AttachmentList files={task.attachments} sessionId={ws.project!.sessionId} onRemove={task.removeAttachment} />

        <textarea ref={composer} id="agent-input" aria-describedby="agent-input-context agent-command-hint" value={task.draft} maxLength={4000} rows={2} disabled={!task.ready || !ws.canCreate}
          aria-autocomplete="list" aria-haspopup="listbox" aria-controls={commandOpen ? 'agent-command-list' : undefined}
          aria-activedescendant={commandOpen && activeCommand >= 0 ? `agent-command-${commandOptions[activeCommand].id}` : undefined}
          placeholder={runningTurn ? t("输入下一条消息，或补充给本轮…") : floating ? t("描述你的想法，或拖入节点…") : task.mode === 'plan' ? t("说说想做什么，Dono 先给出方案…（/ 命令）") : task.mode === 'ask' ? t("告诉 Dono 想做什么，改动先给你过目…（/ 命令）") : t("告诉 Dono 想做什么，或拖入节点、分镜、素材…（/ 命令）")}
          onFocus={event => { setInputFocused(true); setDismissedCommand(null); updateCommandCursor(event.currentTarget); }} onBlur={() => setInputFocused(false)}
          onSelect={event => updateCommandCursor(event.currentTarget)}
          onCompositionStart={() => setInputComposing(true)} onCompositionEnd={event => { setInputComposing(false); updateCommandCursor(event.currentTarget); }}
          onChange={event => { task.setDraft(event.target.value); setDismissedCommand(null); setEscapedCommand(null); setCommandIndex(0); updateCommandCursor(event.currentTarget); }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            const atCommand = commandPending && !inputComposing && event.currentTarget.selectionStart === event.currentTarget.selectionEnd && event.currentTarget.selectionStart > 0;
            if (atCommand && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
              if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setDismissedCommand(task.draft); setEscapedCommand(task.draft); return; }
              if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault();
                const enabled = commandOptions.flatMap((command, index) => command.disabled ? [] : [index]);
                const at = enabled.indexOf(activeCommand);
                if (enabled.length) setCommandIndex(event.key === 'Home' ? enabled[0] : event.key === 'End' ? enabled.at(-1)! : enabled[(at + (event.key === 'ArrowDown' ? 1 : -1) + enabled.length) % enabled.length]);
                return;
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                if (event.key === 'Tab' && activeCommand < 0) return;
                event.preventDefault();
                if (activeCommand >= 0) chooseCommand(commandOptions[activeCommand]);
                return;
              }
            }
            if (event.key !== 'Enter' || event.shiftKey) return;
            event.preventDefault();
            submit();
          }} />
        {commandOpen && <AgentCommandMenu input={composer} commands={commandOptions} active={activeCommand} onHighlight={setCommandIndex} onSelect={chooseCommand} onDismiss={() => setDismissedCommand(task.draft)} />}
        <div className="agent-composer-footer">
          <div className="agent-composer-actions">
            <button type="button" aria-label={t("添加附件")} title={t("添加附件")} disabled={!task.ready || task.attaching || task.sending} onClick={() => void task.attachFiles()}>{task.attaching ? <LoaderCircle size={20} className="spin" aria-hidden="true" /> : <Plus size={22} aria-hidden="true" />}</button>
            <div className="agent-mode-control" data-mode={task.mode}>
              <span className="agent-mode-icon" aria-hidden="true"><ShieldCheck size={18} /></span>
              <select className="agent-mode" aria-label={t("权限模式")} aria-describedby="agent-mode-description" title={`${t(modeLabels[task.mode])}：${t(modeDescriptions[task.mode])}`} value={task.mode} onChange={event => task.setMode(event.target.value as AgentMode)}>
                <option value="plan">{t(modeLabels.plan)}</option><option value="ask">{t(modeLabels.ask)}</option><option value="auto">{t(modeLabels.auto)}</option>
              </select>
              <span id="agent-mode-description" className="visually-hidden">{t(modeDescriptions[task.mode])}</span>
            </div>

          </div>
          <AgentModelPicker task={task} />
          <div className="agent-composer-actions">
            {runningTurn && Boolean(task.draft.trim() || task.attachments.length || task.references.length) && <button type="button" className="agent-steer-send" disabled={!canSend} title={t("沿用当前轮的模型、权限和编辑对象")} onClick={() => { follow.current = true; task.send('steer'); }}>{t("补充给本轮")}</button>}
            {runningTurn && !task.draft.trim() && !task.attachments.length && !task.references.length
              ? <button type="button" className="agent-send" title={t("停止这一轮")} aria-label={t("停止这一轮")} onClick={() => task.stop(runningTurn)} disabled={busy}><CircleStop size={20} aria-hidden="true" /></button>
              : <button type="submit" className="primary agent-send" aria-label={runningTurn || task.elsewhereRunning ? t("排队发送") : t("发送")} title={runningTurn || task.elsewhereRunning ? t("排队发送（Enter）") : t("发送（Enter）")} disabled={!canSend}><ArrowUp size={20} aria-hidden="true" />{(runningTurn || task.elsewhereRunning) && <span>{t("排队")}</span>}</button>}
          </div>
        </div>
      </form>
    </div>
    {floating && floatingControls?.resizeHandles}
    {intro && <div className="creation-intro-actions"><div className="agent-start-actions">{starterButtons}</div><button type="button" className="creation-enter-work" onClick={() => { onEnterWorkspace?.(); onCanvas?.(); }}>{t("直接进入制作画布")}<ArrowRight size={14} /></button></div>}
  </section>;
}

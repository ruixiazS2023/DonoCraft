import { z } from 'zod';
import type { AgentCard, AgentConfirmationCard, AgentTurn, AgentTurnProgress, LocalJob, LocalMedia, LocalWorkflow, WorkflowRun } from './desktop-bridge';
import { isActiveJob, isLocallyStopped } from '../../shared/job-state.cjs';
export { isActiveJob, isLocallyStopped } from '../../shared/job-state.cjs';

// The one place that turns Turn, Card and Job states into what the user reads. Every view that shows a
// generation job, a confirmation card or a running turn takes its labels and "is it still going" from here,
// so a queued job is never called "generating" in one panel and "queued" in another.

// Queued, with the model, or in an unknown remote state: the job may still produce a result or cost.

export const jobStatusLabels: Record<LocalJob['status'], string> = {
  queued: '排队中', running: '生成中', reconciling: '远端状态待核对', succeeded: '已完成', failed: '失败', cancelled: '已取消',
};
// A demo job finishes without producing media; "已完成" alone would suggest there is a result to look at.
export const jobStatusLabel = (job: Pick<LocalJob, 'status' | 'demo'> & { providerStatus?: string | null }) =>
  job.providerStatus === 'released_unknown' ? '已解除重提限制 · 原费用待核对' : isLocallyStopped(job) ? '本地已停止 · 远端待核对' : job.status === 'succeeded' && job.demo ? '演示完成' : jobStatusLabels[job.status];

const UNKNOWN_REMOTE = '远端状态未知，正在核对，不会自动重复提交';

// While a job is active: the step it is at, from what the queue and the provider reported.
export function jobProgressLabel(job: LocalJob, media?: Pick<LocalMedia, 'status'> | null) {
  if (job.status === 'queued') return '正在等待生成资源';
  // The queue records the precise reason (e.g. no automatic resubmission); never paraphrase it away.
  if (job.status === 'reconciling') return job.error || UNKNOWN_REMOTE;
  if (media?.status === 'processing') return '正在准备可预览文件';
  if (['saving', 'downloading'].includes(job.providerStatus || '')) return '正在保存生成结果';
  if (job.providerStatus === 'submitting') return '正在连接模型服务';
  return job.kind === 'image' ? '模型正在构建画面' : '模型正在生成镜头';
}

export const turnStatusLabels: Record<AgentTurn['status'], string> = {
  running: '进行中', completed: '已回复', failed: '没有完成', stopped: '已停止', interrupted: '被打断',
};
export const cardStatusLabels: Record<AgentCard['status'], string> = {
  awaiting_confirmation: '等待确认', submitted: '已提交', waiting: '等待生成', succeeded: '已完成',
  failed: '失败', cancelled: '已作废', stopped: '已停止',
};

// While a turn runs: what the model is doing right now, from the stream the main process observed.
export function turnProgressLabel(progress: AgentTurnProgress | null | undefined) {
  if (progress?.stage === 'retrying') {
    const reason = progress.retry?.kind === 'service' ? '模型服务暂时出错' : progress.retry?.kind === 'network' ? '模型连接失败' : '模型回复中断';
    return `${reason}，正在重试${progress.retry ? `（${progress.retry.attempt}/${progress.retry.limit}）` : ''}`;
  }
  if (progress?.stage === 'replying') return '正在回复';
  if (progress?.stage === 'tool') return progress.activity.findLast(item => item.status === 'running')?.label || '正在操作项目';
  return '正在思考';
}

export type DonoState = 'idle' | 'thinking' | 'working' | 'waiting' | 'error';
export function canvasDonoFeedback(turn: AgentTurn | undefined, cards: AgentConfirmationCard[], graph: LocalWorkflow) {
  const feedback: Record<string, 'preparing' | 'confirmation'> = {};
  for (const card of cards) {
    if (card.status !== 'awaiting_confirmation') continue;
    const ids = card.kind === 'workflow' ? card.input.workflow.jobs.map(job => job.nodeId)
      : card.kind === 'export' ? [] : graph.nodes.filter(node => node.shotId === card.input.shot.id
        && node.data.kind === card.input.jobInput.kind && node.data.configId === card.input.jobInput.configId).map(node => node.id);
    for (const id of ids) if (graph.nodes.some(node => node.id === id)) feedback[id] = 'confirmation';
  }
  if (turn?.status === 'running') for (const activity of turn.progress?.activity || []) {
    if (activity.status !== 'running') continue;
    for (const id of activity.nodeIds || []) if (graph.nodes.some(node => node.id === id)) feedback[id] = 'preparing';
  }
  return feedback;
}
export function donoPresence({ turn, cards, jobs, runs, pending, error }: {
  turn?: AgentTurn; cards: AgentConfirmationCard[]; jobs: LocalJob[]; runs: WorkflowRun[]; pending: boolean; error: boolean;
}): { state: DonoState; label: string } {
  if (pending) return { state: 'thinking', label: '正在发送' };
  if (turn?.status === 'running') return { state: turn.progress?.stage === 'tool' ? 'working' : 'thinking', label: turnProgressLabel(turn.progress) };
  if (error) return { state: 'error', label: '需要处理' };
  const active = cards.filter(card => ['submitted', 'waiting'].includes(card.status)
    && !isLocallyStopped(jobs.find(job => job.id === card.linkedJobId)));
  for (const card of active) {
    if (card.kind === 'export' && card.output?.export.phase && card.output.export.phase !== 'choosing') return { state: 'working', label: '正在合成' };
    if (card.kind === 'workflow' && runs.some(run => run.id === card.linkedJobId && run.status === 'running')) return { state: 'working', label: '正在制作' };
    if (['generate', 'revise'].includes(card.kind) && jobs.some(job => job.id === card.linkedJobId && job.status === 'running')) return { state: 'working', label: '正在生成' };
  }
  if (active.some(card => card.kind === 'workflow' && runs.some(run => run.id === card.linkedJobId && run.status === 'waiting_review'))) return { state: 'waiting', label: '等待审核' };
  if (cards.some(card => card.status === 'awaiting_confirmation')) return { state: 'waiting', label: '等待确认' };
  if (active.some(card => jobs.some(job => job.id === card.linkedJobId && job.status === 'reconciling'))) return { state: 'waiting', label: '等待核对' };
  if (active.length) return { state: 'waiting', label: '等待任务' };
  if (turn?.status === 'failed' || cards.some(card => card.parentRunId === turn?.id && card.status === 'failed')) return { state: 'error', label: '需要处理' };
  return { state: 'idle', label: '就绪' };
}

// Feedback tone is a user-level preference: it must not reset when the user switches projects.
const feedbackSchema = z.object({ enabled: z.boolean(), tone: z.enum(['light', 'creative', 'professional', 'minimal']), completionSound: z.boolean().default(true) });
export type AgentFeedbackPreferences = z.infer<typeof feedbackSchema>;
export type AgentFeedbackTone = AgentFeedbackPreferences['tone'];
export const agentFeedbackStorageKey = 'donocraft:agent-feedback';
export const defaultFeedbackPreferences = (): AgentFeedbackPreferences => ({ enabled: true, tone: 'creative', completionSound: true });
export function parseAgentFeedbackPreferences(raw: string | null): AgentFeedbackPreferences {
  if (!raw) return defaultFeedbackPreferences();
  try { return feedbackSchema.parse(JSON.parse(raw)); } catch { return defaultFeedbackPreferences(); }
}

// A card in `submitted`/`waiting` only says a job exists; the linked job says whether it is queued,
// actually with the model, or in an unknown remote state. Feedback is derived from both.
export type AgentFeedbackPhase = Exclude<AgentCard['status'], 'waiting'> | 'queued' | 'running' | 'reconciling' | 'syncing';

export function agentFeedbackPhase(card: AgentCard, job: LocalJob | null | undefined): AgentFeedbackPhase {
  if (card.status !== 'submitted' && card.status !== 'waiting') return card.status;
  if (isLocallyStopped(job)) return 'stopped';
  if (job && isActiveJob(job)) return job.status as 'queued' | 'running' | 'reconciling';
  // No job yet, or the job already finished and the card has not been synced.
  return card.status === 'submitted' && !job ? 'submitted' : 'syncing';
}

const factualLabels: Record<Exclude<AgentFeedbackPhase, 'running' | 'reconciling'>, string> = {
  awaiting_confirmation: '等待你确认这次生成',
  submitted: '生成任务已提交',
  queued: '已排队，尚未提交给模型',
  syncing: '正在同步生成任务状态',
  succeeded: '这次生成已经完成',
  failed: '这次生成没有完成',
  cancelled: '这张确认卡已作废',
  stopped: 'Dono 已停止跟进',
};

function factualLabel(phase: AgentFeedbackPhase, card: AgentCard, job: LocalJob | null | undefined) {
  // A cancelled card with a job was cancelled after submission; without one it was voided before.
  if (phase === 'cancelled' && card.linkedJobId) return '生成任务已取消';
  if (phase === 'running') return `正在等待${job?.kind === 'image' ? '图片' : '视频'}模型返回`;
  if (phase === 'reconciling') return job ? jobProgressLabel(job) : UNKNOWN_REMOTE;
  return factualLabels[phase];
}

// Companion copy exists only for phases whose facts are known and healthy. Unknown, failed,
// cancelled and stopped states show the factual line alone.
const flavorCopy: Record<Exclude<AgentFeedbackTone, 'minimal'>, Partial<Record<AgentFeedbackPhase, string[]>>> = {
  light: {
    awaiting_confirmation: ['轮到你点一下确认，镜头就可以出发了。'],
    submitted: ['任务已经交给模型，Dono 在门口帮你看着。'],
    running: ['Dono 正在替这一镜守着回信。', '这一镜还在路上，先让它把细节带回来。'],
    succeeded: ['这一镜稳稳落地，可以继续往下做了。'],
  },
  creative: {
    awaiting_confirmation: ['构图已经摆好，等你把这次出发许可交给它。'],
    submitted: ['镜头已经出发，Dono 正在替它留意风向。'],
    running: ['Dono 正在把这一镜的风调顺。', '画面还在显影，先让它把光影铺开。'],
    succeeded: ['这一镜已经显影，故事可以继续往前走。'],
  },
  professional: {
    awaiting_confirmation: ['范围、模型和费用已列出，等待确认。'],
    submitted: ['任务已提交，正在等待 Provider 回执。'],
    running: ['正在等待 Provider 返回任务结果。'],
    succeeded: ['已收到完成回执，结果已登记。'],
  },
};
// Phases that often resolve quickly; companion copy waits briefly so it does not flash.
export const delayedFeedbackPhases = new Set<AgentFeedbackPhase>(['submitted', 'queued', 'running']);

function stableChoice(seed: string, values: string[]) {
  if (values.length < 2) return values[0] || null;
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  return values[hash % values.length];
}

// Ordinary conversation waits share the same preference as media tasks. Copy is decorative;
// actual tool progress remains separate and streaming/finished turns never carry it.
const turnFlavorCopy: Record<Exclude<AgentFeedbackTone, 'minimal'>, Record<'thinking' | 'tool', string[]>> = {
  creative: {
    thinking: ['Dono 在脑内片场散步，顺手捡点灵感。', 'Dono 把灵感放进平底锅，轻轻翻了个面。', 'Dono 正在给想法梳头，理一理打结的地方。'],
    tool: ['Dono 在工作台上搭积木，给故事找个落脚点。', 'Dono 正在创作工具箱里翻翻找找。', 'Dono 给脑内片场挂了块「忙碌中」的小牌子。'],
  },
  light: {
    thinking: ['Dono 正在脑内翻小本本。', 'Dono 把灵感抖一抖，看看能掉出什么。', 'Dono 给想法泡了杯茶。'],
    tool: ['Dono 戴好小耳机，正在工作台上忙活。', 'Dono 在工具箱里叮叮当当。', 'Dono 和工作台打了个照面。'],
  },
  professional: {
    thinking: ['Dono 正在整理当前要求和项目上下文。'],
    tool: ['Dono 正在执行当前操作，具体进度见上方。'],
  },
};
export function turnCompanionCopy(turn: Pick<AgentTurn, 'id' | 'status' | 'createdAt' | 'progress'>, preferences: AgentFeedbackPreferences, now: number): string | null {
  if (turn.status !== 'running' || !preferences.enabled || preferences.tone === 'minimal' || ['replying', 'retrying'].includes(turn.progress?.stage || '') || turn.progress?.reply.trim()) return null;
  const elapsed = now - Date.parse(turn.progress?.startedAt || turn.createdAt);
  if (!Number.isFinite(elapsed) || elapsed < 650) return null;
  const phase = turn.progress?.stage === 'tool' ? 'tool' : 'thinking';
  const values = turnFlavorCopy[preferences.tone][phase];
  const first = stableChoice(`${turn.id}:${phase}:${preferences.tone}`, values);
  return values[(values.indexOf(first || '') + Math.floor((elapsed - 650) / 8000)) % values.length];
}

export type AgentFeedbackDetail = {
  runId: string;
  jobId: string;
  jobStatus: LocalJob['status'];
  jobLabel: string;
  provider: string;
  model: string;
  startedAt: string;
  cancellable: boolean;
};

export type AgentFeedback = {
  phase: AgentFeedbackPhase;
  factualLabel: string;
  flavorLabel: string | null;
  tone: AgentFeedbackTone;
  detail: AgentFeedbackDetail | null;
};

export function agentFeedback(
  card: AgentCard | null | undefined,
  job: LocalJob | null | undefined,
  preferences: AgentFeedbackPreferences,
): AgentFeedback | null {
  if (!card) return null;
  const linked = job && job.id === card.linkedJobId ? job : null;
  const phase = agentFeedbackPhase(card, linked);
  const flavorLabel = preferences.enabled && preferences.tone !== 'minimal'
    ? stableChoice(`${card.id}:${phase}:${preferences.tone}`, flavorCopy[preferences.tone][phase] || [])
    : null;
  return {
    phase,
    factualLabel: factualLabel(phase, card, linked),
    flavorLabel,
    tone: preferences.tone,
    detail: linked ? {
      runId: card.id,
      jobId: linked.id,
      jobStatus: linked.status,
      jobLabel: jobStatusLabel(linked),
      provider: linked.provider,
      model: linked.model,
      startedAt: linked.submittedAt || linked.createdAt,
      // Stopping local waiting never claims that the provider canceled or refunded the request.
      cancellable: isActiveJob(linked),
    } : null,
  };
}

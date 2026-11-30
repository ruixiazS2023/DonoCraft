import { objectReferencesSchema } from '../../shared/agent-object-references.cjs';
import { z } from 'zod';
import type { AgentConfirmationCard, AgentChange, AgentRun, AgentScriptEdit, AgentTurn, GenerationConfig, LocalWorkflow } from './desktop-bridge';
import { shotNodeLabel } from '../../shared/shot-node-label.cjs';

// What the conversation view keeps on this machine per project: the open thread and unsent drafts per thread
// ('new' is the draft of a conversation not started yet).
export const NEW_THREAD = 'new';
const attachmentSchema = z.object({
  relativePath: z.string().regex(/^(?:attachments\/[0-9a-f-]{36}\/[^/\\\x00-\x1f]{1,200}|exports\/videos\/(?:unassigned|[0-9a-f-]{36})\/[0-9a-f-]{36}\.(?:mp4|mov))$/),
  name: z.string().min(1).max(200), kind: z.enum(['image', 'text', 'video']), mimeType: z.string().max(60), size: z.number().int().positive().max(200 * 1024 * 1024),
  artifactId: z.string().uuid().optional(), duration: z.number().min(2).max(30).optional(), width: z.number().int().min(300).max(6000).optional(), height: z.number().int().min(300).max(6000).optional(),
}).refine(file => file.kind === 'video'
  ? file.relativePath.startsWith('exports/videos/') && !!file.artifactId && file.relativePath.endsWith(`/${file.artifactId}.${file.mimeType === 'video/quicktime' ? 'mov' : 'mp4'}`) && ['video/mp4', 'video/quicktime'].includes(file.mimeType) && file.duration !== undefined && file.width !== undefined && file.height !== undefined
  : file.relativePath.startsWith('attachments/') && file.size <= 10 * 1024 * 1024);
const stateSchema = z.object({
  version: z.literal(4), threadId: z.string().max(128).nullable(),
  drafts: z.record(z.string().max(128), z.string().max(4000)),
  attachments: z.record(z.string().max(128), z.array(attachmentSchema).max(8)),
  references: z.record(z.string().max(128), objectReferencesSchema).default({}),
  targets: z.record(z.string().max(128), z.discriminatedUnion('type', [
    z.object({ type: z.literal('shot'), id: z.uuid(), jobId: z.uuid().optional() }).strict(),
    z.object({ type: z.literal('script'), start: z.number().int().nonnegative(), end: z.number().int().positive(), quote: z.string().min(1).max(12000) }).strict(),
  ])),
});
export type AgentWorkspaceState = z.infer<typeof stateSchema>;
export const agentStorageKey = (projectId: string) => `donocraft:agent-workspace:${projectId}`;
export const emptyAgentWorkspace = (): AgentWorkspaceState => ({ version: 4, threadId: null, drafts: {}, attachments: {}, references: {}, targets: {} });

// Anything else stored under the key (an older format included) is replaced by an empty state.
export function parseAgentWorkspace(raw: string): AgentWorkspaceState {
  if (raw.length > 1_000_000) throw new Error('Agent 草稿超过本机存储限制');
  const parsed = stateSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : emptyAgentWorkspace();
}

const fieldLabels: Record<string, string> = { title: '标题', description: '描述', prompt: '提示词', aspectRatio: '画幅', durationSeconds: '时长', scriptRange: '对应剧本段落' };

// One line per shot a turn wrote: created shots once, updated shots with the fields that changed.
export type ChangeLine = { shotId: string; shotNumber: string; created: boolean; label: string };

export function changeLines(changes: AgentChange[]): ChangeLine[] {
  const shots = new Map<string, { shotNumber: string; created: string | null; fields: Set<string> }>();
  for (const change of changes) {
    if (change.type === 'script' || change.type === 'canvas' || change.type === 'production') continue;
    const entry = shots.get(change.shotId) || { shotNumber: change.shotNumber, created: null, fields: new Set<string>() };
    if (change.type === 'created') entry.created = change.after.title;
    else for (const field of Object.keys(change.after)) entry.fields.add(fieldLabels[field] || field);
    shots.set(change.shotId, entry);
  }
  return [...shots].map(([shotId, entry]) => ({ shotId, shotNumber: entry.shotNumber, created: entry.created !== null,
    label: entry.created !== null ? `新建 · ${entry.created}` : `修改 · ${[...entry.fields].join('、')}` }));
}

// Every place a turn changed the script, in the order it wrote them.
export function scriptEdits(changes: AgentChange[]): AgentScriptEdit[] {
  return changes.flatMap(change => change.type === 'script' ? change.edits : []);
}

// Where each script edit of a turn sits in the script now, for jumping to it: the new text, or a caret where the removed
// text was. Found where the turn wrote it, else by the text around it; null once the script moved on past recognising.
export function scriptEditRanges(changes: AgentChange[], script: string): ({ start: number; end: number } | null)[] {
  return changes.flatMap(change => {
    if (change.type !== 'script') return [];
    let shift = 0;
    return change.edits.map(edit => {
      const written = edit.start + shift;
      shift += edit.after.length - edit.before.length;
      const around = edit.lead + edit.after + edit.trail;
      const found = script.slice(written - edit.lead.length, written + edit.after.length + edit.trail.length) === around ? written
        : around && script.indexOf(around) >= 0 && script.indexOf(around) === script.lastIndexOf(around) ? script.indexOf(around) + edit.lead.length : -1;
      return found < 0 ? null : { start: found, end: found + edit.after.length };
    });
  });
}

export function changeSummary(changes: AgentChange[]) {
  const lines = changeLines(changes);
  const created = lines.filter(line => line.created).length;
  const updated = lines.length - created;
  const script = scriptEdits(changes).length;
  const canvas = changes.filter(change => change.type === 'canvas').reduce((sum, change) => sum + change.summary.length, 0);
  const production = changes.filter(change => change.type === 'production').reduce((sum, change) => sum + change.summary.length, 0);
  return [created ? `新建了 ${created} 个镜头` : '', updated ? `修改了 ${updated} 个镜头` : '', script ? `改了剧本 ${script} 处` : '', canvas ? `调整了画布 ${canvas} 处` : '', production ? `更新了制作资料 ${production} 处` : ''].filter(Boolean).join('，');
}

export type ThreadEntry = { turn: AgentTurn; cards: AgentConfirmationCard[] };

export type CanvasProposalState = 'added' | 'removed' | 'changed';
export type CanvasProposalPreview = {
  turnId: string; before: LocalWorkflow; after: LocalWorkflow; overlay: LocalWorkflow;
  nodes: Record<string, CanvasProposalState>; edges: Record<string, CanvasProposalState>;
  configs: Record<string, GenerationConfig>; otherChanges: number; summary: string;
};

// Combine frozen changes, never live project data. Deleted objects exist only in the display overlay.
export function canvasProposal(turn: AgentTurn | undefined): CanvasProposalPreview | null {
  const output = turn?.output;
  if (!turn || turn.status === 'running' || turn.input.mode !== 'ask' || !output || output.applied || output.discarded || output.undone
    || !output.pending.length) return null;
  const changes = output.pending.flatMap(op => op.changes);
  const titles = new Map<string, string>();
  const durations = new Map<string, number>();
  for (const change of changes) if (change.type === 'created' || change.type === 'updated') {
    if (change.after.title) titles.set(change.shotId, change.after.title);
    if (change.configId && change.after.durationSeconds) durations.set(change.configId, change.after.durationSeconds);
  }
  for (const change of changes) if (change.type === 'production') for (const entry of change.entries) {
    if (entry.field === 'configs' && entry.after) durations.set(entry.key, (entry.after as GenerationConfig).durationSeconds);
  }
  const canvases = changes.filter(change => change.type === 'canvas').map(change => ({ ...change, after: {
    ...change.after, nodes: change.after.nodes.map(node => titles.has(node.shotId || '') ? { ...node, data: { ...node.data,
      label: shotNodeLabel(node, { title: titles.get(node.shotId!)! }, durations.has(node.data.configId || '') ? { durationSeconds: durations.get(node.data.configId!)! } : undefined),
    } } : node),
  } }));
  if (!canvases.length) return null;
  const before = canvases[0].before;
  const after = structuredClone(before);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  // Independent tools propose against the same saved graph. Merge only changed fields;
  // conflicting frozen proposals cannot be presented as a single truthful preview.
  function merge(base: unknown, next: unknown, current: unknown): unknown {
    if (same(base, next) || same(current, next)) return current;
    if (same(base, current)) return next;
    if (base && next && current && typeof base === 'object' && typeof next === 'object' && typeof current === 'object'
      && !Array.isArray(base) && !Array.isArray(next) && !Array.isArray(current)) {
      const b = base as Record<string, unknown>, n = next as Record<string, unknown>, c = current as Record<string, unknown>;
      return Object.fromEntries([...new Set([...Object.keys(b), ...Object.keys(n), ...Object.keys(c)])]
        .map(key => [key, merge(b[key], n[key], c[key])]).filter(([, value]) => value !== undefined));
    }
    throw new Error('Conflicting canvas proposals');
  }
  function mergeItems<T extends { id: string }>(old: T[], updated: T[], items: T[]): T[] {
    const base = new Map(old.map(item => [item.id, item]));
    const next = new Map(updated.map(item => [item.id, item]));
    const current = new Map(items.map(item => [item.id, item]));
    for (const id of new Set([...base.keys(), ...next.keys()])) {
      const value = merge(base.get(id), next.get(id), current.get(id));
      if (value === undefined) current.delete(id);
      else current.set(id, value as T);
    }
    return [...current.values()];
  }
  try {
    for (const change of canvases) {
      after.nodes = mergeItems(change.before.nodes, change.after.nodes, after.nodes);
      after.edges = mergeItems(change.before.edges, change.after.edges, after.edges);
    }
  } catch { return null; }
  if (after.edges.some(edge => !after.nodes.some(node => node.id === edge.source) || !after.nodes.some(node => node.id === edge.target))) return null;
  const states = <T extends { id: string }>(old: T[], updated: T[]) => {
    const result: Record<string, CanvasProposalState> = {};
    for (const item of old) {
      const next = updated.find(value => value.id === item.id);
      if (!next) result[item.id] = 'removed';
      else if (!same(item, next)) result[item.id] = 'changed';
    }
    for (const item of updated) if (!old.some(value => value.id === item.id)) result[item.id] = 'added';
    return result;
  };
  const nodes = states(before.nodes, after.nodes), edges = states(before.edges, after.edges);
  const configs: Record<string, GenerationConfig> = {};
  for (const change of changes) if (change.type === 'production') for (const entry of change.entries) {
    if (entry.field !== 'configs' || !entry.after) continue;
    configs[entry.key] = entry.after as GenerationConfig;
    for (const node of after.nodes) if (node.data.configId === entry.key && !nodes[node.id]) nodes[node.id] = 'changed';
  }
  if (!Object.keys(nodes).length && !Object.keys(edges).length) return null;
  const overlay = {
    nodes: [...after.nodes, ...before.nodes.filter(node => nodes[node.id] === 'removed')],
    edges: [...after.edges, ...before.edges.filter(edge => edges[edge.id] === 'removed')],
  };
  const counts = (items: Record<string, CanvasProposalState>, label: string) => (['added', 'removed', 'changed'] as const).map(state => {
    const count = Object.values(items).filter(value => value === state).length;
    return count ? `${{ added: '新增', removed: '删除', changed: '修改' }[state]} ${count} ${label === '节点' ? '个' : '条'}${label}` : '';
  }).filter(Boolean);
  return { turnId: turn.id, before, after, overlay, nodes, edges, configs,
    otherChanges: changes.filter(change => change.type !== 'canvas').length,
    summary: [...counts(nodes, '节点'), ...counts(edges, '连线')].join(' · ') };
}

// A thread's runs as the transcript shows them: turns oldest first, each with the cards it prepared.
export function threadTimeline(runs: AgentRun[], previous: ThreadEntry[] = []): ThreadEntry[] {
  const byTime = [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const cards = new Map<string, AgentConfirmationCard[]>();
  for (const run of byTime) if (run.kind !== 'turn' && run.parentRunId) {
    const group = cards.get(run.parentRunId) || []; group.push(run); cards.set(run.parentRunId, group);
  }
  const old = new Map(previous.map(entry => [entry.turn.id, entry]));
  return byTime.filter((run): run is AgentTurn => run.kind === 'turn').map(turn => {
    const nextCards = cards.get(turn.id) || [], before = old.get(turn.id);
    return before?.turn === turn && before.cards.length === nextCards.length && before.cards.every((card, i) => card === nextCards[i])
      ? before : { turn, cards: nextCards };
  });
}

export function elapsedLabel(since: string, now: number) {
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  if (!Number.isFinite(seconds)) return '';
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分 ${seconds % 60} 秒` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

// ContextAssembler: builds what the Agent sees and an auditable Context Snapshot of it. The snapshot pins the
// project, workspace revision and what was included; it holds ids and counts only, never source text, keys or media.
// Every section has its own size budget, so what the user said and the shots it is about are never crowded out:
// the message and the focus shots come first, memory is picked by relevance to them, a long script is left to
// script_read except the excerpts of the focus shots. The snapshot records how many characters each section
// took and what was left out, so a turn can be explained afterwards.
const { createHash } = require('node:crypto');
const { MEMORY_HEADER, PREFERENCE_HEADER, renderOverview, renderFocusShot, renderFocusShots, renderSettingLine, renderSettings,
  renderMemoryLine, renderProjectMemory, renderPreferenceLine, renderPreferences, renderProjectScript, renderApprovedPlan, renderUserMessage, buildTurnInput } = require('./prompts/index.cjs');
const { listShots, openDatabase } = require('./project-store.cjs');
const { readWorkspace, shotVideoConfig } = require('./workspace-store.cjs');
const { readSettings, SETTING_KEYS, SETTING_LABELS } = require('./playbook-store.cjs');
// Called through the module object so a failing store can be simulated in tests.
const memoryStore = require('./memory-store.cjs');
const conversationStore = require('./agent-conversation.cjs');

const SCRIPT_INLINE_LIMIT = 6000;
const OVERVIEW_SHOTS = 30;
const MEMORY_LIMIT = 4000;
const PREFERENCE_LIMIT = 2000;
const MEMORY_CANDIDATES = 60;
const FOCUS_SHOTS = 3;
const FOCUS_FIELD_LIMIT = 600;
const FOCUS_EXCERPT_LIMIT = 1500;
const FOCUS_LIMIT = 5000;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const clip = (value, max) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text; };

const CHINESE_DIGITS = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
// 一…九十九; anything else is not read as a shot number.
function chineseNumber(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const [tens, ones] = value.includes('十') ? value.split('十') : ['', value];
  if (value.includes('十')) return (tens ? CHINESE_DIGITS[tens] ?? NaN : 1) * 10 + (ones ? CHINESE_DIGITS[ones] ?? NaN : 0);
  return value.length === 1 ? CHINESE_DIGITS[value] ?? NaN : NaN;
}

const localOrdinalPrefix = /(?:段|组|场|节|章|部分|片段|场景|成片|方案|序列|章节)(?:里|中|内)?(?:的)?\s*$/;

// Shots the message names: "S01", "s3", "第 2 个镜头", "第三镜". In the order they are named, without repeats.
function namedShots(message, shots) {
  const numbers = [];
  const pattern = /(?<![a-z\d])s(\d{1,3})(?!\d)|第\s*([\d一二两三四五六七八九十]{1,4})\s*(?:个)?\s*(?:镜头|镜|shot)/gi;
  for (const match of String(message || '').matchAll(pattern)) {
    // A scene/group-relative ordinal is not a global S-number. Resolve the group before editing.
    if (!match[1] && localOrdinalPrefix.test(String(message).slice(0, match.index))) continue;
    const number = match[1] ? Number(match[1]) : chineseNumber(match[2]);
    if (Number.isSafeInteger(number) && number > 0) numbers.push(`S${String(number).padStart(2, '0')}`);
  }
  const byNumber = new Map(shots.map((shot) => [shot.shotNumber, shot]));
  return [...new Set(numbers)].map((number) => byNumber.get(number)).filter(Boolean);
}

// Named shots take precedence. Project-wide requests must not inherit the open shot as a creative constraint.
function focusShots(message, shots, workspace, previousShotIds = []) {
  const named = namedShots(message, shots).slice(0, FOCUS_SHOTS).map((shot) => ({ shot, reason: 'message' }));
  if (named.length) return named;
  const titled = shots.filter(shot => shot.title?.length >= 2 && message.includes(shot.title)).slice(0, FOCUS_SHOTS);
  if (titled.length) return titled.map(shot => ({ shot, reason: 'message' }));
  const scopedOrdinal = /(?:段|组|场|节|章|部分|片段|场景|成片|方案|序列|章节)(?:里|中|内)?(?:的)?\s*第/.test(message);
  if (scopedOrdinal) return [];
  const projectScope = /剧本|序章|章节|短片|分镜|画布|成片|这(?:一)?版|那(?:一)?版|新版|旧版|全(?:部|体|项目)|所有镜头|每个镜头|这些镜头|镜头之间|镜头间|切镜|跨镜|跳变|连续性|连贯|\d+\s*秒|[一二两三四五六七八九十\d]+(?:个?镜头|镜)/.test(message);
  const currentShot = /(?:这个|当前|选中|这一|此)(?:的)?(?:镜头|镜|分镜)/.test(message);
  if (projectScope && !currentShot) return [];
  if (!currentShot && previousShotIds.length && /也|一起|继续|再|这些|这几个|同时/.test(message)) {
    if (previousShotIds.length > 1) return [];
    const previous = shots.find(shot => shot.id === previousShotIds[0]);
    if (previous) return [{ shot: previous, reason: 'message' }];
  }
  const active = shots.find((shot) => shot.id === workspace.activeShotId);
  return active ? [{ shot: active, reason: 'active' }] : [];
}

// Carry the scope of actual edits, rather than guessing it from a changing open
// shot. Only live messages in this thread may contribute; Clear means forget.
function previousEditedShots(project, threadId, excludeRunIds = []) {
  const db = openDatabase(project.rootPath);
  try {
    const rows = db.prepare(`SELECT r.id, r.output_json FROM agent_messages m JOIN agent_runs r
      ON r.id = m.run_id AND r.project_id = m.project_id AND r.thread_id = m.thread_id
      WHERE m.project_id = ? AND m.thread_id = ? AND m.role = 'agent' AND r.kind = 'turn'
      AND r.status = 'completed' ORDER BY m.id DESC LIMIT 20`).all(project.id, threadId);
    for (const row of rows) {
      if (excludeRunIds.includes(row.id)) continue;
      const output = JSON.parse(row.output_json);
      if (output.discarded || output.undone) continue;
      const ids = [...new Set([...(output.changes || []), ...(output.pending || []).flatMap(item => item.changes || [])]
        .flatMap(change => {
          if (change.shotId) return [change.shotId];
          if (change.type === 'production') return [
            ...(change.entries || []).filter(entry => entry.field === 'configs').map(entry => entry.after?.shotId || entry.before?.shotId),
            ...(change.references || []).map(ref => ref.shotId),
          ].filter(Boolean);
          if (change.type !== 'canvas') return [];
          const before = new Map(change.before.nodes.map(node => [node.id, node]));
          const after = new Map(change.after.nodes.map(node => [node.id, node]));
          const changedNodes = [...new Set([...before.keys(), ...after.keys()])]
            .filter(id => JSON.stringify(before.get(id)) !== JSON.stringify(after.get(id)));
          const oldEdges = new Map(change.before.edges.map(edge => [edge.id, edge]));
          const newEdges = new Map(change.after.edges.map(edge => [edge.id, edge]));
          const changedTargets = [...new Set([...oldEdges.keys(), ...newEdges.keys()])]
            .filter(id => JSON.stringify(oldEdges.get(id)) !== JSON.stringify(newEdges.get(id)))
            .flatMap(id => [oldEdges.get(id)?.target, newEdges.get(id)?.target]);
          return [...changedNodes, ...changedTargets].map(id => after.get(id)?.shotId || before.get(id)?.shotId).filter(Boolean);
        }))];
      if (ids.length) return ids;
    }
    return [];
  } finally { db.close(); }
}

// Each focus shot's plan, and its passage of the script when the script is too long to be inlined.
function focusSection(focus, workspace, scriptInline) {
  const blocks = [];
  const refs = [];
  let size = 0;
  for (const { shot, reason } of focus) {
    const config = shotVideoConfig(workspace, shot.id);
    const range = workspace.scriptRanges[shot.id];
    const excerpt = !scriptInline && range ? clip(workspace.script.slice(range.start, range.end), FOCUS_EXCERPT_LIMIT) : '';
    const block = renderFocusShot({ number: shot.shotNumber, title: clip(shot.title, 80), reason,
      description: workspace.descriptions[shot.id] ? clip(workspace.descriptions[shot.id], FOCUS_FIELD_LIMIT) : null,
      video: config ? { ...config, prompt: config.prompt ? clip(config.prompt, FOCUS_FIELD_LIMIT) : null } : null, excerpt, range });
    if (size + block.length + 1 > FOCUS_LIMIT) break;
    size += block.length + 1;
    blocks.push(block);
    refs.push({ ref: shot.shotNumber, id: shot.id, reason, ...(excerpt ? { scriptRange: { start: range.start, end: range.end } } : {}) });
  }
  return { refs, text: renderFocusShots(blocks) };
}

// Relevance of a memory item to this turn: whether it is about a focus shot, and how many two-character
// pieces (or words and shot numbers) it shares with the message. Only used to order; it never adds an item.
const terms = (value) => {
  const text = String(value || '').toLowerCase();
  const found = new Set(text.match(/[a-z\d]{2,}/g) || []);
  for (const run of text.match(/[一-鿿]+/g) || []) for (let index = 0; index + 1 < run.length; index += 1) found.add(run.slice(index, index + 2));
  return found;
};
function relevance(item, messageTerms, focusIds) {
  const about = item.links.some((link) => link.entityType === 'shot' && focusIds.has(link.entityId)) || focusIds.has(item.data?.shotId);
  let shared = 0;
  for (const term of terms(item.text)) if (messageTerms.has(term)) shared += 1;
  return (about ? 100 : 0) + shared;
}

// Project-level settings are read from their own table; they are the source of truth, not copied into memory.
function settingsSection(project) {
  const { project: settings } = readSettings(project);
  const lines = SETTING_KEYS.filter((key) => settings.values[key]).map((key) => renderSettingLine(SETTING_LABELS[key], settings.values[key]));
  // No revision is recorded when nothing is set, so the plan never claims to follow empty settings.
  return { revision: lines.length ? settings.revision : undefined, text: renderSettings(settings.revision, lines) };
}

// Numbered memory lines within the size budget, in retrieval priority. A read failure leaves memory out and
// says so in the snapshot instead of pretending nothing was remembered.
// Items about the focus shots or sharing words with the message come first; ties keep retrieval order (facts,
// decisions, experience; newest first). What does not fit is counted as dropped.
function memorySection(project, { message, focusIds }) {
  let items;
  try { items = memoryStore.retrieveProjectMemories(project, { limit: MEMORY_CANDIDATES }); } catch { return { status: 'unavailable', refs: [], dropped: 0, text: '' }; }
  const messageTerms = terms(message);
  const ranked = items.map((item, index) => ({ item, index, score: relevance(item, messageTerms, focusIds) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const lines = [];
  const refs = [];
  let size = MEMORY_HEADER.length;
  for (const { item, score } of ranked) {
    const ref = `M${refs.length + 1}`;
    const line = renderMemoryLine(ref, item);
    if (size + line.length + 1 > MEMORY_LIMIT) continue;
    size += line.length + 1;
    lines.push(line);
    refs.push({ ref, id: item.id, ...(score ? { relevant: true } : {}) });
  }
  return { status: 'ok', refs, dropped: items.length - refs.length, text: renderProjectMemory(lines) };
}

// The user's own preferences, numbered U1… Without a store there is nothing to offer.
function preferenceSection(userMemory) {
  let items;
  try { items = userMemory ? userMemory.active() : []; } catch { return { status: 'unavailable', refs: [], dropped: 0, text: '' }; }
  const lines = [];
  const refs = [];
  let size = PREFERENCE_HEADER.length;
  for (const item of items) {
    const ref = `U${refs.length + 1}`;
    const line = renderPreferenceLine(ref, item);
    if (size + line.length + 1 > PREFERENCE_LIMIT) break;
    size += line.length + 1;
    lines.push(line);
    refs.push({ ref, id: item.id });
  }
  return { status: 'ok', refs, dropped: items.length - refs.length, text: renderPreferences(lines) };
}

// No prompt-time clipping. AgentSession prepares a bounded complete history before
// the model starts; history read failures must not silently produce an empty context.
function conversationSection(project, threadId, { excludeRunIds = [], conversation = null } = {}) {
  const recent = conversation || conversationStore.recentConversation(project, threadId);
  const skip = new Set(excludeRunIds.filter(Boolean));
  const messages = recent.messages.filter((message) => !skip.has(message.runId));
  const block = conversationStore.conversationBlock({ summary: recent.summary, messages });
  return { status: 'ok', count: messages.length, dropped: 0, summarized: Boolean(recent.summary), text: block };
}

// What one conversation turn starts from: the thread so far, a short project overview, the shots this turn is
// about, preferences, settings, memory and the script when it is short. Longer scripts are read through the
// script_read tool. The user's message goes last and is never cut.
// approvedPlan: the plan the user chose to have carried out, from a turn in 只出方案 mode; it goes just before the
// message and is never cut.
function turnContext(project, { threadId, message, turnId, userMemory = null, approvedPlan = '', replacement = null, conversation = null, deferConversation = false }) {
  const workspace = readWorkspace(project);
  const shots = listShots(project);
  const script = (workspace.script || '').trim();
  const inline = script.length <= SCRIPT_INLINE_LIMIT;
  const overviewBlock = renderOverview({ scriptCharacters: script.length, shotCount: shots.length,
    shotLines: shots.slice(0, OVERVIEW_SHOTS).map(shot => `${shot.shotNumber} ${shot.title}`.slice(0, 80)), omittedShots: shots.length - OVERVIEW_SHOTS });
  const source = renderProjectScript({ script, inline });
  let previousShotIds = [];
  try { previousShotIds = previousEditedShots(project, threadId, replacement?.ids || []); } catch { /* Missing conversation must not invent a scope. */ }
  const focus = focusSection(focusShots(message, shots, workspace, previousShotIds), workspace, inline);
  const settings = settingsSection(project);
  const memory = memorySection(project, { message, focusIds: new Set(focus.refs.map((item) => item.id)) });
  const preferences = preferenceSection(userMemory);
  const recent = conversationSection(project, threadId, { excludeRunIds: [turnId], conversation: deferConversation ? { summary: null, messages: [] } : conversation || (replacement ? { summary: null, messages: replacement.messages } : null) });
  const continuation = deferConversation ? '' : conversationStore.continuationContext(project, threadId, [turnId].filter(Boolean));
  recent.text += continuation;
  const planBlock = renderApprovedPlan(approvedPlan);
  const messageBlock = renderUserMessage(message);
  // Characters each section put into the prompt, and what was left out for lack of room.
  const budget = {
    conversation: recent.text.length, overview: overviewBlock.length, focus: focus.text.length, preferences: preferences.text.length,
    settings: settings.text.length, memory: memory.text.length, script: source.length, plan: planBlock.length, message: messageBlock.length,
    dropped: { conversation: recent.dropped, preferences: preferences.dropped, memory: memory.dropped, script: inline ? 0 : script.length },
  };
  return {
    workspace,
    prompt: buildTurnInput({ recent: recent.text, overview: overviewBlock, focus: focus.text, preferences: preferences.text,
      settings: settings.text, memory: memory.text, script: source, plan: planBlock, message: messageBlock }),
    snapshot: {
      projectId: project.id, threadId, workspaceRevision: workspace.revision, shotCount: shots.length,
      scriptCharacters: script.length, scriptInline: Boolean(script) && inline, settingsRevision: settings.revision,
      focusShots: focus.refs,
      memoryStatus: memory.status, memoryCount: memory.refs.length, memoryRefs: memory.refs,
      preferenceStatus: preferences.status, preferenceCount: preferences.refs.length, preferenceRefs: preferences.refs,
      conversationStatus: recent.status, conversationCount: recent.count, conversationSummarized: recent.summarized,
      conversationEstimatedTokens: conversationStore.estimateTokens(recent.text), continuationIncluded: Boolean(continuation),
      budget: { ...budget, total: Object.entries(budget).reduce((sum, [key, value]) => key === 'dropped' ? sum : sum + value, 0) },
    },
  };
}

function generationContext(project, { workspace, shot, config, parentJobId, jobInput }) {
  return {
    projectId: project.id, workspaceRevision: workspace.revision, target: { type: 'shot', id: shot.id },
    configId: config.id, configRevision: config.revision, parentJobId,
    inputFingerprint: digest(JSON.stringify(jobInput)),
  };
}

module.exports = { turnContext, generationContext, conversationSection, settingsSection, memorySection, preferenceSection, SCRIPT_INLINE_LIMIT };

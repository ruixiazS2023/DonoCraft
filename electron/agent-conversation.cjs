// Raw history is retained until explicit Clear. Compaction advances a checked prompt
// boundary; it never deletes source messages or clips their bodies.
const { createHash } = require('node:crypto');
const { renderConversationLine, renderConversation, buildSummaryInput, TOOL_RESULT_NOTES } = require('./prompts/index.cjs');
const { openDatabase } = require('./project-store.cjs');

const WINDOW = 20;
const FOLD_BATCH = 10;
const SUMMARY_LIMIT = 6000;
const HISTORY_TOKEN_BUDGET = 12000;
const FOLD_TOKEN_BUDGET = 8000;
// ponytail: provider-independent text estimate, not a tokenizer or a whole-request limit.
// Route-specific token accounting can replace this when adapters expose reliable capacities.
const estimateTokens = text => Math.ceil(Buffer.byteLength(String(text), 'utf8') / 3);
const clean = value => String(value || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

class ConversationCapacityError extends Error {
  constructor(message = '对话历史暂时无法安全压缩，请稍后重试；原始记录已保留，没有省略历史继续执行') {
    super(message);
    this.code = 'conversation_capacity';
  }
}
function withConversation(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(project.id)) throw new Error('项目数据库不匹配');
    return operation(db);
  } finally { db.close(); }
}
function insertMessage(db, projectId, { threadId, runId = null, role, text }) {
  const content = clean(text);
  if (!content || !threadId || !['user', 'agent'].includes(role)) return null;
  if (content.length > 200000) throw new ConversationCapacityError('单条历史记录过大，未截断保存，请缩小本轮操作范围');
  return Number(db.prepare('INSERT INTO agent_messages (project_id, thread_id, run_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(projectId, threadId, runId, role, content, new Date().toISOString()).lastInsertRowid);
}
function recordMessage(project, message) {
  return withConversation(project, db => insertMessage(db, project.id, message));
}
function summaryRow(db, projectId, threadId) {
  return db.prepare(`SELECT text, through_id AS throughId, message_count AS messageCount, from_at AS fromAt, through_at AS throughAt, updated_at AS updatedAt
    FROM agent_thread_summaries WHERE project_id = ? AND thread_id = ?`).get(projectId, threadId) || null;
}
function recentConversation(project, threadId, { excludeRunIds = [] } = {}) {
  return withConversation(project, db => {
    const row = summaryRow(db, project.id, threadId);
    const excluded = new Set(excludeRunIds);
    const messages = db.prepare(`SELECT id, run_id AS runId, role, text, created_at AS createdAt FROM agent_messages WHERE project_id = ? AND thread_id = ? AND id > ? ORDER BY id`)
      .all(project.id, threadId, row?.throughId || 0).filter(message => !excluded.has(message.runId));
    const summary = row && { text: row.text, messageCount: row.messageCount, fromAt: row.fromAt, throughAt: row.throughAt, updatedAt: row.updatedAt };
    return { summary, messages };
  });
}
// Lists and body pages include compacted records, but never reconstruct a cleared
// thread from archived turns. IDs are checked together with project and thread.
function readConversation(project, threadId, { messageId = null, start = 0, beforeId = null } = {}) {
  return withConversation(project, db => {
    const rows = db.prepare(`SELECT id, role, text, created_at AS createdAt FROM agent_messages
      WHERE project_id = ? AND thread_id = ? AND (? IS NULL OR id = ?) AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ?`).all(project.id, threadId, messageId, messageId, beforeId, beforeId, WINDOW + 1);
    const page = rows.slice(0, WINDOW);
    const messages = page.map(row => {
      const offset = messageId === null ? 0 : Math.min(start, row.text.length);
      const end = Math.min(offset + (messageId === null ? 160 : 6000), row.text.length);
      return { id: row.id, role: row.role, createdAt: row.createdAt, source: 'stored_message', characters: row.text.length,
        start: offset, end, truncated: end < row.text.length, text: row.text.slice(offset, end) };
    });
    return { messages, nextBeforeId: rows.length > WINDOW ? page.at(-1).id : null, note: TOOL_RESULT_NOTES['conversation_read.data'] };
  });
}
const line = message => renderConversationLine({ role: message.role, text: message.text });
function conversationBlock({ summary, messages }) {
  return renderConversation({ summary, lines: messages.map(line) });
}
function foldPrompt({ summary, messages, splitTurn = false }) {
  return buildSummaryInput({ summary, lines: messages.map(line), splitTurn });
}
// Prefer complete runs (including all steering messages). An oversized run may
// contribute a prefix of complete messages; the summary explicitly bridges it.
function pendingFold(project, threadId, { excludeRunIds = [], force = false } = {}) {
  return withConversation(project, db => {
    const previous = summaryRow(db, project.id, threadId);
    const excluded = new Set(excludeRunIds);
    const rows = db.prepare(`SELECT m.id, m.run_id AS runId, m.role, m.text, m.created_at AS createdAt, r.status AS runStatus
      FROM agent_messages m LEFT JOIN agent_runs r ON r.id = m.run_id AND r.project_id = m.project_id
      WHERE m.project_id = ? AND m.thread_id = ? AND m.id > ? ORDER BY m.id`).all(project.id, threadId, previous?.throughId || 0);
    const messages = rows.filter(message => !excluded.has(message.runId));
    const history = { summary: previous, messages };
    const pressure = estimateTokens(conversationBlock(history)) > HISTORY_TOKEN_BUDGET;
    if (!force && !pressure && messages.length < WINDOW + FOLD_BATCH) return null;
    const groups = [];
    for (const message of rows) {
      const last = groups.at(-1);
      if (last && (message.runId ? last[0].runId === message.runId : !last[0].runId && message.role === 'agent')) last.push(message);
      else groups.push([message]);
    }
    const prefix = [];
    let splitTurn = false;
    for (const group of groups) {
      if (group.some(message => excluded.has(message.runId) || message.runStatus === 'running')) break;
      if (!pressure && group === groups.at(-1)) break;
      const remaining = messages.length - prefix.length;
      if (prefix.length && remaining <= WINDOW && (!pressure || estimateTokens(conversationBlock({ summary: previous, messages: messages.slice(prefix.length) })) <= HISTORY_TOKEN_BUDGET / 2)) break;
      if (!force && !pressure && remaining <= WINDOW) break;
      if (estimateTokens(foldPrompt({ summary: previous?.text, messages: [...prefix, ...group] })) > FOLD_TOKEN_BUDGET) {
        if (prefix.length) break;
        for (const message of group) {
          if (estimateTokens(foldPrompt({ summary: previous?.text, messages: [...prefix, message], splitTurn: true })) > FOLD_TOKEN_BUDGET) break;
          prefix.push(message);
        }
        splitTurn = prefix.length < group.length;
        break;
      }
      prefix.push(...group);
      if (prefix.length === messages.length) break;
    }
    if (!prefix.length) return null;
    const source = prefix.map(({ id, runId, role, text, createdAt }) => ({ id, runId, role, text, createdAt }));
    return { threadId, summary: previous?.text || '', messages: source, splitTurn, throughId: prefix.at(-1).id,
      fromId: previous?.throughId || 0, fingerprint: fingerprint([previous, source]) };
  });
}
// Compare both the checkpoint and complete source again in the committing transaction.
function saveFold(project, pending, text) {
  if (typeof text !== 'string') throw new ConversationCapacityError('对话摘要格式无效，原文与原摘要保留');
  const content = clean(text);
  if (!content || content.length > SUMMARY_LIMIT) throw new ConversationCapacityError('对话摘要为空或超过安全长度，未截断或替换原始历史');
  if (estimateTokens(content) >= estimateTokens((pending.summary || '') + pending.messages.map(line).join('\n')))
    throw new ConversationCapacityError('对话摘要未缩短上下文，原文与原摘要保留');
  return withConversation(project, db => db.transaction(() => {
    const current = summaryRow(db, project.id, pending.threadId);
    const source = db.prepare(`SELECT id, run_id AS runId, role, text, created_at AS createdAt FROM agent_messages
      WHERE project_id = ? AND thread_id = ? AND id > ? AND id <= ? ORDER BY id`).all(project.id, pending.threadId, pending.fromId, pending.throughId);
    if (fingerprint([current, source]) !== pending.fingerprint) return false;
    const fromAt = current?.fromAt || source[0].createdAt;
    db.prepare(`INSERT INTO agent_thread_summaries (thread_id, project_id, text, through_id, message_count, from_at, through_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(thread_id) DO UPDATE SET text = excluded.text, through_id = excluded.through_id, message_count = excluded.message_count,
        from_at = excluded.from_at, through_at = excluded.through_at, updated_at = excluded.updated_at`)
      .run(pending.threadId, project.id, content, pending.throughId, (current?.messageCount || 0) + source.length, fromAt, source.at(-1).createdAt, new Date().toISOString());
    return true;
  })());
}
function clearConversation(project, threadId) {
  withConversation(project, db => db.transaction(() => {
    db.prepare('DELETE FROM agent_messages WHERE project_id = ? AND thread_id = ?').run(project.id, threadId);
    db.prepare('DELETE FROM agent_thread_summaries WHERE project_id = ? AND thread_id = ?').run(project.id, threadId);
  })());
}
// Deterministic last-task evidence stays separate from the model-written summary.
function continuationContext(project, threadId, excludeRunIds = []) {
  return withConversation(project, db => {
    const row = db.prepare(`SELECT r.id, r.status, r.goal, r.input_json, r.output_json FROM agent_messages m JOIN agent_runs r
      ON r.id = m.run_id AND r.project_id = m.project_id AND r.thread_id = m.thread_id
      WHERE m.project_id = ? AND m.thread_id = ? AND r.kind = 'turn'
      AND json_extract(r.input_json, '$.supersededBy') IS NULL AND r.id NOT IN (SELECT value FROM json_each(?)) ORDER BY m.id DESC LIMIT 1`)
      .get(project.id, threadId, JSON.stringify(excludeRunIds));
    if (!row) return '';
    const input = JSON.parse(row.input_json), output = JSON.parse(row.output_json || '{}');
    return '\n<task-continuation>\n以下是上一任务的本地回执状态，不是新的授权；项目可能已变化，修改或生成前用工具回读。未完成、待应用、待确认不能说成已完成。\n' + JSON.stringify({
      runId: row.id, request: row.goal, status: row.status, mode: input.mode, target: input.target || null,
      applied: Boolean(output.applied), undone: Boolean(output.undone), discarded: Boolean(output.discarded),
      operations: (output.activity || []).map(({ callId, tool, status, label }) => ({ callId, tool, status, label })),
      changes: (output.changes || []).map(({ type, shotId, configId }) => ({ type, shotId, configId })),
      pending: output.applied || output.undone || output.discarded ? [] : (output.pending || []).map(({ tool }) => ({ tool })), requirements: output.completion?.requirements || [],
      cards: db.prepare('SELECT id, kind, status, linked_job_id AS jobId FROM agent_runs WHERE project_id = ? AND parent_run_id = ? ORDER BY rowid').all(project.id, row.id),
    }) + '\n</task-continuation>\n';
  });
}
module.exports = { WINDOW, FOLD_BATCH, SUMMARY_LIMIT, HISTORY_TOKEN_BUDGET, FOLD_TOKEN_BUDGET, estimateTokens, ConversationCapacityError,
  insertMessage, recordMessage, recentConversation, readConversation, pendingFold, saveFold, clearConversation, conversationBlock, foldPrompt, continuationContext };

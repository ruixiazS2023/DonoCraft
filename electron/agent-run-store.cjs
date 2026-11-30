// AgentRunStore: the Agent's records in the project database. Runs (turns and confirmation cards), their events
// and the conversation threads, always scoped to one project. It knows nothing of models, tools or jobs; callers
// hand it what to write.
const { openDatabase } = require('./project-store.cjs');

const VISIBLE = "json_extract(input_json, '$.supersededBy') IS NULL";
const RUN_KINDS = "kind IN ('turn', 'generate', 'revise', 'workflow', 'export')";
const TERMINAL_JOBS = new Set(['succeeded', 'failed', 'cancelled']);
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const RUN_LIST_LIMIT = 100;
const THREAD_LIST_LIMIT = 50;
const flag = (name) => `COALESCE(json_extract(output_json, '$.${name}'), 0) = 0`;
const OUTPUT_GUARDS = {
  any: '1 = 1',
  notUndone: flag('undone'),
  notApplied: flag('applied'),
  undecided: `${flag('applied')} AND ${flag('discarded')}`,
  applying: `status <> 'running' AND ${flag('discarded')} AND json_array_length(output_json, '$.changes') = ?`,
};

class AgentRunStore {
  // progress(runId): the live progress of a running turn, or null; it is not stored.
  constructor(project, { progress = () => null } = {}) {
    this.project = project;
    this.progress = progress;
  }

  withDb(operation) {
    const db = openDatabase(this.project.rootPath);
    try {
      if (!db.prepare('SELECT id FROM projects WHERE id = ?').get(this.project.id)) throw new Error('项目数据库不匹配');
      return operation(db);
    } finally { db.close(); }
  }

  // Events carry ids, counts and positions; never keys, media, the user's text or the model's reasoning.
  event(db, runId, type, payload = {}) {
    db.prepare('INSERT INTO agent_events (project_id, run_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(this.project.id, runId, type, JSON.stringify(payload), new Date().toISOString());
  }

  map(db, row) {
    return {
      id: row.id, threadId: row.thread_id, parentRunId: row.parent_run_id, kind: row.kind, status: row.status, goal: row.goal, model: row.model,
      baseWorkspaceRevision: row.base_workspace_revision, input: JSON.parse(row.input_json), output: row.output_json ? JSON.parse(row.output_json) : null,
      linkedJobId: row.linked_job_id, errorCode: row.error_code, error: row.error_message,
      createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at,
      progress: row.status === 'running' ? this.progress(row.id) : null,
      events: db.prepare('SELECT id, event_type AS type, payload_json AS payload, created_at AS createdAt FROM agent_events WHERE project_id = ? AND run_id = ? ORDER BY id')
        .all(this.project.id, row.id).map((item) => ({ ...item, payload: JSON.parse(item.payload) })),
    };
  }

  thread(threadId) {
    if (typeof threadId !== 'string' || !UUID_PATTERN.test(threadId)) throw new Error('对话编号无效');
    const row = this.withDb((db) => db.prepare('SELECT id, title FROM agent_threads WHERE id = ? AND project_id = ?').get(threadId, this.project.id));
    if (!row) throw new Error('对话不存在或不属于当前项目');
    return row;
  }

  // One thread's turns and cards, or without a thread the project's latest ones. Newest first.
  list(threadId = null) {
    if (threadId !== null) this.thread(threadId);
    return this.withDb((db) => (threadId
      ? db.prepare(`SELECT * FROM agent_runs WHERE project_id = ? AND thread_id = ? AND ${RUN_KINDS} AND ${VISIBLE} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(this.project.id, threadId, RUN_LIST_LIMIT)
      : db.prepare(`SELECT * FROM agent_runs WHERE project_id = ? AND ${RUN_KINDS} AND ${VISIBLE} ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(this.project.id, RUN_LIST_LIMIT))
      .map((row) => this.map(db, row)));
  }

  // runningThreadId: the thread whose turn is running now, marked as such.
  listThreads(runningThreadId = null) {
    return this.withDb((db) => db.prepare(`SELECT t.id, t.title, t.created_at AS createdAt, t.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM agent_runs r WHERE r.project_id = t.project_id AND r.thread_id = t.id AND r.kind = 'turn' AND json_extract(r.input_json, '$.supersededBy') IS NULL) AS turns,
      EXISTS(SELECT 1 FROM agent_runs r WHERE r.project_id = t.project_id AND r.thread_id = t.id AND r.kind = 'turn' AND json_extract(r.input_json, '$.supersededBy') IS NULL AND json_extract(r.input_json, '$.inheritedFrom') IS NOT NULL) AS forked
      FROM agent_threads t WHERE t.project_id = ? ORDER BY t.updated_at DESC, t.rowid DESC LIMIT ?`).all(this.project.id, THREAD_LIST_LIMIT))
      .map((row) => ({ ...row, title: row.forked ? row.title.replace(/(?: · 分叉)+$/, '') : row.title, forked: Boolean(row.forked), running: runningThreadId === row.id }));
  }

  renameThread(threadId, title) {
    this.thread(threadId);
    if (typeof title !== 'string' || !title.trim() || title.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(title.trim())) throw new Error('对话名称须为1–80个字符，且不能包含控制字符');
    this.withDb(db => db.prepare('UPDATE agent_threads SET title = ? WHERE id = ? AND project_id = ?').run(title.trim(), threadId, this.project.id));
  }

  deleteThread(threadId) {
    this.thread(threadId);
    this.withDb(db => db.transaction(() => {
      const active = db.prepare("SELECT 1 FROM agent_runs WHERE project_id = ? AND thread_id = ? AND status = 'running'").get(this.project.id, threadId);
      const queued = db.prepare('SELECT 1 FROM agent_inbox WHERE project_id = ? AND thread_id = ?').get(this.project.id, threadId);
      const job = db.prepare(`SELECT 1 FROM generation_jobs j JOIN agent_runs r ON r.id = j.agent_run_id
        WHERE r.project_id = ? AND r.thread_id = ? AND j.status IN ('queued', 'running', 'reconciling')`).get(this.project.id, threadId);
      if (active || queued || job) throw new Error('这条对话仍有任务未结束，请先停止或处理完任务再删除');
      db.prepare('DELETE FROM agent_messages WHERE project_id = ? AND thread_id = ?').run(this.project.id, threadId);
      db.prepare('DELETE FROM agent_runs WHERE project_id = ? AND thread_id = ?').run(this.project.id, threadId);
      db.prepare('DELETE FROM agent_threads WHERE project_id = ? AND id = ?').run(this.project.id, threadId);
    })());
  }

  get(id) {
    if (typeof id !== 'string' || !UUID_PATTERN.test(id)) throw new Error('Agent 记录编号无效');
    return this.withDb((db) => {
      const row = db.prepare(`SELECT * FROM agent_runs WHERE id = ? AND project_id = ? AND ${RUN_KINDS} AND ${VISIBLE}`).get(id, this.project.id);
      if (!row) throw new Error('Agent 记录不存在或不属于当前项目');
      return this.map(db, row);
    });
  }

  // One event, in a connection of its own.
  log(runId, type, payload = {}) {
    this.withDb((db) => this.event(db, runId, type, payload));
  }

  exists(db, id) {
    return Boolean(db.prepare('SELECT 1 FROM agent_runs WHERE id = ? AND project_id = ?').get(id, this.project.id));
  }

  hasRunningTurn() {
    return this.withDb((db) => Boolean(db.prepare("SELECT 1 FROM agent_runs WHERE project_id = ? AND kind = 'turn' AND status = 'running' LIMIT 1").get(this.project.id)));
  }

  // At startup: a turn still marked running was cut short by the restart.
  interruptRunningTurns(message, preserved = new Set()) {
    const now = new Date().toISOString();
    this.withDb(db => db.transaction(() => {
      const rows = db.prepare("SELECT id, output_json AS output FROM agent_runs WHERE project_id = ? AND kind = 'turn' AND status = 'running'").all(this.project.id);
      for (const row of rows) {
        if (preserved.has(row.id)) continue;
        const output = row.output ? JSON.parse(row.output) : null;
        for (const specialist of output?.specialists || []) if (specialist.status === 'running') {
          specialist.status = 'stopped';
          specialist.error = '应用重启中断了专职任务，没有返回提案';
        }
        for (const activity of output?.activity || []) if (activity.status === 'running' && ['screenwriter_consult', 'storyboard_consult'].includes(activity.tool)) {
          activity.status = 'failed'; activity.label = '专职任务因应用重启中断';
        }
        db.prepare("UPDATE agent_runs SET status = 'interrupted', error_code = 'interrupted', error_message = ?, output_json = ?, completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'running'")
          .run(message, output ? JSON.stringify(output) : null, now, now, row.id, this.project.id);
      }
    })());
  }

  replacement(runId, threadId) {
    const source = this.get(runId);
    if (source.kind !== 'turn' || source.threadId !== threadId) throw new Error('只能编辑当前对话的消息');
    return this.withDb(db => {
      const rows = db.prepare(`SELECT * FROM agent_runs WHERE project_id = ? AND thread_id = ? AND ${VISIBLE} ORDER BY created_at, rowid`).all(this.project.id, threadId);
      const index = rows.findIndex(row => row.id === runId);
      if (index < 0) throw new Error('消息已经被替换，请刷新后重试');
      const affected = rows.slice(index);
      if (affected.some(row => ['running', 'submitted', 'waiting'].includes(row.status)) || db.prepare('SELECT 1 FROM agent_inbox WHERE project_id = ? AND thread_id = ?').get(this.project.id, threadId)) throw new Error('请先结束当前对话的运行或排队任务，再编辑消息');
      const linked = db.prepare(`SELECT 1 FROM generation_jobs WHERE project_id = ? AND agent_run_id IN (SELECT value FROM json_each(?)) AND status IN ('queued', 'running', 'reconciling')`).get(this.project.id, JSON.stringify(affected.map(row => row.id)));
      if (linked) throw new Error('请先结束当前对话的运行或排队任务，再编辑消息');
      // Use only retained live history. Reconstructing from archived turns would
      // resurrect cleared messages; the old summary may also contain the edited suffix.
      const messages = db.prepare(`SELECT run_id AS runId, role, text FROM agent_messages WHERE project_id = ? AND thread_id = ?
        AND id < (SELECT MIN(id) FROM agent_messages WHERE project_id = ? AND thread_id = ? AND run_id = ?) ORDER BY id`)
        .all(this.project.id, threadId, this.project.id, threadId, runId);
      return { source, ids: affected.map(row => row.id), messages };
    });
  }

  // A new turn, in a new thread titled after the message or an existing one.
  createTurn({ id, threadId, parentRunId = null, newThread, title, goal, revision, input, output, replacement, messages = [] }, events) {
    const now = new Date().toISOString();
    this.withDb((db) => db.transaction(() => {
      if (input.appliedRunId) {
        const source = db.prepare("SELECT thread_id, input_json, output_json FROM agent_runs WHERE id = ? AND project_id = ? AND kind = 'turn' AND status <> 'running'").get(input.appliedRunId, this.project.id);
        const approved = source && JSON.parse(source.output_json || '{}');
        if (!approved?.applied || approved.undone || approved.discarded || source.thread_id !== threadId || JSON.parse(source.input_json).mode !== input.mode) throw new Error('原修改已变化，不能继续处理');
        if (db.prepare(`SELECT id FROM agent_runs WHERE project_id = ? AND kind = 'turn' AND status IN ('running', 'completed')
          AND json_extract(input_json, '$.supersededBy') IS NULL AND json_extract(input_json, '$.appliedRunId') = ?`).get(this.project.id, input.appliedRunId)) throw new Error('这一轮已经在继续处理');
      }
      if (replacement) {
        const latest = this.replacement(replacement.source.id, threadId);
        if (JSON.stringify(latest.ids) !== JSON.stringify(replacement.ids) || latest.source.updatedAt !== replacement.source.updatedAt) throw new Error('对话已变化，请刷新后重新编辑');
        for (const oldId of replacement.ids) {
          db.prepare("UPDATE agent_runs SET input_json = json_set(input_json, '$.supersededBy', ?), status = CASE WHEN status = 'awaiting_confirmation' THEN 'cancelled' ELSE status END WHERE project_id = ? AND id = ?").run(id, this.project.id, oldId);
          this.event(db, oldId, 'message_replaced', { byRunId: id });
        }
        db.prepare('DELETE FROM agent_messages WHERE project_id = ? AND thread_id = ?').run(this.project.id, threadId);
        db.prepare('DELETE FROM agent_thread_summaries WHERE project_id = ? AND thread_id = ?').run(this.project.id, threadId);
        const insert = db.prepare('INSERT INTO agent_messages(project_id, thread_id, run_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (const message of replacement.messages) insert.run(this.project.id, threadId, message.runId, message.role, message.text, now);
      }
      if (newThread) db.prepare('INSERT INTO agent_threads (id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(threadId, this.project.id, title, now, now);
      else db.prepare('UPDATE agent_threads SET updated_at = ? WHERE id = ? AND project_id = ?').run(now, threadId, this.project.id);
      db.prepare(`INSERT INTO agent_runs (id, project_id, thread_id, parent_run_id, kind, status, goal, base_workspace_revision, input_json, output_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'turn', 'running', ?, ?, ?, ?, ?, ?)`).run(id, this.project.id, threadId, parentRunId, goal, revision, JSON.stringify(input), JSON.stringify(output), replacement?.source.createdAt || now, now);
      for (const [runId, type, payload] of events) this.event(db, runId, type, payload);
      for (const text of messages) require('./agent-conversation.cjs').insertMessage(db, this.project.id, { threadId, runId: id, role: 'user', text });
    })());
  }

  // The output of a turn still running; false once it ended.
  saveRunning(db, id, output) {
    return Boolean(db.prepare("UPDATE agent_runs SET output_json = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'running'")
      .run(JSON.stringify(output), new Date().toISOString(), id, this.project.id).changes);
  }

  // A turn's final status, once; false when it had already ended.
  finishTurn(db, id, { status, model, output, errorCode, message }) {
    const now = new Date().toISOString();
    return Boolean(db.prepare(`UPDATE agent_runs SET status = ?, model = ?, output_json = ?, error_code = ?, error_message = ?, completed_at = ?, updated_at = ?
      WHERE id = ? AND project_id = ? AND status = 'running'`).run(status, model, JSON.stringify(output), errorCode, message, now, now, id, this.project.id).changes);
  }

  // The output of a turn that ended, only while `guard` (a key of OUTPUT_GUARDS) still holds; false otherwise, so a
  // second undo, apply or discard finds nothing to update. `applying` takes how many changes the apply wrote so far.
  saveEnded(db, id, output, guard, ...values) {
    if (!(guard in OUTPUT_GUARDS)) throw new Error('Agent 记录更新条件无效');
    return Boolean(db.prepare(`UPDATE agent_runs SET output_json = ?, updated_at = ? WHERE id = ? AND project_id = ? AND ${OUTPUT_GUARDS[guard]}`)
      .run(JSON.stringify(output), new Date().toISOString(), id, this.project.id, ...values).changes);
  }

  // Replace a waiting card only when it addresses the same generation target.
  createCard(db, { id, threadId, parentRunId, kind, goal, model, revision, input, shotId }) {
    const now = new Date().toISOString();
    const stale = kind === 'export'
      ? db.prepare("SELECT id FROM agent_runs WHERE project_id = ? AND kind = 'export' AND status = 'awaiting_confirmation'").all(this.project.id)
      : kind === 'workflow'
      ? db.prepare(`SELECT id FROM agent_runs WHERE project_id = ? AND kind = 'workflow' AND status = 'awaiting_confirmation'
          AND json_extract(input_json, '$.workflow.scope') = ? AND json_extract(input_json, '$.workflow.shotId') IS ?
          AND (? != 'node' OR json_extract(input_json, '$.workflow.nodeId') IS ?)`)
        .all(this.project.id, input.workflow.scope, input.workflow.shotId, input.workflow.scope, input.workflow.nodeId ?? null)
      : db.prepare("SELECT id FROM agent_runs WHERE project_id = ? AND kind IN ('generate', 'revise') AND status = 'awaiting_confirmation' AND json_extract(input_json, '$.shot.id') = ? AND json_extract(input_json, '$.jobInput.kind') = ?")
        .all(this.project.id, shotId, input.jobInput.kind);
    for (const row of stale) {
      db.prepare("UPDATE agent_runs SET status = 'cancelled', error_code = 'superseded', error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ?")
        .run('已被新的确认卡取代，没有提交', now, now, row.id, this.project.id);
      this.event(db, row.id, 'superseded', { byRunId: id });
    }
    db.prepare(`INSERT INTO agent_runs (id, project_id, thread_id, parent_run_id, kind, status, goal, model, base_workspace_revision, input_json, generation_limit, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'awaiting_confirmation', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, this.project.id, threadId, parentRunId, kind, goal, model, revision, JSON.stringify(input), kind === 'export' ? 0 : 1, now, now);
  }

  updateGenerationCard(db, id, expectedRevision, input) {
    return Boolean(db.prepare(`UPDATE agent_runs SET input_json = ?, updated_at = ?
      WHERE id = ? AND project_id = ? AND kind IN ('generate', 'revise') AND status = 'awaiting_confirmation'
      AND json_extract(input_json, '$.parameterRevision') = ?`)
      .run(JSON.stringify(input), new Date().toISOString(), id, this.project.id, expectedRevision).changes);
  }

  // The card the user confirmed, now linked to its job; false when it was handled already.
  submitCard(db, id, jobId, counted) {
    return Boolean(db.prepare("UPDATE agent_runs SET status = 'submitted', linked_job_id = ?, generation_count = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'awaiting_confirmation'")
      .run(jobId, counted ? 1 : 0, new Date().toISOString(), id, this.project.id).changes);
  }

  // A run the user stopped, or a card voided before it was submitted.
  end(db, id, { status, errorCode, message }) {
    const now = new Date().toISOString();
    db.prepare('UPDATE agent_runs SET status = ?, error_code = ?, error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ?')
      .run(status, errorCode, message, now, now, id, this.project.id);
  }

  // Confirmation cards follow the job they submitted: a finished job ends the card, anything else is waiting.
  followJobs(jobs) {
    const byId = new Map(jobs.map((job) => [job.id, job]));
    this.withDb((db) => db.transaction(() => {
      const rows = db.prepare("SELECT id, status, linked_job_id AS jobId FROM agent_runs WHERE project_id = ? AND kind IN ('generate', 'revise') AND linked_job_id IS NOT NULL AND status IN ('submitted', 'waiting')").all(this.project.id);
      for (const row of rows) {
        const job = byId.get(row.jobId);
        if (!job) continue;
        const locallyStopped = require('../shared/job-state.cjs').isLocallyStopped(job);
        const status = locallyStopped ? 'stopped' : TERMINAL_JOBS.has(job.status) ? job.status : 'waiting';
        if (status === row.status) continue;
        const now = new Date().toISOString();
        db.prepare('UPDATE agent_runs SET status = ?, error_code = ?, error_message = ?, completed_at = ?, updated_at = ? WHERE id = ? AND project_id = ?')
          .run(status, job.errorCode || null, job.error || null, locallyStopped || TERMINAL_JOBS.has(job.status) ? now : null, now, row.id, this.project.id);
        this.event(db, row.id, `job_${job.status}`, { jobId: job.id, providerStatus: job.providerStatus, progress: job.progress });
      }
    })());
  }

  followWorkflows(workflows) {
    const byId = new Map(workflows.map(run => [run.id, run]));
    this.withDb(db => db.transaction(() => {
      const rows = db.prepare("SELECT id, status, linked_job_id AS runId FROM agent_runs WHERE project_id = ? AND kind = 'workflow' AND status IN ('submitted', 'waiting', 'failed', 'stopped', 'succeeded') AND COALESCE(error_code, '') != 'stopped'").all(this.project.id);
      for (const row of rows) {
        const run = byId.get(row.runId);
        if (!run) continue;
        const status = ({ succeeded: 'succeeded', failed: 'failed', stopped: 'stopped', changes_requested: 'failed' })[run.status] || 'waiting';
        if (status === row.status) continue;
        const now = new Date().toISOString();
        db.prepare('UPDATE agent_runs SET status = ?, error_message = ?, updated_at = ?, completed_at = ? WHERE id = ? AND project_id = ?')
          .run(status, run.error, now, status === 'waiting' ? null : now, row.id, this.project.id);
        this.event(db, row.id, 'workflow_updated', { workflowRunId: run.id, status: run.status });
      }
    })());
  }

  interruptExports() {
    this.withDb(db => db.transaction(() => {
      const rows = db.prepare("SELECT id FROM agent_runs WHERE project_id = ? AND kind = 'export' AND status IN ('submitted', 'waiting')").all(this.project.id);
      for (const row of rows) {
        this.end(db, row.id, { status: 'failed', errorCode: 'interrupted', message: '应用重启中断了本地合成，请核对保存位置后重新准备导出' });
        this.event(db, row.id, 'export_interrupted');
      }
    })());
  }

  followExport(state) {
    if (!state?.id) return;
    this.withDb(db => db.transaction(() => {
      const row = db.prepare("SELECT id, status, output_json AS output FROM agent_runs WHERE project_id = ? AND kind = 'export' AND linked_job_id = ? AND status IN ('submitted', 'waiting')")
        .get(this.project.id, state.id);
      if (!row) return;
      const status = state.status === 'running' ? 'waiting' : state.status;
      const output = JSON.stringify({ export: state });
      if (status === row.status && output === row.output) return;
      const now = new Date().toISOString();
      db.prepare('UPDATE agent_runs SET status = ?, output_json = ?, error_message = ?, updated_at = ?, completed_at = ? WHERE id = ? AND project_id = ?')
        .run(status, output, state.error, now, status === 'waiting' ? null : now, row.id, this.project.id);
      if (status !== 'waiting') this.event(db, row.id, `export_${status}`, { shotCount: state.clipCount });
    })());
  }
}

module.exports = { AgentRunStore };

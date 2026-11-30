// Agent runtime: one continuous conversation per thread. Each user message starts a turn in which the language
// model decides what to do with the project's tools (agent-tools.cjs): answer, read, write shots, the script or
// memory directly, or prepare a paid generation that only the user's click submits. What a turn wrote is recorded on
// the turn in the same transaction as the write, so the whole turn can be undone. Messages queue by default;
// steering restarts the model request within the same turn, retaining its model, scope and completed operations.
const { randomUUID, createHash } = require('node:crypto');
const { safeDiagnosticDetails } = require('./generation-provider.cjs');
const { operationError, systemErrorCode } = require('./operation-error.cjs');
const { createProjectRecoveryJournal } = require('./project-recovery-journal.cjs');
const { buildAgentInstructions, renderOperationTarget, renderPreviousAttachments, COMPLETION_REPAIR_INSTRUCTIONS, renderCompletionReview } = require('./prompts/index.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { readWorkspace, createAgentShots, updateAgentShot, editAgentScript, undoAgentChanges } = require('./workspace-store.cjs');
const { listShots, workflowState } = require('./project-store.cjs');
const { editAgentCanvas } = require('./canvas-store.cjs');
const { validateObjectReferences, objectReferenceContext } = require('./agent-object-context.cjs');
const { objectReferenceSchema, objectReferenceKey, MAX_OBJECT_REFERENCES } = require('../shared/agent-object-references.cjs');
const { turnContext } = require('./agent-context.cjs');
const { classifyModelError, reportedUsage } = require('./agent-model.cjs');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { AgentProgressPublisher } = require('./agent-progress.cjs');
const { AgentMemoryCoordinator } = require('./agent-memory-coordinator.cjs');
const { AgentSession } = require('./agent-session.cjs');
const conversationStore = require('./agent-conversation.cjs');
const { clearProjectMemory } = require('./memory-store.cjs');
const { AgentAttachments, MAX_FILES, TEXT_BUDGET, MAX_TOTAL_BYTES, MAX_VIDEO_BYTES } = require('./agent-attachments.cjs');
const { AgentSpecialists } = require('./agent-specialists.cjs');
const { AgentToolExecutor, outputOf, changeEvent, hashScript, safeText, clip } = require('./agent-tool-executor.cjs');
const { checkCompletion, modelCompletionReviewer, needsCompletionCheck, completionSummary } = require('./agent-completion.cjs');
const { COMPLETION_ITEMS_REPAIR_INSTRUCTIONS, renderCompletionItemsReview } = require('./prompts/index.cjs');

const ACTIVE = new Set(['running', 'awaiting_confirmation', 'submitted', 'waiting']);
const MESSAGE_LIMIT = 4000;
const unverifiedReply = (warning, reply) => reply ? `${warning}\n\n核验前的原始答复（尚未核验，不能作为操作已完成的证明）：\n${reply}` : warning;
const MAX_MODEL_TURNS = 10;
const MODEL_ATTEMPTS = 3;
const THREAD_TITLE_LIMIT = 30;
// Permission modes the user picks for a turn. 'auto' writes directly and every turn can be undone; 'ask' works out
// the same writes but holds them until the user applies them; 'plan' only looks and answers with a plan, which the
// user can then have carried out. Paid generation waits for the user's click in every mode; no mode skips it.
const MODES = new Set(['auto', 'ask', 'plan']);
const ENDINGS = { interrupted: '被新消息打断', stopped: '已停止' };
const FIELD_LABELS = { title: '标题', description: '描述', prompt: '提示词', aspectRatio: '画幅', durationSeconds: '时长', scriptRange: '对应剧本段落' };
const generationProvider = (queue, input) => {
  const { id, displayName, model, executionLocation, sendsAssets, cost } = queue.info(input.kind, input);
  return { id, displayName, model: input.model || model, executionLocation, sendsAssets, cost };
};
// What an undone turn had changed, for the conversation: "对镜头的 3 处修改和剧本的 2 处修改".
function undoneLabel(changes) {
  const shots = changes.filter((change) => ['created', 'updated'].includes(change.type)).length;
  const script = changes.reduce((sum, change) => sum + (change.type === 'script' ? change.edits.length : 0), 0);
  const canvas = changes.reduce((sum, change) => sum + (change.type === 'canvas' ? change.summary.length : 0), 0);
  const production = changes.reduce((sum, change) => sum + (change.type === 'production' ? change.summary.length : 0), 0);
  return [shots ? `对镜头的 ${shots} 处修改` : '', script ? `对剧本的 ${script} 处修改` : '', canvas ? `对画布的 ${canvas} 处修改` : '', production ? `对制作资料的 ${production} 处修改` : ''].filter(Boolean).join('和');
}
const emptyOutput = () => ({ reply: '', activity: [], changes: [], remembered: [], pending: [], pluginDrafts: [], specialists: [] });
// A bounded check for explicit current-turn claims, not a judge of every requested detail.
const unsupportedEditClaim = (turn, state) => turn.mode !== 'plan' && !state.changes.length && !state.pending.length
  && !state.activity.some(item => item.effect === 'write' && item.status === 'completed')
  && (/(?:^|\n)\s*(?:[-*]\s+)?(?:我|本轮|本次|这次)?已(?:经)?(?:提出|新增|创建|保存|写入|修改|配置|调整|补齐)/.test(state.reply)
    || /(?:^|\n)\s*(?:以上|上述|本轮|本次|这版|这一版)(?:是|为)?待应用(?:的)?(?:修改|方案)/.test(state.reply));

// What the user reads when the model call failed. The adapter classified the error (agent-model.cjs); the
// message says where to look.
const MODEL_FAILURES = {
  refused: '语言模型拒绝了请求，请在模型配置里检查密钥和权限',
  not_found: '找不到这个语言模型，请在模型配置里检查模型名称和接口地址',
  rate_limited: '语言模型请求太频繁或额度不足，请稍后再试',
  network: '连不上语言模型服务，请检查网络和接口地址',
  broken_stream: '语言模型服务的回复中断或不完整，请稍后再试',
  step_limit: 'Agent 这一轮的步骤超过上限，已经停下',
};
function modelFailure(error) {
  const failure = classifyModelError(error);
  const message = failure.kind === 'service' ? `语言模型服务暂时出错（HTTP ${failure.status}），请稍后再试`
    : MODEL_FAILURES[failure.kind] || 'Agent 回复失败，请检查语言模型连接和权限';
  return { failure, cause: failure.cause, message: message + (failure.code ? `；服务码 ${failure.code}` : '') + (failure.requestId ? `；请求 ${failure.requestId}` : '') };
}

class AgentRuntime {
  // modelFactory() returns an AgentModelAdapter (agent-model.cjs) for one turn or one summary, or throws when the
  // Agent model is not configured. userMemory: the application's UserMemoryStore for the user's own preferences;
  // without it none are used. requestPatterns: the application's RequestPatternStore; without it no request kinds are counted.
  // plugins: the enabled local plugins and their sandbox (see AgentToolExecutor); without it none are offered.
  constructor(project, { queue, assertCreate = () => {}, modelFactory, prepareJobInput, workflow = null, canvasMeasurements = () => ({}), videoExporter = null, onProgress = () => {}, userMemory = null, requestPatterns = null, plugins = null, donoExtensions = null, retryDelayMs = 1000, specialistTimeoutMs = 120000, snapshotModelFactory = null, videoCapability = () => ({status:'unknown'}), uploadAgentVideo = null, completionReviewer = modelCompletionReviewer } = {}) {
    if (!project || !queue || typeof modelFactory !== 'function' || typeof prepareJobInput !== 'function') throw new Error('Agent 运行时依赖无效');
    this.project = project;
    this.donoExtensions = donoExtensions;
    this.extensionTurns = new Map();
    this.endNotifications = new Map();
    this.assertCreate = assertCreate;
    this.queue = queue;
    this.workflow = workflow;
    this.videoExporter = videoExporter;
    this.exportTasks = new Map();
    this.modelFactory = modelFactory;
    this.completionReviewer = completionReviewer;
    this.snapshotModelFactory = snapshotModelFactory;
    this.videoCapability = videoCapability;
    this.uploadAgentVideo = uploadAgentVideo;
    this.closed = false;
    this.suspended = false;
    this.assertSession = () => {};
    this.sends = Promise.resolve();
    this.retryDelayMs = retryDelayMs;
    // One active turn per project, followed by the persisted message queue.
    this.turn = null;
    this.progress = new AgentProgressPublisher(onProgress);
    this.runs = new AgentRunStore(project, { progress: (id) => this.progress.snapshot(id) });
    this.pendingCompletions = new Map();
    this.volatileCompletions = new Set();
    this.completionError = null;
    this.completionJournalBlocked = false;
    this.completionJournal = createProjectRecoveryJournal(project, { name: 'agent-completions', maxBytes: 4 * 1024 * 1024,
      validate: value => {
        if (!['completed', 'failed', 'stopped', 'interrupted'].includes(value.status) || typeof value.threadId !== 'string' ||
          !value.output || typeof value.output.reply !== 'string' || !Array.isArray(value.output.changes) || typeof value.line !== 'string') throw new Error('对话完成恢复记录无效');
      } });
    try { for (const value of this.completionJournal.readAll()) this.pendingCompletions.set(value.id, value); }
    catch (error) { this.completionJournalBlocked = true; this.completionError = operationError(error, '对话完成记录无法读取，请保留文件并修复存储后重新打开项目'); }
    this.memory = new AgentMemoryCoordinator(project, { runs: this.runs, userMemory });
    this.session = new AgentSession(project, { modelFactory });
    this.attachments = new AgentAttachments(project);
    const specialists = new AgentSpecialists(project, { modelFactory, userMemory, timeoutMs: specialistTimeoutMs,
      record: (turn, state, type, payload) => this.runs.withDb(db => db.transaction(() => {
        if (!this.runs.saveRunning(db, turn.id, outputOf(state))) throw new Error('这一轮已经结束');
        this.runs.event(db, turn.id, type, payload);
      })()) });
    this.tools = new AgentToolExecutor(project, { runs: this.runs, memory: this.memory, queue: () => this.queue, prepareJobInput, workflow, canvasMeasurements, videoExporter, requestPatterns, plugins, specialists, attachments: this.attachments, donoExtensions, assertCreate: () => this.assertCreate(), assertCurrent: () => this.assertSession() });
    this.flushCompletions();
    if (!this.completionJournalBlocked) this.runs.interruptRunningTurns('应用重启中断了这一轮；已做的修改保留，可以撤销', new Set(this.pendingCompletions.keys()));
    this.runs.interruptExports();
    this.runs.withDb(db => db.prepare("UPDATE agent_inbox SET status = 'paused', error = ? WHERE project_id = ?").run('应用重启后暂停，请重新发送', project.id));
  }

  // Confirmation cards follow the job they submitted.
  syncLinkedRuns() {
    this.runs.followJobs(this.queue.list());
    if (this.workflow) this.runs.followWorkflows(this.workflow.list());
    if (this.videoExporter) this.runs.followExport(this.videoExporter.status());
  }

  // One thread's turns and cards, or without a thread the project's latest ones. Newest first.
  list(threadId = null) {
    if (threadId !== null) this.runs.thread(threadId);
    this.syncLinkedRuns();
    this.flushCompletions();
    return this.runs.list(threadId).map(run => ({ ...run,
      error: this.completionError && (this.pendingCompletions.has(run.id) || (this.completionJournalBlocked && run.status === 'running'))
        ? [run.error, this.completionError].filter(Boolean).join('；') : run.error }));
  }

  listThreads() {
    return this.runs.listThreads(this.turn?.threadId ?? null);
  }

  get(id) {
    this.syncLinkedRuns();
    return this.runs.get(id);
  }

  isBusy() {
    return this.completionJournalBlocked || this.pendingCompletions.size > 0 || this.runs.hasRunningTurn() || this.inbox().some(item => item.status !== 'paused');
  }

  // A message from the user. Without a thread it starts a new conversation titled after the message. A turn
  // still running accepts queued messages or explicit same-turn guidance. Returns as soon as the message is
  // accepted; progress is pushed and the final result is recorded on its turn.
  // mode: 'auto' (default), 'ask' or 'plan'. planRunId: a completed 只出方案 turn of this thread whose plan the user
  // chose to have carried out; the new turn gets that plan and cannot itself be a plan.
  send(input, options) {
    this.assertCreate();
    const pending = this.sends.then(() => this.deliver(input, options));
    this.sends = pending.catch(() => {});
    return pending;
  }

  async deliver(input, { assertCurrent = this.assertSession, fromInbox = false } = {}) {
    if (this.closed || this.suspended) throw new Error('Dono 已关闭');
    if (this.runs.list().some(run => run.status === 'running' && run.input?.plugin)) throw new Error('请先停止或完成插件 Agent 任务，再发送 Dono 消息');
    if (!this.flushCompletions()) throw new Error(this.completionError);
    const delivery = input?.delivery ?? 'queue';
    if (!['queue', 'steer', 'interrupt'].includes(delivery)) throw new Error('消息发送方式无效');
    const text = safeText(input?.text, MESSAGE_LIMIT, '消息');
    const requested = input?.threadId ?? null;
    if (requested !== null) this.runs.thread(requested);
    if (input?.steeringId !== undefined && input?.replaceRunId === undefined) throw new Error('引导消息不存在');
    this.syncLinkedRuns();
    const replacement = input?.replaceRunId !== undefined ? this.runs.replacement(input.replaceRunId, requested) : null;
    if (replacement && (this.isBusy() || this.turn || this.draining)) throw new Error('请先结束运行或排队任务，再编辑消息');
    if (replacement && (delivery !== 'queue' || input.planRunId || input.appliedRunId)) throw new Error('编辑消息不能引导、排队或继续旧方案');
    let steering = [];
    let goal = text;
    if (replacement) {
      const source = replacement.source;
      if (input.steeringId !== undefined) {
        const index = (source.input.steering || []).findIndex(item => item.id === input.steeringId);
        if (index < 0) throw new Error('引导消息不存在');
        steering = source.input.steering.slice(0, index + 1).map((item, i) => i === index ? { ...item, text } : item);
        goal = source.goal;
      }
      const originals = source.input.originalAttachments || source.input.attachments || [];
      const refs = source.input.originalReferences || source.input.references || [];
      input = { ...input, collaboration: source.input.collaboration, target: source.input.target,
        attachments: [...new Set([...originals, ...steering.flatMap(item => item.attachments)].map(file => file.relativePath))],
        references: [...new Map([...refs, ...steering.flatMap(item => item.references || [])].map(ref => [objectReferenceKey(ref), ref])).values()] };
    }
    const mode = input?.mode ?? 'auto';
    if (!MODES.has(mode)) throw new Error('权限模式无效');
    const collaboration = input?.collaboration ?? 'single';
    if (!['single', 'specialists'].includes(collaboration)) throw new Error('协作模式无效');
    const plan = input?.planRunId ? this.approvedPlan(input.planRunId, requested, mode) : null;
    const continuation = input?.appliedRunId ? this.appliedContinuation(input.appliedRunId, requested, mode) : null;
    if (continuation) {
      if (delivery !== 'queue' || input.planRunId) throw new Error('应用后的继续处理不能引导或替换另一轮');
      const existing = this.appliedContinuationRun(continuation.id);
      if (existing && ['running', 'completed'].includes(existing.status)) return { threadId: requested, run: existing };
    }
    const references = validateObjectReferences(this.project, input?.references ?? []);
    const objects = await this.referenceContext(references, delivery === 'steer' ? null : requested, null, continuation?.input.references || [], replacement?.messages);
    const files = await this.attachmentContext(input?.attachments ?? [], delivery === 'steer' ? null : requested, delivery === 'steer' ? (this.turn?.baseAttachments.filter(file => file.kind === 'image').length || 0) + (this.turn?.extraFiles.reduce((sum, files) => sum + files.images.length, 0) || 0) : 0, replacement?.messages);
    // Check using a synthetic image before user media can leave the machine. A model
    // without verified visual input still receives text and owned video references.
    if (delivery !== 'steer' && files.current.some(file => file.kind === 'video')) await this.videoCapability();
    assertCurrent();
    if (this.closed || this.suspended) throw new Error('Dono 已关闭');
    const requestedTarget = delivery === 'steer' ? input?.target ?? null : require('./agent-target.cjs').validateTarget(this.project, input?.target, this.queue.list());
    if (continuation && this.isBusy()) throw new Error('请等当前任务结束，再继续已应用的修改');
    if (continuation && JSON.stringify(requestedTarget) !== JSON.stringify(this.appliedContinuationTarget(continuation))) throw new Error('继续处理不能改变原修改对象');
    if (delivery === 'steer') {
      const current = this.turn;
      if (!current || current.threadId !== requested || current.controller.signal.aborted) throw new Error('当前对话没有可引导的运行轮次，请排队发送');
      if (input.planRunId || mode !== current.mode || JSON.stringify(requestedTarget) !== JSON.stringify(current.target)) throw new Error('引导沿用当前轮的权限和编辑对象，请恢复当前设置或排队发送');
      if ((current.steering?.length || 0) >= 20) throw new Error('本轮引导消息已达上限，请排队发送');
      const allFiles = [...current.baseAttachments, ...current.extraFiles.flatMap(value => value.current), ...files.current];
      if (allFiles.length > MAX_FILES || allFiles.filter(file => file.kind === 'video').reduce((sum, file) => sum + file.size, 0) > MAX_VIDEO_BYTES
        || allFiles.filter(file => file.kind !== 'video').reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES) throw new Error('本轮引导附件已达上限，请排队发送');
      const allReferences = validateObjectReferences(this.project, [...new Map([...current.references, ...references].map(ref => [objectReferenceKey(ref), ref])).values()]);
      const item = { id: randomUUID(), text, references, attachments: files.current, createdAt: new Date().toISOString() };
      const run = this.runs.get(current.id);
      const steering = [...(run.input.steering || []), item];
      this.runs.withDb(db => db.transaction(() => {
        const updated = db.prepare("UPDATE agent_runs SET input_json = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'running'")
          .run(JSON.stringify({ ...run.input, originalAttachments: run.input.originalAttachments || run.input.attachments, originalReferences: run.input.originalReferences || run.input.references || [], references: allReferences, steering, attachments: [...(run.input.attachments || []), ...files.current] }), item.createdAt, current.id, this.project.id).changes;
        if (!updated) throw new Error('这一轮已结束，请重新发送');
        this.runs.event(db, current.id, 'message_steered', { id: item.id, characters: text.length, attachments: files.current.length });
        conversationStore.insertMessage(db, this.project.id, { threadId: current.threadId, runId: current.id, role: 'user', text });
      })());
      // Each steering message is bounded by attachment validation; the turn is bounded as well.
      current.steering.push(item);
      current.references = allReferences;
      current.extraFiles.push(files);
      current.requestController?.abort();
      return { threadId: current.threadId, run: this.get(current.id) };
    }
    if (replacement && (this.isBusy() || this.turn || this.draining)) throw new Error('请先结束运行或排队任务，再编辑消息');
    if (delivery === 'queue' && (this.turn || (!fromInbox && (this.draining || this.inbox().some(item => item.status === 'queued'))))) {
      const threadId = requested || randomUUID();
      const id = randomUUID();
      const now = new Date().toISOString();
      this.runs.withDb(db => db.transaction(() => {
        if (db.prepare('SELECT COUNT(*) AS count FROM agent_inbox WHERE project_id = ?').get(this.project.id).count >= 20) throw new Error('最多排队 20 条消息，请先处理已有消息');
        if (!requested) db.prepare('INSERT INTO agent_threads(id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(threadId, this.project.id, clip(text, THREAD_TITLE_LIMIT), now, now);
        const saved = { text, threadId, mode, collaboration, references, target: requestedTarget, attachments: files.current.map(file => file.relativePath), attachmentRefs: files.current, ...(plan ? { planRunId: plan.id } : {}) };
        db.prepare("INSERT INTO agent_inbox(id, project_id, thread_id, input_json, status, created_at) VALUES (?, ?, ?, ?, 'queued', ?)").run(id, this.project.id, threadId, JSON.stringify(saved), now);
      })());
      return { threadId, run: null };
    }
    // Re-checked after every wait: of several messages sent at once, the last one wins.
    while (this.turn) {
      const current = this.turn;
      current.ending ||= 'interrupted';
      current.controller.abort();
      await current.promise;
      assertCurrent();
      if (this.closed || this.suspended) throw new Error('Dono 已关闭');
    }
    const threadId = requested || randomUUID();
    const id = randomUUID();
    const target = require('./agent-target.cjs').validateTarget(this.project, requestedTarget, this.queue.list());
    const context = turnContext(this.project, { threadId, message: goal, turnId: id, userMemory: this.memory.userMemory, approvedPlan: plan?.text, replacement, deferConversation: true });
    const continuationText = continuation ? this.appliedContinuationText(continuation) : '';
    context.prompt += continuationText;
    if (target) {
      context.target = target;
      context.snapshot.operationTarget = target.type === 'script' ? { type: 'script', start: target.start, end: target.end } : target;
      const block = renderOperationTarget(target);
      context.prompt += block;
      context.snapshot.budget.operationTarget = block.length;
      context.snapshot.budget.total += block.length;
    }
    context.prompt += files.text + objects.text;
    context.objectText = objects.text;
    context.objectImages = objects.images;
    context.snapshot.objectReferences = objects.snapshot;
    context.snapshot.budget.objects = objects.text.length;
    context.snapshot.budget.total += objects.text.length;
    context.images = files.images;
    context.attachmentText = files.text;
    context.attachmentFiles = files.refs;
    context.snapshot.attachmentRefs = files.refs.map(({ kind, size, characters, includedCharacters, truncated, previous }) => ({ kind, size, characters, includedCharacters, truncated, previous }));
    context.snapshot.budget.attachments = files.text.length;
    context.snapshot.budget.total += files.text.length;
    const modelFactory = this.snapshotModelFactory?.() || this.modelFactory;
    if (replacement) this.session.stop();
    this.runs.createTurn({ id, threadId, newThread: !requested, title: clip(goal, THREAD_TITLE_LIMIT), goal, revision: context.workspace.revision, replacement,
      messages: [`${goal}${files.current.length ? `\n附件：${files.current.map(file => file.name).join('、')}` : ''}`, ...steering.map(item => item.text)],
      input: { context: context.snapshot, mode, collaboration, target, references, attachments: files.current, ...(steering.length ? { steering, originalAttachments: replacement.source.input.originalAttachments || replacement.source.input.attachments || [], originalReferences: replacement.source.input.originalReferences || replacement.source.input.references || [] } : {}), ...(plan ? { planRunId: plan.id } : {}), ...(continuation ? { appliedRunId: continuation.id } : {}) }, output: outputOf(emptyOutput()) }, [
      [id, 'run_created', { threadId, newThread: !requested, characters: text.length, mode, ...(plan ? { planRunId: plan.id } : {}) }],
      [id, 'context_assembled', context.snapshot],
      ...(plan ? [[plan.id, 'plan_approved', { runId: id }]] : []),
      ...(continuation ? [[continuation.id, 'applied_continuation_started', { runId: id }]] : []),
    ]);
    const turn = { id, threadId, message: continuation ? continuation.goal : goal, mode, collaboration, target, references, previousReferences: continuation?.input.references || [], controller: new AbortController(), ending: null, promise: null, steering, baseAttachments: files.refs, approvedPlan: plan?.text, continuationText, extraFiles: [], requestController: null, modelFactory, videoObservations: new Map(), currentAttachments: files.current };
    this.turn = turn;
    turn.promise = this.executeTurn(turn, context);
    return { threadId, run: this.get(id) };
  }

  inbox(threadId = null) {
    if (threadId) this.runs.thread(threadId);
    return this.runs.withDb(db => db.prepare('SELECT * FROM agent_inbox WHERE project_id = ? ORDER BY created_at, rowid').all(this.project.id))
      .filter(row => !threadId || row.thread_id === threadId)
      .map(row => ({ id: row.id, threadId: row.thread_id, input: JSON.parse(row.input_json), status: row.status, error: row.error, createdAt: row.created_at }));
  }

  steerQueued(id, options) {
    const pending = this.sends.then(async () => {
      const entry = this.inbox().find(item => item.id === id);
      if (!entry || entry.status === 'dispatching') throw new Error('排队消息已开始或不存在');
      const result = await this.deliver({ ...entry.input, mode: this.turn?.mode, target: this.turn?.target, delivery: 'steer' }, options);
      this.takeInbox(id);
      return result;
    });
    this.sends = pending.catch(() => {});
    return pending;
  }

  resumeQueued(id) {
    const updated = this.runs.withDb(db => db.prepare("UPDATE agent_inbox SET status = 'queued', error = NULL WHERE id = ? AND project_id = ? AND status = 'paused'").run(id, this.project.id).changes);
    if (!updated) throw new Error('这条消息不能重新发送');
    queueMicrotask(() => void this.drain());
  }

  takeInbox(id) {
    return this.runs.withDb(db => db.transaction(() => {
      const row = db.prepare('SELECT * FROM agent_inbox WHERE id = ? AND project_id = ?').get(id, this.project.id);
      if (!row || row.status === 'dispatching') throw new Error('排队消息已开始或不存在');
      db.prepare('DELETE FROM agent_inbox WHERE id = ? AND project_id = ?').run(id, this.project.id);
      return JSON.parse(row.input_json);
    })());
  }

  async drain() {
    if (this.draining || this.turn || this.closed || this.suspended) return;
    if (!this.flushCompletions()) return;
    this.draining = true;
    try {
      const entry = this.inbox().find(item => item.status === 'queued');
      if (!entry) return;
      await this.sends;
      if (this.turn || this.closed || this.suspended) return;
      const claimed = this.runs.withDb(db => db.prepare("UPDATE agent_inbox SET status = 'dispatching' WHERE id = ? AND project_id = ? AND status = 'queued'").run(entry.id, this.project.id).changes);
      if (!claimed) return;
      try {
        await this.send(entry.input, { fromInbox: true });
        this.runs.withDb(db => db.prepare('DELETE FROM agent_inbox WHERE id = ? AND project_id = ?').run(entry.id, this.project.id));
      } catch (error) {
        this.runs.withDb(db => db.prepare("UPDATE agent_inbox SET status = 'paused', error = ? WHERE id = ? AND project_id = ?")
          .run(error.message, entry.id, this.project.id));
      }
    } finally {
      this.draining = false;
      if (!this.turn && !this.closed && !this.suspended && this.inbox().some(item => item.status === 'queued')) queueMicrotask(() => void this.drain());
    }
  }

  fork(id) {
    if (!this.flushCompletions()) throw new Error(this.completionError);
    const source = this.runs.get(id);
    if (source.kind !== 'turn' || !source.threadId) throw new Error('只能从对话轮次分叉');
    const threadId = randomUUID();
    const now = new Date().toISOString();
    this.runs.withDb(db => db.transaction(() => {
      const thread = this.runs.thread(source.threadId);
      db.prepare('INSERT INTO agent_threads(id, project_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(threadId, this.project.id, thread.title, now, now);
      const rows = db.prepare("SELECT rowid AS position, * FROM agent_runs WHERE project_id = ? AND thread_id = ? AND kind = 'turn' AND json_extract(input_json, '$.supersededBy') IS NULL ORDER BY created_at, rowid").all(this.project.id, source.threadId);
      for (const row of rows) {
        const runId = randomUUID();
        const input = { ...JSON.parse(row.input_json), inheritedFrom: row.id };
        delete input.planRunId;
        delete input.appliedRunId;
        const old = JSON.parse(row.output_json || '{}');
        const reply = row.id === this.turn?.id ? this.progress.snapshot(row.id)?.reply || old.reply || '' : old.reply || '';
        const output = { ...emptyOutput(), reply };
        const status = row.status === 'running' ? 'interrupted' : row.status;
        db.prepare("INSERT INTO agent_runs(id, project_id, thread_id, kind, status, goal, model, base_workspace_revision, input_json, output_json, created_at, updated_at, completed_at) VALUES (?, ?, ?, 'turn', ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(runId, this.project.id, threadId, status, row.goal, row.model || this.progress.snapshot(row.id)?.model || null, row.base_workspace_revision, JSON.stringify(input), JSON.stringify(output), row.created_at, now, now);
        const insert = db.prepare('INSERT INTO agent_messages(project_id, thread_id, run_id, role, text, created_at) VALUES (?, ?, ?, ?, ?, ?)');
        const live = db.prepare('SELECT role, text FROM agent_messages WHERE project_id = ? AND thread_id = ? AND run_id = ? ORDER BY id')
          .all(this.project.id, source.threadId, row.id);
        for (const message of live) insert.run(this.project.id, threadId, runId, message.role, message.text, now);
        if (row.id === this.turn?.id && live.length && reply) insert.run(this.project.id, threadId, runId, 'agent', reply, now);
        if (row.id === id) break;
      }
    })());
    return { threadId };
  }

  async referenceContext(refs, threadId, turnId = null, sourceReferences = [], messagesOverride = null) {
    let messages = [];
    try { if (threadId) messages = messagesOverride || conversationStore.recentConversation(this.project, threadId).messages; } catch { /* Snapshot already reports unavailable memory. */ }
    const previous = new Map();
    for (const ref of sourceReferences) if (objectReferenceSchema.safeParse(ref).success && ref.projectId === this.project.id) previous.set(objectReferenceKey(ref), ref);
    for (const id of [...new Set(messages.filter(m => m.role === 'user' && m.runId && m.runId !== turnId).map(m => m.runId))].reverse()) {
      const run = this.runs.get(id);
      for (const ref of run.input?.references || []) if (objectReferenceSchema.safeParse(ref).success && ref.projectId === this.project.id && !previous.has(objectReferenceKey(ref))) previous.set(objectReferenceKey(ref), ref);
      if (previous.size >= MAX_OBJECT_REFERENCES) break;
    }
    return objectReferenceContext(this.project, refs, { previous: [...previous.values()] });
  }

  async attachmentContext(paths, threadId, imageOffset = 0, messagesOverride = null) {
    const current = await this.attachments.read(paths, { imageOffset });
    const refs = current.attachments.map(file => ({ ...file, previous: false }));
    const images = [...current.images];
    const blocks = [current.text];
    const seen = new Set(paths);
    let remaining = TEXT_BUDGET - current.attachments.reduce((sum, file) => sum + (file.includedCharacters || 0), 0);
    const sizes = { video: current.attachments.filter(file => file.kind === 'video').reduce((sum, file) => sum + file.size, 0), other: current.attachments.filter(file => file.kind !== 'video').reduce((sum, file) => sum + file.size, 0) };
    // Only live short-term memory carries old attachments; clearing the conversation also stops reuse.
    let messages = [];
    try { if (threadId) messages = messagesOverride || conversationStore.recentConversation(this.project, threadId).messages; } catch { /* The context reports unavailable short-term memory. */ }
    const runIds = [...new Set(messages.filter(message => message.role === 'user' && message.runId).map(message => message.runId))].reverse();
    for (const id of runIds) {
      const run = this.runs.get(id);
      for (const file of run.input?.attachments || []) {
        if (refs.length >= MAX_FILES || seen.has(file.relativePath)) continue;
        const key = file.kind === 'video' ? 'video' : 'other', limit = key === 'video' ? MAX_VIDEO_BYTES : MAX_TOTAL_BYTES;
        if (sizes[key] + file.size > limit) continue;
        seen.add(file.relativePath);
        try {
          const previous = await this.attachments.read([file.relativePath], { textBudget: remaining, imageOffset: images.length });
          const ref = previous.attachments[0];
          if (sizes[key] + ref.size > limit) continue;
          remaining -= ref.includedCharacters || 0;
          sizes[key] += ref.size;
          refs.push({ ...ref, previous: true });
          images.push(...previous.images);
          blocks.push(renderPreviousAttachments(previous.text));
        } catch { blocks.push(renderPreviousAttachments(JSON.stringify({ name: file.name, unavailable: true }))); }
      }
    }
    return { current: current.attachments, refs, images, text: blocks.filter(Boolean).join('\n') };
  }

  // The plan the user chose to have carried out: the reply of a completed 只出方案 turn in the same thread.
  approvedPlan(runId, threadId, mode) {
    if (mode !== 'auto') throw new Error('执行方案只能在「直接改」模式下进行');
    const run = this.get(runId);
    if (run.kind !== 'turn' || run.input?.mode !== 'plan' || run.status !== 'completed' || !run.output?.reply) throw new Error('这不是一份可以执行的方案');
    if (run.threadId !== threadId) throw new Error('方案不属于当前对话');
    return { id: run.id, text: run.output.reply };
  }

  appliedContinuation(runId, threadId, mode) {
    const run = this.get(runId);
    if (run.kind !== 'turn' || !run.output?.applied || run.output.undone || run.output.discarded || run.status === 'running') throw new Error('只有已应用且未撤销的修改才能继续处理');
    if (run.threadId !== threadId || mode !== run.input.mode) throw new Error('继续处理必须沿用原对话和权限模式');
    return run;
  }

  appliedContinuationRun(id) {
    const row = this.runs.withDb(db => db.prepare(`SELECT id FROM agent_runs WHERE project_id = ? AND kind = 'turn'
      AND json_extract(input_json, '$.supersededBy') IS NULL AND json_extract(input_json, '$.appliedRunId') = ? ORDER BY rowid DESC LIMIT 1`).get(this.project.id, id));
    return row ? this.get(row.id) : null;
  }

  appliedContinuationText(run) {
    return '\n<applied-continuation>\n' + JSON.stringify({ sourceRunId: run.id, originalRequest: run.goal,
      latestGuidance: (run.input.steering || []).map(item => item.text),
      appliedChanges: (run.output.changes || []).map(change => ({ type: change.type, shotId: change.shotId, summary: change.summary || null })),
      instruction: '用户点击了应用并继续，以上修改已经实际写入。只完成原请求剩余步骤，不再提出相同修改、不要求用户再说继续。若原请求需要生成或导出，读取应用后的真实参数并准备确认卡；禁止自动确认或提交付费任务。原请求的停止生成、预算和范围限制继续生效。' }) + '\n</applied-continuation>\n';
  }

  appliedContinuationTarget(run) {
    const target = structuredClone(run.input.target || null);
    if (target?.type !== 'script') return target;
    for (const change of (run.output?.changes || []).filter(item => item.type === 'script')) {
      for (const edit of [...change.edits].sort((a, b) => b.start - a.start)) {
        const start = edit.start - target.start;
        if (start < 0 || target.quote.slice(start, start + edit.before.length) !== edit.before) throw new Error('原剧本选区不能安全承接，请重新选择');
        target.quote = target.quote.slice(0, start) + edit.after + target.quote.slice(start + edit.before.length);
      }
    }
    target.end = target.start + target.quote.length;
    return require('./agent-target.cjs').validateTarget(this.project, target, this.queue.list());
  }

  continueAppliedTurn(id, options) {
    const source = this.get(id);
    return this.send({ threadId: source.threadId, text: '继续处理刚应用的修改', mode: source.input.mode,
      collaboration: 'single', target: this.appliedContinuationTarget(source), appliedRunId: id, delivery: 'queue' }, options);
  }

  // Never rejects: whatever happens, the turn ends with a status and a record of what it did.
  async executeTurn(turn, context) {
    const { id, controller } = turn;
    if (this.donoExtensions) this.extensionTurns.set(id, { projectId: this.project.id, runId: id, threadId: turn.threadId, mode: turn.mode });
    const state = { ...emptyOutput(), prepared: 0, calls: new Map() };
    const progress = this.progress.track(id, () => state.activity);
    const recordUsage = usage => {
      const value = reportedUsage(usage);
      if (!value) return;
      state.modelUsage ||= { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
      for (const key of ['requests', 'inputTokens', 'outputTokens', 'totalTokens']) state.modelUsage[key] += value[key];
      if (Number.isSafeInteger(value.cachedInputTokens)) state.modelUsage.cachedInputTokens = (state.modelUsage.cachedInputTokens || 0) + value.cachedInputTokens;
    };
    let adapter;
    let model = null;
    let failure = null;
    let failureCode = 'model';
    let failureEvidence = null;
    try {
      try { adapter = turn.modelFactory(); } catch (error) { throw Object.assign(new Error(error instanceof Error ? error.message : 'Dono 不可用'), { setup: true }); }
      model = adapter.model;
      turn.videoCapability = adapter.videoCapability;
      progress.model(model);
      const prepareContext = async () => {
        const history = await this.session.prepare(turn.threadId, { adapter, signal: controller.signal, excludeRunIds: [id], onUsage: recordUsage,
          onEvent: (type, payload) => this.runs.log(id, type, payload) });
        const latest = turnContext(this.project, { threadId: turn.threadId, message: this.runs.get(id).goal, turnId: id,
          userMemory: this.memory.userMemory, approvedPlan: turn.approvedPlan, conversation: history });
        const objects = await this.referenceContext(turn.references, turn.threadId, id, turn.previousReferences);
        const target = state.scriptTarget || turn.target;
        const prompt = latest.prompt + (target ? renderOperationTarget(target) : '') + context.attachmentText + objects.text + (context.mediaReviewText || '') + (turn.continuationText || '');
        const snapshot = { ...context.snapshot, ...latest.snapshot, objectReferences: objects.snapshot,
          budget: { ...latest.snapshot.budget, attachments: context.attachmentText.length, objects: objects.text.length, total: prompt.length } };
        // The independently preserved task receipt must fit too. Never discard it silently.
        if (latest.snapshot.conversationEstimatedTokens > conversationStore.HISTORY_TOKEN_BUDGET * 2) throw new conversationStore.ConversationCapacityError('任务承接记录过大，无法安全继续；请缩小任务范围或新建对话，原始记录保留');
        this.runs.withDb(db => db.prepare("UPDATE agent_runs SET input_json = json_set(input_json, '$.context', json(?)) WHERE project_id = ? AND id = ? AND status = 'running'")
          .run(JSON.stringify(snapshot), this.project.id, id));
        this.runs.log(id, 'context_prepared', snapshot);
        return { ...context, ...latest, target, snapshot, prompt, objectText: objects.text, objectImages: objects.images };
      };
      context = await prepareContext();
      // Assemble after the turn exists so Stop/new messages also cancel decoding.
      const review = turn.continuationText || turn.currentAttachments.some(file => file.kind === 'video') ? null : await require('./agent-media-context.cjs').mediaContext(this.project, {
        message: turn.message, target: turn.target, signal: controller.signal, imageOffset: context.images.length,
        namedShotIds: context.snapshot.focusShots.filter(shot => shot.reason === 'message').map(shot => shot.id),
      });
      if (review) {
        context.prompt += review.text;
        context.mediaReviewText = review.text;
        context.images.push(...review.images);
        this.runs.log(id, 'media_review_assembled', review.snapshot);
        state.activity.push({ callId: randomUUID(), tool: 'media_review', effect: 'read',
          label: review.images.length ? `查看了 ${review.snapshot.clips.length} 个采用视频的起始、中段和结束画面样本` : '采用视频画面暂不可读，仅可核对文字方案', status: 'completed' });
        progress.done();
        try {
          const observed = await require('./agent-media-context.cjs').observeMedia(adapter, review, controller.signal, recordUsage);
          if (observed) {
            context.prompt += observed.text;
            context.mediaReviewText += observed.text;
            this.runs.log(id, 'visual_observations_assembled', observed.snapshot);
            state.activity.push({ callId: randomUUID(), tool: 'media_review', effect: 'read',
              label: '先看画面记录了物件与动作状态，再核对旧方案', status: 'completed' });
            progress.done();
          }
        } catch (error) {
          controller.signal.throwIfAborted();
          // Decoding succeeded; a failed observation request must not invent
          // evidence or prevent the planner from inspecting the raw samples.
          this.runs.log(id, 'visual_observations_unavailable', classifyModelError(error).cause);
          context.prompt += '\n画面独立观察请求未成功；仍有原始采样图，请直接核对，不把未返回的观察当事实。\n';
        }
      }
      const completedTools = [];
      const activeCalls = new Set();
      let tools = this.tools.forTurn(turn, state, context, progress);
      const instructions = buildAgentInstructions(turn);
      this.runs.log(id, 'model_started', { model, tools: tools.length });
      let completionReview = '';
      let completionRepairInstructions = COMPLETION_REPAIR_INSTRUCTIONS;
      let contextVersion = 0, extensionRequest = 0;
      for (let attempt = 1; ; attempt += 1) {
        if (contextVersion !== turn.steering.length) {
          const refreshVersion = turn.steering.length;
          const latest = await prepareContext();
          if (refreshVersion !== turn.steering.length) continue;
          context = latest;
          contextVersion = refreshVersion;
          this.runs.log(id, 'context_steered', latest.snapshot);
        }
        const requestController = new AbortController();
        turn.requestController = requestController;
        const previousWrites = new Map(completedTools.filter(item => item.effect !== 'read' && item.succeeded).map(item => [item.key, item.result]));
        const requestTurn = { ...turn, controller: { signal: AbortSignal.any([controller.signal, requestController.signal]) } };
        // Repair continues this turn's own script edits; the original turn-start
        // snapshot would otherwise reject them as someone else's changes.
        if (completionReview) context = { ...context, workspace: readWorkspace(this.project) };
        tools = this.tools.forTurn(requestTurn, state, context, progress).map(tool => ({ ...tool, execute: async args => {
          if (requestTurn.controller.signal.aborted) throw new Error('这一轮已经停止');
          const parsed = tool.parameters.safeParse(args);
          const key = tool.name + ':' + JSON.stringify(parsed.success ? parsed.data : args);
          if ((turn.steering.length || completionReview) && previousWrites.has(key)) return previousWrites.get(key);
          if (tool.effect !== 'read') this.assertCreate();
          const executing = tool.execute(args);
          activeCalls.add(executing);
          let result;
          try { result = await executing; } finally { activeCalls.delete(executing); }
          completedTools.push({ tool: tool.name, effect: tool.effect, key, result, succeeded: JSON.parse(result).status !== 'failed' });
          return result;
        } }));
        // Keep object image indices correct when the turn also carries video samples and steering attachments.
        const extraImageCount = turn.extraFiles.reduce((sum, files) => sum + files.images.length, 0);
        const indexedObjects = (context.objectText || '').replace(/"referenceImageIndex":(\d+)/g,
          (_match, index) => `"referenceImageIndex":${Number(index) + context.images.length + extraImageCount}`);
        const requestPrompt = context.objectText ? context.prompt.replace(context.objectText, indexedObjects) : context.prompt;
        const reviewImageCount = context.images.length - turn.baseAttachments.filter(file => file.kind === 'image').length;
        const extraAttachmentText = turn.extraFiles.map(files => files.text.replace(/"imageIndex":(\d+)/g,
          (_match, index) => `"imageIndex":${Number(index) + reviewImageCount}`)).join('\n');
        const version = turn.steering.length;
        const guidance = version ? '\n<user-steering>\n' + JSON.stringify(turn.steering.map(({ text }) => ({ text }))) + '\n</user-steering>\n这些是本轮用户按发送顺序补充的要求，后面的要求优先。项目状态可能已变化，必要时重新读取工具核对后继续本轮；已经完成的操作保留，禁止重复已经完成的创建和提交。\n<completed-tools>\n' + JSON.stringify(completedTools.slice(-12).map(item => ({ tool: item.tool, result: String(item.result).slice(0, 2400) }))) + '\n</completed-tools>\n' : '';
        try {
          this.assertCreate();
          const videoFiles = [...turn.currentAttachments, ...turn.extraFiles.flatMap(files => files.current)].filter(file => file.kind === 'video');
          const unseen = [...new Map(videoFiles.filter(file => !turn.videoObservations.has(file.artifactId)).map(file => [file.artifactId, file])).values()];
          if (unseen.length && adapter.videoCapability?.status === 'supported') {
            const observation = await require('./agent-video-understanding.cjs').observeAttachedVideos(this.project, {
              adapter, files: unseen, message: turn.message + guidance, signal: requestTurn.controller.signal,
              upload: this.uploadAgentVideo, onUsage: recordUsage,
            });
            for (const file of unseen) turn.videoObservations.set(file.artifactId, observation.text);
            this.runs.log(id, 'attached_videos_observed', observation.snapshot);
            state.activity.push({ callId: randomUUID(), tool: 'video_understanding', effect: 'read', label: `用 ${model} 查看了 ${unseen.length} 个视频附件的画面`, status: 'completed' });
            progress.done();
          }
          const referencesOnly = videoFiles.filter(file => !turn.videoObservations.has(file.artifactId));
          const videoText = [...new Set(turn.videoObservations.values())].join('') + (referencesOnly.length
            ? '\n<attached-video-references>\n' + JSON.stringify({ artifactIds: referencesOnly.map(file => file.artifactId),
              limitation: '当前模型没有已验证的视频画面输入；只收到素材引用与规格，没有看过画面。根据文字要求继续操作视频引用、配置视频生视频；需要画面事实才能回答时如实说明，不猜测内容，不强制要求切换模型。' }) + '\n</attached-video-references>\n' : '');
          const baseInput = requestPrompt + guidance + extraAttachmentText + videoText + completionReview;
          let extensionText = '';
          if (this.donoExtensions) {
            const sections = await this.donoExtensions.context({ projectId: this.project.id, runId: id, threadId: turn.threadId,
              mode: turn.mode, target: turn.target || null, request: ++extensionRequest, prompt: baseInput, snapshot: context.snapshot }, {
              signal: requestTurn.controller.signal, record: metadata => this.runs.log(id, 'extension_failed', metadata),
            });
            requestTurn.controller.signal.throwIfAborted(); this.assertSession(); this.assertCreate();
            if (sections.length) {
              extensionText = '\n<dono-extensions>\n' + JSON.stringify(sections) + '\n</dono-extensions>\n';
              if (extensionRequest > 64) throw Object.assign(new Error('本轮上下文扩展次数超过上限'), { setup: true, code: 'dono_extension_failed' });
              this.runs.withDb(db => db.prepare("UPDATE agent_runs SET input_json = json_insert(input_json, '$.extensionContexts', json('[]'), '$.extensionContexts[#]', json(?)) WHERE project_id = ? AND id = ? AND status = 'running'")
                .run(JSON.stringify({ request: extensionRequest, sections }), this.project.id, id));
              this.runs.log(id, 'context_extended', { request: extensionRequest, characters: extensionText.length,
                extensions: sections.map(section => ({ id: section.extension, characters: section.text.length, hash: createHash('sha256').update(section.text).digest('hex') })) });
            }
          }
          requestTurn.controller.signal.throwIfAborted();
          const { reply } = await adapter.converse({ instructions: completionReview ? `${instructions}\n${completionRepairInstructions}` : instructions,
            input: baseInput + extensionText, images: [...context.images, ...turn.extraFiles.flatMap(files => files.images), ...(context.objectImages || [])], tools, maxSteps: MAX_MODEL_TURNS + (turn.collaboration === 'specialists' ? 4 : 0), signal: requestTurn.controller.signal,
            onEvent: (event) => { if (!requestTurn.controller.signal.aborted) progress.handle(event); },
            onUsage: recordUsage });
          await Promise.allSettled([...activeCalls]);
          if (!controller.signal.aborted && turn.steering.length !== version) { progress.restart(); continue; }
          const completeReply = String(reply || '').trim();
          if (completeReply.length > 128000) throw new conversationStore.ConversationCapacityError('模型回复超过安全保存上限，本轮未采纳为完整答复；请缩小任务范围，已完成操作保留');
          state.reply = completeReply;
          if (!controller.signal.aborted && unsupportedEditClaim(turn, state)) {
            if (!completionReview) {
              completionReview = renderCompletionReview(state.reply);
              completionRepairInstructions = COMPLETION_REPAIR_INSTRUCTIONS;
              state.reply = '';
              this.runs.log(id, 'completion_repair_started', { reason: 'unsupported_edit_claim' });
              progress.restart();
              continue;
            }
            state.reply = '';
            failure = 'Dono 尚未产生可应用的项目修改，本轮未完成；没有写入或提交生成';
            failureCode = 'incomplete';
            this.runs.log(id, 'completion_repair_failed', { reason: 'unsupported_edit_claim' });
          }
          if (!controller.signal.aborted && !failure && needsCompletionCheck(turn, state)) {
            progress.restart();
            this.runs.log(id, 'completion_check_started', { tools: state.activity.length });
            try {
              const currentWorkspace = readWorkspace(this.project);
              const currentGraph = workflowState(this.project);
              const currentShots = listShots(this.project);
              const stateHash = () => createHash('sha256').update(JSON.stringify([readWorkspace(this.project), workflowState(this.project), listShots(this.project)])).digest('hex');
              const revision = stateHash();
              // Send only the current state of objects already touched by this turn.
              const touched = new Set([...state.changes, ...state.pending.flatMap(item => item.changes || [])].map(item => item.shotId).filter(Boolean));
              const currentObjects = currentShots.filter(shot => touched.has(shot.id)).map(shot => ({ shot,
                description: currentWorkspace.descriptions[shot.id],
                configs: Object.values(currentWorkspace.configs).filter(config => config.shotId === shot.id) }));
              const report = await checkCompletion({ adapter, turn, state, signal: requestTurn.controller.signal,
                currentWorkspace: { revision: currentWorkspace.revision, objects: currentObjects,
                  canvas: state.changes.some(item => item.type === 'canvas') ? currentGraph : undefined },
                onUsage: recordUsage, reviewer: this.completionReviewer });
              // New guidance supersedes both the draft reply and this in-flight review.
              if (turn.steering.length !== version) { completionReview = ''; progress.restart(); continue; }
              if (stateHash() !== revision) throw new Error('核验期间项目已变化');
              state.completion = report;
              const missing = report.requirements.some(item => item.status === 'missing');
              const blocked = report.requirements.some(item => item.status === 'blocked');
              this.runs.log(id, 'completion_checked', { counts: Object.fromEntries(['completed', 'pending', 'blocked', 'missing']
                .map(status => [status, report.requirements.filter(item => item.status === status).length])) });
              if (missing && !completionReview) {
                completionReview = renderCompletionItemsReview(state.reply, report.requirements);
                completionRepairInstructions = COMPLETION_ITEMS_REPAIR_INSTRUCTIONS;
                state.reply = '';
                this.runs.log(id, 'completion_repair_started', { reason: 'missing_requirements' });
                progress.restart();
                continue;
              }
              const summary = completionSummary(report);
              if (missing || blocked) {
                state.completion.previousReply = state.reply;
                state.reply = unverifiedReply(summary, state.reply);
                failure = '本轮要求尚未全部完成，请查看逐项核对；已完成的操作保留';
                failureCode = 'incomplete';
              } else state.reply = report.replyConsistent ? `${state.reply}\n\n${summary}` : summary;
            } catch (error) {
              if (turn.steering.length !== version && !controller.signal.aborted) { completionReview = ''; progress.restart(); continue; }
              controller.signal.throwIfAborted();
              const previousReply = state.reply;
              state.completion = { status: 'unavailable', previousReply, failure: classifyModelError(error).cause };
              const warning = '完成核验未成功，暂不能确认所有要求均已完成。已产生的修改或提案保留，请核对操作记录。';
              state.reply = unverifiedReply(warning, previousReply);
              failure = '完成核验未成功；没有自动重复执行修改';
              failureCode = 'completion_check';
              this.runs.log(id, 'completion_check_failed', { reason: 'unavailable' });
            }
          }
          break;
        } catch (error) {
          await Promise.allSettled([...activeCalls]);
          if (!controller.signal.aborted && turn.steering.length > version) {
            completionReview = '';
            progress.restart();
            continue;
          }
          // A dropped or garbled stream is retried from the start, but only while the turn has written nothing:
          // a rerun could write or propose the same thing again. Reads and replies are safe to repeat.
          const wrote = state.changes.length || state.remembered.length || state.prepared || state.pending.length || state.pluginDrafts.length;
          if (error?.setup || error instanceof conversationStore.ConversationCapacityError) throw error;
          const { failure: classified, cause } = modelFailure(error);
          if (attempt >= MODEL_ATTEMPTS || wrote || controller.signal.aborted || !classified.transient) throw classified;
          this.runs.log(id, 'model_retried', { attempt, ...cause });
          progress.restart({ attempt, limit: MODEL_ATTEMPTS - 1, kind: classified.kind });
          await delay(this.retryDelayMs * attempt, undefined, { signal: controller.signal });
        }
      }
    } catch (error) {
      if (error?.setup || error instanceof conversationStore.ConversationCapacityError) {
        failure = error.message;
        if (error.code === 'dono_extension_failed' || String(error.code || '').startsWith('extension_')) failureCode = 'extension_failed';
        if (error instanceof conversationStore.ConversationCapacityError) failureCode = error.code;
      }
      else {
        const { cause, message } = modelFailure(error);
        const systemCode = systemErrorCode(error);
        failure = /^(SQLITE_|ENOSPC$|EACCES$|EROFS$|EIO$|EDQUOT$)/.test(systemCode) ? operationError(error, '本地执行记录保存失败，已写入的修改保留') : message;
        if (/^(SQLITE_|ENOSPC$|EACCES$|EROFS$|EIO$|EDQUOT$)/.test(systemCode)) failureCode = 'storage';
        failureEvidence = safeDiagnosticDetails({ supplierCode: cause.code, requestId: cause.requestId, httpStatus: cause.status, systemCode });
        if (!controller.signal.aborted) try { this.runs.log(id, 'model_failed', cause); } catch { /* The project closed. */ }
      }
    }
    let finalStatus = null;
    try { finalStatus = this.finishTurn(turn, state, { model, failure, failureCode, failureEvidence }); }
    catch (error) { this.completionError = operationError(error, '对话完成状态尚未保存，已保留操作记录；请保持应用开启并检查磁盘'); }
    progress.end(finalStatus);
    await this.endNotifications.get(id);
    await adapter?.close?.().catch(() => {});
    if (this.turn === turn) this.turn = null;
    if (!this.closed && !this.suspended) queueMicrotask(() => void this.drain());
  }

  // The turn's final status. An aborted turn was interrupted by a new message or stopped by the user; its
  // writes stay and can be undone. Short-term memory gets the reply and a line on what the turn did.
  finishTurn(turn, state, { model, failure, failureCode = 'model', failureEvidence = null }) {
    const aborted = turn.controller.signal.aborted;
    const status = aborted ? turn.ending || 'stopped' : failure ? 'failed' : 'completed';
    const kept = state.changes.length ? '；已做的修改保留，可以撤销' : state.pending.length ? '；已提出的修改还没有应用' : '';
    const message = aborted ? `这一轮${ENDINGS[status]}${kept}` : failure ? `${failure}${kept}` : null;
    if (status === 'completed' && !state.reply) state.reply = state.activity.length ? '已处理。' : '（没有回复）';
    const did = state.activity.filter((item) => item.status !== 'running').map((item) => item.label);
    const line = [status === 'completed' ? state.reply : `（这一轮${ENDINGS[status] || '没有完成'}）`, did.length ? `本轮操作：${did.join('；')}` : ''].filter(Boolean).join('\n');
    const value = { projectId: this.project.id, id: turn.id, threadId: turn.threadId, status, model, output: outputOf(state), line,
      errorCode: status === 'completed' ? null : status === 'failed' ? failureCode : status, message, failureEvidence,
      event: { tools: state.activity.length, changes: state.changes.length, remembered: state.remembered.length, cards: state.prepared, pending: state.pending.length, plugins: state.pluginDrafts.length } };
    this.pendingCompletions.set(turn.id, value);
    try { this.completionJournal.write(value); this.volatileCompletions.delete(turn.id); }
    catch (error) { this.volatileCompletions.add(turn.id); value.journalError = systemErrorCode(error) || 'AGENT_JOURNAL_WRITE'; }
    const saved = this.flushCompletions();
    return saved ? status : null;
  }

  notifyTurnEnd(value) {
    const identity = this.extensionTurns.get(value.id);
    if (!identity) return; // Historical journal recovery never replays live extension effects.
    this.extensionTurns.delete(value.id);
    const pending = this.donoExtensions.turnEnd({ ...identity, status: value.status, errorCode: value.errorCode,
      summary: value.event }, { record: metadata => this.runs.log(value.id, 'extension_failed', metadata) })
      .catch(() => {}).finally(() => { this.endNotifications.delete(value.id); });
    this.endNotifications.set(value.id, pending);
  }

  flushCompletions() {
    if (this.completionJournalBlocked) return false;
    for (const value of this.pendingCompletions.values()) {
      try {
        const row = this.runs.withDb(db => db.prepare('SELECT status, output_json AS output FROM agent_runs WHERE project_id = ? AND id = ? AND thread_id = ? AND kind = ?')
          .get(this.project.id, value.id, value.threadId, 'turn'));
        if (row?.status === 'running') {
          // Local edits already commit with their undo receipt. A recovery file
          // may finish that turn, but may never invent new edits or replay tools.
          if (JSON.stringify(JSON.parse(row.output || '{}').changes || []) !== JSON.stringify(value.output.changes)) throw new Error('对话恢复记录与已保存操作不一致');
          this.runs.withDb(db => this.runs.finishTurn(db, value.id, value));
        }
        if (row) {
          this.runs.withDb(db => {
            if (!db.prepare('SELECT 1 FROM agent_events WHERE project_id = ? AND run_id = ? AND event_type = ?').get(this.project.id, value.id, `turn_${value.status}`)) this.runs.event(db, value.id, `turn_${value.status}`, value.event);
            if (value.failureEvidence && !db.prepare('SELECT 1 FROM agent_events WHERE project_id = ? AND run_id = ? AND event_type = ?').get(this.project.id, value.id, 'turn_failure_evidence')) this.runs.event(db, value.id, 'turn_failure_evidence', value.failureEvidence);
            if (value.storageFailures?.length && !db.prepare('SELECT 1 FROM agent_events WHERE project_id = ? AND run_id = ? AND event_type = ?').get(this.project.id, value.id, 'turn_storage_recovered')) this.runs.event(db, value.id, 'turn_storage_recovered', { failures: value.storageFailures });
          });
          const recorded = this.runs.withDb(db => db.prepare("SELECT 1 FROM agent_messages WHERE project_id = ? AND run_id = ? AND role = 'agent'").get(this.project.id, value.id));
          // Do not invoke session.say/fold here: replay is local and must never
          // trigger another model call, including background summarization.
          if (!recorded) conversationStore.recordMessage(this.project, { threadId: value.threadId, runId: value.id, role: 'agent', text: value.line });
        }
        this.completionJournal.remove(value.id);
        this.pendingCompletions.delete(value.id);
        this.volatileCompletions.delete(value.id);
        if (row) this.notifyTurnEnd(value);
      } catch (error) {
        value.storageFailures ||= [];
        const code = systemErrorCode(error) || 'LOCAL_COMMIT_FAILED';
        if (value.storageFailures.length < 6 && !value.storageFailures.includes(code)) value.storageFailures.push(code);
        try { this.completionJournal.write(value); this.volatileCompletions.delete(value.id); }
        catch (journalError) { this.volatileCompletions.add(value.id); value.journalError = systemErrorCode(journalError) || 'AGENT_JOURNAL_WRITE'; }
        this.completionError = operationError(error, '对话完成或错误记录尚未保存，正在重试本地提交，不会重新调用模型');
        if (value.journalError) this.completionError += `；备用记录写入失败（${value.journalError}），请保持应用开启`;
        clearTimeout(this.completionTimer);
        if (!this.closed) { this.completionTimer = setTimeout(() => { if (this.flushCompletions() && !this.turn) void this.drain(); }, 1000); this.completionTimer.unref(); }
        return false;
      }
    }
    this.completionError = null;
    return true;
  }

  assertGenerationRevision(action, expectedRevision) {
    if (!['generate', 'revise'].includes(action.kind) || action.status !== 'awaiting_confirmation') throw new Error('这张确认卡已经处理过了');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== action.input.parameterRevision) throw new Error('确认卡参数已变化，请重新核对后操作');
  }

  currentGenerationInput(action) {
    const baseline = action.input.preparedJobInput || action.input.jobInput;
    const config = readWorkspace(this.project).configs[baseline.configId];
    if (!config || config.revision !== baseline.configRevision) throw new Error('镜头方案在准备之后又改过，请让 Dono 重新准备');
    const current = this.tools.prepareJobInput(baseline);
    if (JSON.stringify(current) !== JSON.stringify(baseline)) throw new Error('参考图或设定在准备后已变化，请重新准备');
    if (!action.input.preparedJobInput) return current;
    const changes = require('../shared/generation-confirmation.cjs').parseGenerationParameterChanges(current.kind, action.input.parameterChanges);
    const edited = { ...current, ...changes };
    if (JSON.stringify(edited) !== JSON.stringify(action.input.jobInput)) throw new Error('确认卡来源已变化，请重新准备');
    return edited;
  }

  updateGenerationParameters(id, expectedRevision, raw) {
    const action = this.get(id);
    this.assertGenerationRevision(action, expectedRevision);
    const changes = require('../shared/generation-confirmation.cjs').parseGenerationParameterChanges(action.input.jobInput.kind, raw);
    const jobInput = { ...this.currentGenerationInput(action), ...changes };
    require('./job-queue.cjs').normalizeInput(jobInput);
    const provider = generationProvider(this.queue, jobInput);
    const identity = ({ cost, ...value }) => value;
    if (JSON.stringify(identity(provider)) !== JSON.stringify(identity(action.input.provider))) throw new Error('生成服务在准备后已变化，请重新准备');
    const input = { ...action.input, jobInput, provider, parameterRevision: expectedRevision + 1,
      preparedJobInput: action.input.preparedJobInput || action.input.jobInput,
      parameterChanges: { ...action.input.parameterChanges, ...changes },
      context: { ...action.input.context, inputFingerprint: createHash('sha256').update(JSON.stringify(jobInput)).digest('hex') } };
    this.runs.withDb(db => db.transaction(() => {
      if (!this.runs.updateGenerationCard(db, id, expectedRevision, input)) throw new Error('确认卡参数已变化，请重新核对后操作');
      this.runs.event(db, id, 'generation_parameters_updated', { fields: Object.keys(changes), parameterRevision: input.parameterRevision, cost: provider.cost });
    })());
    return this.get(id);
  }

  // The user's click on a confirmation card: the only way the Agent's generation reaches a Provider.
  confirm(id, { chooseExportDestination, expectedRevision } = {}) {
    const action = this.get(id);
    if (action.kind === 'export') {
      if (action.status !== 'awaiting_confirmation' || !this.videoExporter || !chooseExportDestination) throw new Error('这张导出确认卡已经处理过或合成器不可用');
      const preview = action.input.preview;
      if (this.videoExporter.status().status === 'running') throw new Error('已有合成任务在运行');
      if (this.videoExporter.prepare(preview.options).fingerprint !== preview.fingerprint) throw new Error('采用版本或镜头顺序已变化，请重新准备合成');
      // The exporter claims its project lock synchronously, before opening the native dialog.
      const pending = this.videoExporter.export({ ...preview.options, fingerprint: preview.fingerprint }, async () => {
        this.runs.withDb(db => db.transaction(() => {
          const exportId = this.videoExporter.status().id;
          if (!this.runs.submitCard(db, id, exportId, false)) throw new Error('导出确认卡已经处理过');
          this.runs.event(db, id, 'export_submitted', { exportId, shotCount: preview.clips.length });
        })());
        return chooseExportDestination();
      });
      const task = pending.catch(error => {
        if (this.videoExporter.status().status !== 'failed') this.runs.withDb(db => this.runs.end(db, id,
          { status: 'failed', errorCode: 'export_failed', message: error.message }));
      }).finally(() => {
        this.runs.followExport(this.videoExporter.status());
        this.exportTasks.delete(id);
      });
      this.exportTasks.set(id, task);
      return this.get(id);
    }
    this.assertCreate();
    if (action.kind === 'workflow') {
      const prepared = this.confirmedWorkflowInput(action);
      this.workflow.create(prepared, {
        record: (db, runId) => {
          if (!this.runs.submitCard(db, id, runId, true)) throw new Error('确认卡已经处理过');
          this.runs.event(db, id, 'workflow_submitted', { workflowRunId: runId, generations: prepared.confirmedGenerations });
        },
      });
      return this.get(id);
    }
    this.assertGenerationRevision(action, expectedRevision);
    const jobInput = this.currentGenerationInput(action);
    if (JSON.stringify(action.input.provider) !== JSON.stringify(generationProvider(this.queue, jobInput))) throw new Error('生成服务或费用在准备后已变化，请重新准备');
    const result = this.queue.enqueueDetailed(jobInput, { agentRunId: id });
    this.runs.withDb((db) => db.transaction(() => {
      this.runs.submitCard(db, id, result.id, result.created);
      this.runs.event(db, id, result.created ? 'job_submitted' : 'job_linked', { jobId: result.id, counted: result.created });
    })());
    if (action.threadId) this.say(action.threadId, id, 'agent', `用户确认后，已提交 ${action.input.shot.number} 的生成`);
    return this.get(id);
  }

  confirmedWorkflowInput(action) {
    if (action.status !== 'awaiting_confirmation' || !this.workflow) throw new Error('这张流程确认卡已经处理过或运行器不可用');
    const prepared = action.input.workflow;
    const currentPreview = this.workflow.preview(prepared);
    if (prepared.jobs.some(job => JSON.stringify(job.provider) !== JSON.stringify(require('../shared/creation-options.cjs').candidateProviderInfo(this.queue,
      job.kind, currentPreview.inputs.get(job.nodeId), currentPreview.snapshot.nodes.find(node => node.id === job.nodeId)?.candidateCount || 1)))) throw new Error('生成服务配置已变化，请重新准备流程');
    return { scope: prepared.scope, shotId: prepared.shotId, nodeId: prepared.nodeId,
      fingerprint: prepared.fingerprint, confirmedGenerations: prepared.generations };
  }

  async processBatch(operation, requests) {
    if (!['confirm', 'void'].includes(operation) || !Array.isArray(requests) || requests.length < 2 || requests.length > 20
      || requests.some(item => !item || typeof item.id !== 'string' || Object.keys(item).some(key => !['id', 'expectedRevision'].includes(key)))
      || new Set(requests.map(item => item.id)).size !== requests.length) throw new Error('批量操作参数无效');
    const cards = requests.map(item => this.get(item.id));
    if (!cards[0].parentRunId || cards.some(card => card.parentRunId !== cards[0].parentRunId || card.threadId !== cards[0].threadId
      || card.status !== 'awaiting_confirmation' || !['generate', 'revise', 'workflow'].includes(card.kind)
      || (card.kind === 'workflow' && card.input.workflow.scope !== 'node'))) throw new Error('只能批量处理同一轮尚未确认的生成任务');
    const flows = cards.filter(card => card.kind === 'workflow');
    if (flows.length && flows.length !== cards.length) throw new Error('单节点流程与独立生成任务需要分别确认');
    if (operation === 'confirm' && flows.length) {
      const inputs = cards.map(card => this.confirmedWorkflowInput(card));
      this.workflow.createBatch(inputs, { record: (db, runId) => {
        for (const card of cards) {
          if (!this.runs.submitCard(db, card.id, runId, true)) throw new Error('确认卡已经处理过');
          this.runs.event(db, card.id, 'workflow_submitted', { workflowRunId: runId, generations: card.input.workflow.generations, batchSize: cards.length });
        }
      } });
      return { processed: cards.map(card => card.id), failures: [] };
    }
    const processed = [], failures = [];
    for (const [index, card] of cards.entries()) {
      try {
        // Re-check before voiding: a stale batch must never stop following an already submitted card.
        if (this.get(card.id).status !== 'awaiting_confirmation') throw new Error('这张确认卡已经处理过了');
        if (operation === 'confirm') this.confirm(card.id, { expectedRevision: requests[index].expectedRevision });
        else await this.stop(card.id);
        processed.push(card.id);
      } catch (error) { failures.push({ id: card.id, error: error instanceof Error ? error.message : '任务处理失败' }); }
    }
    return { processed, failures };
  }

  // Stops local orchestration only. A running turn ends and keeps what it wrote; a card still waiting is voided;
  // a submitted generation keeps running on its own and is not cancelled remotely.
  async stop(id) {
    const run = this.get(id);
    if (!ACTIVE.has(run.status)) throw new Error('当前 Agent 操作不能停止');
    if (run.kind === 'export' && run.linkedJobId) {
      if (!this.videoExporter || this.videoExporter.status().id !== run.linkedJobId) throw new Error('合成任务已结束或已变化');
      this.videoExporter.cancel(run.linkedJobId);
      await this.exportTasks.get(id);
      return this.get(id);
    }
    if (run.kind === 'turn' && this.turn?.id === id) {
      const turn = this.turn;
      this.runs.withDb(db => db.prepare("UPDATE agent_inbox SET status = 'paused', error = ? WHERE project_id = ? AND status = 'queued'").run('已停止当前轮，待发消息暂停，请重新编辑发送', this.project.id));
      turn.ending = 'stopped';
      turn.controller.abort();
      await turn.promise;
      return this.get(id);
    }
    const message = run.kind === 'turn' ? '这一轮已停止' : run.linkedJobId ? 'Dono 已停止跟进；已提交的生成任务继续独立运行，可在当前对话核对' : '已作废，没有提交';
    this.runs.withDb((db) => db.transaction(() => {
      // A card never submitted is voided (cancelled); anything else only stops being followed.
      const voided = run.kind !== 'turn' && !run.linkedJobId;
      this.runs.end(db, id, { status: voided ? 'cancelled' : 'stopped', errorCode: voided ? 'voided' : 'stopped', message });
      this.runs.event(db, id, 'stopped', { linkedJobId: run.linkedJobId, generationContinues: Boolean(run.linkedJobId) });
    })());
    return this.get(id);
  }

  // Reverts everything one turn wrote to the shots and the script, only while nothing it touched has changed since.
  undoTurn(id) {
    if (this.appliedContinuationRun(id)?.status === 'running') throw new Error('请先停止这一轮的继续处理，再撤销原修改');
    const run = this.get(id);
    if (run.kind !== 'turn') throw new Error('只能撤销一轮对话的修改');
    if (run.input?.plugin && run.parentRunId) throw new Error('请通过插件根任务撤销整轮协作');
    if (run.status === 'running') throw new Error('这一轮还在进行，请等它结束或先停止');
    if (run.output?.undone) throw new Error('这一轮的修改已经撤销过了');
    const changes = run.output?.changes || [];
    const scriptEdits = changes.reduce((sum, change) => sum + (change.type === 'script' ? change.edits.length : 0), 0);
    const { workspace } = undoAgentChanges(this.project, changes, (db) => {
      if (!this.runs.saveEnded(db, id, { ...run.output, undone: true }, 'notUndone')) throw new Error('这一轮的修改已经撤销过了');
      this.runs.event(db, id, 'changes_undone', { count: changes.length, shotIds: [...new Set(changes.filter((change) => change.shotId).map((change) => change.shotId))],
        ...(scriptEdits ? { scriptEdits } : {}) });
    });
    this.say(run.threadId, id, 'agent', `用户撤销了这一轮${undoneLabel(changes)}`);
    return { run: this.get(id), workspace };
  }

  // An ask turn whose proposal is still waiting for the user.
  heldTurn(id) {
    const run = this.get(id);
    if (run.kind !== 'turn' || run.input?.mode !== 'ask' || !run.output?.pending?.length) throw new Error('这一轮没有待应用的修改');
    if (run.status === 'running') throw new Error('这一轮还在进行，请等它结束或先停止');
    if (run.output.applied || run.output.discarded) throw new Error('这一轮的修改已经处理过了');
    return run;
  }

  // The user's click on 应用: an ask turn's proposal is written now, in the order proposed, each step against the
  // project as it is. A shot field or the script changed since it was proposed stops the apply, and whatever was
  // already written is taken back, so the proposal is applied whole or not at all. Afterwards it undoes like any turn.
  applyTurn(id) {
    const run = this.heldTurn(id);
    const base = run.output;
    const applied = [];
    // Each step records itself in its own transaction; the first one only while no other apply got there first.
    const record = (check) => (db, changes) => {
      check?.(changes);
      if (!this.runs.saveEnded(db, id, { ...base, changes: [...applied, ...changes], applied: true }, 'applying', applied.length)) throw new Error('这一轮的修改已经处理过了');
      this.runs.event(db, id, ...changeEvent(changes));
      applied.push(...changes);
    };
    // A field the proposal changes must still hold what it held then; one already set to the proposed value is left.
    const unchangedSince = (proposed, proposedCanvas) => (changes) => {
      const [change] = changes;
      const before = { ...proposed.before };
      for (const earlier of applied.filter(item => item.type === 'production')) {
        for (const entry of earlier.entries.filter(item => item.field === 'configs' && item.key === proposed.configId)) {
          for (const field of Object.keys(before)) if (entry.before?.[field] === before[field]) before[field] = entry.after[field];
        }
      }
      for (const field of Object.keys(proposed.after)) {
        if (field in change.after && JSON.stringify(change.before[field]) !== JSON.stringify(before[field])) throw new Error(`${proposed.shotNumber} 的${FIELD_LABELS[field]}在提出修改后又被改过`);
      }
      const canvas = changes.find(change => change.type === 'canvas');
      for (const node of proposedCanvas?.after.nodes || []) {
        let original = proposedCanvas.before.nodes.find(item => item.id === node.id);
        if (!original || original.data.label === node.data.label) continue;
        for (const earlier of applied.filter(item => item.type === 'canvas')) {
          if (JSON.stringify(original) === JSON.stringify(earlier.before.nodes.find(item => item.id === node.id))) original = earlier.after.nodes.find(item => item.id === node.id) || original;
        }
        const label = (canvas?.before || require('./project-store.cjs').workflowState(this.project)).nodes.find(item => item.id === node.id)?.data.label;
        if (label !== original.data.label && label !== node.data.label) throw new Error('制作节点标题在提出修改后又被改过');
      }
    };
    try {
      for (const op of base.pending) {
        if (op.tool === 'storyboard_create') createAgentShots(this.project, op.input.shots, record());
        else if (op.tool === 'shot_update') {
          const approved = op.changes[0].after;
          const fields = Object.fromEntries(Object.entries(op.input.fields).filter(([field]) =>
            field === 'scriptQuote' ? 'scriptRange' in approved : field in approved));
          updateAgentShot(this.project, op.input.shotId, fields, record(unchangedSince(op.changes[0], op.changes.find(change => change.type === 'canvas'))));
        }
        else if (op.tool === 'script_edit') {
          const { script } = readWorkspace(this.project);
          if (hashScript(script) !== op.input.baseHash) throw new Error('剧本在提出修改后又被改过');
          editAgentScript(this.project, op.input.edits, record(), script);
        } else if (op.tool === 'script_import') {
          const { script } = readWorkspace(this.project);
          if (hashScript(script) !== op.input.baseHash) throw new Error('剧本在提出导入后又被改过');
          const attachment = this.attachments.readTextSync(op.input.attachment);
          if (hashScript(attachment.text) !== op.input.attachmentHash) throw new Error('附件内容在提出导入后又变了');
          if (script.trim() && !op.input.replaceExisting) throw new Error('项目已有剧本，只有明确要求替换时才能导入附件');
          editAgentScript(this.project, [{ find: script, replace: attachment.text }], record(), script);
        } else if (op.tool === 'canvas_edit') {
          const before = structuredClone(op.changes[0].before);
          // Earlier approved configurations may have also added reference nodes and links.
          for (const earlier of applied.filter(item => item.type === 'canvas')) {
            for (const field of ['nodes', 'edges']) {
              for (const item of earlier.after[field]) {
                const original = earlier.before[field].find(value => value.id === item.id);
                const index = before[field].findIndex(value => value.id === item.id);
                if (index < 0 && !original) before[field].push(item);
                else if (index >= 0 && JSON.stringify(before[field][index]) === JSON.stringify(original)) before[field][index] = item;
              }
              before[field] = before[field].filter(item => !earlier.before[field].some(value => value.id === item.id)
                || earlier.after[field].some(value => value.id === item.id));
            }
          }
          editAgentCanvas(this.project, op.input, record(), before);
        } else if (op.tool === 'production_edit') {
          const expected = structuredClone(op.changes[0]);
          // Earlier approved shot edits also synchronize their generation-node labels.
          for (const earlier of applied.filter(item => item.type === 'canvas')) {
            const before = expected.canvasNode?.before;
            if (before && JSON.stringify(before) === JSON.stringify(earlier.before.nodes.find(node => node.id === before.id))) {
              expected.canvasNode.before = earlier.after.nodes.find(node => node.id === before.id);
            }
          }
          for (const binding of expected.canvasReferences?.nodes || []) {
            for (const earlier of applied.filter(item => item.type === 'canvas')) {
              const original = earlier.before.nodes.find(node => node.id === binding.id) || null;
              const after = earlier.after.nodes.find(node => node.id === binding.id);
              if (after && JSON.stringify(binding.before) === JSON.stringify(original)) binding.before = after;
            }
          }
          // Shot edits and production configuration share video configs. Rebase only fields this turn wrote.
          for (const entry of expected.entries.filter(item => item.field === 'configs' && item.before)) {
            for (const earlier of applied.filter(item => item.type === 'updated' && item.configId === entry.key && !item.createdConfig)) {
              for (const field of ['prompt', 'aspectRatio', 'durationSeconds']) {
                if (field in earlier.after && entry.before[field] === earlier.before[field]) entry.before[field] = earlier.after[field];
              }
            }
          }
          require('./agent-production-store.cjs').editProduction(this.project, op.input, record(), expected);
        } else throw new Error('待应用的修改无效');
      }
    } catch (error) {
      const reason = String(error instanceof Error ? error.message : '').replace(/[；，。].*$/, '') || '项目在提出修改后变了';
      if (!applied.length) throw new Error(`没有应用：${reason}，项目没有改动；可以让 Dono 按现在的项目重新提出`);
      try {
        undoAgentChanges(this.project, applied, (db) => {
          this.runs.saveEnded(db, id, base, 'any');
          this.runs.event(db, id, 'apply_rolled_back', { count: applied.length });
        });
      } catch { throw new Error(`只应用了一部分：${reason}；已写入的部分可以撤销`); }
      throw new Error(`没有应用：${reason}，已写入的部分已经退回，项目没有改动`);
    }
    const scriptEdits = applied.reduce((sum, change) => sum + (change.type === 'script' ? change.edits.length : 0), 0);
    this.runs.withDb((db) => db.transaction(() => {
      if (!applied.length && !this.runs.saveEnded(db, id, { ...base, applied: true }, 'notApplied')) throw new Error('这一轮的修改已经处理过了');
      this.runs.event(db, id, 'changes_applied', { count: applied.length, shotIds: [...new Set(applied.filter((change) => change.shotId).map((change) => change.shotId))],
        ...(scriptEdits ? { scriptEdits } : {}) });
    })());
    this.say(run.threadId, id, 'agent', applied.length ? `用户应用了这一轮提出的${undoneLabel(applied)}` : '用户点了应用；项目已经是提出的样子，没有需要写入的');
    return { run: this.get(id), workspace: readWorkspace(this.project) };
  }

  // The user's click on 放弃: the proposal is set aside and the project stays as it is.
  discardTurn(id) {
    const run = this.heldTurn(id);
    this.runs.withDb((db) => db.transaction(() => {
      if (!this.runs.saveEnded(db, id, { ...run.output, discarded: true }, 'undecided')) throw new Error('这一轮的修改已经处理过了');
      this.runs.event(db, id, 'changes_discarded', { count: run.output.pending.length });
    })());
    this.say(run.threadId, id, 'agent', '用户放弃了这一轮提出的修改，项目没有改动');
    return this.get(id);
  }

  // Short-term memory is written automatically as the turn goes.
  say(threadId, runId, role, text) {
    this.session.say(threadId, runId, role, text);
  }

  undoMemory(scope, id) {
    this.memory.undo(scope, id);
  }

  recentConversation(threadId) {
    this.runs.thread(threadId);
    return this.session.recent(threadId);
  }

  renameThread(threadId, title) {
    this.runs.renameThread(threadId, title);
  }

  deleteThread(threadId) {
    this.runs.deleteThread(threadId);
    this.session.stop();
  }

  clearMemory() {
    if (this.isBusy()) throw new Error('请等待 Dono 处理完成后再清除记忆');
    this.session.stop();
    clearProjectMemory(this.project);
  }

  clearConversation(threadId) {
    this.runs.thread(threadId);
    if (this.completionJournalBlocked || [...this.pendingCompletions.values()].some(value => value.threadId === threadId)
      || this.turn?.threadId === threadId || this.inbox(threadId).length) throw new Error('请先停止当前对话并处理待发消息或未保存记录，再清除对话上下文');
    this.session.clear(threadId);
  }

  async suspend() {
    this.suspended = true;
    const turn = this.turn;
    if (turn) { turn.ending ||= 'stopped'; turn.controller.abort(); }
    this.session.stop();
    await Promise.allSettled([this.sends, turn?.promise, ...this.endNotifications.values()]);
  }

  resume(assertCurrent) {
    if (this.closed) throw new Error('Dono 已关闭');
    if (assertCurrent) this.assertSession = assertCurrent;
    this.assertSession();
    this.suspended = false;
    queueMicrotask(() => void this.drain());
  }

  stopAll() {
    this.closed = true;
    clearTimeout(this.completionTimer);
    if (this.turn) {
      this.turn.ending ||= 'stopped';
      this.turn.controller.abort();
    }
    this.session.stop();
  }

  setQueue(queue) {
    if (!queue) throw new Error('Agent 任务队列无效');
    this.queue = queue;
  }
}

module.exports = { AgentRuntime };

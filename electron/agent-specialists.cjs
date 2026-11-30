const { SPECIALIST_LABELS: labels, SPECIALIST_INSTRUCTIONS, SPECIALIST_RESULT_NOTE, buildSpecialistInput, specialistName } = require('./prompts/index.cjs');
const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');
const { readWorkspace, shotVideoConfig } = require('./workspace-store.cjs');
const { resolveShot } = require('./agent-tools.cjs');
const { settingsSection, memorySection, preferenceSection } = require('./agent-context.cjs');
const { classifyModelError, reportedUsage } = require('./agent-model.cjs');

const SPECIALIST_LIMIT = 3;
const RESULT_LIMIT = 10000;
const issueList = z.array(z.string().min(1).max(200)).max(6);
const summary = z.string().min(1).max(500);
const schemas = {
  screenwriter: z.object({ summary, issues: issueList, edits: z.array(z.object({
    find: z.string().max(6000), replace: z.string().max(6000),
  })).max(8) }),
  storyboard: z.object({ summary, issues: issueList, shots: z.array(z.object({
    title: z.string().min(1).max(120), description: z.string().min(1).max(1500), prompt: z.string().min(1).max(1500),
    aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive']), durationSeconds: z.number().int().min(2).max(30),
    scriptQuote: z.string().max(4000).nullable(),
  })).max(8) }),
};
const digest = value => createHash('sha256').update(value).digest('hex');
class SpecialistError extends Error {}

// Each consultation has an independent model context and no tools. The main Agent owns all writes.
class AgentSpecialists {
  constructor(project, { modelFactory, record, userMemory, timeoutMs = 120000 }) {
    this.project = project;
    this.modelFactory = modelFactory;
    this.record = record;
    this.userMemory = userMemory;
    this.timeoutMs = timeoutMs;
  }

  context(args, turnContext) {
    const workspace = readWorkspace(this.project);
    const shots = (args.shots || []).map(ref => resolveShot(this.project, ref));
    const settings = settingsSection(this.project);
    const memory = memorySection(this.project, { message: args.task, focusIds: new Set(shots.map(shot => shot.id)) });
    const preferences = preferenceSection(this.userMemory);
    const start = Math.min(args.scriptStart, workspace.script.length);
    const end = Math.min(start + args.scriptLength, workspace.script.length);
    const source = { task: args.task, script: { start, end, total: workspace.script.length, text: workspace.script.slice(start, end), truncated: start > 0 || end < workspace.script.length },
      shots: shots.map(shot => ({ id: shot.id, number: shot.shotNumber, title: shot.title,
        description: workspace.descriptions[shot.id] || '', video: shotVideoConfig(workspace, shot.id), scriptRange: workspace.scriptRanges[shot.id] || null })),
      entities: Object.values(workspace.scriptEntities).filter(entity => !shots.length || entity.shotIds.some(id => shots.some(shot => shot.id === id))).slice(0, 40),
      memoryStatus: memory.status, preferenceStatus: preferences.status };
    const images = args.includeAttachments ? turnContext.images || [] : [];
    const input = buildSpecialistInput({ settings: settings.text, preferences: preferences.text, memory: memory.text, source,
      attachments: args.includeAttachments ? turnContext.attachmentText || '' : '' });
    if (input.length > 60000) throw new Error('专职任务资料过多，请缩小剧本范围或镜头数量');
    return { input, images, fingerprint: digest(JSON.stringify({ script: workspace.script, source, settings: settings.text, memory: memory.text, preferences: preferences.text })),
      snapshot: { workspaceRevision: workspace.revision, scriptHash: digest(workspace.script), scriptRange: { start, end },
        scriptCharacters: workspace.script.length, shots: shots.map(shot => shot.shotNumber), images: images.length,
        memoryCount: memory.refs.length, preferenceCount: preferences.refs.length, settingsRevision: settings.revision || null } };
  }

  async consult(role, args, { turn, state, context }) {
    if (turn.collaboration !== 'specialists' || !schemas[role]) throw new Error('这一轮没有启用专职协作');
    if (state.specialistActive) throw new Error('已有专职任务在进行，请等它返回后再委派');
    const source = this.context(args, context);
    const key = digest(JSON.stringify({ role, input: source.input, images: source.images, fingerprint: source.fingerprint }));
    const cached = state.specialistCache?.get(key);
    if (cached) return { ...cached, replayed: true };
    if ((state.specialists?.length || 0) >= SPECIALIST_LIMIT) throw new Error(`这一轮已经委派了 ${SPECIALIST_LIMIT} 次，请使用现有提案或下一轮再继续`);
    const started = Date.now();
    const entry = { id: randomUUID(), role, task: args.task, status: 'running', model: null, context: source.snapshot,
      proposal: null, error: null, elapsedMs: null, usage: null };
    state.specialists ||= [];
    state.specialists.push(entry);
    state.specialistActive = true;
    const save = type => {
      if (entry.status !== 'running') entry.elapsedMs = Date.now() - started;
      this.record(turn, state, type, { id: entry.id, role, status: entry.status, model: entry.model, elapsedMs: entry.elapsedMs, usage: entry.usage, ...source.snapshot });
    };
    let adapter, timer;
    const controller = new AbortController();
    const signal = AbortSignal.any([turn.controller.signal, controller.signal]);
    try {
      save('specialist_started');
      adapter = (turn.modelFactory || this.modelFactory)();
      entry.model = adapter.model;
      if (typeof adapter.specialize !== 'function') throw new SpecialistError('当前模型适配器不支持专职协作');
      timer = setTimeout(() => controller.abort(), this.timeoutMs);
      const aborted = new Promise((_resolve, reject) => {
        if (signal.aborted) return reject(new Error('专职任务已停止'));
        signal.addEventListener('abort', () => reject(new Error('专职任务已停止')), { once: true });
      });
      const output = await Promise.race([adapter.specialize({ name: specialistName(role), role, instructions: SPECIALIST_INSTRUCTIONS[role],
        input: source.input, images: source.images, schema: schemas[role], signal, onUsage: usage => {
          if (entry.status !== 'running' || !usage) return;
          const value = reportedUsage(usage);
          if (value) entry.usage = value;
        } }), aborted]);
      if (signal.aborted) throw new Error('专职任务已停止');
      if (this.context(args, context).fingerprint !== source.fingerprint) throw new SpecialistError('专职任务执行期间项目资料已变化，请读取最新状态后重新委派');
      const proposal = schemas[role].parse(output);
      if (JSON.stringify(proposal).length > RESULT_LIMIT) throw new SpecialistError('专职提案过长，请缩小任务范围后重试');
      entry.status = 'completed'; entry.proposal = proposal;
      save('specialist_completed');
      const result = { id: entry.id, role, proposal, context: source.snapshot, note: SPECIALIST_RESULT_NOTE };
      state.specialistCache ||= new Map();
      state.specialistCache.set(key, result);
      return result;
    } catch (error) {
      entry.status = turn.controller.signal.aborted ? 'stopped' : 'failed';
      entry.error = controller.signal.aborted ? '专职任务超过时间限制，请缩小范围后重试'
        : turn.controller.signal.aborted ? '这一轮已停止，专职任务也已停止'
        : error instanceof z.ZodError ? '专职提案格式不符合要求，没有应用'
        : error instanceof SpecialistError ? error.message
        : `专职模型调用失败（${classifyModelError(error).kind}），没有应用`;
      save('specialist_failed');
      throw new Error(entry.error);
    } finally {
      clearTimeout(timer);
      controller.abort();
      state.specialistActive = false;
      await adapter?.close?.().catch(() => {});
    }
  }
}

module.exports = { AgentSpecialists, schemas, SPECIALIST_LIMIT, labels };

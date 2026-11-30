// AgentToolExecutor: the project's tools (agent-tools.cjs) bound to one turn. It decides which tools the turn's
// permission mode offers, runs each call as an activity line, and records every write on the turn in the same
// transaction as the write. An ask turn's writes are worked out and held as a proposal instead of written. A
// paid generation only becomes a confirmation card; nothing here submits it. The user's enabled local plugins are
// offered after the core tools, as read-only tools that run in the plugin sandbox.
const { renderTruncatedResultNote } = require('./prompts/index.cjs');
const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');
const { listShots, workflowState } = require('./project-store.cjs');
const { editAgentCanvas } = require('./canvas-store.cjs');
const { readWorkspace, shotVideoConfig, createAgentShots, updateAgentShot, editAgentScript } = require('./workspace-store.cjs');
const { generationContext } = require('./agent-context.cjs');
const { createAgentTools, runTool, explicitMemoryRequest, ToolUnavailableError } = require('./agent-tools.cjs');
const { assertToolDefinition } = require('./agent-tool-contract.cjs');
const { exposedName, contributionEffect } = require('../shared/plugin-contract.cjs');
const { editProduction } = require('./agent-production-store.cjs');
const { assertShotTarget, shotScopeResolution } = require('./agent-target.cjs');

const ACTIVITY_LIMIT = 40;
const TOOL_OUTPUT_LIMIT = 12000;
const PLUGIN_TOOL_LIMIT = 8;
// Thrown by a dry run's record to roll its transaction back once the change is known.
const DRY_RUN = new Error('dry run');
const hashScript = (script) => createHash('sha256').update(script).digest('hex');

// A request that explicitly asks to run through the canvas must not fall back to a single-node paid card.
// Keep direct-generation wording available for users who intentionally want to bypass the graph.
function requiresCanvasWorkflow(message, target) {
  // A selected result already fixes the single-generation source and cannot run through the graph.
  if (target?.type === 'shot' && target.jobId) return false;
  const text = String(message || '').replace(/\s+/g, '');
  if (!text || /(单镜头|直接生成|单独生成|不走画布|跳过画布)/.test(text)) return false;
  if (/(画布|流程)/.test(text) && /(运行|执行|联动|通过|接好|接起来|走画布|用画布|画布生成)/.test(text)) return true;

  // Video production is a graph operation by default. This keeps ordinary requests such as
  // “按剧本做一小段视频” connected to the canvas; direct generation remains an explicit opt-out.
  const asksToProduce = /(生成|制作|做|出|跑|试验|验收)/.test(text);
  const mentionsMedia = /(视频|镜头|成片|短剧|片段|画面|生图|生视频|文生视频|图生视频)/.test(text);
  return asksToProduce && mentionsMedia;
}

function safeText(value, max, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) throw new Error(`${label}无效`);
  return value.trim();
}
const clip = (value, max) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text; };
// The event a write records: which shots, or where in the script and how much. Never the text itself.
function changeEvent(changes) {
  if (changes[0].type === 'production') return ['production_edited', { count: changes[0].summary.length }];
  if (changes[0].type === 'canvas') return ['canvas_edited', { count: changes[0].summary.length }];
  if (changes[0].type === 'script') {
    return ['script_edited', { count: changes[0].edits.length, edits: changes[0].edits.map((edit) => ({ start: edit.start, removed: edit.before.length, inserted: edit.after.length })),
      movedShots: Object.keys(changes[0].ranges).length }];
  }
  const shots = changes.filter(change => change.type === 'created' || change.type === 'updated');
  return [changes[0].type === 'created' ? 'shots_created' : 'shot_updated', { count: shots.length, shotIds: shots.map((change) => change.shotId) }];
}
// What a turn records as its output; the turn state also carries counters that stay in memory.
const outputOf = (state) => ({ reply: state.reply, activity: state.activity, changes: state.changes, remembered: state.remembered, pending: state.pending, pluginDrafts: state.pluginDrafts, specialists: state.specialists || [], ...(state.modelUsage ? { modelUsage: state.modelUsage } : {}), ...(state.completion ? { completion: state.completion } : {}) });

// What a tool result gives the model. A result too long for the context keeps its status and a clipped preview,
// and says so, so the model reads less at a time instead of taking a partial result for the whole.
function toolOutput(result, name) {
  const text = JSON.stringify(result);
  // Layout reads omit large media/configuration payloads and must retain the complete graph.
  const limit = name === 'canvas_read' && result?.data?.purpose === 'layout' ? 64000 : TOOL_OUTPUT_LIMIT;
  if (text.length <= limit) return { text };
  return {
    truncated: true, characters: text.length,
    text: JSON.stringify({ status: result?.status, truncated: true, note: renderTruncatedResultNote(text.length), preview: text.slice(0, limit - 400) }),
  };
}

// One tool of an enabled plugin as the Agent is given it. It only reads (the sandbox gives it nothing else), so it
// has nothing to undo and is offered in every mode. What the user sees of a call is written here, never by the
// plugin; its output goes to the model only. entry: one of PluginStore.enabledTools().
function pluginTool(entry, run) {
  return {
    name: exposedName(entry.pluginId, entry.tool.name), title: entry.tool.title, version: 1, effect: contributionEffect(entry.tool), undo: null, cost: 'none',
    description: `（本地插件「${entry.pluginName}」v${entry.version}，只读）${entry.tool.description}`,
    parameters: entry.tool.parameters,
    plugin: { id: entry.pluginId, version: entry.version },
    label: () => `${entry.tool.title}完成`,
    execute: async (input) => ({ status: 'completed', data: await run(entry, input) }),
  };
}

// Keep only bounded operation metadata in events. User text and arbitrary plugin arguments stay out.
function toolContext(project, tool, args) {
  if (tool.plugin) return {};
  const parsed = tool.parameters.safeParse(args);
  if (!parsed.success) return {};
  const input = parsed.data;
  const context = {};
  const shots = listShots(project);
  const refs = typeof input.shot === 'string' ? [input.shot] : Array.isArray(input.shots) ? input.shots.filter(ref => typeof ref === 'string') : [];
  const targets = refs.map(ref => shots.find(shot => shot.id === ref || shot.shotNumber === ref)?.shotNumber).filter(Boolean);
  if (targets.length) context.shots = [...new Set(targets)].slice(0, 12);
  if (tool.name === 'script_read') {
    const length = (readWorkspace(project).script || '').trim().length;
    context.scriptRange = { start: Math.min(input.start, length), end: Math.min(input.start + input.length, length) };
  }
  if (tool.name.endsWith('_consult')) {
    const length = (readWorkspace(project).script || '').length;
    const start = Math.min(input.scriptStart, length);
    context.scriptRange = { start, end: Math.min(start + input.scriptLength, length) };
  }
  if (tool.name === 'storyboard_create') context.count = input.shots.length;
  if (tool.name === 'canvas_arrange') {
    context.actions = ['arrange'];
    context.scope = input.shots ? 'shots' : input.nodeIds ? 'nodes' : 'all';
    if (input.nodeIds) context.nodeIds = input.nodeIds;
  }
  if (tool.name === 'script_edit') context.count = input.edits.length;
  if (tool.name === 'script_entities_write') context.count = input.entities.length;
  if (tool.name === 'canvas_edit') {
    context.count = input.operations.length;
    context.actions = [...new Set(input.operations.map(operation => operation.action))];
    context.nodeIds = [...new Set(input.operations.flatMap(operation => operation.positions?.map(point => point.id)
      || [operation.id, operation.source, operation.target].filter(Boolean)))].slice(0, 200);
  }
  if (tool.name === 'generation_prepare') context.kind = input.kind || 'video';
  if (['canvas_prepare', 'generation_prepare', 'generation_configure'].includes(tool.name)) {
    const graph = workflowState(project);
    const shotId = shots.find(shot => shot.id === input.shot || shot.shotNumber === input.shot)?.id;
    const selected = new Set(graph.nodes.filter(node => tool.name === 'canvas_prepare'
      ? input.nodeId ? !input.shot && node.id === input.nodeId : input.shot ? Boolean(shotId && node.shotId === shotId) : true
      : Boolean(shotId && node.shotId === shotId && node.data.kind === (input.kind || 'video'))).map(node => node.id));
    if (tool.name === 'canvas_prepare' && input.shot && !input.nodeId) {
      for (let changed = true; changed;) {
        changed = false;
        for (const edge of graph.edges) if (selected.has(edge.target) && !selected.has(edge.source)) { selected.add(edge.source); changed = true; }
      }
    }
    context.nodeIds = graph.nodes.filter(node => selected.has(node.id) && ['image', 'video', 'audio'].includes(node.data.kind)
      && !node.data.referenceVersionId && !node.data.mediaArtifactId).map(node => node.id).slice(0, 200);
    if (tool.name === 'canvas_prepare') context.scope = input.nodeId ? 'node' : input.shot ? 'shot' : 'all';
  }
  return context;
}

// What a failed tool call tells the model, and the shorter line the user sees.
function toolFailure(error) {
  if (error instanceof z.ZodError) {
    return { model: `参数不符合要求：${error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || '参数'} ${issue.message}`).join('；')}`, user: '参数不符合要求', code: 'invalid_arguments', retryable: false, nextAction: 'correct_arguments' };
  }
  const message = clip(error instanceof Error ? error.message : '', 200) || '工具执行失败';
  let code = 'execution_failed', nextAction = 'inspect_state', retryable = false;
  if (error?.code === 'invalid_arguments') { code = 'invalid_arguments'; nextAction = 'correct_arguments'; }
  else if (error?.code === 'extension_denied' || error?.code === 'dono_extension_failed') { code = 'extension_denied'; nextAction = 'explain_blocker'; }
  else if (error?.code === 'scope_ambiguous') { code = 'scope_ambiguous'; nextAction = 'clarify_target'; }
  else if (error instanceof ToolUnavailableError) { code = 'unavailable'; nextAction = 'explain_blocker'; }
  else if (error?.code === 'tool_not_found') { code = 'not_found'; nextAction = 'read_available_objects'; }
  else if (['ETIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(error?.code)) { code = 'temporary_failure'; nextAction = 'retry_once'; retryable = true; }
  // These are hints for recovery only; the original permission/budget/state guards remain authoritative.
  else if (/预算|额度|币种/.test(message)) { code = 'budget_blocked'; nextAction = 'explain_blocker'; }
  else if (/尚未应用|先应用修改/.test(message)) { code = 'pending_changes'; nextAction = 'wait_for_application'; }
  else if (/已变化|被改过|重新读取|修订/.test(message)) { code = 'state_conflict'; nextAction = 'read_current_state'; }
  else if (/超出|不属于当前|只允许|权限/.test(message)) { code = 'scope_denied'; nextAction = 'explain_blocker'; }
  return { model: message, user: clip(message, 80), code, retryable, nextAction };
}

class AgentToolExecutor {
  // queue() returns the current JobQueue (it is replaced when the provider settings change). memory: the turn's
  // AgentMemoryCoordinator. prepareJobInput turns a shot's video config into the job a card would submit.
  // requestPatterns: the application's RequestPatternStore; without it need_note is unavailable.
  // plugins: { tools() — the enabled plugin tools (PluginStore.enabledTools()), run(entry, input, project) — runs one
  // in the sandbox and resolves with its checked output, draft(manifest, files) — saves a draft and tests it on the
  // sample project (plugin-draft.cjs) }; without it no plugin tools are offered, and without draft none can be drafted.
  constructor(project, { runs, memory, queue, prepareJobInput, workflow = null, canvasMeasurements = () => ({}), videoExporter = null, requestPatterns = null, plugins = null, specialists = null, attachments = null, donoExtensions = null, assertCreate = () => {}, assertCurrent = () => {} }) {
    this.project = project;
    this.donoExtensions = donoExtensions;
    this.assertCreate = assertCreate;
    this.assertCurrent = assertCurrent;
    this.runs = runs;
    this.memory = memory;
    this.queue = queue;
    this.prepareJobInput = prepareJobInput;
    this.canvasMeasurements = canvasMeasurements;
    this.requestPatterns = requestPatterns;
    this.plugins = plugins;
    this.specialists = specialists;
    this.attachments = attachments;
    this.workflow = workflow;
    this.videoExporter = videoExporter;
  }

  // The tools this turn is given, ready for the model adapter. A plan turn is given only the tools that look;
  // nothing it can call writes, prepares or cancels. An ask turn cannot cancel a generation either: that cannot
  // be held for the user or taken back. A note touches no project, so every mode is given it.
  // Every tool is checked against the tool protocol before the model sees it; a plugin tool that fails the check
  // or whose name is taken is left out.
  // state: the turn's { activity, changes, remembered, pending, pluginDrafts, prepared, calls }, updated as calls run.
  forTurn(turn, state, context, progress) {
    const offered = (tool) => tool.effect === 'note' || (turn.mode === 'plan' ? tool.effect === 'read' : turn.mode !== 'ask' || tool.effect !== 'stop');
    const canvasRequested = requiresCanvasWorkflow(turn.message, turn.target);
    const resolution = shotScopeResolution(this.project, turn);
    const scopedTurn = resolution?.status === 'resolved' ? { ...turn, target: resolution.target } : turn;
    const tools = createAgentTools(this.host(scopedTurn, state, context)).map(assertToolDefinition);
    const names = new Set(tools.map((tool) => tool.name));
    let plugins = 0;
    for (const entry of this.pluginEntries()) {
      if (plugins >= PLUGIN_TOOL_LIMIT) break;
      let tool;
      try {
        tool = assertToolDefinition(pluginTool(entry, (plugin, input) => {
          const current = this.pluginEntries().find((item) => item.pluginId === plugin.pluginId && item.version === plugin.version && item.tool.name === plugin.tool.name && item.instanceId === plugin.instanceId);
          if (!current) throw new ToolUnavailableError('插件已停用或版本已切换，请重新发起一轮');
          return this.plugins.run(current, input, this.project, turn.controller?.signal);
        }));
      } catch { continue; }
      if (names.has(tool.name)) continue;
      names.add(tool.name);
      tools.push(tool);
      plugins += 1;
    }
    return tools.filter((tool) => offered(tool) && !(canvasRequested && tool.name === 'generation_prepare')).map((tool) => ({
      name: tool.name, effect: tool.effect, description: tool.description, parameters: tool.parameters,
      execute: (args) => this.call(turn, state, tool, args, progress),
      onInvalidInput: (args) => this.call(turn, state, tool, args, progress),
    }));
  }

  // The enabled plugin tools; a store that cannot be read offers none rather than failing the turn.
  pluginEntries() {
    if (!this.plugins) return [];
    try { return this.plugins.tools(); } catch { return []; }
  }

  // Runs one tool call for the model. The call shows as an activity line while it runs and after; a failure
  // goes back to the model as data so it can correct itself or tell the user.
  async call(turn, state, tool, args, progress) {
    if (turn.controller.signal.aborted) throw new Error('这一轮已经停止');
    if (state.activity.length >= ACTIVITY_LIMIT) return JSON.stringify({ status: 'failed', error: '这一轮调用工具太多了，请直接回复用户' });
    const startedAt = Date.now();
    const callId = randomUUID();
    const metadata = { callId, tool: tool.name, title: tool.title, version: tool.version, effect: tool.effect,
      ...(tool.plugin ? { plugin: tool.plugin } : {}), context: toolContext(this.project, tool, args) };
    const targets = (metadata.context.shots || []).map(number => listShots(this.project).find(shot => shot.shotNumber === number)?.title).filter(Boolean);
    const entry = { callId, tool: tool.name, effect: tool.effect, label: `正在${tool.title}${targets.length ? `「${targets.join('、')}」` : ''}`, status: 'running',
      ...(metadata.context.nodeIds?.length ? { nodeIds: metadata.context.nodeIds } : {}) };
    state.activity.push(entry);
    progress.tool(tool.name);
    this.runs.withDb((db) => { this.runs.saveRunning(db, turn.id, outputOf(state)); this.runs.event(db, turn.id, 'tool_started', metadata); });
    let result;
    let failed = null;
    // A changed project/proposal/steering message may make the same arguments valid again.
    // Hashes stay in memory; arguments and project content never enter the event log.
    const parsed = tool.parameters.safeParse(args ?? {});
    const workspace = readWorkspace(this.project);
    const operations = parsed.success && tool.name === 'canvas_edit' ? parsed.data.operations : null;
    // Configuring an image depends on its target and entity, not unrelated canvas moves.
    const graph = operations?.every(op => op.action === 'configure_asset')
      ? state.pending.filter(op => op.tool === 'canvas_edit').at(-1)?.changes[0].after || workflowState(this.project) : null;
    const configurationState = graph ? operations.map(op => {
      const node = graph.nodes.find(node => node.id === op.id);
      return { node: node ? { shotId: node.shotId, kind: node.data.kind, referenceVersionId: node.data.referenceVersionId,
        configId: node.data.configId, generationDraft: node.data.generationDraft } : null,
        entity: op.draft.assetTarget ? workspace.scriptEntities?.[op.draft.assetTarget.entityId] : null };
    }) : null;
    const key = createHash('sha256').update(JSON.stringify({ tool: tool.name, args: parsed.success ? parsed.data : args,
      ...(configurationState ? { configurationState } : { revision: workspace.revision, pending: state.pending }), steering: turn.steering?.length || 0,
      jobs: this.queue().list().map(job => [job.id, job.status]) })).digest('hex');
    state.toolFailures ||= new Map();
    const previous = state.toolFailures.get(key);
    if (previous && previous.count >= (previous.failure.code === 'invalid_arguments' ? 1 : 2)) failed = { ...previous.failure, code: 'repeated_failure', retryable: false,
      nextAction: 'change_strategy', model: `同一调用已明确失败，已阻止原样重试。${previous.failure.model}。请修正参数、重新读取状态，或说明阻塞并继续其他可完成工作。`, user: '相同调用反复失败，请改变处理方式' };
    else {
      try {
        if (this.donoExtensions && parsed.success) {
          const denied = await this.donoExtensions.beforeTool({ projectId: this.project.id, runId: turn.id, threadId: turn.threadId || null,
            mode: turn.mode, callId, tool: { name: tool.name, effect: tool.effect, version: tool.version }, arguments: parsed.data }, {
            signal: turn.controller.signal, record: metadata => this.runs.log(turn.id, 'extension_failed', metadata),
          });
          turn.controller.signal.throwIfAborted(); this.assertCurrent();
          if (tool.effect !== 'read') this.assertCreate();
          if (denied) throw Object.assign(new Error(denied.reason), { code: 'extension_denied' });
        }
        const resolution = shotScopeResolution(this.project, turn);
        if (resolution?.status === 'needs_clarification' && ['write', 'paid', 'prepare', 'stop'].includes(tool.effect))
          throw Object.assign(new Error(resolution.reason), { code: 'scope_ambiguous' });
        result = await runTool(tool, args, state.calls);
      } catch (error) {
        failed = toolFailure(error);
        state.toolFailures.set(key, { count: (previous?.count || 0) + 1, failure: failed });
      }
    }
    if (!failed) state.toolFailures.delete(key);
    const output = failed ? { text: JSON.stringify({ status: 'failed', code: failed.code, error: failed.model,
      retryable: failed.retryable, nextAction: failed.nextAction }) } : toolOutput(result, tool.name);
    state.receipts ||= [];
    state.receipts.push({ callId, tool: tool.name, effect: tool.effect, args: parsed.success ? parsed.data : args,
      result: failed ? JSON.parse(output.text) : result });
    entry.status = failed ? 'failed' : result.status === 'waiting' ? 'waiting' : 'completed';
    try {
      entry.label = failed ? `${tool.title}没有成功：${failed.user}`
        : result.replayed ? `${tool.title}：和本轮之前的调用相同，没有重复执行` : clip(tool.label(args, result), 200);
    } catch { entry.label = tool.title; }
    this.runs.withDb((db) => {
      this.runs.saveRunning(db, turn.id, outputOf(state));
      // A plugin call names the plugin and version, and like every call never its output.
      this.runs.event(db, turn.id, failed ? 'tool_failed' : 'tool_completed', { ...metadata, status: entry.status, elapsedMs: Date.now() - startedAt,
        ...(failed ? { code: failed.code, nextAction: failed.nextAction, retryable: failed.retryable } : {}), ...(result?.replayed ? { replayed: true } : {}), ...(output.truncated ? { truncated: true, characters: output.characters } : {}) });
    });
    progress.done();
    if (this.donoExtensions) await this.donoExtensions.afterTool({ projectId: this.project.id, runId: turn.id, threadId: turn.threadId || null,
      mode: turn.mode, callId, tool: { name: tool.name, effect: tool.effect, version: tool.version },
      arguments: parsed.success ? parsed.data : null, validArguments: parsed.success, result: failed ? JSON.parse(output.text) : result }, {
      signal: turn.controller.signal, record: metadata => this.runs.log(turn.id, 'extension_failed', metadata),
    });
    return output.text;
  }

  // What the tools may do, bound to this turn. Writes are recorded on the turn inside their own transaction;
  // if the turn is no longer running, the write is rolled back instead of going unrecorded.
  host(turn, state, context) {
    const provided = new Map([...(context.snapshot.preferenceRefs || []), ...(context.snapshot.memoryRefs || [])].map((item) => [item.ref, item.id]));
    const explicitMemory = explicitMemoryRequest(turn.message);
    const record = (db, changes) => {
      for (const change of changes) {
        const target = state.scriptTarget || turn.target;
        if (target?.type === 'script' && change.type === 'script' && change.edits.some(edit => edit.start < target.start || edit.start + edit.before.length > target.end)) throw new Error('改动超出了选中的剧本范围');
      }
      const next = { ...state, changes: [...state.changes, ...changes] };
      if (!this.runs.saveRunning(db, turn.id, outputOf(next))) throw new Error('这一轮已经结束，没有写入');
      this.runs.event(db, turn.id, ...changeEvent(changes));
      state.changes = next.changes;
    };
    // The script as this turn last saw it; a script edit is refused once someone else changed it since.
    let script = context.workspace.script;
    const writes = turn.mode === 'ask' ? this.heldWrites(turn, state, script) : {
      createShots: (shots) => createAgentShots(this.project, shots, record).changes,
      updateShot: (shotId, changes) => updateAgentShot(this.project, shotId, changes, record)?.change ?? null,
      editScript: (edits) => {
        const result = editAgentScript(this.project, edits, record, script);
        if (result) script = result.workspace.script;
        return result?.change ?? null;
      },
      importScript: ({ attachment, replaceExisting, text }) => {
        if (script.trim() && !replaceExisting) throw new Error('项目已有剧本，只有明确要求替换时才能导入附件');
        const result = editAgentScript(this.project, [{ find: script, replace: text }], record, script);
        if (result) script = result.workspace.script;
        return result?.change ?? null;
      },
      editCanvas: (input) => editAgentCanvas(this.project, input, record),
      editProduction: (input) => editProduction(this.project, input, record),
    };
    const scoped = {
      ...writes,
      createShots: (shots) => { if (turn.target) throw new Error('当前范围不能新建镜头，请切换到整个项目'); return writes.createShots(shots); },
      updateShot: (id, input) => { assertShotTarget(turn.target, id); return writes.updateShot(id, input); },
      editScript: (edits) => {
        if (turn.target?.type === 'shot') throw new Error('当前范围是镜头，请切换到剧本范围后修改剧本');
        if (turn.target?.type === 'script') {
          const target = state.scriptTarget || turn.target;
          if (readWorkspace(this.project).script.slice(target.start, target.end) !== target.quote) throw new Error('选区已变化，请重新选择');
          for (const edit of edits) {
            const at = script.indexOf(edit.find);
            if (!edit.find || at < target.start || at + edit.find.length > target.end) throw new Error('改动原文超出了选中的剧本范围');
          }
        }
        const result = writes.editScript(edits);
        if (turn.mode === 'auto' && turn.target?.type === 'script' && result) {
          const target = state.scriptTarget || turn.target;
          const end = target.end + result.edits.reduce((sum, edit) => sum + edit.after.length - edit.before.length, 0);
          state.scriptTarget = { ...target, end, quote: script.slice(target.start, end) };
        }
        return result;
      },
      importScript: (input) => {
        if (turn.target) throw new Error('当前是局部操作范围，不能整体导入剧本；请切换到整个项目后再导入');
        return writes.importScript(input);
      },
      editProduction: (input) => {
        if (input.action === 'cut' && turn.target) throw new Error('成片清单影响整个项目，请取消局部编辑后再设置');
        if (turn.target?.type === 'script') throw new Error('本轮范围是剧本选区，不能调整制作资料');
        if (input.shotId) assertShotTarget(turn.target, input.shotId);
        if (turn.target?.type === 'shot') {
          const entities = readWorkspace(this.project).scriptEntities;
          const affected = [...(input.entities || []), ...(input.entityId && entities[input.entityId] ? [entities[input.entityId]] : [])];
          if (affected.some(entity => [...entity.shotIds, ...(entities[entity.id]?.shotIds || [])].some(id => id !== turn.target.id))) throw new Error('共享资料会影响其他镜头，请切换到整个项目');
        }
        return writes.editProduction(input);
      },
      editCanvas: (input) => {
        if (turn.target?.type === 'script') throw new Error('本轮范围是剧本选区，不能调整画布');
        if (turn.target?.type === 'shot') {
          const graph = workflowState(this.project);
          const permitted = new Set(graph.nodes.filter(node => node.shotId === turn.target.id).map(node => node.id));
          for (const op of input.operations) {
            if (op.action === 'arrange' && op.positions.some(point => !permitted.has(point.id))) throw new Error('画布整理超出了当前镜头');
            if (op.shot) {
              const shot = listShots(this.project).find(shot => shot.id === op.shot || shot.shotNumber.toLowerCase() === op.shot.toLowerCase());
              if (shot?.id !== turn.target.id) throw new Error('节点绑定超出了当前镜头');
            }
            if (op.action === 'remove_node' && graph.edges.some(edge => (edge.source === op.id || edge.target === op.id) && (!permitted.has(edge.source) || !permitted.has(edge.target)))) throw new Error('移除节点会影响其他镜头的连接');
            if (op.action === 'add_node') { const shot = listShots(this.project).find(shot => shot.id === op.shot || shot.shotNumber === op.shot);
              if (shot?.id !== turn.target.id) throw new Error('新增节点超出了当前镜头'); permitted.add(op.id);
            } else if (op.id && !permitted.has(op.id) || op.source && (!permitted.has(op.source) || !permitted.has(op.target))) throw new Error('画布改动超出了当前镜头');
          }
        }
        return writes.editCanvas(input);
      },
    };
    return {
      project: this.project,
      targetResolution: () => shotScopeResolution(this.project, turn),
      threadId: turn.threadId,
      attachmentPaths: new Set((context.attachmentFiles || []).filter(file => file.kind === 'image').map(file => file.relativePath)),
      textAttachmentPaths: new Set((context.attachmentFiles || []).filter(file => file.kind === 'text').map(file => file.relativePath)),
      readAttachmentText: (relativePath) => this.attachments.readText(relativePath),
      consultSpecialist: turn.collaboration === 'specialists' && this.specialists
        ? (role, args) => this.specialists.consult(role, args, { turn, state, context }) : null,
      jobs: () => this.queue().list(),
      generationServices: () => this.queue().generationServices(),
      generationBudget: () => { const settings = this.queue().settings?.(); if (!settings) return null;
        const { currency, cumulativeBudget, cumulative, outstandingBudget } = settings;
        return { currency, cumulativeBudget, cumulative, outstandingBudget }; },
      canvas: () => turn.mode === 'ask'
        ? state.pending.filter(op => op.tool === 'canvas_edit').at(-1)?.changes[0].after || workflowState(this.project)
        : workflowState(this.project),
      canvasMeasurements: this.canvasMeasurements,
      workflowRuns: () => this.workflow?.list() || [],
      productionState: () => this.workflow?.productionState() || null,
      ...scoped,
      holdsWrites: turn.mode === 'ask',
      prepareGeneration: (input) => {
        if (state.pending.length) throw new Error('本轮修改尚未应用，请先应用修改，再准备生成');
        if (requiresCanvasWorkflow(turn.message, turn.target)) throw new Error('当前请求明确要求通过画布执行，请改用 canvas_prepare 准备画布流程');
        assertShotTarget(turn.target, input.shotId);
        if (turn.target?.jobId && input.parentJobId !== turn.target.jobId) throw new Error('修改来源必须是用户指定的版本，请按本轮 jobId 准备修改版');
        const card = this.prepareGeneration(turn, input);
        state.prepared += 1;
        return card;
      },
      prepareWorkflow: (input) => {
        if (state.pending.length) throw new Error('本轮修改尚未应用，请先应用修改，再准备流程');
        if (turn.target?.type === 'script') throw new Error('本轮范围是剧本选区，不能运行画布');
        if (turn.target?.jobId) throw new Error('本轮指定了修改来源版本，请用 generation_prepare 准备同类型修改版');
        if (turn.target?.type === 'shot' && input.shotId !== turn.target.id) throw new Error('流程超出了当前镜头范围');
        if (!this.workflow) throw new Error('画布运行器不可用');
        const preview = this.workflow.preview(input);
        if (turn.target?.type === 'shot' && preview.snapshot.nodes.some(node => node.shotId && node.shotId !== turn.target.id)) throw new Error('流程依赖包含其他镜头，请切换到整个项目');
        const jobs = [...preview.inputs.values()].filter(job => job && ['image', 'video', 'audio'].includes(job.kind)).map(job => ({ nodeId: job.nodeId, kind: job.kind, shot: job.shot, model: job.model, prompt: job.prompt,
          candidateCount: preview.snapshot.nodes.find(node => node.id === job.nodeId)?.candidateCount || 1,
          voice: job.voice || null, audioOffsetSeconds: job.audioOffsetSeconds || 0,
          ...require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(job),
          audioReference: job.audioReference || null, additionalAudioReferences: job.additionalAudioReferences || [],
          videoReference: job.videoReference || null, additionalVideoReferences: job.additionalVideoReferences || [],
          aspectRatio: job.aspectRatio, durationSeconds: job.durationSeconds, resolution: job.resolution || null,
          videoInputMode: job.videoInputMode || null,
          references: job.assetRefs.map(ref => ({ name: ref.name, usage: ref.usage, role: ref.role || 'reference_image',
            assetId: ref.assetId, versionId: ref.versionId, version: ref.version })),
          upstreamMedia: (job.mediaInputs || []).map(media => ({ sourceNodeId: media.sourceNodeId, jobId: media.jobId,
            artifactId: media.artifactId, role: media.role || 'reference_image' })),
          provider: require('../shared/creation-options.cjs').candidateProviderInfo(this.queue(), job.kind, job, preview.snapshot.nodes.find(node => node.id === job.nodeId)?.candidateCount || 1) }));
        const id = randomUUID();
        this.runs.withDb(db => db.transaction(() => {
          this.runs.createCard(db, { id, threadId: turn.threadId, parentRunId: turn.id, kind: 'workflow', shotId: input.shotId,
            goal: '运行制作画布', model: null, revision: preview.snapshot.workspaceRevision,
            input: { scope: input.scope === 'node' ? '当前生成节点' : input.scope === 'all' ? '全部制作画布' : '当前镜头及上游依赖',
              workflow: { ...input, fingerprint: preview.fingerprint, generations: preview.generations, jobs, nodes: preview.snapshot.nodes, edges: preview.snapshot.edges } } });
          this.runs.event(db, id, 'confirmation_required', { generations: preview.generations });
        })());
        state.prepared += 1;
        return this.runs.get(id);
      },
      // A correction may only replace an item of its own scope that the model was shown.
      // What the user did not ask to keep is written as inferred ('learned'), with the turn as its source.
      remember: ({ scope, text, replaces }) => this.runs.withDb((db) => db.transaction(() => {
        const replacesId = replaces && replaces.startsWith(scope === 'user' ? 'U' : 'M') ? provided.get(replaces) || null : null;
        const [item] = this.memory.write(db, turn.id, [{ scope, text, replacesId }], explicitMemory ? 'remember' : 'learned');
        if (item && !item.existing) {
          state.remembered.push(item);
          this.runs.saveRunning(db, turn.id, outputOf(state));
        }
        return item || null;
      })()),
      cancelJob: async (jobId) => {
        const job = this.queue().list().find(job => job.id === jobId);
        assertShotTarget(turn.target, job?.input?.shotId || job?.shotId);
        await this.queue().cancel(jobId);
        const jobs = this.queue().list();
        this.runs.followJobs(jobs);
        return jobs.find((job) => job.id === jobId) || null;
      },
      preparedCount: () => state.prepared,
      videoExportStatus: this.videoExporter ? () => this.videoExporter.status() : null,
      prepareVideoExport: this.videoExporter ? (input) => {
        if (state.pending.length) throw new Error('本轮修改尚未应用，请先应用修改，再准备导出');
        if (turn.target?.type === 'script') throw new Error('本轮范围是剧本选区，不能导出成片');
        for (const id of input.shotIds) assertShotTarget(turn.target, id);
        const preview = this.videoExporter.prepare(input);
        const id = randomUUID();
        this.runs.withDb(db => db.transaction(() => {
          this.runs.createCard(db, { id, threadId: turn.threadId, parentRunId: turn.id, kind: 'export', goal: '合成导出成片',
            model: null, revision: readWorkspace(this.project).revision, input: { preview } });
          this.runs.event(db, id, 'export_prepared', { shotCount: preview.clips.length });
        })());
        state.prepared += 1;
        return this.runs.get(id);
      } : null,
      // One kind of request per turn, counted on this machine; the category never goes into the turn's events.
      noteNeed: this.requestPatterns ? (category) => {
        if (state.noted) throw new Error('这一轮已经记过需求类别了');
        const noted = this.requestPatterns.note(category);
        state.noted = true;
        return noted;
      } : null,
      // A draft is saved and tested outside the project, so an ask turn drafts it too; only the user installs it.
      // The event names the version and its test count, never the code or what it returned.
      readPlugin: this.plugins?.source ? (id, version) => this.plugins.source(id, version) : null,
      draftPlugin: this.plugins?.draft ? async (manifest, files) => {
        turn.controller.signal.throwIfAborted();
        const drafted = await this.plugins.draft(manifest, files);
        turn.controller.signal.throwIfAborted();
        const { id, version, test } = drafted.plugin;
        this.runs.withDb((db) => db.transaction(() => {
          state.pluginDrafts = [...state.pluginDrafts.filter((item) => item.id !== id || item.version !== version), { id, version }];
          this.runs.saveRunning(db, turn.id, outputOf(state));
          this.runs.event(db, turn.id, 'plugin_drafted', { id, version, passed: test.passed, total: test.total });
        })());
        return drafted;
      } : null,
      userMemory: Boolean(this.memory.userMemory),
      explicitMemory,
    };
  }

  // The writes of an ask turn: each is worked out against the project and rolled back, and what it would change is
  // kept on the turn as a proposal for the user to apply or discard. Nothing reaches the project here. The
  // proposal keeps the tool's input, so applying replays it against the project as it is then.
  heldWrites(turn, state, script) {
    const preview = (write) => {
      let captured = null;
      try { write((_db, changes) => { captured = changes; throw DRY_RUN; }); } catch (error) { if (error !== DRY_RUN) throw error; }
      return captured;
    };
    // A later proposal for the script, or for the same shot, replaces the earlier one: both were worked out from
    // the same project, and the later one already includes the earlier.
    const same = (tool, input) => (op) => ((['script_edit', 'script_import'].includes(tool) && ['script_edit', 'script_import'].includes(op.tool)) || op.tool === tool)
      && (['script_edit', 'script_import'].includes(tool) || (tool === 'shot_update' && op.input.shotId === input.shotId)
      || (tool === 'production_edit' && input.action === 'cut' && op.input.action === 'cut')
      || (tool === 'production_edit' && input.action === 'config' && op.input.action === 'config' && op.input.shotId === input.shotId && op.input.kind === input.kind));
    const propose = (tool, input, changes) => this.runs.withDb((db) => db.transaction(() => {
      const pending = [...state.pending.filter((op) => !same(tool, input)(op)), { tool, input, changes }];
      if (!this.runs.saveRunning(db, turn.id, outputOf({ ...state, pending }))) throw new Error('这一轮已经结束，没有提出修改');
      // A proposed shot has no id yet; the event counts, and places in the script by position only.
      this.runs.event(db, turn.id, 'changes_proposed', { tool, count: ['script_edit', 'script_import'].includes(tool) ? changes[0].edits.length : tool === 'canvas_edit' ? changes[0].summary.length : changes.length });
      state.pending = pending;
    })());
    const withdraw = (tool, input) => {
      if (!state.pending.some(same(tool, input))) return;
      this.runs.withDb((db) => db.transaction(() => {
        const pending = state.pending.filter((op) => !same(tool, input)(op));
        if (!this.runs.saveRunning(db, turn.id, outputOf({ ...state, pending }))) throw new Error('这一轮已经结束，没有撤回修改');
        this.runs.event(db, turn.id, 'changes_withdrawn', { tool });
        state.pending = pending;
      })());
    };
    return {
      createShots: (shots) => {
        const changes = preview((record) => createAgentShots(this.project, shots, record));
        // Numbered after the shots this turn already proposed, as they would be if both were applied.
        const before = state.pending.reduce((sum, op) => sum + (op.tool === 'storyboard_create' ? op.changes.length : 0), 0);
        const numbered = changes.map((change) => ({ ...change, shotNumber: `S${String(Number(change.shotNumber.slice(1)) + before).padStart(2, '0')}` }));
        propose('storyboard_create', { shots }, numbered);
        return numbered;
      },
      updateShot: (shotId, fields) => {
        const earlier = state.pending.find(same('shot_update', { shotId }));
        // A field left out (null) keeps what the earlier proposal set.
        const input = { shotId, fields: { ...earlier?.input.fields, ...Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null)) } };
        const changes = preview((record) => updateAgentShot(this.project, shotId, input.fields, record));
        if (changes) propose('shot_update', input, changes);
        else withdraw('shot_update', input);
        return changes?.[0] ?? null;
      },
      editScript: (edits) => {
        const changes = preview((record) => editAgentScript(this.project, edits, record, script));
        if (changes) propose('script_edit', { edits, baseHash: hashScript(script) }, changes);
        else withdraw('script_edit', {});
        return changes?.[0] ?? null;
      },
      importScript: ({ attachment, replaceExisting, text }) => {
        if (script.trim() && !replaceExisting) throw new Error('项目已有剧本，只有明确要求替换时才能导入附件');
        const changes = preview((record) => editAgentScript(this.project, [{ find: script, replace: text }], record, script));
        if (changes) propose('script_import', { attachment, replaceExisting, baseHash: hashScript(script), attachmentHash: hashScript(text) }, changes);
        else withdraw('script_import', {});
        return changes?.[0] ?? null;
      },
      editCanvas: (input) => {
        const earlier = state.pending.filter(op => op.tool === 'canvas_edit').at(-1)?.changes[0].after;
        const changes = preview((record) => editAgentCanvas(this.project, input, record, null, earlier));
        if (changes) propose('canvas_edit', input, changes);
        else withdraw('canvas_edit', input);
        return changes?.[0] ?? null;
      },
      editProduction: (input) => {
        const earlier = state.pending.find(same('production_edit', input));
        const changes = preview(record => editProduction(this.project, input, record, input.action === 'cut' ? null : earlier?.changes[0]));
        if (changes) propose('production_edit', input, changes);
        else withdraw('production_edit', input);
        return changes?.[0] ?? null;
      },
    };
  }

  // A confirmation card for one generation of one shot, from its current video config. Nothing is submitted
  // here; confirm() does that on the user's click. A newer card for the same shot replaces one still waiting.
  prepareGeneration(turn, input) {
    const shot = listShots(this.project).find((item) => item.id === input?.shotId);
    if (!shot) throw new Error('镜头不存在或不属于当前项目');
    const parentJobId = input.parentJobId || null;
    const kind = input.kind || 'video';
    const changeNote = parentJobId ? safeText(input.changeNote, 2000, '修改意见') : '';
    if (parentJobId) {
      const parent = this.queue().list().find((job) => job.id === parentJobId);
      if (!parent || parent.kind !== kind || (parent.shotId !== shot.id && parent.shot !== shot.shotNumber)) throw new Error('修改来源必须是这个镜头已有的同类型版本');
    }
    const workspace = readWorkspace(this.project);
    const selected = workspace.configs[workspace.configSelections[shot.id]];
    const config = kind === 'video' ? shotVideoConfig(workspace, shot.id) : selected?.shotId === shot.id && selected.kind === kind ? selected : Object.values(workspace.configs).find(config => config.shotId === shot.id && config.kind === kind);
    if (!config) throw new Error(`${shot.shotNumber} 还没有${kind === 'image' ? '图片' : '视频'}方案，先配置生成`);
    if ((config.candidateCount || 1) > 1) throw new Error('这个方案包含多候选，请绑定画布节点并用 canvas_prepare 准备选片流程');
    const jobInput = this.prepareJobInput({ kind, shot: shot.shotNumber, shotId: shot.id,
      script: workspace.descriptions[shot.id] || shot.title, prompt: config.prompt, model: config.model,
      aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds, seed: config.seed ? Number(config.seed) : null,
      configId: config.id, configRevision: config.revision, parentJobId, changeNote });
    const context = generationContext(this.project, { workspace, shot, config, parentJobId, jobInput });
    const provider = this.queue().info(kind, jobInput);
    this.queue().assertBudget?.(provider.cost);
    const scope = `${shot.shotNumber} ${shot.title} · ${parentJobId ? '按修改意见重新生成' : '生成'} 1 次`;
    const id = randomUUID();
    this.runs.withDb((db) => db.transaction(() => {
      this.runs.createCard(db, { id, threadId: turn.threadId, parentRunId: turn.id, kind: parentJobId ? 'revise' : 'generate', shotId: shot.id,
        goal: parentJobId ? changeNote : `生成 ${shot.shotNumber} ${shot.title}`, model: provider.model, revision: workspace.revision,
        input: { scope, shot: { id: shot.id, number: shot.shotNumber, title: shot.title }, context, jobInput, parameterRevision: 0,
          provider: { id: provider.id, displayName: provider.displayName, model: jobInput.model || provider.model, executionLocation: provider.executionLocation, sendsAssets: provider.sendsAssets, cost: provider.cost } } });
      this.runs.event(db, id, 'context_assembled', context);
      this.runs.event(db, id, 'confirmation_required', { shotId: shot.id, parentJobId, provider: provider.id, cost: provider.cost });
    })());
    return this.runs.get(id);
  }
}

module.exports = { AgentToolExecutor, outputOf, changeEvent, hashScript, safeText, clip, requiresCanvasWorkflow, PLUGIN_TOOL_LIMIT };

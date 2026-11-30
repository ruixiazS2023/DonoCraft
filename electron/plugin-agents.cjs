// Plugin agents reuse native transactional tools and project run records, with independent model contexts.
const { randomUUID } = require('node:crypto');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { AgentToolExecutor, outputOf } = require('./agent-tool-executor.cjs');
const { AgentMemoryCoordinator } = require('./agent-memory-coordinator.cjs');
const { readWorkspace, undoAgentChanges } = require('./workspace-store.cjs');
const { projectSnapshot } = require('./plugin-sandbox.cjs');
const { canvasSnapshot } = require('./plugin-command.cjs');
const { memorySection } = require('./agent-context.cjs');
const { reportedUsage } = require('./agent-model.cjs');
const { checkOutput } = require('./plugin-manifest.cjs');
const stateOf = () => ({
  reply: '',
  activity: [],
  changes: [],
  remembered: [],
  pending: [],
  pluginDrafts: [],
  prepared: 0,
  calls: new Map(),
});
class PluginAgents {
  constructor({ host, modelFactory, queue = () => ({ list: () => [] }), assertCreate = () => {} }) {
    Object.assign(this, { host, modelFactory, queue, assertCreate });
    this.active = new Map();
  }
  isBusy() {
    return this.active.size > 0;
  }
  catalog(sessionId) {
    this.host.assertSession(sessionId);
    this.host.refresh();
    return ['agent', 'driver'].flatMap((kind) =>
      this.host.registry.list(kind).map((e) => ({
        handle: e.handle,
        id: e.id,
        pluginId: e.pluginId,
        version: e.version,
        kind,
        title: e[kind].title,
        definition: JSON.parse(JSON.stringify({ ...e[kind], parameters: undefined, output: undefined })),
      })),
    );
  }
  runs(sessionId) {
    return new AgentRunStore(this.host.assertSession(sessionId)).list().filter((r) => r.input.plugin);
  }
  start(sessionId, handle, input, options = {}) {
    const project = this.host.assertSession(sessionId),
      entry = this.host.current(handle, sessionId);
    if (!entry.agent && !entry.driver) throw new Error('不是 Agent 或执行驱动');
    this.assertCreate();
    const runs = new AgentRunStore(project);
    if (!options.parent && runs.list().some((r) => r.status === 'running'))
      throw new Error('请先结束当前项目正在运行的 Agent');
    const task = entry.agent
      ? typeof input?.task === 'string' && input.task.trim() && input.task.length <= 16000
        ? input.task
        : null
      : entry.driver.parameters.parse(input);
    if (!task) throw new Error('请填写 16000 字以内的任务');
    const id = options.operationId || randomUUID(),
      threadId = options.parent?.threadId || randomUUID(),
      controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      this.host.instances.get(entry.pluginId).controller.signal,
      ...(options.signal ? [options.signal] : []),
    ]);
    const turn = {
      id,
      threadId,
      mode: 'agent',
      message: typeof task === 'string' ? task : JSON.stringify(task),
      controller: { signal },
    };
    const state = stateOf();
    runs.createTurn(
      {
        id,
        threadId,
        parentRunId: options.parent?.id || null,
        newThread: !options.parent,
        title: entry[entry.kind].title,
        goal: turn.message,
        revision: readWorkspace(project).revision,
        input: {
          mode: 'agent',
          plugin: { id: entry.pluginId, version: entry.version, contribution: entry.id, kind: entry.kind },
        },
        output: outputOf(state),
      },
      [],
    );
    const active = { controller, sessionId, project, entry, state, turn, runs };
    this.active.set(id, active);
    active.promise = this.execute(active, task).finally(() => this.active.delete(id));
    return { id, threadId };
  }
  async wait(id) {
    const active = this.active.get(id);
    if (active) return active.promise;
    throw new Error('任务不在当前执行进程中');
  }
  stop(sessionId, id) {
    this.host.assertSession(sessionId);
    const active = this.active.get(id);
    if (!active || active.sessionId !== sessionId) throw new Error('任务已经结束');
    active.controller.abort();
    return { id };
  }
  undo(sessionId, id) {
    const project = this.host.assertSession(sessionId),
      runs = new AgentRunStore(project),
      run = runs.get(id);
    if (!run?.input.plugin || run.parentRunId || run.status === 'running' || run.output?.undone)
      throw new Error('只能撤销已结束且未撤销的插件根任务');
    const { workspace } = undoAgentChanges(project, run.output?.changes || [], (db) => {
      if (!runs.saveEnded(db, id, { ...run.output, undone: true }, 'notUndone')) throw new Error('已撤销');
      runs.event(db, id, 'changes_undone');
    });
    return { workspace };
  }
  async execute(active, input) {
    const { project, entry, turn, state, runs } = active,
      signal = turn.controller.signal,
      definition = entry[entry.kind];
    const timer = setTimeout(() => active.controller.abort(), definition.budget.timeoutSeconds * 1000);
    const check = () => {
      if (signal.aborted) throw new Error('插件任务已停止');
      this.host.current(entry.handle, entry.sessionId);
    };
    let adapter,
      result,
      error = null;
    const children = [];
    try {
      check();
      if (entry.agent) {
        adapter = this.modelFactory();
        const executor = new AgentToolExecutor(project, {
          runs,
          memory: new AgentMemoryCoordinator(project, { runs }),
          queue: this.queue,
          prepareJobInput: (x) => x,
        });
        let calls = 0;
        const tools = executor
          .forTurn(turn, state, { snapshot: {}, workspace: readWorkspace(project) }, { tool() {}, done() {} })
          .filter((t) => definition.tools.includes(t.name))
          .map((t) => {
            const execute = async (args) => {
              check();
              if (++calls > definition.budget.toolCalls) throw new Error('工具调用预算已用完');
              const value = await t.execute(args);
              check();
              return value;
            };
            return { ...t, execute, onInvalidInput: execute };
          });
        const source = {
          task: input,
          project: definition.permissions.includes('project.read') ? projectSnapshot(project) : null,
          canvas: definition.permissions.includes('canvas.read') ? canvasSnapshot(project) : null,
          memory:
            definition.memory === 'project'
              ? memorySection(project, { message: input, focusIds: new Set() }).text
              : null,
        };
        const abort = new Promise((_, reject) => {
          if (signal.aborted) reject(new Error('已停止'));
          else signal.addEventListener('abort', () => reject(new Error('已停止')), { once: true });
        });
        const output = await Promise.race([
          adapter.converse({
            instructions:
              definition.instructions +
              (definition.outputSchema
                ? '\n最终答复必须是纯 JSON，符合：' + JSON.stringify(definition.outputSchema)
                : ''),
            input: JSON.stringify(source),
            images: [],
            tools,
            maxSteps: definition.budget.modelSteps,
            signal,
            onEvent: () => {},
            onUsage: (usage) => {
              const value = reportedUsage(usage);
              if (value && this.active.has(turn.id)) {
                state.modelUsage ||= { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
                for (const key of ['requests', 'inputTokens', 'outputTokens', 'totalTokens'])
                  state.modelUsage[key] += value[key];
                if (Number.isSafeInteger(value.cachedInputTokens))
                  state.modelUsage.cachedInputTokens =
                    (state.modelUsage.cachedInputTokens || 0) + value.cachedInputTokens;
              }
            },
          }),
          abort,
        ]);
        check();
        state.reply = String(output.reply || '');
        if (Buffer.byteLength(state.reply) > 64000)
          throw new Error('模型答复超过 64KB，已完成的修改保留，请缩小任务范围');
        result = definition.output ? checkOutput(definition, JSON.parse(state.reply)) : state.reply;
      } else {
        let calls = 0,
          busy = false;
        result = await this.host.sandbox.run(
          entry,
          input,
          definition.permissions.includes('project.read') ? projectSnapshot(project) : null,
          definition.permissions.includes('canvas.read') ? canvasSnapshot(project) : null,
          {
            signal,
            timeoutMs: definition.budget.timeoutSeconds * 1000,
            request: async (method, args) => {
              check();
              if (
                method !== 'agent.run' ||
                !args ||
                typeof args.task !== 'string' ||
                !definition.agents.includes(args.name)
              )
                throw new Error('驱动只能调用其声明的 Agent');
              if (busy) throw new Error('请顺序执行 Agent，避免并行修改冲突');
              const child = this.host.registry
                .list('agent')
                .find((e) => e.pluginId === entry.pluginId && e.agent.name === args.name);
              if (!child || child.agent.permissions.some((p) => !definition.permissions.includes(p)))
                throw new Error('子 Agent 权限超出驱动授权');
              if (++calls > definition.budget.agentCalls) throw new Error('Agent 调用预算已用完');
              busy = true;
              try {
                const started = this.start(
                  entry.sessionId,
                  child.handle,
                  { task: args.task },
                  { parent: turn, signal },
                );
                children.push(started.id);
                const ended = await this.wait(started.id);
                check();
                if (ended.status !== 'completed') throw new Error(ended.error || '子任务未完成');
                return { runId: ended.id, result: ended.output.result, usage: ended.output.modelUsage || null };
              } finally {
                busy = false;
              }
            },
          },
        );
        check();
        state.reply = JSON.stringify(result);
      }
    } catch (e) {
      error = e.message;
    } finally {
      clearTimeout(timer);
      active.controller.abort();
      // Wait for interrupted children to settle before recording the parent's complete undo history.
      await Promise.allSettled(children.map((id) => this.active.get(id)?.promise));
      for (const id of children) {
        const child = runs.get(id);
        state.changes.push(...(child.output?.changes || []));
        if (child.output?.modelUsage) {
          state.modelUsage ||= { requests: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0 };
          for (const key of ['requests', 'inputTokens', 'outputTokens', 'totalTokens'])
            state.modelUsage[key] += child.output.modelUsage[key] || 0;
        }
      }
      await adapter?.close?.().catch(() => {});
    }
    const status = error ? (signal.aborted && error.includes('停止') ? 'stopped' : 'failed') : 'completed';
    const output = { ...outputOf(state), result: result ?? null, children };
    runs.withDb((db) => {
      runs.finishTurn(db, turn.id, {
        status,
        model: adapter?.model || null,
        output,
        errorCode: error ? 'plugin' : null,
        message: error,
      });
      runs.event(db, turn.id, 'plugin_task_ended', { status, children: children.length });
    });
    return runs.get(turn.id);
  }
}
module.exports = { PluginAgents };

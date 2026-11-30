const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { AgentToolExecutor, PLUGIN_TOOL_LIMIT, requiresCanvasWorkflow } = require('./agent-tool-executor.cjs');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { AgentMemoryCoordinator } = require('./agent-memory-coordinator.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
const { initializeProject, listShots, workflowState } = require('./project-store.cjs');
const { RequestPatternStore } = require('./request-pattern-store.cjs');
const { parseManifest } = require('./plugin-manifest.cjs');
const { PluginRunError } = require('./plugin-sandbox.cjs');
const { dialoguePlugin } = require('./plugin-smoke-fixtures.cjs');
const http = require('node:http');
const { createAgentModelAdapter } = require('./agent-model.cjs');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-tools-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const runs = new AgentRunStore(project, { progress: () => null });
  const queue = { list: () => [], info: () => ({}), cancel: async () => {} };
  const requestPatterns = new RequestPatternStore(path.join(root, 'request-patterns.json'));
  const executor = new AgentToolExecutor(project, { runs, memory: new AgentMemoryCoordinator(project, { runs }), queue: () => queue, prepareJobInput: (input) => input, requestPatterns });
  const turn = (mode) => {
    const id = randomUUID();
    runs.createTurn({ id, threadId: randomUUID(), newThread: true, title: '拆镜头', goal: '拆镜头', revision: 0, input: { mode }, output: {} }, []);
    return { id, mode, message: '拆镜头', controller: new AbortController() };
  };
  const state = () => ({ reply: '', activity: [], changes: [], remembered: [], pending: [], pluginDrafts: [], prepared: 0, calls: new Map() });
  const context = { snapshot: {}, workspace: readWorkspace(project) };
  const progress = { tool() {}, done() {} };
  return { project, runs, executor, turn, state, context, progress, requestPatterns };
}

test('SDK parameter failures reach the executor and the model can repair a canvas edit', async (t) => {
  const { executor, turn, state, context, progress, runs, project } = await setup(t);
  const current = turn('ask'), turnState = state();
  const tools = executor.forTurn(current, turnState, context, progress).filter(tool => tool.name === 'canvas_edit');
  const operation = { action: 'add_node', id: 'trial-image', kind: 'image', shot: null,
    label: '测试图片', meta: '', x: 1200, y: 800 };
  const bodies = [];
  const server = http.createServer(async (request, result) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    bodies.push(JSON.parse(Buffer.concat(chunks).toString()));
    const step = bodies.length;
    const args = { operations: [step === 1 ? { ...operation, x: 'invalid' } : operation] };
    const item = step < 3
      ? { id: `fc-${step}`, type: 'function_call', status: 'completed', name: 'canvas_edit',
        call_id: `call-${step}`, arguments: JSON.stringify(args) }
      : { id: 'msg-done', type: 'message', role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: '已修正，等待应用。', annotations: [] }] };
    const response = { id: `resp-${step}`, object: 'response', created_at: 0, status: 'completed', model: 'agent-test-v1', output: [item],
      usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20,
        input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } };
    result.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.completed', response },
    ]) result.write(`data: ${JSON.stringify(event)}\n\n`);
    result.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const adapter = createAgentModelAdapter({ providerId: 'openai', apiKey: 'local-test-key',
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'agent-test-v1' });
  t.after(() => adapter.close());
  const output = await adapter.converse({ instructions: '修改画布', input: '添加一张图片', tools,
    maxSteps: 3, signal: current.controller.signal });
  assert.equal(output.reply, '已修正，等待应用。');
  const failure = bodies[1].input.find(item => item.type === 'function_call_output');
  assert.equal(JSON.parse(failure.output).status, 'failed');
  assert.match(JSON.parse(failure.output).error, /operations.0.x/);
  assert.deepEqual(turnState.activity.map(item => item.status), ['failed', 'completed']);
  assert.equal(turnState.pending.length, 1);
  assert.deepEqual(turnState.activity.at(-1).nodeIds, [operation.id]);
  assert.deepEqual(runs.get(current.id).events.find(event => event.type === 'tool_completed').payload.context.nodeIds, [operation.id]);
  assert.ok(!require('./project-store.cjs').workflowState(project).nodes.some(node => node.id === operation.id), 'ask proposal stays unapplied');
  assert.deepEqual(runs.get(current.id).events.filter(event => event.type.startsWith('tool_')).map(event => event.type),
    ['tool_started', 'tool_failed', 'tool_started', 'tool_completed']);
});

test('each permission mode is offered its tools: plan only looks (and notes), ask cannot cancel', async (t) => {
  const { executor, turn, state, context, progress } = await setup(t);
  const names = (mode) => executor.forTurn(turn(mode), state(), context, progress).map((tool) => tool.name);
  const auto = names('auto');
  assert.ok(auto.includes('generation_cancel') && auto.includes('storyboard_create'));
  assert.ok(!names('ask').includes('generation_cancel'));
  assert.ok(names('ask').includes('storyboard_create'));
  assert.deepEqual(names('plan').filter((name) => !['plugin_read', 'camera_movements_read', 'conversation_read', 'voices_read', 'generation_services_read', 'project_overview', 'script_read', 'script_entities_read', 'shot_read', 'canvas_read', 'generation_status', 'video_export_status', 'version_compare', 'continuity_check', 'need_note'].includes(name)), []);
  assert.ok(!names('plan').includes('video_export_prepare'));
  assert.ok(names('plan').includes('need_note') && names('ask').includes('need_note'));
});

test('explicit canvas execution requests cannot expose or use single-node generation', async (t) => {
  const { executor, turn, state, context, progress } = await setup(t);
  assert.equal(requiresCanvasWorkflow('请把镜头接好流程，通过画布执行并生成'), true);
  assert.equal(requiresCanvasWorkflow('按剧本做一小段视频，保持 2D 画风'), true);
  assert.equal(requiresCanvasWorkflow('请制作这个镜头并准备确认卡'), true);
  assert.equal(requiresCanvasWorkflow('请直接生成一个单镜头视频，不走画布'), false);
  assert.equal(requiresCanvasWorkflow('单独生成这张图片'), false);
  assert.equal(requiresCanvasWorkflow('请制作这个镜头并准备确认卡', { type: 'shot', id: randomUUID() }), true);
  assert.equal(requiresCanvasWorkflow('请制作这个镜头的修改版', { type: 'shot', id: randomUUID(), jobId: randomUUID() }), false);
  const canvasTurn = turn('auto');
  canvasTurn.message = '请把镜头接好流程，通过画布执行并生成';
  const offered = executor.forTurn(canvasTurn, state(), context, progress).map(tool => tool.name);
  assert.ok(offered.includes('canvas_prepare'));
  assert.ok(!offered.includes('generation_prepare'));
  const defaultCanvasTurn = turn('auto');
  defaultCanvasTurn.message = '按剧本做一小段视频，保持 2D 画风';
  const defaultOffered = executor.forTurn(defaultCanvasTurn, state(), context, progress).map(tool => tool.name);
  assert.ok(defaultOffered.includes('canvas_prepare'));
  assert.ok(!defaultOffered.includes('generation_prepare'));
  const directTurn = turn('auto');
  directTurn.message = '请直接生成一个单镜头视频，不走画布';
  const direct = executor.forTurn(directTurn, state(), context, progress).map(tool => tool.name);
  assert.ok(direct.includes('generation_prepare'));
});

test('need_note counts one kind of request per turn on this machine; the category stays out of the events', async (t) => {
  const { runs, executor, turn, state, context, progress, requestPatterns } = await setup(t);
  for (let index = 0; index < 3; index += 1) {
    const current = turn('plan');
    const tools = executor.forTurn(current, state(), context, progress);
    const noted = JSON.parse(await tools.find((tool) => tool.name === 'need_note').execute({ category: '检查对白长度' }));
    assert.deepEqual([noted.status, noted.data.count, noted.data.repeated], ['completed', index + 1, index === 2]);
    const again = JSON.parse(await tools.find((tool) => tool.name === 'need_note').execute({ category: '检查格式' }));
    assert.match(again.error, /已经记过/);
    assert.ok(!JSON.stringify(runs.get(current.id).events).includes('对白'), 'no category text in events');
  }
  assert.deepEqual(requestPatterns.list().map((item) => [item.category, item.count]), [['检查对白长度', 3]]);

  const without = new AgentToolExecutor(executor.project, { runs, memory: executor.memory, queue: executor.queue, prepareJobInput: executor.prepareJobInput });
  const failed = JSON.parse(await without.forTurn(turn('auto'), state(), context, progress).find((tool) => tool.name === 'need_note').execute({ category: '检查格式' }));
  assert.deepEqual([failed.code, /不可用/.test(failed.error)], ['unavailable', true]);
});

test('a call shows as activity and is logged; a failure goes back to the model as data; an ask write is only proposed', async (t) => {
  const { runs, executor, turn, state, context, progress, project } = await setup(t);
  const current = turn('ask');
  const turnState = state();
  const tools = executor.forTurn(current, turnState, context, progress);
  const run = (name, args) => tools.find((tool) => tool.name === name).execute(args);

  const failed = JSON.parse(await run('shot_update', { shotId: 'x' }));
  assert.equal(failed.status, 'failed');
  assert.match(turnState.activity[0].label, /没有成功：参数不符合要求/);

  const proposed = JSON.parse(await run('storyboard_create', { summary: '雨夜车站', shots: [{ title: '站台远景', description: '雨夜车站', prompt: '雨夜车站远景', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null }] }));
  assert.equal(proposed.status, 'completed');
  assert.equal(turnState.pending.length, 1);
  assert.equal(turnState.changes.length, 0);
  assert.deepEqual(listShots(project), [], 'nothing reaches the project');
  const recorded = runs.get(current.id).events;
  for (const entry of turnState.activity) {
    assert.match(entry.callId, /^[0-9a-f-]{36}$/);
    const pair = recorded.filter(event => event.payload.callId === entry.callId);
    assert.equal(pair.length, 2);
    assert.equal(pair[0].payload.title, entry.tool === 'shot_update' ? '修改镜头' : '新建镜头');
    assert.equal(pair[1].payload.tool, entry.tool);
    assert.ok(pair[1].payload.elapsedMs >= 0);
  }
  assert.deepEqual(recorded.find(event => event.type === 'tool_started' && event.payload.tool === 'storyboard_create').payload.context, { count: 1 });
  assert.ok(!JSON.stringify(recorded).includes('雨夜'), 'events never copy arguments or operation labels');
  const events = runs.get(current.id).events.map((event) => event.type);
  assert.deepEqual(events, ['tool_started', 'tool_failed', 'tool_started', 'changes_proposed', 'tool_completed']);

  current.controller.abort();
  await assert.rejects(run('project_overview', {}), /已经停止/);
});

test('重复失败有分类与恢复动作，第三次不执行，修正参数和状态变化仍可继续', async t => {
  const { executor, turn, state, progress, runs, project } = await setup(t);
  const current = turn('auto'), output = state();
  let executions = 0;
  const { z } = require('zod');
  const tool = { name: 'test_read', title: '检查测试', version: 1, effect: 'read',
    parameters: z.object({ value: z.number() }), label: () => '已检查', execute: ({ value }) => {
      executions++;
      if (value === 1) throw Object.assign(new Error('临时读取失败'), { code: 'ETIMEDOUT' });
      return { status: 'completed', data: value };
    } };
  const call = args => executor.call(current, output, tool, args, progress).then(JSON.parse);
  const invalid = await call({ value: 'x' });
  assert.deepEqual([invalid.code, invalid.nextAction, invalid.retryable], ['invalid_arguments', 'correct_arguments', false]);
  for (let index = 0; index < 2; index++) {
    const failed = await call({ value: 1 });
    assert.deepEqual([failed.code, failed.nextAction, failed.retryable], ['temporary_failure', 'retry_once', true]);
  }
  const blocked = await call({ value: 1 });
  assert.deepEqual([blocked.code, blocked.nextAction, blocked.retryable], ['repeated_failure', 'change_strategy', false]);
  assert.equal(executions, 2);
  assert.equal((await call({ value: 2 })).status, 'completed');
  const { writeWorkspace } = require('./workspace-store.cjs');
  writeWorkspace(project, { ...readWorkspace(project), script: '状态改变' });
  assert.equal((await call({ value: 1 })).code, 'temporary_failure');
  assert.equal(executions, 4);
  assert.ok(runs.get(current.id).events.some(event => event.type === 'tool_failed' && event.payload.code === 'repeated_failure'));
  assert.ok(!JSON.stringify(runs.get(current.id).events).includes('状态改变'));
});

test('对象缺失建议先读取，不误报成功且不阻止无关工作', async t => {
  const { executor, turn, state, context, progress } = await setup(t);
  const tools = executor.forTurn(turn('auto'), state(), context, progress);
  const call = (name, args) => tools.find(tool => tool.name === name).execute(args).then(JSON.parse);
  const missing = await call('shot_read', { shot: 'S99' });
  assert.deepEqual([missing.code, missing.nextAction], ['not_found', 'read_available_objects']);
  assert.equal((await call('project_overview', {})).status, 'completed');
});

test('预算、范围、待应用和状态冲突返回不同恢复动作，未知故障不建议盲目重试', async t => {
  const { executor, turn, state, progress } = await setup(t);
  const current = turn('auto'), output = state();
  const { z } = require('zod');
  const cases = [
    ['预算额度不足', 'budget_blocked', 'explain_blocker'],
    ['修改超出了当前镜头范围', 'scope_denied', 'explain_blocker'],
    ['本轮修改尚未应用', 'pending_changes', 'wait_for_application'],
    ['剧本已变化，请重新读取', 'state_conflict', 'read_current_state'],
    ['无法完成本次操作', 'execution_failed', 'inspect_state'],
  ];
  const tool = { name: 'test_failure', title: '检查失败', version: 1, effect: 'read',
    parameters: z.object({ index: z.number() }), label: () => '', execute: ({ index }) => { throw new Error(cases[index][0]); } };
  for (const [index, [, code, nextAction]] of cases.entries()) {
    const result = JSON.parse(await executor.call(current, output, tool, { index }, progress));
    assert.deepEqual([result.code, result.nextAction, result.retryable], [code, nextAction, false]);
  }
});

test('enabled plugin tools are offered in every mode as read-only tools; a call names the plugin, never its output', async (t) => {
  const { runs, executor, turn, state, context, progress, project } = await setup(t);
  const { manifest, code } = dialoguePlugin();
  const [tool] = parseManifest(manifest).tools;
  let enabled = [{ pluginId: 'local.dialogue-check', pluginName: '对白长度检查', version: '0.1.0', tool, code }];
  const calls = [];
  executor.plugins = {
    tools: () => enabled,
    run: async (entry, input, current) => {
      calls.push([entry.tool.name, input, current === project]);
      if (input.maxCharacters === 99) throw new PluginRunError('插件运行超过 10 秒，已停止');
      return { checked: 2, limit: input.maxCharacters, long: [{ line: '甲：秘密台词', characters: 5 }] };
    },
  };
  const offered = (mode) => executor.forTurn(turn(mode), state(), context, progress);
  for (const mode of ['auto', 'ask', 'plan']) assert.ok(offered(mode).some((item) => item.name === 'plugin_3757cb4eabd20fd5_dialogue_length_check'), mode);
  const described = offered('auto').find((item) => item.name === 'plugin_3757cb4eabd20fd5_dialogue_length_check');
  assert.match(described.description, /^（本地插件「对白长度检查」v0\.1\.0，只读）/);

  const current = turn('plan');
  const turnState = state();
  const run = (args) => executor.forTurn(current, turnState, context, progress).find((item) => item.name === 'plugin_3757cb4eabd20fd5_dialogue_length_check').execute(args);
  assert.deepEqual(JSON.parse(await run({ maxCharacters: 4 })), { status: 'completed', data: { checked: 2, limit: 4, long: [{ line: '甲：秘密台词', characters: 5 }] } });
  assert.deepEqual(calls, [['dialogue_length_check', { maxCharacters: 4 }, true]]);
  assert.equal(turnState.activity[0].label, '检查对白长度完成');
  const failed = JSON.parse(await run({ maxCharacters: 99 }));
  assert.deepEqual([failed.status, failed.error], ['failed', '插件运行超过 10 秒，已停止']);
  assert.match(JSON.parse(await run({ maxCharacters: 'x' })).error, /参数不符合要求/);
  assert.equal(calls.length, 2, 'bad input never reaches the sandbox');
  const events = runs.get(current.id).events.filter((event) => event.type !== 'tool_started');
  assert.deepEqual(events.map((event) => [event.type, event.payload.plugin]), [
    ['tool_completed', { id: 'local.dialogue-check', version: '0.1.0' }], ['tool_failed', { id: 'local.dialogue-check', version: '0.1.0' }], ['tool_failed', { id: 'local.dialogue-check', version: '0.1.0' }]]);
  assert.ok(!JSON.stringify(runs.get(current.id).events).includes('秘密'), 'plugin output stays out of the events');
  const pluginStart = runs.get(current.id).events.find(event => event.type === 'tool_started');
  assert.equal(pluginStart.payload.title, '检查对白长度');
  assert.deepEqual(pluginStart.payload.plugin, { id: 'local.dialogue-check', version: '0.1.0' });
  assert.deepEqual(pluginStart.payload.context, {}, 'arbitrary plugin parameters are not logged');

  const cached = executor.forTurn(current, turnState, context, progress).find((item) => item.name === 'plugin_3757cb4eabd20fd5_dialogue_length_check');
  enabled = [];
  const disabled = JSON.parse(await cached.execute({ maxCharacters: 4 }));
  assert.deepEqual([disabled.status, disabled.code], ['failed', 'unavailable']);
  enabled = [{ pluginId: 'local.dialogue-check', pluginName: '对白长度检查', version: '0.2.0', tool, code }];
  const switched = JSON.parse(await cached.execute({ maxCharacters: 4 }));
  assert.deepEqual([switched.status, switched.code], ['failed', 'unavailable']);
  assert.equal(calls.length, 2, 'a cached tool never reaches the sandbox after disable or version switch');

  // A name taken by a core tool or an earlier plugin is left out, and at most eight are offered.
  const named = (name) => ({ ...enabled[0], tool: { ...tool, name } });
  enabled = [named('dialogue_length_check'), named('dialogue_length_check'), ...Array.from({ length: 10 }, (_, index) => named(`extra_check_${index}`))];
  const pluginNames = (tools) => tools.filter((item) => item.name.startsWith('plugin_') && !['plugin_draft', 'plugin_read'].includes(item.name)).map((item) => item.name);
  const plugins = pluginNames(offered('auto'));
  assert.equal(plugins.length, PLUGIN_TOOL_LIMIT);
  assert.equal(new Set(plugins).size, plugins.length);
  enabled = [];
  assert.deepEqual(pluginNames(offered('auto')), [], 'a disabled plugin is no longer offered');
  executor.plugins = { tools: () => { throw new Error('state.json 损坏'); }, run: async () => null };
  assert.ok(offered('auto').some((item) => item.name === 'project_overview'), 'an unreadable plugin store does not break the turn');
});

test('plugin_draft drafts outside the project in auto and ask, never plan; only the version and its test count are logged', async (t) => {
  const { runs, executor, turn, state, context, progress, project } = await setup(t);
  const names = (mode) => executor.forTurn(turn(mode), state(), context, progress).map((tool) => tool.name);
  executor.plugins = { tools: () => [], run: async () => null };
  const unavailable = JSON.parse(await executor.forTurn(turn('auto'), state(), context, progress).find((tool) => tool.name === 'plugin_draft').execute({ manifest: '{}', files: '{"index.js":"x"}' }));
  assert.deepEqual([unavailable.code, /不可用/.test(unavailable.error)], ['unavailable', true]);

  const drafted = [];
  executor.plugins.draft = async (manifest, code) => {
    drafted.push([manifest.id, code]);
    return { plugin: { id: manifest.id, name: '对白长度检查', version: manifest.version, status: 'tested', previous: null, test: { passed: 1, total: 1 } },
      examples: [{ example: 0, tool: 'dialogue_length_check', passed: true, error: null }] };
  };
  assert.ok(names('auto').includes('plugin_draft') && names('ask').includes('plugin_draft'));
  assert.ok(!names('plan').includes('plugin_draft'));

  const current = turn('ask');
  const turnState = state();
  const run = (args) => executor.forTurn(current, turnState, context, progress).find((tool) => tool.name === 'plugin_draft').execute(args);
  const { manifest, code } = dialoguePlugin();
  const result = JSON.parse(await run({ manifest: JSON.stringify(manifest), files: JSON.stringify({ 'index.js': code }) }));
  assert.deepEqual([result.status, result.data.status, result.data.passed, result.data.total], ['completed', 'tested', 1, 1]);
  assert.match(result.data.note, /不要说已经安装/);
  assert.deepEqual(turnState.pluginDrafts, [{ id: 'local.dialogue-check', version: '0.1.0' }]);
  assert.deepEqual(runs.get(current.id).output.pluginDrafts, [{ id: 'local.dialogue-check', version: '0.1.0' }]);
  assert.equal(turnState.activity[0].label, '起草了插件「对白长度检查」v0.1.0：测试 1/1 通过，等你安装');
  assert.match(JSON.parse(await run({ manifest: '{不是 JSON', files: JSON.stringify({ 'index.js': code }) })).error, /不是有效的 JSON/);
  assert.equal(drafted.length, 1);
  const logged = runs.get(current.id).events.find((event) => event.type === 'plugin_drafted');
  assert.deepEqual(logged.payload, { id: 'local.dialogue-check', version: '0.1.0', passed: 1, total: 1 });
  assert.ok(!JSON.stringify(runs.get(current.id).events).includes('donocraft.tool'), 'the code stays out of the events');
  assert.deepEqual(listShots(project), [], 'nothing reaches the project');
});


test('operation metadata names canonical shots and script ranges without storing content', async (t) => {
  const { project, executor, runs, turn, state, context, progress } = await setup(t);
  const current = turn('auto');
  const turnState = state();
  const tools = executor.forTurn(current, turnState, context, progress);
  const run = (name, input) => tools.find(tool => tool.name === name).execute(input);
  await run('storyboard_create', { summary: '私人摘要', shots: [{ title: '私人镜头', description: '私人描述', prompt: '私人提示', aspectRatio: '16:9', durationSeconds: 4, scriptQuote: null }] });
  const shot = listShots(project)[0];
  await run('shot_read', { shot: shot.id });
  await run('script_edit', { edits: [{ find: '', replace: '私人文字'.repeat(8) }] });
  await run('script_read', { start: 0, length: 20 });
  await run('script_read', { start: 20, length: 100 });
  const events = runs.get(current.id).events;
  assert.deepEqual(events.find(event => event.type === 'tool_started' && event.payload.tool === 'shot_read').payload.context, { shots: [shot.shotNumber] });
  assert.deepEqual(events.find(event => event.type === 'tool_started' && event.payload.tool === 'script_read').payload.context, { scriptRange: { start: 0, end: 20 } });
  assert.deepEqual(events.filter(event => event.type === 'tool_started' && event.payload.tool === 'script_read')[1].payload.context, { scriptRange: { start: 20, end: 32 } });
  assert.ok(!JSON.stringify(events).includes('私人'));
});

test('明确配置失败立即换策略，读状态和移动节点不能解锁原样重试，修正参数仍可继续', async t => {
  const { executor, turn, state, context, progress, project } = await setup(t);
  const current = turn('auto'), output = state();
  const tools = executor.forTurn(current, output, context, progress);
  const call = (name, args) => tools.find(tool => tool.name === name).execute(args).then(JSON.parse);
  const add = (id, kind) => ({ action: 'add_node', id, kind, shot: null, label: id, meta: '', x: 500, y: 500 });
  await call('canvas_edit', { operations: [add('bad-video', 'video'), add('plain-image', 'image')] });
  const draft = { prompt: '动画天文台', model: '', aspectRatio: '16:9', durationSeconds: 8 };
  const wrong = { operations: [{ action: 'configure_asset', id: 'bad-video', draft }] };
  const failed = await call('canvas_edit', wrong);
  assert.deepEqual([failed.code, failed.retryable, failed.nextAction], ['invalid_arguments', false, 'correct_arguments']);
  assert.match(failed.error, /镜头节点应修改对应生成配置/);
  await call('canvas_read', {});
  await call('canvas_edit', { operations: [{ action: 'arrange', positions: [{ id: 'bad-video', x: 1000, y: 1000 }] }] });
  const blocked = await call('canvas_edit', wrong);
  assert.equal(blocked.code, 'repeated_failure');
  assert.equal(blocked.nextAction, 'change_strategy');
  assert.equal((await call('canvas_edit', { operations: [{ action: 'configure_asset', id: 'plain-image', draft }] })).status, 'completed');
  assert.equal(workflowState(project).nodes.find(node => node.id === 'plain-image').data.generationDraft.prompt, draft.prompt);
});

test('配置所需资料真正补齐后，同参数可以重新执行', async t => {
  const { executor, turn, state, context, progress, project } = await setup(t);
  const tools = executor.forTurn(turn('auto'), state(), context, progress);
  const call = args => tools.find(tool => tool.name === 'canvas_edit').execute(args).then(JSON.parse);
  await call({ operations: [{ action: 'add_node', id: 'portrait', kind: 'image', shot: null, label: '林遥', meta: '', x: 500, y: 500 }] });
  const args = { operations: [{ action: 'configure_asset', id: 'portrait', draft: {
    prompt: '林遥正面', model: '', aspectRatio: '16:9', durationSeconds: 8, assetTarget: { entityId: 'lin', view: 'front' } } }] };
  assert.equal((await call(args)).code, 'invalid_arguments');
  assert.equal((await call(args)).code, 'repeated_failure');
  require('./workspace-store.cjs').writeWorkspace(project, { ...readWorkspace(project), script: '林遥在天文台。' });
  require('./agent-production-store.cjs').editProduction(project, { action: 'entities', entities: [{ id: 'lin', type: 'character', name: '林遥', description: '年轻女研究员', sourceQuote: '林遥', shotIds: [] }] });
  assert.equal((await call(args)).status, 'completed');
});

test('未绑定分组的局部序号在共用入口只读，读取或继续不能解锁，明确确认后限制到该镜头', async t => {
  const { createAgentShots, writeWorkspace } = require('./workspace-store.cjs');
  const { executor, turn, state, context, progress, project } = await setup(t);
  const { changes } = createAgentShots(project, ['走近桌面', '抽出展开报告'].map(title => ({ title, description: title, prompt: title, aspectRatio: '16:9', durationSeconds: 6 })));
  const ws = readWorkspace(project);
  writeWorkspace(project, { ...ws, activeShotId: changes[1].shotId, activeConfigId: changes[1].configId });
  for (const mode of ['auto', 'ask']) {
    const current = turn(mode), output = state();
    current.message = '桌面报告这段的第一个镜头，改名为发现报告';
    const tools = () => Object.fromEntries(executor.forTurn(current, output, { ...context, workspace: readWorkspace(project) }, progress).map(tool => [tool.name, tool]));
    const read = JSON.parse(await tools().project_overview.execute({}));
    assert.equal(read.data.targetResolution.status, 'needs_clarification');
    for (const [name, args] of [
      ['shot_update', { shot: 'S02', title: '猜测目标', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null }],
      ['canvas_edit', { operations: [{ action: 'add_node', id: 'bypass', kind: 'image', shot: null, label: '绕路', meta: '', x: 0, y: 0 }] }],
      ['canvas_prepare', { shot: 'S02', nodeId: null }], ['generation_prepare', {}], ['storyboard_create', {}],
    ]) assert.equal(JSON.parse(await tools()[name].execute(args)).code, 'scope_ambiguous', name);
    assert.equal(output.pending.length, 0); assert.equal(output.changes.length, 0); assert.equal(output.prepared, 0);
    current.steering = [{ text: '继续，按你想的做' }];
    assert.equal(JSON.parse(await tools().canvas_prepare.execute({ shot: 'S02', nodeId: null })).code, 'scope_ambiguous');
    current.steering.push({ text: '我指的是S01，走近桌面' });
    const edit = shot => ({ shot, title: '走近桌面｜发现报告' + mode, description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
    assert.equal(JSON.parse(await tools().shot_update.execute(edit('S02'))).status, 'failed');
    assert.equal(JSON.parse(await tools().shot_update.execute(edit('S01'))).status, 'completed');
    assert.equal(listShots(project)[1].title, '抽出展开报告');
    assert.ok(mode === 'ask' ? output.pending.length === 1 : output.changes.length === 1);
  }
});

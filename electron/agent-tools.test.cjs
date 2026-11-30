const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createAgentTools, runTool, describeTool, explicitMemoryRequest, ToolUnavailableError, resolveShot, PREPARE_LIMIT, SCRIPT_READ_LIMIT } = require('./agent-tools.cjs');
const { initializeProject } = require('./project-store.cjs');
const { AgentRunStore } = require('./agent-run-store.cjs');
const conversation = require('./agent-conversation.cjs');
const { readSettings, saveSettings } = require('./playbook-store.cjs');
const { readWorkspace, writeWorkspace, createAgentShots, updateAgentShot } = require('./workspace-store.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-agent-tools-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, 'project'));
  const prepared = [];
  const remembered = [];
  const jobs = [];
  const host = {
    project,
    threadId: 't',
    jobs: () => jobs,
    createShots: (shots) => createAgentShots(project, shots).changes,
    updateShot: (shotId, changes) => updateAgentShot(project, shotId, changes)?.change || null,
    cancelJob: async (jobId) => { const job = jobs.find((item) => item.id === jobId); job.status = job.remote ? 'reconciling' : 'cancelled'; return job; },
    prepareGeneration: (input) => { const card = { id: `card-${prepared.length + 1}`, input: { provider: { cost: { mode: 'none' } } } }; prepared.push(input); return card; },
    preparedCount: () => prepared.length,
    remember: (item) => { remembered.push(item); return item.text === '失败' ? null : { text: item.text, existing: false }; },
    userMemory: true,
    explicitMemory: true,
    noteNeed: (category) => ({ category, count: 1, repeated: false }),
  };
  const tools = Object.fromEntries(createAgentTools(host).map((tool) => [tool.name, tool]));
  return { project, host, tools, prepared, remembered, jobs };
}
const shot = (title) => ({ title, description: `${title}描述`, prompt: `${title}提示词`, aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null });

test('当前方案分区拒绝遗漏公共素材与审核的局部整理范围', async t => {
  const { tools } = await fixture(t);
  for (const scope of [{ shots: ['S01'], nodeIds: null }, { shots: null, nodeIds: ['node'] }]) {
    await assert.rejects(runTool(tools.canvas_arrange, { ...scope, storyOrder: null, currentShots: ['S01'] }), /分区必须整理全图/);
  }
});

test('conversation_read recovers a long draft through bounded pages without crossing threads or restoring cleared memory', async (t) => {
  const { project, host, tools } = await fixture(t);
  const runs = new AgentRunStore(project, { progress: () => null });
  const reply = `六镜草案\n${'画面细节\n'.repeat(1400)}结尾停手`;
  const runId = randomUUID();
  runs.createTurn({ id: runId, threadId: 't', newThread: true, title: '草案', goal: '只给方案', revision: 0,
    input: { mode: 'plan' }, output: {} }, []);
  runs.withDb(db => runs.finishTurn(db, runId, { status: 'completed', model: 'test', output: { reply }, errorCode: null, message: null }));
  const id = conversation.recordMessage(project, { threadId: 't', runId, role: 'agent', text: reply });
  assert.ok(conversation.conversationBlock(conversation.recentConversation(project, 't')).includes('结尾停手'));
  const list = await runTool(tools.conversation_read, { messageId: null, start: 0 });
  assert.equal(list.data.messages[0].id, id);
  assert.equal(list.data.messages[0].characters, reply.length);
  assert.equal(list.data.messages[0].source, 'stored_message');
  assert.equal(list.data.messages[0].text.length, 160);
  const first = (await runTool(tools.conversation_read, { messageId: id, start: 0 })).data.messages[0];
  const second = (await runTool(tools.conversation_read, { messageId: id, start: first.end })).data.messages[0];
  assert.equal(first.text.length, 6000);
  assert.equal(first.truncated, true);
  assert.equal(second.truncated, false);
  assert.equal(first.text + second.text, reply);
  host.threadId = 'other';
  assert.deepEqual((await runTool(tools.conversation_read, { messageId: id, start: 0 })).data.messages, []);
  host.threadId = 't';
  conversation.clearConversation(project, 't');
  assert.deepEqual((await runTool(tools.conversation_read, { messageId: id, start: 0 })).data.messages, []);
  assert.equal(runs.get(runId).output.reply, reply, 'visible archive remains but is no longer available as conversation memory');
});

test('conversation_read reads stored bodies and cannot follow a run from another thread', async (t) => {
  const { project, tools } = await fixture(t);
  const runs = new AgentRunStore(project, { progress: () => null });
  runs.createTurn({ id: 'other-draft', threadId: 'other', newThread: true, title: '另一对话', goal: '草案', revision: 0, input: {}, output: {} }, []);
  runs.withDb(db => runs.finishTurn(db, 'other-draft', { status: 'completed', model: 'test', output: { reply: '其他对话正文' }, errorCode: null, message: null }));
  const id = conversation.recordMessage(project, { threadId: 't', runId: 'other-draft', role: 'agent', text: '当前保存的摘要' });
  const row = (await runTool(tools.conversation_read, { messageId: id, start: 0 })).data.messages[0];
  assert.equal(row.source, 'stored_message');
  assert.equal(row.text, '当前保存的摘要');
  assert.deepEqual((await runTool(tools.conversation_read, { messageId: id + 1, start: 0 })).data.messages, []);
});

test('按镜头读取画布可找回大图末尾节点，并核对实际绑定配置', async t => {
  const { project, host, tools } = await fixture(t);
  const changes = host.createShots([shot('其他镜头'), shot('目标镜头')]);
  const [otherId, targetId] = changes.map(change => change.shotId);
  const workspace = readWorkspace(project);
  const configId = workspace.configSelections[targetId];
  const graph = { nodes: Array.from({ length: 30 }, (_, index) => ({ id: `other-${index}`, shotId: otherId,
    position: { x: index * 400, y: 0 }, data: { kind: 'video', label: '其他镜头', meta: '说明'.repeat(200), configId: null } })), edges: [] };
  graph.nodes.push({ id: 'target', shotId: targetId, position: { x: 0, y: 600 }, data: { kind: 'video', label: '目标', meta: '', configId } });
  graph.edges.push({ source: 'other-0', target: 'target' }, { source: 'other-0', target: 'other-1' });
  host.canvas = () => graph;
  host.productionState = () => ({ assets: [{ id: 'other-asset', shots: [otherId] }, { id: 'target-asset', shots: [targetId] }],
    nodes: graph.nodes.map(node => ({ nodeId: node.id })), waiting: [{ runId: 'waiting', nodes: [{ nodeId: 'target' }, { nodeId: 'other-0' }] }] });
  host.workflowRuns = () => [{ input: '大段历史'.repeat(5000) }];
  const all = await runTool(tools.canvas_read, {});
  assert.equal(all.data.purpose, 'layout');
  assert.equal(all.data.nodes.length, 31);
  assert.equal(all.data.nodes.at(-1).id, 'target');
  assert.equal(all.data.edges.length, 2);
  assert.equal(all.data.shots.find(shot => shot.id === targetId).title, '目标镜头');
  assert.ok(JSON.stringify(all).length < 12000, '布局回读不带长说明或运行历史，保留全部节点与连接');
  assert.ok(JSON.stringify(await runTool(tools.canvas_read, { purpose: 'production' })).length > 12000);
  const result = await runTool(tools.canvas_read, { shot: 'S02' });
  assert.equal(result.data.nodes.length, 1);
  assert.equal(result.data.nodes[0].id, 'target');
  assert.deepEqual(result.data.nodes[0].config, workspace.configs[configId]);
  assert.deepEqual(result.data.edges.map(edge => edge.target), ['target']);
  assert.deepEqual(result.data.production.nodes, [{ nodeId: 'target' }]);
  assert.deepEqual(result.data.production.assets.map(asset => asset.id), ['target-asset']);
  assert.deepEqual(result.data.production.waiting[0].nodes, [{ nodeId: 'target' }]);
  assert.deepEqual(result.data.imageAssets, []);
  assert.deepEqual(result.data.runs, []);
  assert.ok(JSON.stringify(result).length < 12000);
  graph.nodes.at(-1).data.configId = null;
  assert.equal((await runTool(tools.canvas_read, { shot: targetId })).data.nodes[0].config, null);
  await assert.rejects(runTool(tools.canvas_read, { shot: 'S99' }), /镜头/);
});

test('逐镜读取可发现跨镜采用图片的有效版本，直接配置真实素材连线而不重新生成来源', async t => {
  const { project, host, tools, prepared } = await fixture(t);
  const [sourceId, targetId] = host.createShots([shot('走到桌边'), shot('展开文件')]).map(change => change.shotId);
  const { AssetReferenceLibrary } = require('./asset-reference-library.cjs');
  const imported = await new AssetReferenceLibrary(project).importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference' });
  const asset = imported.assets[0], versionId = asset.latestVersion.id;
  const { openDatabase, workflowState, saveWorkflow } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [
    { id: 'source-image', type: 'media', shotId: sourceId, position: { x: 0, y: 0 }, data: { kind: 'image', label: '来源首帧', configId: null } },
    { id: 'target-image', type: 'media', shotId: targetId, position: { x: 400, y: 0 }, data: { kind: 'image', label: '后续首帧', configId: null } },
  ], edges: [] });
  const jobId = randomUUID(), artifactId = randomUUID(), now = new Date().toISOString();
  const db = openDatabase(project.rootPath);
  try {
    db.prepare(`INSERT INTO generation_jobs (id, project_id, shot_id, node_id, status, idempotency_key, selected_at, created_at, updated_at)
      VALUES (?, ?, ?, 'source-image', 'succeeded', ?, ?, ?, ?)`).run(jobId, project.id, sourceId, jobId, now, now, now);
    db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type, size_bytes, sha256, metadata_json, created_at)
      VALUES (?, ?, ?, ?, 'image', 'generated', 'exports/adopted.png', 'image/png', 1, ?, ?, ?)`).run(artifactId, project.id, sourceId, jobId,
      'a'.repeat(64), JSON.stringify({ continuityAsset: { assetId: asset.id, versionId } }), now);
  } finally { db.close(); }
  host.canvas = () => workflowState(project);
  const result = await runTool(tools.canvas_read, { shot: 'S02' });
  assert.deepEqual(result.data.nodes.map(node => node.id), ['target-image'], '镜头详情仍限定目标');
  const reference = result.data.imageAssets.find(item => item.versionId === versionId);
  assert.deepEqual(reference, { assetId: asset.id, name: asset.name, versionId, version: 1,
    artifactId, sourceShotId: sourceId, jobId, sourceNodeId: 'source-image', selected: 1 });
  require('./agent-production-store.cjs').editProduction(project, { action: 'config', shotId: targetId, kind: 'image',
    canvasNodeId: 'target-image', prompt: '保持同一个桌面，展开文件', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '',
    referenceVersionIds: [reference.versionId], referenceRoles: { [reference.versionId]: 'reference_image' } });
  const graph = workflowState(project), source = graph.nodes.find(node => node.data.referenceVersionId === versionId);
  assert.ok(source && graph.edges.some(edge => edge.source === source.id && edge.target === 'target-image'));
  assert.ok(!graph.edges.some(edge => edge.source === 'source-image'), '不连接两个生成图片节点');
  assert.equal(prepared.length, 0, '读取与配置不提交生成');
  assert.equal((await runTool(tools.canvas_read, { shot: 'S01' })).data.imageAssets.find(item => item.versionId === versionId).selected, 1);
});

test('every tool declares what it may touch; generation and canvas execution only prepare paid confirmation cards', async (t) => {
  const { tools } = await fixture(t);
  assert.deepEqual(Object.fromEntries(Object.values(tools).map((tool) => [tool.name, tool.effect])), {
    camera_movements_read: 'read', conversation_read: 'read', project_overview: 'read', script_read: 'read', shot_read: 'read', canvas_read: 'read', canvas_edit: 'write', storyboard_create: 'write', shot_update: 'write', script_edit: 'write', script_import: 'write',
    generation_prepare: 'paid', generation_status: 'read', version_compare: 'read', continuity_check: 'read', generation_cancel: 'stop', memory_remember: 'write', need_note: 'note', plugin_read: 'read', plugin_draft: 'write',
    generation_configure: 'write', cut_set: 'write', script_entities_read: 'read', script_entities_write: 'write', reference_bind: 'write', asset_reference_bind: 'write', canvas_prepare: 'paid',
    video_export_prepare: 'prepare', video_export_status: 'read',
    voices_read: 'read', generation_services_read: 'read',
    canvas_arrange: 'write',
  });
});

test('every tool declares a title, version, how it is undone and whether spending waits for the user', async (t) => {
  const { tools } = await fixture(t);
  for (const tool of Object.values(tools)) {
    const meta = describeTool(tool);
    assert.ok(meta.title && meta.version >= 1, tool.name);
    assert.equal(meta.undo === null, ['read', 'stop', 'note'].includes(tool.effect), `${tool.name}: only reads, stops and notes have no undo`);
    assert.equal(meta.cost, tool.effect === 'paid' ? 'confirm' : 'none', tool.name);
  }
  assert.deepEqual(describeTool(tools.generation_prepare), { name: 'generation_prepare', title: '准备生成', version: 1, effect: 'paid', undo: 'card', cost: 'confirm' });
});

test('write and paid calls replay within a turn until something is written; reads always run; unavailable calls say why', async (t) => {
  const { host, tools, prepared, remembered } = await fixture(t);
  const calls = new Map();
  const first = await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] }, calls);
  const again = await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] }, calls);
  assert.deepEqual([again.replayed, again.data], [true, first.data]);
  assert.equal((await runTool(tools.project_overview, {}, calls)).data.shotCount, 1, 'the repeat created nothing');
  assert.equal((await runTool(tools.project_overview, {}, calls)).replayed, undefined);

  const prepare = { shot: 'S01', parentJobId: null, changeNote: null };
  await runTool(tools.generation_prepare, prepare, calls);
  assert.equal((await runTool(tools.generation_prepare, prepare, calls)).replayed, true);
  assert.equal(prepared.length, 1);
  // A write in between: the same call may now mean something else, so it runs again.
  await runTool(tools.shot_update, { shot: 'S01', title: null, description: null, prompt: '慢推', aspectRatio: null, durationSeconds: null, scriptQuote: null }, calls);
  assert.equal((await runTool(tools.generation_prepare, prepare, calls)).replayed, undefined);
  assert.equal(prepared.length, 2);
  // Without a call record nothing is replayed.
  await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] });
  assert.equal((await runTool(tools.project_overview, {})).data.shotCount, 2);

  host.userMemory = false;
  const unavailable = runTool(tools.memory_remember, { scope: 'user', text: '我习惯竖屏', replaces: null }, calls);
  await assert.rejects(unavailable, (error) => error instanceof ToolUnavailableError && /只能记本项目的约定/.test(error.message));
  await runTool(tools.memory_remember, { scope: 'project', text: '夜景保持冷色', replaces: null }, calls);
  assert.deepEqual(remembered.map((item) => item.scope), ['project']);
});

test('shots resolve by number in either form or by id; an unknown one is a clear error', async (t) => {
  const { project, tools } = await fixture(t);
  await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台'), shot('人物')] });
  const second = resolveShot(project, 'S02');
  assert.equal(resolveShot(project, 's2').id, second.id);
  assert.equal(resolveShot(project, '2').id, second.id);
  assert.equal(resolveShot(project, second.id).shotNumber, 'S02');
  assert.throws(() => resolveShot(project, 'S09'), /没有找到镜头 S09/);
});

test('overview, script reading and shot reading return bounded project data', async (t) => {
  const { project, tools, jobs } = await fixture(t);
  writeWorkspace(project, { ...readWorkspace(project), script: `  ${'雨'.repeat(SCRIPT_READ_LIMIT + 100)}  ` });
  const empty = await runTool(tools.project_overview, {});
  assert.deepEqual([empty.data.scriptCharacters, empty.data.shotCount, empty.data.shots], [SCRIPT_READ_LIMIT + 100, 0, []]);

  const created = await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] });
  assert.deepEqual(created.data.shots.map((item) => [item.number, item.title]), [['S01', '站台']]);
  assert.equal(tools.storyboard_create.label({}, created), '新建了 1 个镜头：「站台」');
  jobs.push({ id: 'job-1', kind: 'video', shot: 'S01', shotId: created.data.shots[0].id, status: 'failed', createdAt: 't', error: 'x'.repeat(300) });
  const overview = await runTool(tools.project_overview, {});
  assert.deepEqual(overview.data.shots[0].video, { prompt: '站台提示词', aspectRatio: '16:9', durationSeconds: 6 });
  assert.deepEqual(overview.data.shots[0].latest, { id: 'job-1', status: 'failed' });

  const read = await runTool(tools.script_read, { start: SCRIPT_READ_LIMIT, length: 500 });
  assert.deepEqual([read.data.total, read.data.start, read.data.end, read.data.text.length], [SCRIPT_READ_LIMIT + 100, SCRIPT_READ_LIMIT, SCRIPT_READ_LIMIT + 100, 100]);
  await assert.rejects(runTool(tools.script_read, { start: 0, length: SCRIPT_READ_LIMIT + 1 }));

  const detail = await runTool(tools.shot_read, { shot: 's1' });
  assert.equal(detail.data.description, '站台描述');
  assert.equal(detail.data.versions[0].error.length, 201, 'errors are clipped before they reach the model');
  assert.equal(tools.shot_read.label({}, detail), '查看了「站台」');
});

test('arguments are checked before a tool runs; shot_update reports what changed', async (t) => {
  const { tools } = await fixture(t);
  await assert.rejects(runTool(tools.storyboard_create, { summary: '空', shots: [] }));
  await assert.rejects(runTool(tools.storyboard_create, { summary: '坏', shots: [{ ...shot('站台'), durationSeconds: 60 }] }));
  await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] });
  const none = { title: null, description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null };
  const updated = await runTool(tools.shot_update, { shot: 'S01', ...none, durationSeconds: 8, prompt: '慢推' });
  assert.deepEqual(updated.data, { number: 'S01', title: '站台', changed: true, fields: ['提示词', '时长'] });
  assert.equal(tools.shot_update.label({}, updated), '修改了「站台」的提示词、时长');
  const same = await runTool(tools.shot_update, { shot: 'S01', ...none, durationSeconds: 8 });
  assert.equal(same.data.changed, false);
  assert.equal(tools.shot_update.label({}, same), '「站台」没有需要修改的地方');
  await assert.rejects(runTool(tools.shot_update, { shot: 'S01', ...none }), /没有要修改的字段/);
});

test('generation_prepare waits for the user and stops at the per-turn limit; status reports an unknown remote state', async (t) => {
  const { tools, prepared, jobs } = await fixture(t);
  await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台')] });
  for (let index = 0; index < PREPARE_LIMIT; index += 1) {
    const result = await runTool(tools.generation_prepare, { shot: 'S01', parentJobId: null, changeNote: null });
    assert.equal(result.status, 'waiting');
    assert.match(result.data.note, /还没有生成/);
  }
  await assert.rejects(runTool(tools.generation_prepare, { shot: 'S01', parentJobId: null, changeNote: null }), new RegExp(`已经准备了 ${PREPARE_LIMIT} 张`));
  assert.equal(prepared.length, PREPARE_LIMIT);

  jobs.push({ id: 'job-1', kind: 'video', shot: 'S01', status: 'reconciling', createdAt: 't' });
  assert.equal((await runTool(tools.generation_status, { jobId: 'job-1', shot: null })).status, 'unknown');
  assert.equal((await runTool(tools.generation_status, { jobId: null, shot: null })).data.versions.length, 1);
  await assert.rejects(runTool(tools.generation_status, { jobId: 'job-9', shot: null }), /没有找到这个版本/);
});

test('only the user\'s own words make a memory explicit; without them no preference and no correction is written', async (t) => {
  for (const message of ['记住：主角叫林夏', '以后夜景都用冷色', '以后所有镜头一律 9:16', '我习惯竖屏', '从现在起用中文字幕', '每次都保留片尾']) assert.ok(explicitMemoryRequest(message), message);
  for (const message of ['这一镜改成冷色', '以后再说', '把 S02 调慢一点', '', null]) assert.ok(!explicitMemoryRequest(message), String(message));

  const { host, tools, remembered } = await fixture(t);
  host.explicitMemory = false;
  await assert.rejects(runTool(tools.memory_remember, { scope: 'user', text: '喜欢竖屏', replaces: null }),
    (error) => error instanceof ToolUnavailableError && /没有明确要求长期记住/.test(error.message));
  await assert.rejects(runTool(tools.memory_remember, { scope: 'project', text: '夜景改暖色', replaces: 'M1' }),
    (error) => error instanceof ToolUnavailableError && /不能改写已有的记忆/.test(error.message));
  assert.deepEqual(remembered, []);
  host.remember = (item) => ({ text: item.text, existing: false, via: 'learned' });
  const inferred = await runTool(tools.memory_remember, { scope: 'project', text: '夜景保持冷色', replaces: null });
  assert.equal(inferred.data.via, 'learned');
  assert.equal(tools.memory_remember.label({}, inferred), '从你的要求中记下（可撤销）：夜景保持冷色');
});

test('memory_remember passes scope and replacement through and fails when nothing was written', async (t) => {
  const { tools, remembered } = await fixture(t);
  const result = await runTool(tools.memory_remember, { scope: 'project', text: '夜景保持冷色', replaces: 'M1' });
  assert.deepEqual(result.data, { text: '夜景保持冷色', existing: false, via: 'remember' });
  assert.deepEqual(remembered[0], { scope: 'project', text: '夜景保持冷色', replaces: 'M1' });
  await assert.rejects(runTool(tools.memory_remember, { scope: 'user', text: '失败', replaces: null }), /没能记下来/);
  await assert.rejects(runTool(tools.memory_remember, { scope: 'team', text: '不行', replaces: null }));
});

test('generation_cancel stops an unfinished version, reports an unconfirmed remote cancel as unknown and refuses a finished one', async (t) => {
  const { tools, jobs } = await fixture(t);
  jobs.push({ id: 'job-1', kind: 'video', shot: 'S01', status: 'queued', createdAt: 't' },
    { id: 'job-2', kind: 'video', shot: 'S02', status: 'running', remote: true, createdAt: 't' },
    { id: 'job-3', kind: 'video', shot: 'S03', status: 'succeeded', createdAt: 't' });
  const local = await runTool(tools.generation_cancel, { jobId: 'job-1' });
  assert.deepEqual([local.status, local.data.status], ['completed', 'cancelled']);
  assert.equal(tools.generation_cancel.label({}, local), '取消了 S01 的生成');
  const remote = await runTool(tools.generation_cancel, { jobId: 'job-2' });
  assert.deepEqual([remote.status, remote.data.status], ['unknown', 'reconciling']);
  assert.match(remote.data.note, /不会重新提交/);
  assert.equal(tools.generation_cancel.label({}, remote), '已请求取消 S02，远端还在确认');
  await assert.rejects(runTool(tools.generation_cancel, { jobId: 'job-3' }), /已经生成完成，不需要取消/);
  await assert.rejects(runTool(tools.generation_cancel, { jobId: 'job-9' }), /没有找到这个版本/);
});

test('version_compare lists what differs between two versions and how they are related', async (t) => {
  const { tools, jobs } = await fixture(t);
  const created = await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台'), shot('人物')] });
  const [s1] = created.data.shots;
  const job = (id, createdAt, extra = {}) => ({ id, kind: 'video', shot: 'S01', shotId: s1.id, status: 'succeeded', createdAt, prompt: '站台提示词', model: 'seedance', aspectRatio: '16:9', durationSeconds: 6, seed: null, parentJobId: null, ...extra });
  jobs.push(job('job-4', '4', { parentJobId: 'job-3', prompt: '站台慢推', durationSeconds: 8, changeNote: '更慢' }), job('job-3', '3', { parentJobId: 'job-1', prompt: '站台慢推', durationSeconds: 8, changeNote: '推进慢一点', selected: true }),
    job('job-2', '2', { seed: 7 }), job('job-1', '1'));

  const latest = await runTool(tools.version_compare, { shot: 'S01', a: null, b: null });
  assert.deepEqual([latest.data.a.id, latest.data.b.id, latest.data.lineage, latest.data.differences], ['job-3', 'job-4', 'b_from_a', []]);
  assert.equal(latest.data.b.changeNote, '更慢');
  assert.equal(tools.version_compare.label({ shot: 'S01' }, latest), '对比了「站台」的两个版本');

  const across = await runTool(tools.version_compare, { shot: 'S01', a: 'job-1', b: 'job-4' });
  assert.equal(across.data.lineage, 'b_descends_from_a');
  assert.deepEqual([across.data.a.number, across.data.b.number], [1, 4]);
  assert.deepEqual(across.data.differences.map((item) => item.field), ['提示词', '时长']);
  const direct = await runTool(tools.version_compare, { shot: 'S01', a: 'job-1', b: 'job-3' });
  assert.deepEqual(direct.data.differences, [{ field: '提示词', a: '站台提示词', b: '站台慢推' }, { field: '时长', a: 6, b: 8 }]);
  assert.equal(direct.data.b.selected, true);
  const sideways = await runTool(tools.version_compare, { shot: 'S01', a: 'job-2', b: 'job-3' });
  assert.equal(sideways.data.lineage, 'unrelated');
  assert.deepEqual(sideways.data.differences.map((item) => item.field), ['提示词', '时长', '种子']);
  assert.equal((await runTool(tools.version_compare, { shot: 'S01', a: 'job-4', b: 'job-1' })).data.lineage, 'a_descends_from_b');
  // Without a parent the latest is compared with the one before it.
  assert.deepEqual((await runTool(tools.version_compare, { shot: 'S01', a: null, b: 'job-2' })).data.a.id, 'job-1');

  await assert.rejects(runTool(tools.version_compare, { shot: 'S01', a: 'job-9', b: null }), /S01 没有这个版本/);
  await assert.rejects(runTool(tools.version_compare, { shot: 'S02', a: null, b: null }), /S02 还没有生成过版本/);
  jobs.push({ ...job('job-5', '5'), shot: 'S02', shotId: created.data.shots[1].id });
  await assert.rejects(runTool(tools.version_compare, { shot: 'S02', a: null, b: null }), /只有一个版本/);
});

test('continuity_check reports gaps between shots and the project settings to judge against', async (t) => {
  const { project, tools } = await fixture(t);
  await assert.rejects(runTool(tools.continuity_check, { shots: null }), /还没有镜头/);
  await runTool(tools.storyboard_create, { summary: '雨夜', shots: [shot('站台'), shot('人物'), { ...shot('列车'), aspectRatio: '9:16', durationSeconds: 16 }, shot('背影')] });

  const clean = await runTool(tools.continuity_check, { shots: ['S01', 's2'] });
  assert.deepEqual([clean.data.checked, clean.data.findings, clean.data.settings], [2, [], null]);
  assert.equal(tools.continuity_check.label({}, clean), '检查了 2 个镜头的连续性，参数上没有发现问题');

  const values = { visualStyle: '胶片颗粒', colorPalette: '', mood: '', cameraLanguage: '', continuityRules: '主角始终穿红色雨衣' };
  saveSettings(project, { scope: 'project', expectedRevision: readSettings(project).project.revision, values });
  const all = await runTool(tools.continuity_check, { shots: null });
  assert.deepEqual(all.data.findings, [
    { kind: 'aspect_ratio', shots: ['S03'], detail: '画幅是 9:16，多数镜头是 16:9' },
    { kind: 'duration', shots: ['S03'], detail: '时长 16 秒，多数镜头在 6 秒左右' },
  ]);
  assert.deepEqual(all.data.timing, { plannedShots: 4, totalGenerationSeconds: 34, durations: [6, 6, 16, 6], uniformDuration: false });
  const equal = await runTool(tools.continuity_check, { shots: ['S01', 'S02', 'S04'] });
  assert.deepEqual(equal.data.timing, { plannedShots: 3, totalGenerationSeconds: 18, durations: [6, 6, 6], uniformDuration: true });
  assert.deepEqual(equal.data.findings, [], 'equal durations inform creative review but are not automatically a defect');
  assert.match(equal.data.note, /不是剪辑时间线/);
  assert.deepEqual(all.data.settings, { revision: 1, values: { 视觉风格: '胶片颗粒', 连续性规则: '主角始终穿红色雨衣' } });
  assert.deepEqual(all.data.shots.map((row) => row.number), ['S01', 'S02', 'S03', 'S04']);
  assert.equal(all.data.shots[0].description, '站台描述');
  assert.equal(tools.continuity_check.label({}, all), '检查了 4 个镜头的连续性，发现 2 处需要留意');
  // Repeated and unordered refs are checked once, in shot order.
  assert.deepEqual((await runTool(tools.continuity_check, { shots: ['S03', 'S01', 's1'] })).data.shots.map((row) => row.number), ['S01', 'S03']);
  await assert.rejects(runTool(tools.continuity_check, { shots: ['S09'] }), /没有找到镜头 S09/);

  const s4 = resolveShot(project, 'S04').id;
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, descriptions: { ...workspace.descriptions, [s4]: '' } });
  assert.deepEqual((await runTool(tools.continuity_check, { shots: ['S01', 'S04'] })).data.findings,
    [{ kind: 'missing_description', shots: ['S04'], detail: '没有镜头描述' }]);
});

test('故事板标注由现有镜头只读工具按需读取，项目总览仅标注存在且不提交任务', async t => {
  const { project, tools, prepared } = await fixture(t);
  const created = createAgentShots(project, [shot('故事板')]);
  const id = created.changes[0].shotId, notes = { framing: '特写', camera: '固定', action: '握紧钥匙', dialogue: '', connection: '切到人物反应' };
  writeWorkspace(project, { ...readWorkspace(project), storyboardNotes: { [id]: notes }, currentCut: [id] });
  const before = JSON.stringify(readWorkspace(project));
  const overview = (await runTool(tools.project_overview, {})).data;
  assert.equal(overview.shots[0].hasStoryboardNotes, true); assert.deepEqual(overview.currentCut, [id]);
  assert.deepEqual((await runTool(tools.shot_read, { shot: 'S01' })).data.storyboardNotes, notes);
  assert.equal(JSON.stringify(readWorkspace(project)), before); assert.equal(prepared.length, 0);
});


test('运镜只读工具与界面共用描述，不产生配置或生成副作用', async t => {
  const { project, tools, prepared } = await fixture(t);
  const before = readWorkspace(project);
  for (const language of ['zh-CN', 'en']) {
    const result = await runTool(tools.camera_movements_read, { language });
    const expected = require('../shared/camera-movements.cjs').cameraMovements;
    assert.equal(result.data.movements.length, 8);
    assert.deepEqual(result.data.movements, expected.map(item => ({ id: item.id, name: language === 'en' ? item.en : item.name, prompt: language === 'en' ? item.english : item.prompt })));
    assert.equal(new Set(result.data.movements.map(item => item.id)).size, 8);
  }
  await assert.rejects(runTool(tools.camera_movements_read, { language: 'bad' }));
  assert.deepEqual(readWorkspace(project), before);
  assert.equal(prepared.length, 0);
});

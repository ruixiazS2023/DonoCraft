const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { initializeProject, listShots, openDatabase, saveWorkflow } = require('./project-store.cjs');
const { createAgentShots, readWorkspace, writeWorkspace, undoAgentChanges } = require('./workspace-store.cjs');
const { editProduction } = require('./agent-production-store.cjs');
const { continuityState } = require('./continuity-store.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { AssetReferenceLibrary } = require('./asset-reference-library.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { defineProvider } = require('./generation-provider.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { setTimeout: delay } = require('node:timers/promises');

const fixtureCleanup = new WeakMap();
const shot = { title: '雨夜站台', description: '林夏拿着车票', prompt: '雨夜，林夏在站台等候', aspectRatio: '16:9', durationSeconds: 4, scriptQuote: null };

test('新方案应用同步复用节点标题和时长，预览与整轮撤销一致，保留旧素材', async t => {
  const project = await fixture(t), [first, other] = listShots(project);
  const { workflowState } = require('./project-store.cjs');
  const beforeWorkspace = readWorkspace(project), configId = beforeWorkspace.configSelections[first.id];
  const [referenceVersionId] = await referenceAssets(project);
  saveWorkflow(project, { nodes: [
    ...['image', 'video', 'audio'].map((kind, i) => ({ id: kind, type: 'media', shotId: first.id, position: { x: i * 400, y: 0 },
      data: { kind, label: `旧方案｜${kind}4秒`, configId: kind === 'video' ? configId : null, status: '待运行' } })),
    { id: 'old-material', type: 'media', shotId: first.id, position: { x: 0, y: 500 }, data: { kind: 'image', label: '旧首帧素材', referenceVersionId, configId: null, status: '素材' } },
    { id: 'other', type: 'media', shotId: other.id, position: { x: 400, y: 500 }, data: { kind: 'video', label: '另一镜头', configId: null, status: '待配置' } },
  ], edges: [] });
  const before = workflowState(project);
  const { runtime, queue, seen, progress } = await runtimeFor(t, project, async call => {
    assert.equal((await call('shot_read', { shot: first.shotNumber })).status, 'completed');
    assert.equal((await call('canvas_read', { shot: first.shotNumber })).status, 'completed');
    assert.equal((await call('shot_update', { shot: first.shotNumber, title: '展开车票寻找线索', description: '抽出并展开车票', prompt: '抽出并展开车票', aspectRatio: null, durationSeconds: 12, scriptQuote: null })).status, 'completed');
    for (const kind of ['image', 'video']) assert.equal((await call('generation_configure', { ...config(first.id, kind), shot: first.shotNumber,
      canvasNodeId: kind, durationSeconds: 12, prompt: kind === 'image' ? '手握车票页角尚未展开' : '抽出并展开车票' })).status, 'completed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  assert.deepEqual(workflowState(project), before);
  const preview = require('../app/lib/agent-workspace-state.ts').canvasProposal(turn);
  assert.ok(preview, '镜头标题同步与制作配置不能冲突而使预览消失');
  assert.equal(preview.after.nodes.find(node => node.id === 'video').data.label, '展开车票寻找线索｜视频 · 12秒');
  assert.ok(progress.some(state => state.activity.some(item => item.status === 'running' && item.label.includes('「雨夜站台」'))));
  assert.ok(turn.output.activity.some(item => item.label === '查看了「雨夜站台」'));
  assert.ok(turn.output.activity.some(item => item.label === '查看了「雨夜站台」的画布'));
  assert.ok(!JSON.stringify(turn.events).includes('雨夜站台'), '低敏操作事件仍不写入项目正文和标题');
  runtime.applyTurn(turn.id);
  const applied = workflowState(project);
  assert.equal(applied.nodes.length, before.nodes.length, '复用原节点而非另加一套');
  assert.equal(applied.nodes.find(node => node.id === 'video').data.label, '展开车票寻找线索｜视频 · 12秒');
  assert.equal(applied.nodes.find(node => node.id === 'image').data.label, '展开车票寻找线索｜首帧');
  assert.equal(applied.nodes.find(node => node.id === 'audio').data.label, '展开车票寻找线索｜配音');
  assert.deepEqual(applied.nodes.find(node => node.id === 'old-material'), before.nodes.find(node => node.id === 'old-material'));
  assert.deepEqual(applied.nodes.find(node => node.id === 'other'), before.nodes.find(node => node.id === 'other'));
  assert.equal(seen.length + queue.list().length, 0, '应用方案没有生成媒体');
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
  assert.equal(listShots(project)[0].title, first.title);
  assert.equal(readWorkspace(project).configs[configId].prompt, beforeWorkspace.configs[configId].prompt);
  assert.equal(readWorkspace(project).configs[configId].durationSeconds, 4);
});

test('提出方案后手动改节点名称拒绝整轮应用，手工改名和时长编辑也同步标题', async t => {
  const project = await fixture(t), [first] = listShots(project);
  const { workflowState } = require('./project-store.cjs');
  const { renameShot } = require('./workspace-store.cjs');
  const beforeWorkspace = readWorkspace(project), configId = beforeWorkspace.configSelections[first.id];
  saveWorkflow(project, { nodes: [{ id: 'video', type: 'media', shotId: first.id, position: { x: 0, y: 0 },
    data: { kind: 'video', label: '旧4秒', configId, status: '待运行' } }], edges: [] });
  const { runtime } = await runtimeFor(t, project, async call => {
    await call('shot_update', { shot: first.shotNumber, title: '新标题', description: null, prompt: null, aspectRatio: null, durationSeconds: 12, scriptQuote: null });
  });
  const turn = await send(runtime, { mode: 'ask' });
  const manual = workflowState(project); manual.nodes[0].data.label = '用户刚改的节点'; saveWorkflow(project, manual);
  assert.throws(() => runtime.applyTurn(turn.id), /节点标题在提出修改后又被改过/);
  assert.equal(listShots(project)[0].title, first.title);
  assert.equal(readWorkspace(project).configs[configId].durationSeconds, 4);
  assert.equal(workflowState(project).nodes[0].data.label, '用户刚改的节点');
  renameShot(project, first.id, '用户的新镜头');
  assert.equal(workflowState(project).nodes[0].data.label, '用户的新镜头｜视频 · 4秒');
  const ws = readWorkspace(project); ws.configs[configId].durationSeconds = 10; writeWorkspace(project, ws);
  assert.equal(workflowState(project).nodes[0].data.label, '用户的新镜头｜视频 · 10秒');
});
const config = (shotId, kind = 'image') => ({ action: 'config', shotId, kind, prompt: '林夏手持车票，站台雨夜', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '' });
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-production-'));
  const cleanup = [];
  t.after(async () => {
    for (const stop of cleanup.toReversed()) await stop();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const project = await initializeProject(root);
  fixtureCleanup.set(project, cleanup);
  createAgentShots(project, [shot, { ...shot, title: '车票特写' }]);
  writeWorkspace(project, { ...readWorkspace(project), script: '# 第一集\n## 站台\n林夏拿着车票，站在雨夜的站台上。\n她抬头望向远处。' });
  return project;
}
async function runtimeFor(t, project, script) {
  const seen = [];
  const progress = [];
  const providers = ['image', 'video'].map(kind => defineProvider({ id: `fixture-${kind}`, displayName: kind, model: `fixture-${kind}`, sourceType: 'generated',
    executionLocation: 'local', realGeneration: true, sendsAssets: true, kinds: [kind], cost: { mode: 'none' },
    run: async (input, context) => {
      seen.push(input);
      const id = randomUUID(), bytes = Buffer.from(kind), relative = `exports/${id}.${kind === 'image' ? 'png' : 'mp4'}`;
      await fs.mkdir(path.dirname(path.join(project.rootPath, relative)), { recursive: true });
      await fs.writeFile(path.join(project.rootPath, relative), bytes);
      const db = openDatabase(project.rootPath);
      try { db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, 'generated', ?, ?, 16, 9, ?, ?, ?, '{}', ?)`)
        .run(id, project.id, input.shotId, context.job.id, kind, relative, kind === 'image' ? 'image/png' : 'video/mp4', kind === 'video' ? 4 : null, bytes.length, createHash('sha256').update(bytes).digest('hex'), new Date().toISOString()); } finally { db.close(); }
      return { state: 'succeeded', artifactId: id };
    } }));
  const queue = new JobQueue(project, { providers });
  const workflow = new WorkflowRunner(project, queue, { intervalMs: 10 });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, workflow, onProgress: (_id, snapshot) => { if (snapshot) progress.push(snapshot); }, prepareJobInput: input => ({ ...input, assetRefs: continuityState(project, input.shotId).references }),
    modelFactory: () => ({ model: 'fixture', converse: async ({ tools, input }) => {
      const call = async (name, args) => JSON.parse(await tools.find(tool => tool.name === name).execute(args));
      return { reply: await script(call, input) || '已准备' };
    } }) });
  fixtureCleanup.get(project).push(async () => {
    runtime.stopAll(); workflow.stop(); queue.stop();
    await until(() => !queue.isExecuting());
    await runtime.turn?.promise;
  });
  return { runtime, queue, workflow, seen, progress };
}
async function send(runtime, input) { const sent = await runtime.send({ text: '执行制作', threadId: null, ...input }); await runtime.turn?.promise; return runtime.get(sent.run.id); }
async function until(check) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) { const value = check(); if (value) return value; await delay(10); }
  assert.fail('未达到目标状态');
}

async function referenceAssets(project) {
  const library = new AssetReferenceLibrary(project);
  return (await library.importAssets(Array(3).fill(path.join(__dirname, 'fixtures/reference.png')), { type: 'reference' })).assets.map(asset => asset.latestVersion.id);
}

async function batchFixture(t, price = null) {
  const project = await fixture(t);
  createAgentShots(project, [{ ...shot, title: '第三个首帧' }]);
  const shots = listShots(project), [referenceVersionId] = await referenceAssets(project);
  saveWorkflow(project, { nodes: shots.map((item, index) => ({ id: `batch-image-${index}`, type: 'media', shotId: item.id,
    position: { x: index * 400, y: 0 }, data: { kind: 'image', label: item.title, configId: null, status: '待配置' } })), edges: [] });
  for (const [index, item] of shots.entries()) editProduction(project, { ...config(item.id), canvasNodeId: `batch-image-${index}`,
    referenceVersionIds: [referenceVersionId], referenceRoles: { [referenceVersionId]: 'reference_image' } });
  const setup = await runtimeFor(t, project, async call => {
    for (let index = 0; index < 3; index++) assert.equal((await call('canvas_prepare', { shot: null, nodeId: `batch-image-${index}` })).status, 'waiting');
  });
  if (price) {
    const info = setup.queue.info.bind(setup.queue);
    setup.queue.info = (...args) => ({ ...info(...args), cost: price });
  }
  await send(setup.runtime);
  const cards = setup.runtime.list().filter(run => run.kind === 'workflow').sort((a, b) => a.input.workflow.nodeId.localeCompare(b.input.workflow.nodeId));
  return { project, ...setup, cards, requests: cards.map(card => ({ id: card.id })) };
}

test('同轮三个单节点首帧一次确认只运行已确认节点，共享参考去重，重按不重复生成', async t => {
  const { runtime, queue, workflow, seen, cards, requests } = await batchFixture(t);
  assert.equal(cards.length, 3);
  assert.equal(queue.list().length, 0);
  const result = await runtime.processBatch('confirm', requests);
  assert.deepEqual(result, { processed: cards.map(card => card.id), failures: [] });
  assert.equal(workflow.list().length, 1);
  const run = workflow.list()[0];
  assert.equal(run.nodes.length, 4, 'three generators and one shared asset');
  assert.ok(cards.every(card => runtime.get(card.id).linkedJobId === run.id));
  await until(() => seen.length === 3);
  assert.deepEqual(seen.map(input => input.nodeId).sort(), ['batch-image-0', 'batch-image-1', 'batch-image-2']);
  assert.ok(seen.every(input => input.assetRefs.length === 1));
  await assert.rejects(runtime.processBatch('confirm', requests), /尚未确认/);
  assert.equal(queue.list().length, 3);
});

test('批量首帧确认在任一卡过期时整批不提交，全部作废不生成媒体', async t => {
  const { project, runtime, queue, workflow, cards, requests } = await batchFixture(t);
  const current = readWorkspace(project), configId = require('./project-store.cjs').workflowState(project).nodes.find(node => node.id === 'batch-image-1').data.configId;
  writeWorkspace(project, { ...current, configs: { ...current.configs, [configId]: { ...current.configs[configId], prompt: '用户修改了提示词' } } });
  await assert.rejects(runtime.processBatch('confirm', requests), /已变化/);
  assert.equal(queue.list().length, 0);
  assert.equal(workflow.list().length, 0);
  assert.ok(cards.every(card => runtime.get(card.id).status === 'awaiting_confirmation'));
  assert.deepEqual(await runtime.processBatch('void', requests), { processed: cards.map(card => card.id), failures: [] });
  assert.ok(cards.every(card => runtime.get(card.id).status === 'cancelled'));
  assert.equal(queue.list().length, 0);
});

test('批量确认拒绝重复、跨轮次、全图流程和报价变动，不留下部分任务', async t => {
  const { runtime, queue, workflow, requests } = await batchFixture(t);
  await assert.rejects(runtime.processBatch('confirm', [requests[0], requests[0]]), /参数无效/);
  await send(runtime);
  const newer = runtime.list().filter(run => run.kind === 'workflow' && run.status === 'awaiting_confirmation');
  await assert.rejects(runtime.processBatch('confirm', [requests[0], { id: newer[0].id }]), /尚未确认/);
  runtime.modelFactory = () => ({ model: 'fixture', converse: async ({ tools }) => {
    await tools.find(tool => tool.name === 'canvas_prepare').execute({ shot: null, nodeId: null });
    return { reply: '已准备' };
  } });
  await send(runtime);
  const whole = runtime.list().find(run => run.kind === 'workflow' && run.input.workflow.scope === 'all');
  await assert.rejects(runtime.processBatch('confirm', [{ id: whole.id }, { id: newer[0].id }]), /尚未确认/);
  const info = queue.info.bind(queue);
  queue.info = (...args) => ({ ...info(...args), cost: { mode: 'unknown', amount: null, currency: null } });
  await assert.rejects(runtime.processBatch('confirm', newer.map(card => ({ id: card.id }))), /配置已变化/);
  assert.equal(queue.list().length, 0);
  assert.equal(workflow.list().length, 0);
});

test('批量首帧费用按整批预算拦截，确认记录失败回滚全部流程及卡片', async t => {
  const { runtime, queue, workflow, cards, requests } = await batchFixture(t, { mode: 'estimated', amount: 2, currency: 'CNY' });
  queue.saveSettings({ concurrency: 2, outstandingBudget: 5, currency: 'CNY' });
  await assert.rejects(runtime.processBatch('confirm', requests), /预算上限/);
  assert.equal(queue.list().length, 0);
  assert.equal(workflow.list().length, 0);
  assert.ok(cards.every(card => runtime.get(card.id).status === 'awaiting_confirmation'));
  queue.saveSettings({ concurrency: 2, outstandingBudget: 6, currency: 'CNY' });
  const submit = runtime.runs.submitCard.bind(runtime.runs);
  runtime.runs.submitCard = (db, id, ...args) => {
    if (id === cards[1].id) throw new Error('模拟确认记录失败');
    return submit(db, id, ...args);
  };
  await assert.rejects(runtime.processBatch('confirm', requests), /确认记录失败/);
  assert.equal(queue.list().length, 0);
  assert.equal(workflow.list().length, 0);
  assert.ok(cards.every(card => runtime.get(card.id).status === 'awaiting_confirmation'));
  runtime.runs.submitCard = submit;
  await runtime.processBatch('confirm', requests);
  assert.equal(queue.list().length, 3);
});

test('智能体已有批量确认卡也受持久累计预算约束，不足时零流程、零任务、零账目', async t => {
  const { runtime, queue, workflow, cards, requests } = await batchFixture(t, { mode: 'estimated', amount: 2, currency: 'CNY' });
  queue.saveSettings({ concurrency: 2, outstandingBudget: null, cumulativeBudget: 5, currency: 'CNY' });
  await assert.rejects(runtime.processBatch('confirm', requests), /累计生成预算不足/);
  assert.equal(queue.list().length, 0); assert.equal(workflow.list().length, 0);
  assert.equal(queue.settings().cumulative.total, 0);
  assert.ok(cards.every(card => runtime.get(card.id).status === 'awaiting_confirmation'));
  queue.saveSettings({ concurrency: 2, outstandingBudget: null, cumulativeBudget: 6, currency: 'CNY' });
  await runtime.processBatch('confirm', requests);
  assert.equal(queue.settings().cumulative.total, 6);
});

test('独立卡批量确认使用各自参数版本，失败项保留且成功项不重试', async t => {
  const project = await fixture(t);
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    for (const number of ['S01', 'S02']) await call('generation_prepare', { shot: number, kind: 'video', parentJobId: null, changeNote: null });
  });
  await send(runtime);
  const cards = runtime.list().filter(run => run.kind === 'generate');
  const result = await runtime.processBatch('confirm', cards.map((card, index) => ({ id: card.id, expectedRevision: index ? 100 : card.input.parameterRevision })));
  assert.deepEqual(result.processed, [cards[0].id]);
  assert.equal(result.failures[0].id, cards[1].id);
  assert.match(result.failures[0].error, /参数已变化/);
  assert.equal(queue.list().length, 1);
  assert.equal(runtime.get(cards[1].id).status, 'awaiting_confirmation');
  await assert.rejects(runtime.processBatch('confirm', cards.map(card => ({ id: card.id, expectedRevision: 0 }))), /尚未确认/);
  assert.equal(queue.list().length, 1);
});

test('Dono 同轮配置多镜参考并自动补齐真实连线，确认前不写入，应用和撤销覆盖素材及连线', async t => {
  const project = await fixture(t), shots = listShots(project), [character, scene] = await referenceAssets(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: shots.map((shot, i) => ({ id: `image-${i}`, type: 'media', shotId: shot.id,
    position: { x: 400, y: i * 500 }, data: { kind: 'image', label: shot.title, configId: null, status: '待配置' } })), edges: [] });
  const before = workflowState(project), workspace = readWorkspace(project);
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    for (const [i, shot] of shots.entries()) {
      const references = i ? [character, scene] : [scene];
      const result = await call('generation_configure', { ...config(shot.id), shot: shot.shotNumber, canvasNodeId: null,
        referenceVersionIds: references, referenceRoles: Object.fromEntries(references.map(id => [id, 'reference_image'])) });
      assert.equal(result.status, 'completed', result.error);
      assert.equal(result.data.pending, true);
      assert.deepEqual(result.data.referenceConnections.map(link => link.versionId), references);
    }
    assert.equal((await call('canvas_edit', { operations: [
      { action: 'add_node', id: 'review', kind: 'review', shot: null, label: '审核', meta: '', x: 1000, y: 0 },
      { action: 'connect', source: 'image-0', target: 'review' },
    ] })).status, 'completed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  assert.deepEqual(workflowState(project), before);
  assert.equal(queue.list().length, 0);
  runtime.applyTurn(turn.id);
  const graph = workflowState(project);
  assert.equal(graph.nodes.length, 5);
  assert.equal(graph.edges.length, 4);
  for (const [i, shot] of shots.entries()) {
    const target = graph.nodes.find(node => node.shotId === shot.id);
    const refs = graph.edges.filter(edge => edge.target === target.id).map(edge => graph.nodes.find(node => node.id === edge.source).data.referenceVersionId);
    assert.deepEqual(refs.sort(), (i ? [character, scene] : [scene]).sort());
    assert.equal(editProduction(project, { ...config(shot.id), canvasNodeId: target.id,
      referenceVersionIds: i ? [character, scene] : [scene], referenceRoles: Object.fromEntries((i ? [character, scene] : [scene]).map(id => [id, 'reference_image'])) }), null);
  }
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
  assert.deepEqual(readWorkspace(project).configs, workspace.configs);
});

test('自动参考连线更换和清空不删手工输入，外部素材修改阻止整轮应用', async t => {
  const project = await fixture(t), shot = listShots(project)[0], [first, second, manual] = await referenceAssets(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [], edges: [] });
  const input = { ...config(shot.id), canvasNodeId: null, referenceVersionIds: [first] };
  editProduction(project, input);
  const target = workflowState(project).nodes.find(node => node.shotId === shot.id);
  require('./canvas-store.cjs').editAgentCanvas(project, { operations: [
    { action: 'add_node', id: 'manual', kind: 'image', shot: null, referenceVersionId: manual, label: '手工素材', meta: '', x: 0, y: 0 },
    { action: 'connect', source: 'manual', target: target.id },
  ] });
  editProduction(project, { ...input, canvasNodeId: target.id, referenceVersionIds: [second] });
  assert.equal(workflowState(project).edges.length, 2);
  assert.equal(workflowState(project).edges.some(edge => edge.source === `reference:${first}`), false);
  editProduction(project, { ...input, canvasNodeId: target.id, referenceVersionIds: [] });
  assert.deepEqual(workflowState(project).edges.map(edge => edge.source), ['manual']);
  const workspace = readWorkspace(project);
  const { runtime } = await runtimeFor(t, project, async call => {
    assert.equal((await call('generation_configure', { ...input, shot: shot.shotNumber, canvasNodeId: target.id })).status, 'completed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  const external = workflowState(project);
  external.nodes.find(node => node.data.referenceVersionId === first).data.label = '用户修改';
  saveWorkflow(project, external);
  assert.throws(() => runtime.applyTurn(turn.id), /参考素材节点/);
  assert.deepEqual(workflowState(project), external);
  assert.deepEqual(readWorkspace(project).configs, workspace.configs);
  assert.throws(() => editProduction(project, { ...input, referenceVersionIds: [randomUUID()] }), /参考图版本/);
  assert.deepEqual(workflowState(project), external);
});

test('移除旧配置参考时能清理由 canvas_edit 写入的 agent 连线，并保留无关手工输入', async t => {
  const project = await fixture(t), shot = listShots(project)[0], [configured, manual] = await referenceAssets(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [], edges: [] });
  editProduction(project, { ...config(shot.id), canvasNodeId: null, referenceVersionIds: [configured],
    referenceRoles: { [configured]: 'reference_image' } });
  let graph = workflowState(project);
  const target = graph.nodes.find(node => node.shotId === shot.id);
  const source = graph.nodes.find(node => node.data.referenceVersionId === configured);
  // Reproduce the historical state: a valid reference edge written by canvas_edit
  // had an agent id, so the old prefix-only cleanup left it behind.
  graph.edges = graph.edges.map(edge => edge.source === source.id && edge.target === target.id
    ? { ...edge, id: `agent:${edge.id}` } : edge);
  graph.nodes.push({ id: 'manual-reference', type: 'media', shotId: null, position: { x: 0, y: 0 },
    data: { kind: 'image', kindLabel: '图片素材', label: '无关手工素材', meta: '', referenceVersionId: manual,
      configId: null, status: '素材', tone: 'cyan' } });
  graph.edges.push({ id: 'agent:manual', source: 'manual-reference', target: target.id, sourceHandle: 'image:out', targetHandle: 'image:in' });
  saveWorkflow(project, graph);

  editProduction(project, { ...config(shot.id), canvasNodeId: target.id, referenceVersionIds: [], referenceRoles: {} });
  graph = workflowState(project);
  assert.equal(graph.edges.some(edge => edge.source === source.id && edge.target === target.id), false);
  assert.equal(graph.edges.some(edge => edge.source === 'manual-reference' && edge.target === target.id), true);
});

test('已采用独立资产复用原节点并清除生成草稿，保留生成历史，视频只准备自身', async t => {
  const project = await fixture(t), shot = listShots(project)[0], [versionId] = await referenceAssets(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [{ id: 'adopted-character', type: 'media', shotId: null, position: { x: 0, y: 0 },
    data: { kind: 'image', label: '角色', configId: null, status: '已完成', generationDraft: {
      prompt: '角色立绘', model: '', aspectRatio: '16:9', durationSeconds: 4, assetTarget: { entityId: 'lin', view: 'front' } } } }], edges: [] });
  const db = openDatabase(project.rootPath), jobId = randomUUID(), artifactId = randomUUID(), now = new Date().toISOString();
  const owner = db.prepare('SELECT asset_id FROM asset_versions WHERE id = ?').get(versionId);
  db.prepare(`INSERT INTO generation_jobs (id, project_id, node_id, status, idempotency_key, selected_at, created_at, updated_at)
    VALUES (?, ?, 'adopted-character', 'succeeded', ?, ?, ?, ?)`).run(jobId, project.id, jobId, now, now, now);
  db.prepare(`INSERT INTO generation_artifacts (id, project_id, job_id, kind, source_type, relative_path, mime_type, size_bytes, sha256, metadata_json, created_at)
    VALUES (?, ?, ?, 'image', 'generated', 'exports/adopted.png', 'image/png', 1, ?, ?, ?)`).run(artifactId, project.id, jobId, 'a'.repeat(64),
      JSON.stringify({ continuityAsset: { assetId: owner.asset_id, versionId } }), now);
  db.close();
  const before = workflowState(project), changes = [];
  editProduction(project, { ...config(shot.id, 'video'), canvasNodeId: null, videoInputMode: 'first_frame',
    referenceVersionIds: [versionId], referenceRoles: { [versionId]: 'first_frame' } }, (_db, next) => changes.push(...next));
  const graph = workflowState(project), source = graph.nodes.find(node => node.id === 'adopted-character');
  assert.equal(graph.nodes.length, 2);
  assert.equal(source.data.referenceVersionId, versionId);
  assert.equal(source.data.generationDraft, undefined);
  const { workflow } = await runtimeFor(t, project, () => {});
  const snapshot = workflow.preview({ scope: 'node', nodeId: graph.nodes.find(node => node.data.kind === 'video').id });
  assert.equal(snapshot.generations, 1);
  const frozen = snapshot.inputs.get(graph.nodes.find(node => node.data.kind === 'video').id);
  assert.equal(frozen.assetRefs[0].versionId, versionId);
  assert.equal(frozen.referenceRoles[versionId], 'first_frame');
  const check = openDatabase(project.rootPath);
  assert.equal(check.prepare('SELECT COUNT(*) AS count FROM generation_jobs').get().count, 1);
  assert.equal(check.prepare('SELECT node_id FROM generation_jobs WHERE id = ?').get(jobId).node_id, 'adopted-character');
  check.close();
  undoAgentChanges(project, changes);
  assert.deepEqual(workflowState(project), before);
  const converted = require('./canvas-store.cjs').editAgentCanvas(project, { operations: [{ action: 'update_node', id: 'adopted-character',
    referenceVersionId: versionId, shot: null, unbindShot: false, label: null, meta: null, x: null, y: null }] });
  assert.equal(converted.after.nodes[0].data.generationDraft, undefined);
  undoAgentChanges(project, [converted]);
  assert.deepEqual(workflowState(project), before);
});

test('一轮提出五镜旁白即可创建或关联实际节点，应用前无写入，应用后可整轮撤销', async t => {
  const project = await fixture(t);
  createAgentShots(project, Array.from({ length: 3 }, (_, i) => ({ ...shot, title: `镜头${i + 3}` })));
  const shots = listShots(project);
  const nodes = shots.slice(0, 3).map((shot, i) => ({ id: `narration-${i}`, type: 'media', shotId: shot.id,
    position: { x: 400 * i, y: 0 }, data: { kind: 'audio', kindLabel: '音频', label: '已有旁白', meta: '', configId: null, status: '待配置', tone: 'amber' } }));
  saveWorkflow(project, { nodes, edges: [] });
  const { workflowState } = require('./project-store.cjs');
  const beforeGraph = workflowState(project), beforeWorkspace = readWorkspace(project), expected = [];
  const { runtime, queue, seen } = await runtimeFor(t, project, async call => {
    for (const [i, shot] of shots.entries()) {
      const result = await call('generation_configure', { ...config(shot.id, 'audio'), shot: shot.shotNumber,
        canvasNodeId: i < 3 ? nodes[i].id : null, prompt: `Narration ${i}.`, voiceProfileId: null, audioOffsetSeconds: 0.3 + i / 10 });
      assert.equal(result.status, 'completed', result.error);
      assert.equal(result.data.pending, true);
      assert.equal(result.data.node.configuration.prompt, `Narration ${i}.`);
      assert.equal(result.data.node.configuration.audioOffsetSeconds, 0.3 + i / 10);
      assert.equal(result.data.node.configuration.voiceProfileId, null);
      expected.push(result.data.node);
    }
  });
  const turn = await send(runtime, { mode: 'ask' });
  assert.deepEqual(workflowState(project), beforeGraph);
  assert.deepEqual(readWorkspace(project), beforeWorkspace);
  assert.equal(turn.output.pending.length, 5);
  assert.equal(queue.list().length, 0);
  runtime.applyTurn(turn.id);
  const graph = workflowState(project), workspace = readWorkspace(project);
  assert.equal(graph.nodes.length, 5);
  for (const item of expected) {
    assert.equal(graph.nodes.find(node => node.id === item.id).data.configId, item.configId);
    assert.deepEqual(workspace.configs[item.configId], item.configuration);
    assert.equal('canvasNodeId' in workspace.configs[item.configId], false);
  }
  assert.equal(runtime.list().filter(run => ['generate', 'workflow'].includes(run.kind)).length, 0);
  assert.equal(seen.length, 0);
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), beforeGraph);
  assert.deepEqual(readWorkspace(project).configs, beforeWorkspace.configs);
});

test('配置自动复用唯一节点，歧义不写入，指定节点保留其他方案，重复调用不新增', async t => {
  const project = await fixture(t), [first, second] = listShots(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [], edges: [] });
  const changes = [], record = (_db, next) => changes.push(...next);
  const input = { ...config(first.id, 'audio'), canvasNodeId: null, voiceProfileId: null, audioOffsetSeconds: 0.4 };
  editProduction(project, input, record);
  const firstNode = workflowState(project).nodes[0];
  assert.equal(editProduction(project, input, record), null);
  assert.equal(workflowState(project).nodes.length, 1);
  editProduction(project, { ...config(second.id, 'audio'), canvasNodeId: null }, record);
  const graph = workflowState(project);
  const other = structuredClone(graph.nodes[1]);
  graph.nodes.push({ ...structuredClone(firstNode), id: 'alternative', data: { ...firstNode.data, configId: other.data.configId } });
  saveWorkflow(project, graph);
  const before = readWorkspace(project);
  assert.throws(() => editProduction(project, { ...input, prompt: 'Changed.' }), /多个同类/);
  assert.deepEqual(readWorkspace(project), before);
  assert.throws(() => editProduction(project, { ...input, canvasNodeId: other.id }), /请选择该镜头/);
  editProduction(project, { ...input, canvasNodeId: firstNode.id, prompt: 'Changed.' }, record);
  assert.deepEqual(workflowState(project).nodes.find(node => node.id === 'alternative'), graph.nodes.at(-1));
  assert.deepEqual(readWorkspace(project).configs[other.data.configId], before.configs[other.data.configId]);
});

test('旁白提案遇到节点外部修改时整轮回滚，保留用户改动', async t => {
  const project = await fixture(t), shots = listShots(project);
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: shots.map((shot, i) => ({ id: `audio-${i}`, type: 'media', shotId: shot.id, position: { x: 400 * i, y: 0 },
    data: { kind: 'audio', kindLabel: '音频', label: '旁白', meta: '', configId: null, status: '待配置', tone: 'amber' } })), edges: [] });
  const workspace = readWorkspace(project);
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    for (const shot of shots) assert.equal((await call('generation_configure', { ...config(shot.id, 'audio'),
      shot: shot.shotNumber, canvasNodeId: null })).status, 'completed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  const graph = workflowState(project);
  graph.nodes[1].data.meta = '用户的新说明';
  saveWorkflow(project, graph);
  assert.throws(() => runtime.applyTurn(turn.id), /已经退回/);
  assert.deepEqual(workflowState(project), graph);
  assert.deepEqual(readWorkspace(project).configs, workspace.configs);
  assert.equal(queue.list().length, 0);
});

test('同轮配置节点和连接审核可一起应用与撤销', async t => {
  const project = await fixture(t), shot = listShots(project)[0];
  const { workflowState } = require('./project-store.cjs');
  saveWorkflow(project, { nodes: [
    { id: 'audio', type: 'media', shotId: shot.id, position: { x: 0, y: 0 }, data: { kind: 'audio', label: '旁白', configId: null, status: '待配置' } },
    { id: 'review', type: 'media', shotId: null, position: { x: 400, y: 0 }, data: { kind: 'review', label: '审核', configId: null, status: '待配置' } },
  ], edges: [] });
  const before = workflowState(project), workspace = readWorkspace(project);
  const { runtime } = await runtimeFor(t, project, async call => {
    assert.equal((await call('generation_configure', { ...config(shot.id, 'audio'), shot: shot.shotNumber, canvasNodeId: 'audio' })).status, 'completed');
    assert.equal((await call('canvas_edit', { operations: [{ action: 'connect', source: 'audio', target: 'review' }] })).status, 'completed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  runtime.applyTurn(turn.id);
  assert.ok(workflowState(project).nodes[0].data.configId);
  assert.equal(workflowState(project).edges.length, 1);
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
  assert.deepEqual(readWorkspace(project).configs, workspace.configs);
});

test('Dono candidate confirmation retains total quote and waits for adoption before completing', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  editProduction(project, { ...config(id, 'image'), candidateCount: 2 });
  const image = Object.values(readWorkspace(project).configs).find(item => item.kind === 'image');
  saveWorkflow(project, { nodes: [{ id: 'agent-candidates', type: 'media', shotId: id, position: { x: 0, y: 0 },
    data: { kind: 'image', kindLabel: '图片', label: '角色候选', meta: '', configId: image.id, status: '待运行', tone: 'cyan' } }], edges: [] });
  const { runtime, queue, workflow, seen } = await runtimeFor(t, project, async call => {
    const result = await call('canvas_prepare', { shot: 'S01' });
    assert.equal(result.status, 'waiting');
    assert.equal(result.data.jobs[0].provider.cost.amount, 2);
    assert.equal(result.data.jobs[0].candidateCount, 2);
    assert.equal(result.data.jobs[0].nodeId, 'agent-candidates');
    assert.deepEqual(result.data.jobs[0].references, []);
    assert.deepEqual(result.data.jobs[0].upstreamMedia, []);
    assert.equal(result.data.jobs[0].prompt, undefined);
  });
  const info = queue.info.bind(queue);
  queue.info = (kind, input) => {
    const value = info(kind, input);
    return kind === 'image' ? { ...value, cost: { mode: 'estimated', amount: 1, currency: 'CNY' } } : value;
  };
  const turn = await send(runtime);
  const card = runtime.list(turn.threadId).find(run => run.kind === 'workflow');
  assert.equal(card.input.workflow.generations, 2);
  assert.equal(card.input.workflow.jobs[0].provider.cost.amount, 2);
  assert.equal(seen.length, 0);
  runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision });
  await until(() => workflow.list()[0]?.status === 'waiting_review');
  assert.equal(seen.length, 2);
  workflow.chooseCandidate(workflow.list()[0].id, 'agent-candidates', queue.list()[0].id);
  await until(() => workflow.list()[0]?.status === 'succeeded');
});

test('角色资料保留唯一原文，关联图片与多个镜头，撤销不覆盖后续修改', async t => {
  const project = await fixture(t), ids = listShots(project).map(shot => shot.id), changes = [];
  const record = (_db, next) => changes.push(...next);
  const entity = { id: 'linxia', type: 'character', name: '林夏', description: '手持车票', sourceQuote: '林夏拿着车票', shotIds: ids };
  editProduction(project, { action: 'entities', entities: [entity] }, record);
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  editProduction(project, { action: 'reference', shotId: ids[0], attachment: file.relativePath, usage: 'identity', entityId: entity.id }, record);
  for (const id of ids) assert.equal(continuityState(project, id).references.length, 1);
  const saved = readWorkspace(project);
  assert.equal(saved.scriptEntities.linxia.reference.assetId, continuityState(project, ids[0]).references[0].assetId);
  editProduction(project, { action: 'entities', entities: [{ ...entity, shotIds: [ids[0]] }] });
  assert.equal(continuityState(project, ids[1]).references.length, 0);
  assert.throws(() => undoAgentChanges(project, changes), /之后|这轮/);
  assert.throws(() => editProduction(project, { action: 'entities', entities: [{ ...entity, sourceQuote: '编造的原文' }] }), /没有找到/);
  assert.throws(() => editProduction(project, { action: 'reference', shotId: ids[0], attachment: '../../secret.png', usage: 'style', entityId: null }));
});

test('画布准备将冻结的首帧版本与未知报价返回给 Dono，且不提交任务', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  editProduction(project, { action: 'reference', shotId: id, attachment: file.relativePath, usage: 'composition', entityId: null });
  const ref = continuityState(project, id).references[0];
  editProduction(project, { ...config(id, 'video'), videoInputMode: 'first_frame', resolution: '768p',
    referenceVersionIds: [ref.versionId], referenceRoles: { [ref.versionId]: 'first_frame' } });
  const video = Object.values(readWorkspace(project).configs).find(item => item.kind === 'video' && item.shotId === id);
  saveWorkflow(project, { nodes: [{ id: 'office-video', type: 'media', shotId: id, position: { x: 0, y: 0 },
    data: { kind: 'video', kindLabel: '视频', label: '办公室', configId: video.id, status: '待运行', tone: 'cyan' } }], edges: [] });
  const { runtime, queue, progress } = await runtimeFor(t, project, async call => {
    const result = await call('canvas_prepare', { shot: null, nodeId: 'office-video' });
    assert.equal(result.status, 'waiting');
    const job = result.data.jobs[0];
    assert.equal(job.resolution, '768p');
    assert.equal(job.videoInputMode, 'first_frame');
    assert.equal(job.provider.cost.mode, 'unknown');
    assert.equal(job.references.length, 1);
    assert.equal(job.references[0].role, 'first_frame');
    assert.equal(job.references[0].versionId, ref.versionId);
    assert.equal(job.references[0].name, ref.name);
  });
  const info = queue.info.bind(queue);
  queue.info = (...args) => ({ ...info(...args), cost: { mode: 'unknown', amount: null, currency: null } });
  await send(runtime);
  const preparing = progress.find(snapshot => snapshot.stage === 'tool' && snapshot.tool === 'canvas_prepare');
  assert.deepEqual(preparing.activity[0].nodeIds, ['office-video']);
  const event = runtime.list().find(run => run.kind === 'turn').events.find(event => event.type === 'tool_started');
  assert.deepEqual(event.payload.context, { nodeIds: ['office-video'], scope: 'node' });
  assert.equal(queue.list().length, 0);
});

test('无效准备参数不能指认画布节点', async t => {
  const project = await fixture(t);
  saveWorkflow(project, { nodes: [{ id: 'target', type: 'media', shotId: listShots(project)[0].id, position: { x: 0, y: 0 },
    data: { kind: 'image', kindLabel: '图片', label: '目标', configId: null, status: '待运行', tone: 'cyan' } }], edges: [] });
  const { runtime, progress } = await runtimeFor(t, project, async call => {
    assert.equal((await call('canvas_prepare', { shot: null, nodeId: '../target' })).status, 'failed');
    assert.equal((await call('canvas_prepare', { shot: 'S01', nodeId: 'target' })).status, 'failed');
  });
  await send(runtime);
  assert.ok(progress.filter(snapshot => snapshot.stage === 'tool').every(snapshot => snapshot.activity.every(activity => !activity.nodeIds)));
});

test('只准备图片确认卡且图片与视频卡并存，过期参考图阻止确认', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  editProduction(project, config(id));
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    assert.equal((await call('generation_prepare', { shot: 'S01', kind: 'image', parentJobId: null, changeNote: null })).status, 'waiting');
    await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
  });
  await send(runtime);
  const cards = runtime.list().filter(run => run.kind !== 'turn');
  assert.equal(cards.length, 2); assert.ok(cards.every(card => card.status === 'awaiting_confirmation')); assert.equal(queue.list().length, 0);
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  editProduction(project, { action: 'reference', shotId: id, attachment: file.relativePath, usage: 'style', entityId: null });
  const imageCard = cards.find(card => card.input.jobInput.kind === 'image');
  assert.throws(() => runtime.confirm(imageCard.id, { expectedRevision: imageCard.input.parameterRevision }), /已变化/);
  assert.equal(queue.list().length, 0);
});

test('Dono confirmation retains the quote and refuses changed pricing before submission', async t => {
  const project = await fixture(t);
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
  });
  const { estimateVideoCost } = require('./video-pricing.cjs');
  const original = queue.info.bind(queue);
  let maxAmount = 10;
  queue.info = (kind, input) => {
    const info = original(kind, input);
    return kind === 'video' && input ? { ...info, cost: estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      model: 'doubao-seedance-2-0-260128', billing: { maxAmount } }, { ...input, model: 'doubao-seedance-2-0-260128' }) } : info;
  };
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'generate');
  assert.equal(card.input.provider.cost.amount, 3.9744);
  maxAmount = 20;
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision }), /已变化/);
  assert.equal(queue.list().length, 0);
});

test('确认卡参数只调整本次生成，费用重新核算，重启保留并拒绝旧确认', async t => {
  const project = await fixture(t);
  const { runtime, queue, workflow, seen } = await runtimeFor(t, project, async call => {
    await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
  });
  const info = queue.info.bind(queue);
  let changedModel = false, priceMultiplier = 1;
  queue.info = (kind, input) => ({ ...info(kind, input), ...(changedModel ? { model: '另一个生成模型' } : {}),
    cost: { mode: 'estimated', amount: (input?.durationSeconds || 4) * priceMultiplier, currency: 'CNY' } });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'generate'), originalWorkspace = readWorkspace(project);
  assert.equal(card.input.parameterRevision, 0);
  const edited = runtime.updateGenerationParameters(card.id, 0, { prompt: '  雨停了，保持林夏与车票，镜头慢慢推进  ', aspectRatio: '9:16', durationSeconds: 8, seed: 0 });
  assert.equal(edited.input.parameterRevision, 1);
  assert.equal(edited.input.jobInput.prompt, '雨停了，保持林夏与车票，镜头慢慢推进');
  assert.equal(edited.input.provider.cost.amount, 8);
  assert.deepEqual(edited.input.preparedJobInput, card.input.jobInput);
  assert.notEqual(edited.input.context.inputFingerprint, card.input.context.inputFingerprint);
  assert.deepEqual(readWorkspace(project), originalWorkspace);
  assert.equal(queue.list().length, 0);
  assert.equal(seen.length, 0);
  assert.throws(() => runtime.updateGenerationParameters(card.id, 0, { prompt: '过时的修改' }), /参数已变化/);
  assert.throws(() => runtime.confirm(card.id), /参数已变化/);
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: 0 }), /参数已变化/);
  changedModel = true;
  assert.throws(() => runtime.updateGenerationParameters(card.id, 1, { seed: 2 }), /生成服务.*已变化/);
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: 1 }), /生成服务.*已变化/);
  changedModel = false;
  priceMultiplier = 2;
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: 1 }), /费用.*已变化/);
  priceMultiplier = 1;
  assert.deepEqual(runtime.get(card.id).input, edited.input);
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, workflow, modelFactory: () => ({}), prepareJobInput: runtime.tools.prepareJobInput });
  fixtureCleanup.get(project).push(() => restarted.stopAll());
  assert.deepEqual(restarted.get(card.id).input, edited.input);
  restarted.confirm(card.id, { expectedRevision: 1 });
  await until(() => seen.length === 1);
  assert.equal(seen[0].prompt, edited.input.jobInput.prompt);
  assert.equal(seen[0].aspectRatio, '9:16');
  assert.equal(seen[0].durationSeconds, 8);
  assert.equal(seen[0].seed, 0);
  assert.throws(() => restarted.updateGenerationParameters(card.id, 1, { seed: 2 }), /已经处理/);
});

test('确认卡拒绝越界参数和来源改写，保存及确认仍核对参考图与配置', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  editProduction(project, config(id));
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    await call('generation_prepare', { shot: 'S01', kind: 'image', parentJobId: null, changeNote: null });
  });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'generate');
  for (const changes of [{}, { prompt: undefined }, { seed: undefined }, { prompt: ' ' }, { prompt: 'x'.repeat(4001) }, { prompt: '无效\u0000字符' }, { seed: -1 },
    { seed: 2147483648 }, { seed: 0.5 }, { aspectRatio: '4:3' }, { durationSeconds: 4 }, { parentJobId: randomUUID() }, { model: '另一个模型' }, { assetRefs: [] }]) {
    assert.throws(() => runtime.updateGenerationParameters(card.id, 0, changes));
    assert.deepEqual(runtime.get(card.id).input, card.input);
  }
  const saved = runtime.updateGenerationParameters(card.id, 0, { prompt: '保留人物，改为晴天', seed: null });
  assert.equal(saved.status, 'awaiting_confirmation');
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  editProduction(project, { action: 'reference', shotId: id, attachment: file.relativePath, usage: 'style', entityId: null });
  assert.throws(() => runtime.updateGenerationParameters(card.id, 1, { seed: 2 }), /已变化/);
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: 1 }), /已变化/);
  editProduction(project, { ...config(id), prompt: '画布中修改了方案' });
  assert.throws(() => runtime.updateGenerationParameters(card.id, 1, { seed: 2 }), /方案.*改过/);
  assert.equal(queue.list().length, 0);
});

test('调整时长仍受预算限制，降回预算内后才可确认', async t => {
  const project = await fixture(t);
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
  });
  const { estimateVideoCost } = require('./video-pricing.cjs'), info = queue.info.bind(queue);
  queue.info = (kind, input) => ({ ...info(kind, input), cost: estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seedance-2-0-260128', billing: { maxAmount: 5 } }, { ...input, model: 'doubao-seedance-2-0-260128' }) });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'generate');
  const expensive = runtime.updateGenerationParameters(card.id, 0, { durationSeconds: 8 });
  assert.equal(expensive.input.provider.cost.details.blocked, true);
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: 1 }), /预算/);
  assert.equal(queue.list().length, 0);
  const affordable = runtime.updateGenerationParameters(card.id, 1, { durationSeconds: 4 });
  assert.equal(affordable.input.provider.cost.details.blocked, false);
  runtime.confirm(card.id, { expectedRevision: 2 });
  assert.equal(queue.list().length, 1);
});

test('画布确认后按依赖生图到视频，状态关联当前对话；重复确认不重复提交', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  editProduction(project, config(id));
  const ws = readWorkspace(project), image = Object.values(ws.configs).find(config => config.kind === 'image'), video = Object.values(ws.configs).find(config => config.shotId === id && config.kind === 'video');
  saveWorkflow(project, { nodes: [image, video].map((config, index) => ({ id: `node-${config.kind}`, type: 'media', shotId: id, position: { x: index * 250, y: 0 }, data: { kind: config.kind, kindLabel: config.kind, label: config.kind, meta: '', configId: config.id, status: '未运行', tone: 'cyan' } })),
    edges: [{ id: 'image-video', source: 'node-image', target: 'node-video', sourceHandle: 'image:out', targetHandle: 'video:in' }] });
  const { runtime, queue, workflow, seen } = await runtimeFor(t, project, async call => { await call('canvas_prepare', { shot: 'S01' }); });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'workflow');
  assert.equal(card.input.workflow.generations, 2); assert.equal(workflow.list().length, 0); assert.equal(queue.list().length, 0);
  runtime.confirm(card.id);
  assert.throws(() => runtime.confirm(card.id), /已经处理/);
  await until(() => workflow.list()[0]?.status === 'waiting_review');
  assert.equal(seen.length, 1);
  const waiting = workflow.list()[0];
  const imageNode = waiting.nodes.find(node => node.kind === 'image');
  workflow.chooseCandidate(waiting.id, imageNode.nodeId, imageNode.jobId);
  await until(() => { const run = runtime.get(card.id); assert.notEqual(run.status, 'failed', run.error || JSON.stringify(workflow.list())); return run.status === 'succeeded'; });
  assert.equal(seen.length, 2); assert.equal(seen[1].mediaInputs[0].jobId, queue.list().find(job => job.kind === 'image').id);
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, workflow, modelFactory: () => ({}), prepareJobInput: input => input });
  fixtureCleanup.get(project).push(() => restarted.stopAll());
  assert.equal(restarted.get(card.id).status, 'succeeded');
});

test('Dono configures independent character assets and prepares a single node without creating shots', async t => {
  const project = await fixture(t);
  const { runtime, queue, workflow } = await runtimeFor(t, project, async call => {
    await call('script_entities_write', { entities: [{ id: 'lin', type: 'character', name: '林夏', description: '拿着车票', sourceQuote: '林夏拿着车票', shots: [] }] });
    await call('canvas_edit', { operations: [
      { action: 'add_node', id: 'character-front', kind: 'image', shot: null, label: '林夏正面', meta: '', x: 0, y: 600 },
      { action: 'configure_asset', id: 'character-front', draft: { assetTarget: { entityId: 'lin', view: 'front' }, prompt: '林夏正面立绘', model: '', aspectRatio: '9:16', durationSeconds: 4 } },
    ] });
    await call('canvas_prepare', { shot: null, nodeId: 'character-front' });
  });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'workflow');
  assert.equal(card.input.workflow.generations, 1);
  runtime.confirm(card.id);
  await until(() => workflow.list()[0]?.status === 'waiting_review');
  assert.equal(queue.list().length, 1);
  assert.equal(queue.input(queue.list()[0].id).scope, 'project');
  assert.equal(listShots(project).length, 2);
});

test('Dono 识别画布本地图片并准备只含下游视频的确认卡', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const library = new AssetReferenceLibrary(project);
  const imported = await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference' });
  const versionId = imported.assets[0].latestVersion.id;
  const video = Object.values(readWorkspace(project).configs).find(config => config.shotId === id && config.kind === 'video');
  saveWorkflow(project, { nodes: [
    { id: 'source', type: 'media', shotId: id, position: { x: 0, y: 0 }, data: { kind: 'image', kindLabel: '图片素材', label: 'reference.png', meta: '', configId: null, referenceVersionId: versionId, status: '素材', tone: 'cyan' } },
    { id: 'video', type: 'media', shotId: id, position: { x: 300, y: 0 }, data: { kind: 'video', kindLabel: '视频', label: '视频', meta: '', configId: video.id, status: '待配置', tone: 'blue' } },
  ], edges: [] });
  const { runtime, queue, seen } = await runtimeFor(t, project, async call => {
    const canvas = await call('canvas_read', {});
    assert.equal(canvas.data.nodes.find(node => node.id === 'source').sourceType, 'local-image');
    assert.equal((await call('canvas_edit', { operations: [{ action: 'connect', source: 'source', target: 'video' }] })).status, 'completed');
    assert.equal((await call('canvas_prepare', { shot: 'S01' })).status, 'waiting');
  });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'workflow');
  assert.ok(card);
  assert.equal(card.input.workflow.generations, 1);
  assert.deepEqual(card.input.workflow.jobs.map(job => job.kind), ['video']);
  assert.equal(card.input.workflow.jobs[0].references.length, 1);
  assert.equal(queue.list().length, 0);
  runtime.confirm(card.id);
  await until(() => runtime.get(card.id).status === 'succeeded');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].assetRefs[0].versionId, versionId);
});

test('流程确认前图或配置变化拒绝提交；事务失败不留下独立流程', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const { runtime, workflow } = await runtimeFor(t, project, async call => { await call('canvas_prepare', { shot: 'S01' }); });
  const config = Object.values(readWorkspace(project).configs).find(config => config.shotId === id);
  saveWorkflow(project, { nodes: [{ id: 'video', type: 'media', shotId: id, position: { x: 0, y: 0 }, data: { kind: 'video', kindLabel: '视频', label: '视频', meta: '', configId: config.id, status: '未运行', tone: 'blue' } }], edges: [] });
  await send(runtime);
  const card = runtime.list().find(run => run.kind === 'workflow');
  editProduction(project, { ...configInput(config), prompt: '修改后的提示词' });
  assert.throws(() => runtime.confirm(card.id), /变化/); assert.equal(workflow.list().length, 0);
  const preview = workflow.preview({ scope: 'all' });
  assert.throws(() => workflow.create({ scope: 'all', confirmedGenerations: 1, fingerprint: preview.fingerprint }, { record: () => { throw new Error('模拟写入失败'); } }), /写入失败/);
  assert.equal(workflow.list().length, 0);
});
const configInput = config => ({ action: 'config', shotId: config.shotId, kind: config.kind, prompt: config.prompt, model: config.model, aspectRatio: config.aspectRatio, durationSeconds: config.durationSeconds, seed: config.seed });

test('ask 模式配置与图片绑定不提前写入，应用后可整轮撤销', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  const { runtime } = await runtimeFor(t, project, async call => {
    await call('generation_configure', { ...config(id), action: undefined, shotId: undefined, shot: 'S01' });
    await call('reference_bind', { shot: 'S01', attachment: file.relativePath, usage: 'style', entityId: null });
  });
  const run = await send(runtime, { mode: 'ask', attachments: [file.relativePath] });
  assert.equal(run.output.pending.length, 2); assert.equal(continuityState(project, id).references.length, 0);
  assert.ok(!Object.values(readWorkspace(project).configs).some(config => config.kind === 'image'));
  runtime.applyTurn(run.id);
  assert.equal(continuityState(project, id).references.length, 1);
  runtime.undoTurn(run.id);
  assert.equal(continuityState(project, id).references.length, 0);
  assert.ok(!Object.values(readWorkspace(project).configs).some(config => config.kind === 'image'));
});

test('ask 模式可同时提出图片和视频配置，未应用的方案不能被提前执行', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const { runtime, queue } = await runtimeFor(t, project, async call => {
    for (const kind of ['image', 'video']) await call('generation_configure', { ...config(id, kind), prompt: '新方案', action: undefined, shotId: undefined, shot: 'S01' });
    assert.equal((await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null })).status, 'failed');
    assert.equal((await call('canvas_prepare', { shot: 'S01' })).status, 'failed');
  });
  const run = await send(runtime, { mode: 'ask' });
  assert.equal(run.output.pending.length, 2);
  assert.equal(runtime.list().length, 1);
  runtime.applyTurn(run.id);
  const configs = Object.values(readWorkspace(project).configs).filter(config => config.shotId === id);
  assert.equal(configs.length, 2);
  assert.ok(configs.every(config => config.prompt === '新方案'));
  assert.equal(queue.list().length, 0);
  runtime.undoTurn(run.id);
  assert.equal(Object.values(readWorkspace(project).configs).filter(config => config.shotId === id).length, 1);
});

for (const configFirst of [false, true]) test(`同轮镜头与视频配置重叠可应用并撤销，配置优先=${configFirst}`, async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const original = Object.values(readWorkspace(project).configs).find(item => item.shotId === id);
  const { runtime } = await runtimeFor(t, project, async call => {
    const update = () => call('shot_update', { shot: 'S01', title: '修改标题', description: null, prompt: null, aspectRatio: null, durationSeconds: 6, scriptQuote: null });
    const configure = () => call('generation_configure', { ...config(id, 'video'), prompt: '新视频提示词', durationSeconds: 8, action: undefined, shotId: undefined, shot: 'S01' });
    if (configFirst) { await configure(); await update(); } else { await update(); await configure(); }
  });
  const run = await send(runtime, { mode: 'ask' });
  assert.equal(run.output.pending.length, 2);
  assert.equal(readWorkspace(project).configs[original.id].durationSeconds, 4);
  runtime.applyTurn(run.id);
  const applied = readWorkspace(project).configs[original.id];
  assert.equal(applied.durationSeconds, configFirst ? 6 : 8);
  assert.equal(applied.prompt, '新视频提示词');
  runtime.undoTurn(run.id);
  const { revision, ...restored } = readWorkspace(project).configs[original.id];
  const { revision: oldRevision, ...before } = original;
  assert.deepEqual(restored, before);
  assert.equal(listShots(project)[0].title, shot.title);
});

test('重叠配置仍拒绝外部编辑，回滚后可重新应用原提案', async t => {
  const project = await fixture(t), id = listShots(project)[0].id;
  const original = Object.values(readWorkspace(project).configs).find(item => item.shotId === id);
  const { runtime } = await runtimeFor(t, project, async call => {
    await call('shot_update', { shot: 'S01', title: '修改标题', description: null, prompt: null, aspectRatio: null, durationSeconds: 6, scriptQuote: null });
    await call('generation_configure', { ...config(id, 'video'), prompt: '新视频提示词', durationSeconds: 8, action: undefined, shotId: undefined, shot: 'S01' });
  });
  const run = await send(runtime, { mode: 'ask' });
  editProduction(project, { ...configInput(original), model: '用户选择的模型' });
  assert.throws(() => runtime.applyTurn(run.id), /制作资料.*已写入的部分已经退回/);
  assert.equal(listShots(project)[0].title, shot.title);
  assert.equal(readWorkspace(project).configs[original.id].durationSeconds, 4);
  assert.equal(readWorkspace(project).configs[original.id].model, '用户选择的模型');
  editProduction(project, configInput(original));
  runtime.applyTurn(run.id);
  assert.equal(readWorkspace(project).configs[original.id].durationSeconds, 8);
  runtime.undoTurn(run.id);
});

test('指定旧版本的修改不会改用新版本、其他镜头或绕过生成确认', async t => {
  const project = await fixture(t), [first, second] = listShots(project), results = [];
  const { runtime, queue, seen } = await runtimeFor(t, project, async (call, input) => {
    assert.match(input, /用户指定修改来源版本/);
    const source = await call('generation_status', { jobId: older, shot: null });
    assert.equal(source.data.prompt, '旧版本'.repeat(120));
    assert.equal(source.data.durationSeconds, 4);
    assert.equal(source.data.aspectRatio, '16:9');
    assert.equal(source.data.seed, null);
    results.push(await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: latest, changeNote: '慢一点' }));
    results.push(await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null }));
    results.push(await call('canvas_prepare', { shot: 'S01' }));
    results.push(await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: older, changeNote: '保留人物，推进慢一点' }));
  });
  const enqueue = (shot, prompt) => queue.enqueue({ kind: 'video', shot: shot.shotNumber, shotId: shot.id, script: '雨夜', prompt,
    aspectRatio: '16:9', durationSeconds: 4, seed: null, assetRefs: [] });
  const older = enqueue(first, '旧版本'.repeat(120));
  await until(() => queue.list().find(job => job.id === older)?.status === 'succeeded');
  const latest = enqueue(first, '新版本');
  const foreign = enqueue(second, '其他镜头');
  await until(() => queue.list().every(job => job.status === 'succeeded'));
  const target = { type: 'shot', id: first.id, jobId: older };
  const turn = await send(runtime, { target, text: '请基于这个旧版本重新生成镜头，保持人物，推进慢一点' });
  assert.deepEqual(turn.input.target, target);
  assert.deepEqual(results.map(result => result.status), ['failed', 'failed', 'failed', 'waiting']);
  const card = runtime.list(turn.threadId).find(run => run.kind === 'revise');
  assert.equal(card.input.jobInput.parentJobId, older);
  assert.equal(card.status, 'awaiting_confirmation');
  assert.equal(seen.length, 3, 'preparing a revision submits no new jobs');
  const revised = runtime.updateGenerationParameters(card.id, 0, { prompt: '保持人物与车票，让镜头缓缓推进', durationSeconds: 8 });
  assert.equal(revised.input.jobInput.parentJobId, older);
  assert.equal(revised.input.jobInput.changeNote, '保留人物，推进慢一点');
  assert.throws(() => runtime.updateGenerationParameters(card.id, 1, { parentJobId: latest }));
  runtime.confirm(card.id, { expectedRevision: 1 });
  await until(() => seen.length === 4);
  assert.equal(seen[3].parentJobId, older);
  assert.equal(seen[3].durationSeconds, 8);
  await assert.rejects(send(runtime, { target: { ...target, jobId: foreign } }), /不属于这个镜头/);
  await assert.rejects(send(runtime, { target: { ...target, jobId: randomUUID() } }), /版本不存在/);
});

test('显式镜头范围与剧本选区限制工具写入，过期选区不会启动 Agent', async t => {
  const project = await fixture(t), id = listShots(project)[0].id, results = [];
  const { runtime } = await runtimeFor(t, project, async (call, input) => {
    if (input.includes('只允许修改镜头')) results.push(await call('shot_update', { shot: 'S02', title: '不应该写入', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null }));
    else { results.push(await call('script_edit', { edits: [{ find: '她抬头望向远处。', replace: '不应该写入' }] })); results.push(await call('script_edit', { edits: [{ find: '林夏拿着车票', replace: '林夏收好车票' }] })); }
  });
  await send(runtime, { target: { type: 'shot', id } });
  assert.equal(results[0].status, 'failed'); assert.equal(listShots(project)[1].title, '车票特写');
  const script = readWorkspace(project).script, quote = '林夏拿着车票', start = script.indexOf(quote), target = { type: 'script', start, end: start + quote.length, quote };
  await send(runtime, { target });
  assert.equal(results[1].status, 'failed'); assert.equal(results[2].status, 'completed');
  assert.match(readWorkspace(project).script, /林夏收好车票/);
  await assert.rejects(send(runtime, { target }), /已变化/);
});

test('共享资料、画布重绑和剧本选区不能绕过局部操作范围', async t => {
  const project = await fixture(t), ids = listShots(project).map(shot => shot.id), results = [];
  editProduction(project, { action: 'entities', entities: [{ id: 'shared', type: 'character', name: '林夏', description: '', sourceQuote: '林夏拿着车票', shotIds: ids }] });
  const file = (await new AgentAttachments(project).import([path.join(__dirname, 'fixtures/reference.png')])).attachments[0];
  saveWorkflow(project, { nodes: [{ id: 'local', type: 'media', shotId: ids[0], position: { x: 0, y: 0 }, data: { kind: 'review', kindLabel: '审核', label: '审核', meta: '', status: '', tone: 'green', configId: null } }], edges: [] });
  const { runtime, queue } = await runtimeFor(t, project, async (call, input) => {
    if (input.includes('只允许修改镜头')) {
      results.push(await call('reference_bind', { shot: 'S01', attachment: file.relativePath, usage: 'identity', entityId: 'shared' }));
      results.push(await call('canvas_edit', { operations: [{ action: 'update_node', id: 'local', shot: 'S02', unbindShot: false, label: null, meta: null, x: null, y: null }] }));
    } else {
      results.push(await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null }));
      results.push(await call('storyboard_create', { summary: '越界', shots: [shot] }));
      results.push(await call('canvas_prepare', { shot: 'S01' }));
    }
  });
  await send(runtime, { target: { type: 'shot', id: ids[0] }, attachments: [file.relativePath] });
  const script = readWorkspace(project).script, quote = '林夏拿着车票', start = script.indexOf(quote);
  await send(runtime, { target: { type: 'script', start, end: start + quote.length, quote } });
  assert.ok(results.every(result => result.status === 'failed'));
  assert.equal(queue.list().length, 0);
  assert.equal(listShots(project).length, 2);
  assert.equal(continuityState(project, ids[1]).references.length, 0);
});

test('流程失败后显式恢复时确认卡继续跟随，手工停止跟进不被恢复覆盖', async t => {
  const project = await fixture(t);
  const { AgentRunStore } = require('./agent-run-store.cjs');
  const runs = new AgentRunStore(project, { progress: () => null }), id = randomUUID(), threadId = randomUUID(), runId = randomUUID();
  runs.createTurn({ id, threadId, newThread: true, title: '流程', goal: '流程', revision: 0, input: {}, output: {} }, []);
  const cardId = randomUUID();
  runs.withDb(db => { runs.createCard(db, { id: cardId, threadId, parentRunId: id, kind: 'workflow', goal: '流程', revision: 0, model: null, shotId: null, input: { workflow: { scope: 'all' } } }); runs.submitCard(db, cardId, runId, true); });
  runs.followWorkflows([{ id: runId, status: 'failed', error: '生成失败' }]);
  assert.equal(runs.get(cardId).status, 'failed');
  runs.followWorkflows([{ id: runId, status: 'running', error: null }]);
  assert.equal(runs.get(cardId).status, 'waiting');
  assert.equal(runs.get(cardId).error, null);
  runs.followWorkflows([{ id: runId, status: 'succeeded', error: null }]);
  assert.equal(runs.get(cardId).status, 'succeeded');
  runs.withDb(db => runs.end(db, cardId, { status: 'stopped', errorCode: 'stopped', message: '停止跟进' }));
  runs.followWorkflows([{ id: runId, status: 'succeeded', error: null }]);
  assert.equal(runs.get(cardId).status, 'stopped');
});

test('无效或过期的操作范围不会打断仍在进行的轮次', async t => {
  const project = await fixture(t);
  let release;
  const { runtime } = await runtimeFor(t, project, () => new Promise(resolve => { release = () => resolve('原轮次完成'); }));
  fixtureCleanup.get(project).push(() => release?.());
  const original = await runtime.send({ text: '继续创作', threadId: null });
  await until(() => release);
  await assert.rejects(runtime.send({ text: '修改选区', threadId: original.threadId, target: { type: 'script', start: 0, end: 3, quote: '过期了' } }), /已变化/);
  assert.equal(runtime.get(original.run.id).status, 'running');
  release();
  await runtime.turn.promise;
  assert.equal(runtime.get(original.run.id).status, 'completed');
});


test('测试夹具先停止并排空后台写入，再删除项目目录', async t => {
  let project, queue;
  await t.test('生成仍在写入时结束测试', async child => {
    project = await fixture(child);
    ({ queue } = await runtimeFor(child, project, async () => '夹具'));
    const provider = queue.providersById.get('fixture-video');
    queue.providersById.set(provider.id, { ...provider, run: async (...args) => { await delay(100); return provider.run(...args); } });
    const first = listShots(project)[0];
    queue.enqueue({ kind: 'video', shot: first.shotNumber, shotId: first.id, script: '雨夜', prompt: '清理并发验证',
      aspectRatio: '16:9', durationSeconds: 4, seed: null, assetRefs: [] });
    await until(() => queue.isExecuting());
  });
  assert.equal(queue.isExecuting(), false);
  assert.equal(await fs.access(project.rootPath).then(() => true, () => false), false);
});

test('成片范围与顺序在真实提案/应用/撤销同步，历史保留且拒绝并发改动', async t => {
  const project = await fixture(t), shots = listShots(project), before = readWorkspace(project);
  const ids = shots.map(shot => shot.id);
  const { runtime, seen } = await runtimeFor(t, project, async call => {
    const first = await call('cut_set', { shots: [shots[0].shotNumber] });
    assert.equal(first.data.pending, true);
    const last = await call('cut_set', { shots: [shots[1].shotNumber, shots[0].id] });
    assert.deepEqual(last.data.currentCut.map(shot => shot.title), shots.toReversed().map(shot => shot.title));
    assert.equal((await call('cut_set', { shots: [shots[0].id, shots[0].shotNumber] })).status, 'failed');
  });
  const turn = await send(runtime, { mode: 'ask' });
  assert.equal(turn.output.pending.length, 1, '同轮新清单替换前提案');
  assert.deepEqual(readWorkspace(project).currentCut, before.currentCut);
  assert.deepEqual(readWorkspace(project).shotOrder, before.shotOrder);
  runtime.applyTurn(turn.id);
  assert.deepEqual(readWorkspace(project).currentCut, ids.toReversed());
  assert.deepEqual(readWorkspace(project).shotOrder, ids.toReversed());
  assert.deepEqual(readWorkspace(project).configs, before.configs);
  runtime.undoTurn(turn.id);
  assert.deepEqual(readWorkspace(project).currentCut, before.currentCut);
  assert.deepEqual(readWorkspace(project).shotOrder, before.shotOrder);
  const conflict = await send(runtime, { mode: 'ask' });
  writeWorkspace(project, { ...readWorkspace(project), currentCut: [] });
  assert.throws(() => runtime.applyTurn(conflict.id), /提出修改后又被改过/);
  assert.deepEqual(readWorkspace(project).currentCut, []);
  assert.deepEqual(readWorkspace(project).shotOrder, before.shotOrder);
  assert.equal(seen.length, 0);
});

test('设置成片只调整选中镜头与旧镜头排序，清空与撤销还原 null 并拒绝非法引用', async t => {
  const project = await fixture(t), shots = listShots(project), ids = shots.map(shot => shot.id), before = readWorkspace(project);
  const changes = [];
  const record = (_db, items) => changes.push(...items);
  const input = { action: 'cut', shotIds: [ids[1]] };
  editProduction(project, input, record);
  assert.deepEqual(readWorkspace(project).shotOrder, [ids[1], ids[0]]);
  assert.deepEqual(readWorkspace(project).currentCut, [ids[1]]);
  assert.equal(editProduction(project, input, record), null);
  assert.throws(() => editProduction(project, { ...input, shotIds: [ids[1], ids[1]] }), /不能重复/);
  assert.throws(() => editProduction(project, { ...input, shotIds: [randomUUID()] }), /不属于/);
  editProduction(project, { ...input, shotIds: [] }, record);
  assert.deepEqual(readWorkspace(project).currentCut, []);
  undoAgentChanges(project, changes);
  assert.deepEqual(readWorkspace(project).currentCut, null);
  assert.deepEqual(readWorkspace(project).shotOrder, before.shotOrder);
  const concurrent = editProduction(project, input);
  writeWorkspace(project, {...readWorkspace(project), currentCut: [ids[0]]});
  assert.throws(() => undoAgentChanges(project, [concurrent]), /不能撤销/);
  assert.deepEqual(readWorkspace(project).currentCut, [ids[0]]);
});

test('成片清单必须全项目授权，局部镜头/剧本编辑不能改导出范围', async t => {
  const project = await fixture(t), first = listShots(project)[0], before = readWorkspace(project);
  const {runtime} = await runtimeFor(t, project, async call => {
    const result = await call('cut_set', {shots:[first.id]});
    assert.equal(result.status, 'failed');
    assert.match(result.error.message, /整个项目/);
    return '当前是局部范围，请先取消局部编辑。';
  });
  for (const target of [{type:'shot', id:first.id}, {type:'script', start:0, end:5, quote:before.script.slice(0,5)}]) {
    const turn = await send(runtime, {mode:'auto', target});
    assert.equal(turn.output.changes.length,0);
    assert.deepEqual(readWorkspace(project).currentCut,before.currentCut);
    assert.deepEqual(readWorkspace(project).shotOrder,before.shotOrder);
  }
});


for (const mode of ['auto', 'ask', 'plan']) test(`运镜辅助 ${mode}：共享描述落实节点，保留引用参数且不生成`, async t => {
  const project = await fixture(t), first = listShots(project)[0];
  const refs = await referenceAssets(project);
  editProduction(project, { ...config(first.id, 'video'), canvasNodeId: null, candidateCount: 2,
    aspectRatio: '9:16', durationSeconds: 8, videoInputMode: 'reference', referenceVersionIds: [refs[0]], referenceRoles: { [refs[0]]: 'reference_image' } });
  const graph = require('./project-store.cjs').workflowState(project);
  const node = graph.nodes.find(n => n.shotId === first.id && n.data.kind === 'video');
  const before = readWorkspace(project).configs[node.data.configId];
  let expected;
  const { runtime } = await runtimeFor(t, project, async call => {
    const library = await call('camera_movements_read', { language: 'zh-CN' });
    const move = library.data.movements.find(m => m.id === 'orbit');
    const current = (await call('shot_read', { shot: first.shotNumber })).data.configs.find(c => c.id === node.data.configId);
    expected = `${current.prompt}\n${move.prompt}`;
    if (mode !== 'plan') await call('generation_configure', { ...config(first.id, 'video'), action: undefined, shotId: undefined,
      shot: first.shotNumber, canvasNodeId: node.id, prompt: expected, aspectRatio: current.aspectRatio, durationSeconds: current.durationSeconds });
    return '只更新运镜描述，不生成。';
  });
  const run = await send(runtime, { mode, text: '把这一镜改成环绕主体，保留参考和其他参数，不要生成。' });
  assert.equal(run.status, 'completed');
  if (mode === 'ask') {
    assert.equal(readWorkspace(project).configs[node.data.configId].prompt, before.prompt);
    assert.equal(run.output.pending.length, 1);
    runtime.applyTurn(run.id);
  }
  const after = readWorkspace(project).configs[node.data.configId];
  assert.equal(after.prompt, mode === 'plan' ? before.prompt : expected);
  for (const field of ['model', 'aspectRatio', 'durationSeconds', 'candidateCount', 'videoInputMode', 'referenceVersionIds', 'referenceRoles']) assert.deepEqual(after[field], before[field], field);
  assert.deepEqual(require('./project-store.cjs').workflowState(project).edges, graph.edges);
  const db = openDatabase(project.rootPath);
  try { assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generation_jobs').get().n, 0); } finally { db.close(); }
  if (mode !== 'plan') { runtime.undoTurn(run.id); assert.equal(readWorkspace(project).configs[node.data.configId].prompt, before.prompt); }
});

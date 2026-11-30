const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { initializeProject, openDatabase, createShot, workflowState, saveWorkflow, listShots } = require("./project-store.cjs");
const { readWorkspace, writeWorkspace } = require("./workspace-store.cjs");
const { JobQueue } = require("./job-queue.cjs");
const { defineProvider, GenerationProviderError } = require("./generation-provider.cjs");
const { WorkflowRunner } = require("./workflow-runner.cjs");
const { AssetReferenceLibrary } = require("./asset-reference-library.cjs");

const cleanups = new WeakMap();
function onCleanup(t, close) { cleanups.get(t).push(close); }
async function stopRunner(runner, queue) {
  runner.stop();
  queue.stop();
  await until(() => !queue.isExecuting());
}

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-workflow-run-"));
  const callbacks = [];
  cleanups.set(t, callbacks);
  t.after(async () => {
    // Stop and drain background writers before removing their project files.
    try { for (const close of callbacks.reverse()) await close(); }
    finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5 }); }
  });
  return initializeProject(root);
}

async function until(check) {
  for (let index = 0; index < 300; index += 1) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  assert.fail("workflow did not settle");
}

function configure(project, kinds, { script = "一段冻结剧本", prompt = "原始提示词" } = {}) {
  const shot = createShot(project, { title: "镜头一" });
  const current = readWorkspace(project);
  const configs = {};
  for (const kind of kinds.filter((item) => ["image", "video"].includes(item))) {
    configs[`${shot.id}:${kind}`] = {
      id: `${shot.id}:${kind}`, shotId: shot.id, kind, name: `${kind} 配置`, prompt: `${prompt}-${kind}`,
      model: "", aspectRatio: "16:9", durationSeconds: 8, seed: "", parentJobId: null, changeNote: "", revision: 0,
    };
  }
  const workspace = writeWorkspace(project, { ...current, script, configs });
  const existing = workflowState(project);
  const nodes = kinds.map((kind) => {
    const node = existing.nodes.find((item) => item.data.kind === kind) || {
      id: 'script-1', type: 'media', position: { x: -250, y: 110 },
      data: { kind: 'script', kindLabel: '剧本输入', label: '剧本输入', meta: '', status: '待配置', tone: 'amber' },
    };
    return {
      ...node,
      shotId: kind === "script" ? null : shot.id,
      data: { ...node.data, configId: configs[`${shot.id}:${kind}`]?.id || null },
    };
  });
  const edges = kinds.slice(0, -1).map((kind, index) => ({
    id: `edge-${kind}-${kinds[index + 1]}`, source: nodes[index].id, target: nodes[index + 1].id,
  }));
  saveWorkflow(project, { nodes, edges });
  return { shot, workspace, nodes };
}

async function registerArtifact(project, input, context) {
  const artifactId = randomUUID();
  const bytes = Buffer.from(`${input.kind}:${artifactId}`);
  const extension = input.kind === "image" ? "png" : "mp4";
  const relativePath = `exports/tests/${artifactId}.${extension}`;
  const target = path.join(project.rootPath, relativePath);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, bytes, { flag: "wx" });
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const db = openDatabase(project.rootPath);
  try {
    db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type,
      relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, selected_at, created_at)
      VALUES (?, ?, ?, ?, ?, 'generated', ?, ?, ?, ?, ?, ?, ?, '{}', NULL, ?)`)
      .run(artifactId, project.id, input.shotId, context.job.id, input.kind, relativePath,
        input.kind === "image" ? "image/png" : "video/mp4", input.kind === "image" ? 1024 : 1920,
        input.kind === "image" ? 576 : 1080, input.kind === "video" ? 8 : null,
        bytes.length, sha256, new Date().toISOString());
  } finally { db.close(); }
  return artifactId;
}

function artifactProvider(project, kind, run) {
  return defineProvider({
    id: `test-${kind}`, displayName: `${kind} 测试`, model: `${kind}-model`, sourceType: "generated",
    executionLocation: "local", realGeneration: true, sendsAssets: kind === "video", kinds: [kind],
    cost: { mode: "none" },
    run: run || (async (input, context) => ({ state: "succeeded", artifactId: await registerArtifact(project, input, context) })),
  });
}

function independentGraph(project, count, kind = 'video') {
  const { shot, nodes } = configure(project, [kind]);
  const workspace = readWorkspace(project), base = workspace.configs[`${shot.id}:${kind}`];
  const graphNodes = Array.from({ length: count }, (_, index) => ({ ...nodes[0], id: `${kind}-${index + 1}`,
    position: { x: index * 500, y: 0 }, data: { ...nodes[0].data, label: `独立${index + 1}`, configId: `config-${index + 1}` } }));
  writeWorkspace(project, { ...workspace, configs: Object.fromEntries(graphNodes.map(node =>
    [node.data.configId, { ...base, id: node.data.configId, prompt: node.data.label }])) });
  saveWorkflow(project, { nodes: graphNodes, edges: [] });
  return graphNodes;
}

test('切换视图或更新预览不作废剧本流程确认，实际剧本修改仍须重新确认', async t => {
  const project = await fixture(t);
  configure(project, ['script', 'image']);
  const { runner } = makeRunner(t, project, [artifactProvider(project, 'image')]);
  const quote = runner.preview({ scope: 'all' });
  const original = readWorkspace(project);
  writeWorkspace(project, { ...original, selectedNodeId: 'script-1', previews: { [listShots(project)[0].id]: 'preview' } });
  assert.ok(readWorkspace(project).revision > original.revision);
  assert.equal(runner.preview({ scope: 'all' }).fingerprint, quote.fingerprint);
  writeWorkspace(project, { ...readWorkspace(project), script: '修改后的真实剧本' });
  assert.throws(() => runner.create({ scope: 'all', confirmedGenerations: 1, fingerprint: quote.fingerprint }), /已变化/);
  writeWorkspace(project, { ...readWorkspace(project), script: original.script });
  const run = runner.create({ scope: 'all', confirmedGenerations: 1, fingerprint: quote.fingerprint });
  assert.ok(['queued', 'running'].includes(run.status));
  // Let the provider finish writing its fixture before the project directory is removed.
  await until(() => runner.get(run.id).status === 'waiting_review');
});

test('one confirmation queues every independent branch and starts two without waiting for the first', async t => {
  const project = await fixture(t);
  independentGraph(project, 3);
  const started = [], releases = new Map();
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video', async (input, context) => {
    started.push(input.nodeId);
    await new Promise(resolve => releases.set(input.nodeId, resolve));
    return { artifactId: await registerArtifact(project, input, context) };
  })]);
  const run = runner.create({ scope: 'all', confirmedGenerations: 3 });
  assert.equal(queue.list().length, 3);
  assert.deepEqual(started, ['video-1', 'video-2']);
  assert.equal(queue.list().find(job => job.nodeId === 'video-3').status, 'queued');
  releases.get('video-1')();
  await until(() => started.length === 3);
  releases.get('video-2')(); releases.get('video-3')();
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.ok(runner.get(run.id).nodes.every(node => node.status === 'succeeded'));
});

test('独立节点单项确认可并行启动，不受其他流程和已停止未知任务全局阻塞', async t => {
  const project = await fixture(t);
  const nodes = independentGraph(project, 3);
  const started = [], releases = new Map();
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video', async (input, context) => {
    started.push(input.nodeId);
    await new Promise(resolve => releases.set(input.nodeId, resolve));
    return { state: 'succeeded', artifactId: await registerArtifact(project, input, context) };
  })]);
  onCleanup(t, () => { for (const release of releases.values()) release(); });
  const start = nodeId => runner.create({ scope: 'node', nodeId, confirmedGenerations: 1, fingerprint: runner.preview({ scope: 'node', nodeId }).fingerprint });
  const first = start(nodes[0].id);
  const second = start(nodes[1].id);
  assert.deepEqual(started, nodes.slice(0, 2).map(node => node.id));
  assert.throws(() => start(nodes[0].id), /已有流程/);
  runner.cancel(first.id);
  assert.throws(() => start(nodes[0].id), /目标节点仍有/);
  const third = start(nodes[2].id);
  assert.equal(queue.list().find(job => job.nodeId === nodes[2].id).status, 'queued');
  releases.get(nodes[0].id)();
  await until(() => started.length === 3);
  releases.get(nodes[1].id)(); releases.get(nodes[2].id)();
  await until(() => runner.get(second.id).status === 'succeeded' && runner.get(third.id).status === 'succeeded');
});

test('独立节点批量确认不被无关待选片历史挡住，重叠节点仍拒绝且保留确认边界', async t => {
  const project = await fixture(t), nodes = independentGraph(project, 4);
  const workspace = readWorkspace(project);
  workspace.configs[nodes[0].data.configId].candidateCount = 2;
  writeWorkspace(project, workspace);
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  const input = nodeId => ({ scope: 'node', nodeId, confirmedGenerations: runner.preview({ scope: 'node', nodeId }).generations,
    fingerprint: runner.preview({ scope: 'node', nodeId }).fingerprint });
  const old = runner.create(input(nodes[0].id));
  await until(() => runner.get(old.id).status === 'waiting_review');
  assert.throws(() => runner.createBatch([input(nodes[0].id), input(nodes[3].id)]), /已有流程/);
  assert.equal(queue.list().length, 2, '重叠批量失败没有新增任务');
  const batch = runner.createBatch([input(nodes[1].id), input(nodes[2].id)]);
  await until(() => runner.get(batch.id).status === 'succeeded');
  assert.deepEqual(runner.get(batch.id).nodes.map(node => node.nodeId).sort(), nodes.slice(1, 3).map(node => node.id).sort());
  assert.equal(runner.get(old.id).status, 'waiting_review', '不停止或自动采用旧流程');
  assert.equal(queue.list().length, 4);
  assert.ok(!queue.list().some(job => job.nodeId === nodes[3].id), '不扩展到未确认镜头');
});

test('停止本地等待后的未知远端任务允许其他节点流程，但禁止重跑原节点', async t => {
  const project = await fixture(t);
  const nodes = independentGraph(project, 2);
  let calls = 0;
  const provider = defineProvider({ id: 'unknown-video', displayName: '未知状态', model: 'fixture', kinds: ['video'],
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: false, cost: { mode: 'none' },
    run: async () => { calls++; throw new GenerationProviderError('service', '受理未知', { submissionUnknown: true }); } });
  const { queue, runner } = makeRunner(t, project, [provider]);
  queue.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  const start = nodeId => runner.create({ scope: 'node', nodeId, confirmedGenerations: 1, fingerprint: runner.preview({ scope: 'node', nodeId }).fingerprint });
  const first = start(nodes[0].id);
  await until(() => queue.list()[0].status === 'reconciling');
  await queue.cancel(queue.list()[0].id);
  runner.tick();
  await until(() => runner.get(first.id).status === 'failed');
  assert.throws(() => start(nodes[0].id), /目标节点仍有/);
  start(nodes[1].id);
  await until(() => calls === 2);
  assert.equal(queue.list().find(job => job.nodeId === nodes[0].id).providerStatus, 'stopped_unknown');
});

test('a branch waiting for image adoption keeps syncing siblings and only unblocks its own downstream', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['image', 'video']);
  const workspace = readWorkspace(project), configs = {};
  const graphNodes = ['a', 'b'].flatMap(branch => nodes.map(node => {
    const id = `${node.data.kind}-${branch}`;
    configs[id] = { ...workspace.configs[`${shot.id}:${node.data.kind}`], id, prompt: id };
    return { ...node, id, position: { x: node.position.x, y: branch === 'a' ? 0 : 400 }, data: { ...node.data, configId: id } };
  }));
  writeWorkspace(project, { ...workspace, configs });
  saveWorkflow(project, { nodes: graphNodes, edges: ['a', 'b'].map(branch =>
    ({ id: `edge-${branch}`, source: `image-${branch}`, target: `video-${branch}` })) });
  let releaseB;
  const gate = new Promise(resolve => { releaseB = resolve; });
  const seen = [];
  const { queue, runner } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind, async (input, context) => {
    seen.push(input.nodeId);
    if (input.nodeId === 'image-b') await gate;
    return { artifactId: await registerArtifact(project, input, context) };
  })));
  const run = runner.create({ scope: 'all', confirmedGenerations: 4 });
  await until(() => runner.get(run.id).nodes.find(node => node.nodeId === 'image-a').status === 'waiting_review');
  assert.deepEqual(seen, ['image-a', 'image-b']);
  assert.equal(runner.get(run.id).nodes.find(node => node.nodeId === 'image-b').status, 'running');
  const jobA = queue.list().find(job => job.nodeId === 'image-a');
  runner.chooseCandidate(run.id, 'image-a', jobA.id);
  await until(() => runner.get(run.id).nodes.find(node => node.nodeId === 'video-a').status === 'succeeded');
  assert.equal(seen.includes('video-b'), false);
  releaseB();
  await until(() => runner.get(run.id).nodes.find(node => node.nodeId === 'image-b').status === 'waiting_review');
  assert.equal(runner.get(run.id).status, 'waiting_review');
  runner.chooseCandidate(run.id, 'image-b', queue.list().find(job => job.nodeId === 'image-b').id);
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.equal(queue.list().length, 4);
});

test('independent workflow budget failures leave no partial jobs or supplier submissions', async t => {
  const project = await fixture(t);
  independentGraph(project, 2);
  let calls = 0;
  const provider = defineProvider({ ...artifactProvider(project, 'video', async () => { calls++; return {}; }),
    cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const { queue, runner } = makeRunner(t, project, [provider]);
  queue.saveSettings({ concurrency: 2, outstandingBudget: 5, currency: 'CNY' });
  const run = runner.create({ scope: 'all', confirmedGenerations: 2 });
  assert.equal(runner.get(run.id).status, 'failed');
  assert.match(runner.get(run.id).error, /预留超过/);
  assert.equal(queue.list().length, 0);
  assert.equal(calls, 0);
  assert.equal(runner.get(run.id).nodes.filter(node => node.status === 'pending').length, 1);
  queue.saveSettings({ concurrency: 2, outstandingBudget: 6, currency: 'CNY' });
});

test('parallel failures detach siblings, retain their results and retry all failed identities atomically', async t => {
  const project = await fixture(t);
  independentGraph(project, 3);
  const attempts = new Map(), releases = new Map();
  let price = 0;
  const { queue, runner } = makeRunner(t, project, [defineProvider({ ...artifactProvider(project, 'video', async (input, context) => {
    attempts.set(input.nodeId, (attempts.get(input.nodeId) || 0) + 1);
    if (context.job.attempt === 1) {
      await new Promise(resolve => releases.set(input.nodeId, resolve));
      if (input.nodeId !== 'video-3') throw new GenerationProviderError('service', '暂时失败', { retryable: true });
    }
    return { artifactId: await registerArtifact(project, input, context) };
  }), estimateCost: () => ({ mode: 'estimated', amount: price, currency: 'CNY' }) })]);
  const run = runner.create({ scope: 'all', confirmedGenerations: 3 });
  const ids = queue.list().map(job => job.id).sort();
  releases.get('video-1')();
  await until(() => runner.get(run.id).status === 'failed' && releases.has('video-3'));
  assert.equal(runner.get(run.id).nodes.find(node => node.nodeId === 'video-2').status, 'detached');
  assert.throws(() => runner.retry(run.id), /仍在执行/);
  releases.get('video-2')(); releases.get('video-3')();
  await until(() => queue.list().every(job => !['queued', 'running', 'reconciling'].includes(job.status)));
  price = 3;
  queue.saveSettings({ concurrency: 2, outstandingBudget: 5, currency: 'CNY' });
  assert.throws(() => runner.retry(run.id), /预留超过/);
  assert.ok(queue.list().every(job => job.attempts === 1));
  assert.equal(runner.get(run.id).status, 'failed');
  assert.equal(runner.get(run.id).nodes.find(node => node.nodeId === 'video-3').status, 'detached');
  queue.saveSettings({ concurrency: 2, outstandingBudget: 6, currency: 'CNY' });
  runner.retry(run.id);
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.deepEqual(queue.list().map(job => job.id).sort(), ids);
  assert.deepEqual([...attempts.values()], [2, 2, 1]);
});

test('recovering a detached successful image still requires explicit adoption', async t => {
  const project = await fixture(t);
  independentGraph(project, 2, 'image');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'image', async (input, context) => {
    await gate;
    return { artifactId: await registerArtifact(project, input, context) };
  })]);
  const run = runner.create({ scope: 'all', confirmedGenerations: 2 });
  runner.cancel(run.id); release();
  await until(() => queue.list().every(job => job.status === 'succeeded'));
  runner.retry(run.id);
  assert.equal(runner.get(run.id).status, 'waiting_review');
  assert.ok(runner.get(run.id).nodes.every(node => node.status === 'waiting_review'));
  assert.ok(queue.list().every(job => !job.selected));
});

test('a workflow routes separate video nodes to their selected services and freezes independent prices', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const workspace = readWorkspace(project), base = workspace.configs[`${shot.id}:video`];
  const choices = ['kling', 'aliyun-wan'];
  const configs = Object.fromEntries(choices.map(id => [id, { ...base, id, videoProviderId: id, durationSeconds: 5 }]));
  writeWorkspace(project, { ...workspace, configs });
  saveWorkflow(project, { nodes: choices.map((id, i) => ({ ...nodes[0], id, position: { x: i * 500, y: 0 }, data: { ...nodes[0].data, configId: id } })), edges: [] });
  const seen = [];
  const providers = choices.map((id, i) => defineProvider({ id: `${id}-video`, displayName: id, model: `fixture-${id}`, kinds: ['video'],
    sourceType: 'generated', executionLocation: 'local', realGeneration: true, sendsAssets: false, cost: { mode: 'estimated', amount: i + 1, currency: 'CNY' },
    run: async (input, context) => { seen.push({ id, model: context.job.model }); return { artifactId: await registerArtifact(project, input, context) }; } }));
  const queue = new JobQueue(project, { providers, defaultVideoProviderId: 'aliyun-wan-video' });
  const runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  onCleanup(t, () => stopRunner(runner, queue));
  const quote = runner.preview({ scope: 'all' });
  assert.equal(quote.inputs.get('kling').providerId, 'kling-video');
  assert.equal(queue.info('video', quote.inputs.get('kling')).cost.amount, 1);
  assert.equal(queue.info('video', quote.inputs.get('aliyun-wan')).cost.amount, 2);
  assert.equal(queue.list().length, 0, 'a preview must not submit');
  const run = runner.create({ scope: 'all', confirmedGenerations: 2, fingerprint: quote.fingerprint });
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.deepEqual(seen, [{ id: 'kling', model: 'fixture-kling' }, { id: 'aliyun-wan', model: 'fixture-aliyun-wan' }]);
  assert.deepEqual(new Set(queue.list().map(job => job.provider)), new Set(['kling-video', 'aliyun-wan-video']));
});

test('Wan workflow quotes planned first frames but cannot submit without a real selected image', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['image', 'video']);
  const ws = readWorkspace(project), key = `${shot.id}:video`;
  writeWorkspace(project, { ...ws, configs: { ...ws.configs, [key]: { ...ws.configs[key], videoProviderId: 'aliyun-wan', durationSeconds: 5 } } });
  const video = require('./cloud-video-providers.cjs').createCloudVideoProvider({ providerId: 'aliyun-wan', apiKey: 'fixture-wan-key',
    baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'wan2.6-i2v', billing: { resolution: '720p', unit: 'second' },
    fetchImpl: async () => assert.fail('quote must never call API') });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'image'), video]);
  const quote = runner.preview({ scope: 'all' });
  assert.deepEqual(quote.inputs.get(nodes[1].id).pendingImageRoles, ['first_frame']);
  const cost = queue.info('video', quote.inputs.get(nodes[1].id)).cost;
  assert.equal(cost.mode, 'estimated');assert.equal(cost.amount, 3);assert.equal(cost.currency, 'CNY');
  assert.throws(() => queue.enqueue({ ...quote.inputs.get(nodes[1].id), nodeId: null }), /首帧/);
  assert.equal(queue.list().length, 0);
});

test('candidate jobs are distinct, wait for selection, and pass only the chosen image downstream after reopening', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['image', 'video']);
  const workspace = readWorkspace(project);
  const key = `${shot.id}:image`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], candidateCount: 3 } } });
  let runner;
  const queue = new JobQueue(project, { providers: [artifactProvider(project, 'image', async (input, context) => {
    if (input.candidateIndex === 1) throw new Error('one candidate failed');
    return { artifactId: await registerArtifact(project, input, context) };
  }), artifactProvider(project, 'video')] });
  runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  onCleanup(t, () => stopRunner(runner, queue));
  const quote = runner.preview({ scope: 'all' });
  assert.equal(quote.generations, 4);
  assert.throws(() => runner.create({ scope: 'all', confirmedGenerations: 2 }), /数量/);
  const run = runner.create({ scope: 'all', confirmedGenerations: 4, fingerprint: quote.fingerprint });
  await until(() => runner.get(run.id).status === 'waiting_review');
  const images = queue.list().filter(job => job.kind === 'image');
  assert.equal(images.length, 3);
  assert.equal(new Set(images.map(job => job.candidateIndex)).size, 3);
  assert.equal(queue.list().filter(job => job.kind === 'video').length, 0);
  runner.stop();
  runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  assert.equal(runner.get(run.id).status, 'waiting_review');
  assert.throws(() => runner.chooseCandidate(run.id, nodes[0].id, images.find(job => job.status === 'failed').id), /候选/);
  const chosen = images.find(job => job.candidateIndex === 0);
  runner.chooseCandidate(run.id, nodes[0].id, chosen.id);
  await until(() => runner.get(run.id).status === 'succeeded');
  const video = queue.list().find(job => job.kind === 'video');
  assert.equal(queue.input(video.id).mediaInputs[0].jobId, chosen.id);
  assert.equal(queue.list().filter(job => job.kind === 'image').length, 3);
});

test('explicit character references and first/last frames are frozen and invalid frame combinations are rejected', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const library = new AssetReferenceLibrary(project);
  const start = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'character', name: '小明' })).assets[0];
  const end = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference', name: '尾帧' })).assets[0];
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  const config = { ...workspace.configs[key], videoInputMode: 'first_last_frame', referenceVersionIds: [start.latestVersion.id, end.latestVersion.id],
    referenceRoles: { [start.latestVersion.id]: 'first_frame', [end.latestVersion.id]: 'last_frame' } };
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: config } });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  const preview = runner.preview({ scope: 'node', nodeId: nodes[0].id });
  const run = runner.create({ scope: 'node', nodeId: nodes[0].id, confirmedGenerations: 1, fingerprint: preview.fingerprint });
  await until(() => runner.get(run.id).status === 'succeeded');
  const refs = queue.input(queue.list()[0].id).assetRefs;
  assert.equal(queue.input(queue.list()[0].id).videoInputMode, 'first_last_frame');
  assert.equal(refs.find(ref => ref.name === '小明').role, 'first_frame');
  assert.equal(refs.find(ref => ref.name === '尾帧').role, 'last_frame');
  const updated = readWorkspace(project);
  writeWorkspace(project, { ...updated, configs: { ...updated.configs, [key]: { ...config, referenceRoles: { [end.latestVersion.id]: 'last_frame' } } } });
  assert.throws(() => runner.preview({ scope: 'node', nodeId: nodes[0].id }), /首帧/);
});

test('an explicit first frame does not inherit the shot scene reference for H3', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const library = new AssetReferenceLibrary(project);
  const frame = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference', name: '已采用首帧' })).assets[0];
  const scene = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'scene', name: '警长办公室' })).assets[0];
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs,
    [key]: { ...workspace.configs[key], referenceVersionIds: [frame.latestVersion.id], referenceRoles: { [frame.latestVersion.id]: 'first_frame' } } },
    scriptEntities: { ...(workspace.scriptEntities || {}), office: { id: 'office', type: 'scene', name: '警长办公室', description: '办公室', sourceQuote: '办公室', shotIds: [shot.id], reference: { assetId: scene.id, versionId: scene.latestVersion.id }, referenceImages: [] } } });
  const { queue, runner } = makeRunner(t, project, [{ ...artifactProvider(project, 'video'), id: 'minimax-video', model: 'MiniMax-H3' }]);
  const preview = runner.preview({ scope: 'node', nodeId: nodes[0].id });
  const refs = preview.inputs.get(nodes[0].id).assetRefs;
  assert.deepEqual(refs.map(ref => ref.versionId), [frame.latestVersion.id]);
  require('../shared/minimax-options.cjs').validateVideoInput({ ...preview.inputs.get(nodes[0].id), durationSeconds: 6 }, 'MiniMax-H3', '768p');
  runner.stop();
  queue.stop();
});

test('frame modes retain empty drafts but reject missing frames before creating a run or job', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  for (const videoInputMode of ['first_frame', 'first_last_frame']) {
    writeWorkspace(project, { ...readWorkspace(project), configs: { [key]: { ...workspace.configs[key], videoInputMode } } });
    assert.equal(readWorkspace(project).configs[key].videoInputMode, videoInputMode);
    assert.throws(() => runner.preview({ scope: 'node', nodeId: nodes[0].id }), /选择一张首帧/);
  }
  const library = new AssetReferenceLibrary(project);
  const frame = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference', name: '首帧' })).assets[0];
  writeWorkspace(project, { ...readWorkspace(project), configs: { [key]: { ...workspace.configs[key], videoInputMode: 'first_last_frame',
    referenceVersionIds: [frame.latestVersion.id], referenceRoles: { [frame.latestVersion.id]: 'first_frame' } } } });
  assert.throws(() => runner.preview({ scope: 'node', nodeId: nodes[0].id }), /选择一张尾帧/);
  assert.equal(queue.list().length, 0);
  assert.equal(runner.list().length, 0);
});

test('connected first and last frames exclude inherited shot references and keep their roles at submission', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const library = new AssetReferenceLibrary(project);
  const frames = [];
  for (const name of ['起始画面', '结束画面', '镜头场景']) frames.push((await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference', name })).assets[0]);
  require('./continuity-store.cjs').setShotAssetReference(project, shot.id, frames[2].id, frames[2].latestVersion.id, 'general');
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  writeWorkspace(project, { ...workspace, configs: { [key]: { ...workspace.configs[key], videoInputMode: 'first_last_frame', referenceRoles: { start: 'first_frame', end: 'last_frame' } } } });
  const sources = ['start', 'end'].map((id, index) => ({ id, type: 'media', shotId: null, position: { x: -500, y: index * 300 },
    data: { kind: 'image', kindLabel: '图片素材', label: id, referenceVersionId: frames[index].latestVersion.id, meta: '', tone: 'cyan', status: 'ready' } }));
  saveWorkflow(project, { nodes: [...sources, ...nodes], edges: sources.map(source => ({ id: `edge-${source.id}`, source: source.id, target: nodes[0].id })) });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  const scope = { scope: 'node', nodeId: nodes[0].id };
  const quote = runner.preview(scope);
  assert.deepEqual(quote.inputs.get(nodes[0].id).assetRefs.map(ref => [ref.versionId, ref.role]),
    [[frames[0].latestVersion.id, 'first_frame'], [frames[1].latestVersion.id, 'last_frame']]);
  const run = runner.create({ ...scope, confirmedGenerations: 1, fingerprint: quote.fingerprint });
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.deepEqual(Object.fromEntries(queue.input(queue.list()[0].id).assetRefs.map(ref => [ref.versionId, ref.role])),
    { [frames[0].latestVersion.id]: 'first_frame', [frames[1].latestVersion.id]: 'last_frame' });
});

test('two upstream generators supply adopted first and last frames without becoming outdated', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['image', 'video']);
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  const secondImage = { ...nodes[0], id: 'end-image', position: { x: 0, y: 400 } };
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], videoInputMode: 'first_last_frame',
    referenceRoles: { [nodes[0].id]: 'first_frame', [secondImage.id]: 'last_frame' } } } });
  saveWorkflow(project, { nodes: [nodes[0], secondImage, nodes[1]], edges: [nodes[0], secondImage].map(source => ({ id: `edge-${source.id}`, source: source.id, target: nodes[1].id })) });
  const { queue, runner } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const quote = runner.preview({ scope: 'all' });
  assert.deepEqual(quote.inputs.get(nodes[1].id).pendingImageRoles, ['first_frame', 'last_frame']);
  const run = runner.create({ scope: 'all', confirmedGenerations: 3, fingerprint: quote.fingerprint });
  await until(() => runner.get(run.id).nodes.filter(node => node.kind === 'image').every(node => node.status === 'waiting_review'));
  for (const node of [nodes[0], secondImage]) runner.chooseCandidate(run.id, node.id, queue.list().find(job => job.nodeId === node.id).id);
  await until(() => runner.get(run.id).status === 'succeeded');
  const video = queue.input(queue.list().find(job => job.kind === 'video').id);
  assert.deepEqual(Object.fromEntries(video.mediaInputs.map(media => [media.sourceNodeId, media.role])),
    { [nodes[0].id]: 'first_frame', [secondImage.id]: 'last_frame' });
  assert.deepEqual(runner.changedInputs(run.id, [nodes[1].id]), []);
  assert.equal(runner.productionState().nodes.find(node => node.nodeId === nodes[1].id).needsUpdate, false);
});

test('text mode excludes inherited images and two versions of one asset can be used as separate frames', async t => {
  const project = await fixture(t);
  const { shot, nodes } = configure(project, ['video']);
  const library = new AssetReferenceLibrary(project);
  const asset = (await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference', name: '同场景不同画面' })).assets[0];
  const last = await library.copyImage(path.join(__dirname, 'fixtures/reference.png'), null, asset.id, {});
  require('./continuity-store.cjs').setShotAssetReference(project, shot.id, asset.id, asset.latestVersion.id, 'general');
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  writeWorkspace(project, { ...workspace, configs: { [key]: { ...workspace.configs[key], videoInputMode: 'text' } } });
  assert.deepEqual(runner.preview({ scope: 'node', nodeId: nodes[0].id }).inputs.get(nodes[0].id).assetRefs, []);
  writeWorkspace(project, { ...readWorkspace(project), configs: { [key]: { ...workspace.configs[key], videoInputMode: 'first_last_frame',
    referenceVersionIds: [asset.latestVersion.id, last.id], referenceRoles: { [asset.latestVersion.id]: 'first_frame', [last.id]: 'last_frame' } } } });
  const scope = { scope: 'node', nodeId: nodes[0].id };
  const preview = runner.preview(scope);
  assert.deepEqual(preview.inputs.get(nodes[0].id).assetRefs.map(ref => [ref.versionId, ref.role]),
    [[asset.latestVersion.id, 'first_frame'], [last.id, 'last_frame']]);
  const run = runner.create({ ...scope, confirmedGenerations: 1, fingerprint: preview.fingerprint });
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.deepEqual(Object.fromEntries(queue.input(queue.list()[0].id).assetRefs.map(ref => [ref.versionId, ref.role])),
    { [asset.latestVersion.id]: 'first_frame', [last.id]: 'last_frame' });
});

test('workflow budget is checked before any job or run is created and pricing changes invalidate confirmation', async t => {
  const project = await fixture(t);
  configure(project, ['script', 'image', 'video']);
  const { estimateVideoCost } = require('./video-pricing.cjs');
  let maxAmount = 1;
  const video = defineProvider({ id: 'priced-video', displayName: '预算测试', model: 'doubao-seedance-2-0-260128',
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: true, kinds: ['video'], cost: { mode: 'unknown' },
    estimateCost: input => estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', billing: { maxAmount } }, input),
    run: async () => assert.fail('must not submit') });
  const queue = new JobQueue(project, { providers: [artifactProvider(project, 'image'), video] });
  const workflow = new WorkflowRunner(project, queue);
  onCleanup(t, () => stopRunner(workflow, queue));
  assert.throws(() => workflow.create({ scope: 'all', confirmedGenerations: 2 }), /超过单次预算/);
  assert.equal(workflow.list().length, 0); assert.equal(queue.list().length, 0);
  maxAmount = 10;
  const preview = workflow.preview({ scope: 'all' });
  maxAmount = 20;
  assert.throws(() => workflow.create({ scope: 'all', confirmedGenerations: 2, fingerprint: preview.fingerprint }), /已变化/);
  assert.equal(workflow.list().length, 0); assert.equal(queue.list().length, 0);
});

test('candidate quote multiplies price and blocks the total before creating any jobs', async t => {
  const project = await fixture(t);
  const { shot } = configure(project, ['video']);
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], candidateCount: 3 } } });
  const provider = defineProvider({ id: 'priced-candidates', displayName: '多候选报价', model: 'fixture', sourceType: 'generated', executionLocation: 'remote',
    realGeneration: true, sendsAssets: false, kinds: ['video'], cost: { mode: 'unknown' },
    estimateCost: () => ({ mode: 'estimated', amount: 2, currency: 'CNY', details: { budgetLimit: 5, budgetCurrency: 'CNY', blocked: false } }),
    run: async () => assert.fail('must not submit') });
  const { queue, runner } = makeRunner(t, project, [provider]);
  const preview = runner.preview({ scope: 'all' });
  const quote = require('../shared/creation-options.cjs').candidateProviderInfo(queue, 'video', [...preview.inputs.values()][0], 3);
  assert.equal(quote.cost.amount, 6);
  assert.equal(quote.cost.details.blocked, true);
  assert.throws(() => runner.create({ scope: 'all', confirmedGenerations: 3, fingerprint: preview.fingerprint }), /候选总费用/);
  assert.equal(queue.list().length, 0);
  assert.equal(runner.list().length, 0);
});

function makeRunner(t, project, providers) {
  const queue = new JobQueue(project, { providers });
  const runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  onCleanup(t, () => stopRunner(runner, queue));
  return { queue, runner };
}

function runNode(runner, nodeId) {
  const input = { scope: 'node', nodeId };
  const preview = runner.preview(input);
  return runner.create({ ...input, confirmedGenerations: preview.generations, fingerprint: preview.fingerprint });
}

test('project character views generate without a shot and adoption archives and reuses pinned versions', async t => {
  const project = await fixture(t);
  const { editProduction } = require('./agent-production-store.cjs');
  const { editAgentCanvas } = require('./canvas-store.cjs');
  writeWorkspace(project, { ...readWorkspace(project), script: '林夏穿着灰色大衣走进办公室。' });
  editProduction(project, { action: 'entities', entities: [{ id: 'lin', type: 'character', name: '林夏', description: '灰色大衣',
    sourceQuote: '林夏穿着灰色大衣', shotIds: [] }] });
  saveWorkflow(project, { nodes: [], edges: [] });
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'image')]);
  assert.equal(runner.productionState().assets[0].needsReference, true);
  const draft = view => ({ prompt: `林夏 ${view}`, model: '', aspectRatio: '9:16', durationSeconds: 4, assetTarget: { entityId: 'lin', view } });
  for (const view of ['front', 'side']) {
    editAgentCanvas(project, { operations: [
      { action: 'add_node', id: view, kind: 'image', shot: null, label: view, meta: '', x: 0, y: 0 },
      { action: 'configure_asset', id: view, draft: draft(view) },
    ] });
    const run = runNode(runner, view);
    await adoptImage(runner, queue, run.id);
    await until(() => runner.get(run.id).status === 'succeeded');
    const job = queue.list().find(job => job.nodeId === view);
    assert.equal(queue.input(job.id).scope, 'project');
    assert.equal(job.shotId, null);
    const promoted = openDatabase(project.rootPath);
    try {
      const pathRow = promoted.prepare(`SELECT v.relative_path AS relativePath
        FROM assets a JOIN asset_versions v ON v.asset_id = a.id
        WHERE a.project_id = ? AND a.asset_type = 'character' AND json_extract(v.metadata_json, '$.assetTarget.view') = ?
        ORDER BY v.created_at DESC LIMIT 1`).get(project.id, view);
      assert.match(pathRow.relativePath, /^assets\/characters\//);
    } finally { promoted.close(); }
    if (view === 'side') assert.equal(queue.input(job.id).assetRefs.length, 1);
  }
  const entity = readWorkspace(project).scriptEntities.lin;
  assert.equal(entity.referenceImages.length, 2);
  assert.equal(entity.reference.versionId, entity.referenceImages.find(ref => ref.view === 'front').versionId);
  assert.equal(queue.list().filter(job => job.selected).length, 2);
  assert.equal(runner.productionState().assets[0].needsReference, false);
  assert.equal(runner.productionState().nodes.some(node => node.needsUpdate), false);
  assert.equal(listShots(project).length, 0);
  editAgentCanvas(project, { operations: [{ action: 'configure_asset', id: 'front', draft: { ...draft('front'), prompt: '林夏 正面 修订' } }] });
  const run = runNode(runner, 'front');
  await adoptImage(runner, queue, run.id);
  const revised = readWorkspace(project).scriptEntities.lin.referenceImages.find(ref => ref.view === 'front');
  assert.equal(revised.assetId, entity.reference.assetId);
  assert.notEqual(revised.versionId, entity.reference.versionId);
  const db = openDatabase(project.rootPath);
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM asset_versions WHERE asset_id = ?').get(revised.assetId).n, 2); }
  finally { db.close(); }
});

test('adopting scene and prop primary images does not add a self-reference or mark unchanged inputs outdated', async t => {
  const project = await fixture(t);
  const { editProduction } = require('./agent-production-store.cjs');
  const { editAgentCanvas } = require('./canvas-store.cjs');
  writeWorkspace(project, { ...readWorkspace(project), script: '办公室里有一盏台灯。' });
  editProduction(project, { action: 'entities', entities: [
    { id: 'office', type: 'scene', name: '办公室', description: '安静的办公室', sourceQuote: '办公室', shotIds: [] },
    { id: 'lamp', type: 'prop', name: '台灯', description: '金属台灯', sourceQuote: '台灯', shotIds: [] },
  ] });
  saveWorkflow(project, { nodes: [], edges: [] });
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'image')]);
  for (const [entityId, view] of [['office', 'scene'], ['lamp', 'detail']]) {
    editAgentCanvas(project, { operations: [
      { action: 'add_node', id: entityId, kind: 'image', shot: null, label: entityId, meta: '', x: 0, y: 0 },
      { action: 'configure_asset', id: entityId, draft: { prompt: entityId, model: '', aspectRatio: '16:9', durationSeconds: 4, assetTarget: { entityId, view } } },
    ] });
    const run = runNode(runner, entityId);
    await adoptImage(runner, queue, run.id);
    await until(() => runner.get(run.id).status === 'succeeded');
    assert.equal(runner.preview({ scope: 'node', nodeId: entityId }).inputs.get(entityId).assetRefs.length, 0);
    assert.equal(runner.productionState().nodes.find(node => node.nodeId === entityId).needsUpdate, false);
  }
});

test('changing a first frame plan blocks unsubmitted video and marks only its dependent nodes outdated', async t => {
  const project = await fixture(t);
  const { nodes, shot } = configure(project, ['image', 'video']);
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const run = runner.create({ scope: 'all', confirmedGenerations: 2 });
  await until(() => runner.get(run.id).status === 'waiting_review');
  const image = queue.list()[0];
  const workspace = readWorkspace(project), key = `${shot.id}:image`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], prompt: '调整人物服装', revision: 1 } } });
  assert.throws(() => runner.chooseCandidate(run.id, nodes[0].id, image.id), /已变化/);
  assert.equal(queue.list().length, 1);
  runner.cancel(run.id);
  queue.select(image.id);
  const report = runner.productionState();
  assert.equal(report.nodes.find(node => node.nodeId === nodes[0].id).needsUpdate, true);
  assert.throws(() => runner.retry(run.id), /不会重试旧输入/);
});

test('adopted candidate seed offsets and unchanged inputs do not invalidate completed nodes', async t => {
  const project = await fixture(t);
  const { nodes, shot } = configure(project, ['image', 'video']);
  const workspace = readWorkspace(project), key = `${shot.id}:image`;
  const videoKey = `${shot.id}:video`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], seed: '7', candidateCount: 2 },
    [videoKey]: { ...workspace.configs[videoKey], videoInputMode: 'first_frame' } } });
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const run = runner.create({ scope: 'all', confirmedGenerations: 3 });
  await until(() => runner.get(run.id).status === 'waiting_review');
  runner.chooseCandidate(run.id, nodes[0].id, queue.list().find(job => job.candidateIndex === 1).id);
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.equal(runner.productionState().nodes.some(node => node.needsUpdate), false);
  const current = readWorkspace(project);
  writeWorkspace(project, { ...current, configs: { ...current.configs, [key]: { ...current.configs[key], prompt: '变更首帧', revision: 1 } } });
  const report = runner.productionState();
  assert.equal(report.nodes.find(node => node.nodeId === nodes[1].id).needsUpdate, true);
});

async function adoptImage(runner, queue, runId) {
  await until(() => runner.get(runId).status === 'waiting_review');
  const node = runner.get(runId).nodes.find(item => item.kind === 'image' && item.status === 'waiting_review');
  assert.ok(node);
  assert.equal(queue.list().filter(job => job.kind === 'video').length, 0);
  runner.chooseCandidate(runId, node.nodeId, node.jobId);
}

test('single-node generation reuses its completed image, submits only its target, and retries without regenerating sources', async t => {
  const project = await fixture(t);
  const { nodes } = configure(project, ['script', 'image', 'video', 'review']);
  let calls = 0;
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'image'), artifactProvider(project, 'video', async (input, context) => {
    if (++calls === 1) throw new Error('transient');
    return { state: 'succeeded', artifactId: await registerArtifact(project, input, context) };
  })]);
  const imageRun = runNode(runner, nodes[1].id);
  await adoptImage(runner, queue, imageRun.id);
  await until(() => runner.get(imageRun.id).status === 'succeeded');
  assert.deepEqual(queue.list().map(job => job.kind), ['image']);
  const image = queue.list()[0];
  // Existing adopted jobs may predate persisted providerId in input_json; the DB provider is authoritative.
  const db = openDatabase(project.rootPath);
  try {
    const input = JSON.parse(db.prepare('SELECT input_json FROM generation_jobs WHERE id = ?').get(image.id).input_json);
    delete input.providerId;
    db.prepare('UPDATE generation_jobs SET input_json = ? WHERE id = ?').run(JSON.stringify(input), image.id);
  } finally { db.close(); }
  const preview = runner.preview({ scope: 'node', nodeId: nodes[2].id });
  assert.equal(preview.generations, 1);
  assert.deepEqual(preview.snapshot.nodes.map(node => node.id), [nodes[1].id, nodes[2].id]);
  const videoInput = preview.inputs.get(nodes[2].id);
  assert.equal(videoInput.mediaInputs.length, 1);
  assert.equal(videoInput.mediaInputs[0].artifactId, image.artifactId);
  assert.equal(videoInput.mediaInputs[0].role, 'first_frame');
  require('../shared/minimax-options.cjs').validateVideoInput({ ...videoInput, durationSeconds: 6 }, 'MiniMax-Hailuo-2.3-Fast', '768p');
  const videoRun = runNode(runner, nodes[2].id);
  await until(() => runner.get(videoRun.id).status === 'failed');
  runner.retry(videoRun.id);
  await until(() => runner.get(videoRun.id).status === 'succeeded');
  const saved = runner.get(videoRun.id);
  const source = saved.nodes.find(node => node.nodeId === nodes[1].id);
  assert.equal(saved.scope, 'node');
  assert.equal(source.reused, true);
  assert.equal(source.status, 'succeeded');
  assert.equal(source.jobId, null);
  assert.equal(source.output.artifactId, image.artifactId);
  assert.equal(saved.nodes.some(node => node.kind === 'review'), false);
  assert.equal(queue.list().length, 2);
  const video = queue.list().find(job => job.kind === 'video');
  assert.equal(video.attempts, 2);
  assert.equal(queue.input(video.id).mediaInputs[0].artifactId, image.artifactId);
});

test('single-node confirmation rejects unavailable or changed sources and stale target confirmation before submission', async t => {
  const project = await fixture(t);
  const { nodes } = configure(project, ['script', 'image', 'video']);
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const target = { scope: 'node', nodeId: nodes[2].id, confirmedGenerations: 1 };
  assert.throws(() => runner.preview(target), /尚无当前配置的已完成图片/);
  for (const nodeId of ['unknown-node', nodes[0].id]) assert.throws(() => runner.preview({ scope: 'node', nodeId }), /请选择/);
  assert.equal(queue.list().length, 0);
  const imageRun = runNode(runner, nodes[1].id);
  await adoptImage(runner, queue, imageRun.id);
  await until(() => runner.get(imageRun.id).status === 'succeeded');
  assert.throws(() => runner.create(target), /先准备并确认费用/);
  const quoted = runner.preview(target);
  const workspace = readWorkspace(project);
  const videoId = nodes[2].data.configId;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs,
    [videoId]: { ...workspace.configs[videoId], prompt: 'new target', revision: 1 } } });
  assert.throws(() => runner.create({ ...target, fingerprint: quoted.fingerprint }), /已变化/);
  const current = readWorkspace(project);
  writeWorkspace(project, { ...current, script: '角色已改变的剧本' });
  assert.throws(() => runner.preview(target), /剧本、参考资料或项目设定已变化/);
  writeWorkspace(project, { ...readWorkspace(project), script: current.script });
  const imageId = nodes[1].data.configId;
  writeWorkspace(project, { ...readWorkspace(project), configs: { ...current.configs,
    [imageId]: { ...current.configs[imageId], prompt: 'new source', revision: 1 } } });
  assert.throws(() => runner.preview(target), /尚无当前配置的已完成图片/);
  assert.equal(runner.list().length, 1);
  assert.equal(queue.list().length, 1);
});

for (const changedTarget of [false, true]) test(`批量视频保留已采用首帧的单节点冻结范围，目标新增连线仍拒绝=${changedTarget}`, async t => {
  const project = await fixture(t), { nodes } = configure(project, ['script', 'image', 'video']);
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const imageRun = runNode(runner, nodes[1].id);
  await adoptImage(runner, queue, imageRun.id);
  await until(() => runner.get(imageRun.id).status === 'succeeded');
  const graph = workflowState(project), second = { ...graph.nodes.find(node => node.id === nodes[2].id), id: 'second-video' };
  graph.nodes.push(second);
  graph.edges.push({ id: 'second-frame', source: nodes[1].id, target: second.id });
  saveWorkflow(project, graph);
  const inputs = [nodes[2].id, second.id].map(nodeId => ({ scope: 'node', nodeId, confirmedGenerations: 1,
    fingerprint: runner.preview({ scope: 'node', nodeId }).fingerprint }));
  runner.stop();
  const batch = runner.createBatch(inputs);
  if (changedTarget) {
    const changed = workflowState(project);
    changed.edges.push({ id: 'new-target-input', source: nodes[0].id, target: nodes[2].id });
    saveWorkflow(project, changed);
  }
  runner.advance(runner.get(batch.id));
  if (changedTarget) {
    assert.equal(runner.get(batch.id).status, 'failed');
    assert.match(runner.get(batch.id).error, /画布连接已变化/);
    assert.equal(queue.list().length, 1, '真实目标输入变化时不提交视频');
  } else {
    await until(() => queue.list().filter(job => job.kind === 'video').every(job => job.status === 'succeeded') && queue.list().length === 3);
    runner.advance(runner.get(batch.id));
    assert.equal(runner.get(batch.id).status, 'succeeded');
    for (const job of queue.list().filter(job => job.kind === 'video')) {
      assert.equal(queue.input(job.id).mediaInputs[0].artifactId, runner.get(imageRun.id).nodes.find(node => node.nodeId === nodes[1].id).output.artifactId);
    }
    assert.equal(queue.list().filter(job => job.kind === 'image').length, 1, '不重跑首帧生成');
  }
});

test('editing a reused source after confirmation prevents the pending video from being submitted', async t => {
  const project = await fixture(t);
  const { nodes, shot } = configure(project, ['image', 'video']);
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const imageRun = runNode(runner, nodes[0].id);
  await adoptImage(runner, queue, imageRun.id);
  await until(() => runner.get(imageRun.id).status === 'succeeded');
  runner.stop();
  const run = runNode(runner, nodes[1].id);
  const workspace = readWorkspace(project), key = `${shot.id}:image`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], prompt: '新首帧', revision: 1 } } });
  runner.advance(runner.get(run.id));
  assert.equal(runner.get(run.id).status, 'failed');
  assert.match(runner.get(run.id).error, /采用版本或输入已变化/);
  assert.equal(queue.list().length, 1);
});

test('queue accepts only the frozen reused image and rejects substituted media and provenance', async t => {
  const project = await fixture(t);
  const { nodes } = configure(project, ['image', 'video']);
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const imageRun = runNode(runner, nodes[0].id);
  await adoptImage(runner, queue, imageRun.id);
  await until(() => runner.get(imageRun.id).status === 'succeeded');
  runner.stop();
  const run = runNode(runner, nodes[1].id);
  const preview = runner.preview({ scope: 'node', nodeId: nodes[1].id });
  const input = { ...preview.inputs.get(nodes[1].id), mediaInputs: runner.mediaInputs(run.id, nodes[1].id, preview.snapshot) };
  const media = input.mediaInputs[0];
  for (const change of [{ artifactId: randomUUID() }, { sourceNodeId: nodes[1].id }, { jobId: randomUUID() }, { sha256: 'f'.repeat(64) }]) {
    assert.throws(() => queue.enqueueDetailed({ ...input, mediaInputs: [{ ...media, ...change }] }, { workflowRunId: run.id }), /上游媒体/);
  }
  const db = openDatabase(project.rootPath);
  try {
    db.prepare('UPDATE workflow_run_nodes SET input_snapshot_json = ? WHERE run_id = ? AND node_id = ?')
      .run(JSON.stringify({ reusedOutput: { ...media, sha256: 'f'.repeat(64) } }), run.id, nodes[0].id);
    assert.throws(() => queue.enqueueDetailed(input, { workflowRunId: run.id }), /上游媒体/);
  } finally { db.close(); }
  assert.equal(queue.list().length, 1);
});

test('standalone prompt-only nodes run without requiring a project script', async t => {
  const project = await fixture(t);
  const { nodes, shot } = configure(project, ['video'], { script: '' });
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  const run = runNode(runner, nodes[0].id);
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.equal(queue.input(queue.list()[0].id).script, shot.title);
});

test('image and video workflows freeze project context without a script input node', async t => {
  const project = await fixture(t);
  const { shot } = configure(project, ['image', 'video']);
  const current = readWorkspace(project);
  writeWorkspace(project, { ...current, scriptRanges: { [shot.id]: { start: 0, end: 3 } } });
  const { runner, queue } = makeRunner(t, project, ['image', 'video'].map(kind => artifactProvider(project, kind)));
  const run = runner.create({ scope: 'all', confirmedGenerations: 2 });
  await adoptImage(runner, queue, run.id);
  writeWorkspace(project, { ...readWorkspace(project), script: '运行之后修改的剧本' });
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.deepEqual(runner.get(run.id).nodes.map(node => node.kind), ['image', 'video']);
  assert.equal(queue.list().length, 2);
  for (const job of queue.list()) {
    const input = queue.input(job.id);
    assert.equal(input.script, current.script);
    assert.deepEqual(input.scriptRange, { start: 0, end: 3 });
  }
});

test("canvas image sources freeze references without submitting image generation", async (t) => {
  const project = await fixture(t);
  const { nodes } = configure(project, ["video"]);
  const library = new AssetReferenceLibrary(project);
  const imported = await library.importAssets([path.join(__dirname, "fixtures/reference.png")], { type: "reference" });
  assert.equal(imported.failures.length, 0);
  const versionId = imported.assets[0].latestVersion.id;
  const source = { id: "local-image", type: "media", shotId: null, position: { x: 0, y: 0 },
    data: { kind: "image", kindLabel: "图片素材", label: "reference.png", meta: "", configId: null, referenceVersionId: versionId, status: "素材", tone: "cyan" } };
  const graph = { nodes: [source, ...nodes], edges: [{ id: "reference-video", source: source.id, target: nodes[0].id, sourceHandle: "image:out", targetHandle: "video:in" }] };
  saveWorkflow(project, graph);
  assert.deepEqual(workflowState(project).nodes.find(node => node.id === source.id), source);
  assert.throws(() => saveWorkflow(project, { ...graph, nodes: [{ ...source, data: { ...source.data, referenceVersionId: randomUUID() } }, ...nodes] }), /图片素材/);
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, "video")]);
  const preview = runner.preview({ scope: "all" });
  assert.equal(preview.generations, 1);
  assert.equal(preview.inputs.get(nodes[0].id).assetRefs[0].versionId, versionId);
  assert.equal(preview.inputs.get(nodes[0].id).assetRefs[0].role, 'reference_image');
  assert.equal(preview.inputs.get(nodes[0].id).mediaInputs.length, 0);
  const workspace = readWorkspace(project), configId = nodes[0].data.configId;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs,
    [configId]: { ...workspace.configs[configId], referenceRoles: { [source.id]: 'first_frame' } } } });
  assert.equal(runner.preview({ scope: 'all' }).inputs.get(nodes[0].id).assetRefs[0].role, 'first_frame');
  const run = runner.create({ scope: "all", confirmedGenerations: 1 });
  saveWorkflow(project, { nodes: [], edges: [] });
  await until(() => runner.get(run.id).status === "succeeded");
  assert.equal(queue.list().length, 1);
  assert.equal(queue.list()[0].kind, "video");
  assert.equal(queue.input(queue.list()[0].id).assetRefs[0].versionId, versionId);
  assert.equal(queue.input(queue.list()[0].id).assetRefs[0].role, 'first_frame');
  assert.equal(runner.get(run.id).nodes.find(node => node.nodeId === source.id).jobId, null);
});

test("freezes graph and generation input even when the live workspace and nodes are edited", async (t) => {
  const project = await fixture(t);
  const setup = configure(project, ["script", "video"]);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const providers = [artifactProvider(project, "video", async (input, context) => {
    await gate;
    return { state: "succeeded", artifactId: await registerArtifact(project, input, context) };
  })];
  const { queue, runner } = makeRunner(t, project, providers);
  const run = runner.create({ scope: "all", confirmedGenerations: 1 });
  await until(() => queue.list()[0]?.status === "running");

  const current = readWorkspace(project);
  const configId = `${setup.shot.id}:video`;
  writeWorkspace(project, { ...current, script: "修改后的剧本", configs: {
    ...current.configs, [configId]: { ...current.configs[configId], prompt: "修改后提示词", revision: 1 },
  } });
  saveWorkflow(project, { nodes: [], edges: [] });
  release();

  await until(() => runner.get(run.id).status === "succeeded");
  const saved = runner.get(run.id);
  assert.equal(saved.workspaceRevision, setup.workspace.revision);
  assert.equal(saved.nodes.length, 2);
  assert.deepEqual(saved.nodes.find(node => node.kind === 'script').output,
    { kind: 'text', text: '一段冻结剧本', workspaceRevision: setup.workspace.revision });
  assert.equal(queue.input(saved.nodes.find((node) => node.kind === "video").jobId).script, "一段冻结剧本");
  assert.equal(queue.input(saved.nodes.find((node) => node.kind === "video").jobId).prompt, "原始提示词-video");
});

test('the queue refuses missing or substituted upstream text before submitting generation', async t => {
  const project = await fixture(t);
  const setup = configure(project, ['script', 'video']);
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video')]);
  runner.stop();
  const preview = runner.preview({ scope: 'all' });
  const run = runner.create({ scope: 'all', confirmedGenerations: 1 });
  const input = preview.inputs.get(setup.nodes[1].id);
  assert.throws(() => queue.enqueueDetailed(input, { workflowRunId: run.id }), /上游剧本/);
  const db = openDatabase(project.rootPath);
  try {
    db.prepare("UPDATE workflow_run_nodes SET status = 'succeeded', output_json = ? WHERE run_id = ? AND node_id = ?")
      .run(JSON.stringify({ kind: 'text', text: '替换剧本', workspaceRevision: setup.workspace.revision }), run.id, setup.nodes[0].id);
    assert.throws(() => queue.enqueueDetailed({ ...input, script: '替换剧本' }, { workflowRunId: run.id }), /上游剧本/);
    db.prepare('UPDATE workflow_run_nodes SET output_json = ? WHERE run_id = ? AND node_id = ?')
      .run(JSON.stringify({ kind: 'text', text: setup.workspace.script, workspaceRevision: setup.workspace.revision }), run.id, setup.nodes[0].id);
    assert.throws(() => queue.enqueueDetailed({ ...input, script: '另一个输入' }, { workflowRunId: run.id }), /上游剧本/);
  } finally { db.close(); }
  assert.equal(queue.list().length, 0);
  assert.equal(runner.get(run.id).nodes.find(node => node.kind === 'video').status, 'pending');
});

test("passes a trusted upstream image to video and waits for an explicit human review", async (t) => {
  const project = await fixture(t);
  const { shot } = configure(project, ["script", "image", "video", "review"]);
  const seen = [];
  const providers = ["image", "video"].map((kind) => artifactProvider(project, kind, async (input, context) => {
    seen.push(input);
    return { state: "succeeded", artifactId: await registerArtifact(project, input, context) };
  }));
  const { queue, runner } = makeRunner(t, project, providers);
  const run = runner.create({ scope: "all", confirmedGenerations: 2 });
  await adoptImage(runner, queue, run.id);
  await until(() => runner.get(run.id).nodes.some(node => node.kind === 'review' && node.status === 'waiting_review'));
  const waiting = runner.get(run.id);
  const imageJob = queue.list().find((job) => job.kind === "image");
  const videoInput = seen.find((input) => input.kind === "video");
  assert.equal(videoInput.mediaInputs.length, 1);
  assert.equal(videoInput.mediaInputs[0].artifactId, imageJob.artifactId);
  assert.equal(videoInput.mediaInputs[0].sourcePort, "image:out");
  assert.equal(videoInput.mediaInputs[0].targetPort, "video:in");
  assert.equal(videoInput.mediaInputs[0].role, 'first_frame');
  assert.equal("path" in videoInput.mediaInputs[0], false);
  const reviewNode = waiting.nodes.find((node) => node.kind === "review");
  assert.equal(reviewNode.status, "waiting_review");
  assert.equal(reviewNode.mediaInputs[0].kind, "video");
  assert.throws(() => runner.create({ scope: "all", confirmedGenerations: 2 }), /已有流程/);

  runner.review(run.id, reviewNode.nodeId, { decision: "changes_requested", note: "调整镜头节奏" });
  assert.equal(runner.get(run.id).status, "changes_requested");
  runner.retry(run.id);
  await until(() => runner.get(run.id).status === "waiting_review");
  assert.equal(queue.list().length, 2);
  runner.review(run.id, reviewNode.nodeId, { decision: "approved", note: "工作流审核通过" });
  await until(() => runner.get(run.id).status === "succeeded");
  assert.equal(listShots(project).find((item) => item.id === shot.id).status, "draft");
});

test("stopping a run detaches submitted work and resumes without duplicate submission", async (t) => {
  const project = await fixture(t);
  configure(project, ["script", "video"]);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, "video", async (input, context) => {
    await gate;
    return { state: "succeeded", artifactId: await registerArtifact(project, input, context) };
  })]);
  const run = runner.create({ scope: "all", confirmedGenerations: 1 });
  await until(() => queue.list()[0]?.status === "running");
  runner.cancel(run.id);
  assert.equal(runner.get(run.id).status, "stopped");
  assert.equal(runner.get(run.id).nodes.find((node) => node.kind === "video").status, "detached");
  assert.throws(() => runner.retry(run.id), /仍在执行/);
  release();
  await until(() => queue.list()[0]?.status === "succeeded");
  runner.retry(run.id);
  await until(() => runner.get(run.id).status === "succeeded");
  assert.equal(queue.list().length, 1);
});

test('detached failed jobs cannot retry old inputs after a prompt change', async t => {
  const project = await fixture(t);
  const { shot } = configure(project, ['video']);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, 'video', async () => {
    await gate;
    throw new Error('transient');
  })]);
  const run = runner.create({ scope: 'all', confirmedGenerations: 1 });
  await until(() => queue.list()[0]?.status === 'running');
  runner.cancel(run.id);
  release();
  await until(() => queue.list()[0]?.status === 'failed');
  const workspace = readWorkspace(project), key = `${shot.id}:video`;
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [key]: { ...workspace.configs[key], prompt: '新镜头方案', revision: 1 } } });
  assert.throws(() => runner.retry(run.id), /不会重试旧输入/);
  assert.equal(queue.list()[0].attempts, 1);
  assert.equal(queue.list().length, 1);
});

test("retries the original failed generation job and preserves successful nodes", async (t) => {
  const project = await fixture(t);
  configure(project, ["script", "video"]);
  let calls = 0;
  const { queue, runner } = makeRunner(t, project, [artifactProvider(project, "video", async (input, context) => {
    if (++calls === 1) throw new Error("transient");
    return { state: "succeeded", artifactId: await registerArtifact(project, input, context) };
  })]);
  const run = runner.create({ scope: "all", confirmedGenerations: 1 });
  await until(() => runner.get(run.id).status === "failed");
  const jobId = queue.list()[0].id;
  assert.equal(runner.get(run.id).nodes.find((node) => node.kind === "script").status, "succeeded");
  runner.retry(run.id);
  await until(() => runner.get(run.id).status === "succeeded");
  assert.equal(queue.list().length, 1);
  assert.equal(queue.list()[0].id, jobId);
  assert.equal(queue.list()[0].attempts, 2);
  assert.equal(runner.get(run.id).nodes.find((node) => node.kind === "script").status, "succeeded");
});

test("refuses to submit generations the caller did not confirm", async (t) => {
  const project = await fixture(t);
  configure(project, ["script", "image", "video"]);
  const { queue, runner } = makeRunner(t, project, ["image", "video"].map((kind) => artifactProvider(project, kind)));
  for (const confirmedGenerations of [undefined, 0, 1, 3, "2", -2]) {
    assert.throws(() => runner.create({ scope: "all", confirmedGenerations }), /2 个生成任务.*重新确认/, String(confirmedGenerations));
  }
  assert.equal(runner.list().length, 0);
  assert.equal(queue.list().length, 0);
  const run = runner.create({ scope: "all", confirmedGenerations: 2 });
  await adoptImage(runner, queue, run.id);
  await until(() => runner.get(run.id).status === "succeeded");
  assert.equal(queue.list().length, 2);
});

test("rejects invalid runs before writing partial history", async (t) => {
  const project = await fixture(t);
  const queue = new JobQueue(project);
  const runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  onCleanup(t, () => stopRunner(runner, queue));
  assert.throws(() => runner.create({ scope: "all" }), /生成节点未绑定镜头/);
  assert.equal(runner.list().length, 0);
  assert.throws(() => runner.get("../../foreign"), /Run 编号/);
});

test('普通项目图片无需镜头或资料即可冻结提示词并准备单张费用预览，绝不提交生成', async t => {
  const project = await fixture(t);
  const { editAgentCanvas } = require('./canvas-store.cjs');
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'image')]);
  const draft = { prompt: '国漫动画电影风格，非写实，2D手绘质感。深夜天文台，林遥坐在冷蓝信号屏前。', model: '', aspectRatio: '16:9', durationSeconds: 8, candidateCount: 1 };
  saveWorkflow(project, { nodes: [], edges: [] });
  editAgentCanvas(project, { operations: [
    { action: 'add_node', id: 'animation', kind: 'image', shot: null, label: '回声信号｜动画首帧', meta: '', x: 0, y: 0 },
    { action: 'configure_asset', id: 'animation', draft },
  ] });
  const preview = runner.preview({ scope: 'node', nodeId: 'animation' });
  assert.equal(preview.generations, 1);
  const input = preview.inputs.get('animation');
  assert.equal(input.scope, 'project');
  assert.equal(input.shotId, null);
  assert.equal(input.prompt, draft.prompt);
  assert.equal(input.script, draft.prompt);
  assert.equal(input.aspectRatio, '16:9');
  assert.equal(input.assetTarget, undefined);
  assert.ok(preview.fingerprint);
  assert.deepEqual(queue.list(), []);
  assert.equal(listShots(project).length, 0);
  assert.deepEqual(readWorkspace(project).scriptEntities, {});
  editAgentCanvas(project, { operations: [{ action: 'configure_asset', id: 'animation', draft: { ...draft, prompt: draft.prompt + '远景' } }] });
  assert.notEqual(runner.preview({ scope: 'node', nodeId: 'animation' }).fingerprint, preview.fingerprint);
});

test('独立图片采用按节点保留，两个普通图片不相互取消采用，旧费用确认随参数变化失效', async t => {
  const project = await fixture(t);
  const { editAgentCanvas } = require('./canvas-store.cjs');
  const { runner, queue } = makeRunner(t, project, [artifactProvider(project, 'image')]);
  saveWorkflow(project, { nodes: [], edges: [] });
  for (const id of ['first', 'second']) {
    editAgentCanvas(project, { operations: [
      { action: 'add_node', id, kind: 'image', shot: null, label: id, meta: '', x: 0, y: 0 },
      { action: 'configure_asset', id, draft: { prompt: id, model: '', aspectRatio: '16:9', durationSeconds: 8 } },
    ] });
    const run = runNode(runner, id);
    await adoptImage(runner, queue, run.id);
    await until(() => runner.get(run.id).status === 'succeeded');
  }
  assert.equal(queue.list().filter(job => job.selected).length, 2);
  assert.equal(runner.productionState().nodes.some(node => node.needsUpdate), false);
  const preview = runner.preview({ scope: 'node', nodeId: 'first' });
  editAgentCanvas(project, { operations: [{ action: 'configure_asset', id: 'first', draft: { prompt: '修改', model: '', aspectRatio: '16:9', durationSeconds: 8 } }] });
  assert.throws(() => runner.create({ scope: 'node', nodeId: 'first', confirmedGenerations: 1, fingerprint: preview.fingerprint }), /变化|重新确认/);
  assert.equal(queue.list().length, 2);
});

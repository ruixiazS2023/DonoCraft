const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { randomUUID } = require('node:crypto');
const { initializeProject, listShots, workflowState, saveWorkflow, openDatabase } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace, createAgentShots } = require('./workspace-store.cjs');
const { referenceRecords, objectReferenceContext, validateObjectReferences } = require('./agent-object-context.cjs');
const { AssetReferenceLibrary } = require('./asset-reference-library.cjs');
const { assetDetail } = require('./continuity-store.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { parseObjectReferenceDrop, OBJECT_REFERENCE_DRAG_TYPE, startObjectReferenceDrag } = require('../app/lib/agent-object-drag.ts');
const { parseAgentWorkspace, emptyAgentWorkspace } = require('../app/lib/agent-workspace-state.ts');
const delay = require('node:timers/promises').setTimeout;
async function fixture(t, converse = async () => ({ reply: '已读取引用。' })) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-object-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  createAgentShots(project, [{ title: '雨夜站台', description: '等候列车', prompt: '雨夜站台远景', aspectRatio: '16:9', durationSeconds: 6 }]);
  const shot = listShots(project)[0], graph = workflowState(project);
  const library = new AssetReferenceLibrary(project);
  const imported = await library.importAssets([path.join(__dirname, 'fixtures/reference.png')], { type: 'reference' }, { shotId: shot.id });
  const asset = imported.assets[0];
  const refs = [{ projectId: project.id, kind: 'node', id: graph.nodes.find(n => n.data.kind === 'image').id }, { projectId: project.id, kind: 'shot', id: shot.id }, { projectId: project.id, kind: 'asset', id: asset.id, versionId: asset.latestVersion.id }];
  const node = { id: 'object-ref-image', type: 'media', shotId: null, position: { x: -400, y: 0 }, data: { kind: 'image', kindLabel: '图片素材', label: '参考图片', meta: '引用素材', status: 'draft', tone: 'cyan', referenceVersionId: asset.latestVersion.id } };
  saveWorkflow(project, { nodes: [...graph.nodes, node], edges: [...graph.edges, { id: 'reference-edge', source: node.id, target: refs[0].id }] });
  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, prepareJobInput: input => ({ ...input, assetRefs: [] }), modelFactory: () => ({ model: 'reference-fixture', converse }) });
  t.after(async () => { await runtime.stopAll(); queue.stop(); });
  return { project, shot, asset, refs, runtime, node };
}
const settle = async runtime => { while (runtime.turn || runtime.draining) { if (runtime.turn) await runtime.turn.promise; else await delay(10); } };
const recordsOf = input => JSON.parse(input.match(/<project-object-references>\n([\s\S]*?)\n<\/project-object-references>/)[1]);
const call = async (tools, name, args) => JSON.parse(await tools.find(tool => tool.name === name).execute(args));
const until = async predicate => { for (let i = 0; i < 300; i++) { if (predicate()) return; await delay(10); } assert.fail('fixture not ready'); };

test('统一协议绑定项目和会话、严格校验、去重并限制数量，草稿可恢复', async t => {
  const { project, refs } = await fixture(t);
  const transfer = { effectAllowed: '', setData(type, value) { this[type] = value; } };
  startObjectReferenceDrag(transfer, 'session', refs);
  assert.deepEqual(parseObjectReferenceDrop(transfer[OBJECT_REFERENCE_DRAG_TYPE], 'session', project.id), refs);
  assert.throws(() => parseObjectReferenceDrop(transfer[OBJECT_REFERENCE_DRAG_TYPE], 'other-session', project.id));
  assert.throws(() => parseObjectReferenceDrop(transfer[OBJECT_REFERENCE_DRAG_TYPE], 'session', randomUUID()));
  assert.throws(() => validateObjectReferences(project, [{ ...refs[0], contents: '伪造内容' }]));
  assert.throws(() => validateObjectReferences(project, [{ ...refs[0], id: '../../private' }]));
  assert.throws(() => validateObjectReferences(project, Array.from({ length: 13 }, () => refs[0])));
  assert.equal(validateObjectReferences(project, [refs[0], refs[0]]).length, 1);
  const draft = { ...emptyAgentWorkspace(), drafts: { new: '看看关系' }, references: { new: refs } };
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(draft)), draft);
});

test('引用读取真实分镜内容、配置、上下游和素材使用，提供去重的视觉输入', async t => {
  const { project, refs, shot, node } = await fixture(t);
  const context = await objectReferenceContext(project, refs);
  const records = recordsOf(context.text);
  assert.equal(records[1].content.shot.description, '等候列车');
  assert.match(records[1].content.shot.configs[0].prompt, /雨夜/);
  assert.ok(records[0].edges.some(edge => edge.source === node.id && edge.target === refs[0].id));
  assert.equal(records[2].content.version.usages[0].shotId, shot.id);
  assert.equal(context.images.length, 1);
  assert.match(context.images[0], /^data:image\/jpeg;base64,/);
  assert.ok(records[0].images[0].referenceImageIndex === 1);
  assert.ok(context.snapshot.every(ref => !('content' in ref)));
  assert.throws(() => referenceRecords(project, [{ ...refs[1], id: randomUUID() }]), /不可用/);
  assert.throws(() => referenceRecords(project, [{ ...refs[2], versionId: randomUUID() }]), /不可用/);
  assert.throws(() => referenceRecords(project, [{ ...refs[0], projectId: randomUUID() }]), /当前项目/);
});

test('上下文有总体预算，大图损坏真实报告不可用，不读取被替换的链接', async t => {
  const { project, refs, asset } = await fixture(t);
  const ws = readWorkspace(project); writeWorkspace(project, { ...ws, descriptions: { ...ws.descriptions, [refs[1].id]: '超长说明'.repeat(1000) } });
  const context = await objectReferenceContext(project, refs);
  assert.ok(context.text.length < 34000);
  const source = await new AssetReferenceLibrary(project).preview(asset.latestVersion.id);
  await fs.unlink(source.file); await fs.symlink(path.join(__dirname, 'fixtures/reference.png'), source.file);
  const unavailable = await objectReferenceContext(project, [refs[2]]);
  assert.equal(unavailable.images.length, 0);
  assert.equal(recordsOf(unavailable.text)[0].images[0].unavailable, true);
});

test('auto 模式准确修改引用节点和分镜，记录可撤销且分叉后仍能读取引用', async t => {
  let refs;
  const { project, runtime, refs: references } = await fixture(t, async ({ input, images, tools }) => {
    const records = recordsOf(input); assert.ok(records.some(record => record.reference.id === refs[0].id)); assert.equal(images.length, 1);
    if (input.includes('执行引用操作')) {
      assert.equal((await call(tools, 'canvas_edit', { operations: [{ action: 'arrange', positions: [{ id: refs[0].id, x: 456, y: 123 }] }] })).status, 'completed');
      assert.equal((await call(tools, 'shot_update', { shot: refs[1].id, title: '引用修改后的分镜', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null })).status, 'completed');
    }
    return { reply: '已读取，并完成要求的调整。' };
  }); refs = references;
  const sent = await runtime.send({ text: '执行引用操作', references: refs }); await settle(runtime);
  const turn = runtime.get(sent.run.id); assert.equal(turn.status, 'completed'); assert.equal(workflowState(project).nodes.find(node => node.id === refs[0].id).position.x, 456);
  assert.equal(listShots(project)[0].title, '引用修改后的分镜'); assert.ok(turn.output.changes.length >= 2);
  const fork = runtime.fork(turn.id); const copy = runtime.list(fork.threadId).find(run => run.kind === 'turn'); assert.deepEqual(copy.input.references, refs);
  await runtime.send({ threadId: fork.threadId, text: '继续看刚才引用' }); await settle(runtime);
  const next = runtime.list(fork.threadId).find(run => run.id !== copy.id); assert.ok(next.input.context.objectReferences.every(ref => ref.previous));
  await runtime.undoTurn(turn.id); assert.equal(listShots(project)[0].title, '雨夜站台');
});

test('素材引用能通过现有工具采用到角色资料，不需要复制或伪造素材', async t => {
  let ref;
  const { project, runtime, refs } = await fixture(t, async ({ tools }) => {
    const result = await call(tools, 'asset_reference_bind', { entityId: 'character:lin', assetId: ref.id, versionId: ref.versionId, view: 'front' });
    assert.equal(result.status, 'completed'); return { reply: '已关联角色参考图。' };
  }); ref = refs[2];
  writeWorkspace(project, { ...readWorkspace(project), script: '林夏等车。', scriptEntities: { 'character:lin': { id: 'character:lin', type: 'character', name: '林夏', description: '手持车票', sourceQuote: '林夏', reference: null, shotIds: [refs[1].id] } } });
  const sent = await runtime.send({ text: '采用这张素材作为林夏正面参考', references: [ref] }); await settle(runtime);
  assert.equal(readWorkspace(project).scriptEntities['character:lin'].reference.versionId, ref.versionId);
  await runtime.undoTurn(sent.run.id); assert.equal(readWorkspace(project).scriptEntities['character:lin'].reference, null);
});

test('ask/plan 与局部编辑范围不能被对象引用绕过', async t => {
  let refs, mode;
  const { project, runtime, refs: references } = await fixture(t, async ({ tools }) => {
    if (mode === 'plan') assert.ok(!tools.some(tool => tool.name === 'canvas_edit'));
    else {
      const result = await call(tools, 'canvas_edit', { operations: [{ action: 'arrange', positions: [{ id: refs[0].id, x: 999, y: 999 }] }] });
      assert.equal(result.status, mode === 'scope' ? 'failed' : 'completed');
    }
    assert.ok(!tools.some(tool => tool.name === 'generation_submit')); return { reply: '已查看。' };
  }); refs = references; const before = workflowState(project);
  mode = 'ask'; const sent = await runtime.send({ text: '提出调整', mode: 'ask', references: refs }); await settle(runtime);
  assert.deepEqual(workflowState(project), before); assert.ok(runtime.get(sent.run.id).output.pending.length);
  mode = 'plan'; await runtime.send({ text: '给出方案', mode: 'plan', references: refs }); await settle(runtime);
  writeWorkspace(project, { ...readWorkspace(project), script: '林夏等车。' });
  mode = 'scope'; await runtime.send({ text: '调整节点', target: { type: 'script', start: 0, end: 2, quote: '林夏' }, references: refs }).catch(error => assert.match(error.message, /选区/));
  assert.deepEqual(workflowState(project), before);
});

test('运行中引导附带引用、排队持久保存，启动时重读最新内容', async t => {
  let requests = 0, release;
  const { project, runtime, refs } = await fixture(t, async ({ input, signal }) => {
    requests++;
    if (requests === 1) await new Promise((resolve, reject) => { release = resolve; signal.addEventListener('abort', () => reject(new Error('steered')), { once: true }); });
    if (input.includes('<user-steering>')) assert.ok(recordsOf(input).some(record => record.reference.kind === 'asset'));
    if (input.includes('排队引用')) assert.equal(recordsOf(input).find(record => record.reference.kind === 'shot').content.shot.description, '排队期间已更新');
    return { reply: '已读取最新引用。' };
  });
  const sent = await runtime.send({ text: '长任务', references: [refs[0]] }); await until(() => release);
  await runtime.send({ text: '排队引用', threadId: sent.threadId, references: [refs[1]] });
  assert.deepEqual(runtime.inbox()[0].input.references, [refs[1]]);
  writeWorkspace(project, { ...readWorkspace(project), descriptions: { [refs[1].id]: '排队期间已更新' } });
  await runtime.send({ text: '加入这张素材', threadId: sent.threadId, delivery: 'steer', references: [refs[2]] }); await settle(runtime);
  assert.equal(runtime.get(sent.run.id).input.steering[0].references[0].id, refs[2].id);
  assert.deepEqual(runtime.get(sent.run.id).input.originalReferences, [refs[0]]);
  assert.equal(runtime.inbox().length, 0); assert.equal(requests, 3);
});


test('引用的视频素材可作为真实素材节点加入画布，越界产物被拒绝且能撤销', async t => {
  let ref, artifactId;
  const { project, runtime } = await fixture(t, async ({ input, tools }) => {
    const record = recordsOf(input).find(record => record.reference.kind === 'media');
    assert.equal(record.content.media.artifactId, artifactId);
    const args = id => ({ operations: [{ action: 'add_node', id, kind: 'video', shot: null, mediaArtifactId: id === 'imported-video' ? artifactId : randomUUID(), label: '引用视频素材', meta: '项目视频', x: 400, y: 900 }] });
    assert.equal((await call(tools, 'canvas_edit', args('foreign-artifact'))).status, 'failed');
    assert.equal((await call(tools, 'canvas_edit', args('imported-video'))).status, 'completed');
    return { reply: '已添加引用的视频素材节点。' };
  });
  const id = randomUUID(); artifactId = randomUUID(); ref = { projectId: project.id, kind: 'media', id };
  const db = openDatabase(project.rootPath), now = new Date().toISOString();
  try {
    db.prepare("INSERT INTO generation_artifacts(id, project_id, kind, source_type, relative_path, mime_type, width, height, duration, size_bytes, sha256, created_at) VALUES (?, ?, 'video', 'imported', 'media/fixture.mp4', 'video/mp4', 1280, 720, 4, 1000, ?, ?)").run(artifactId, project.id, 'a'.repeat(64), now);
    db.prepare("INSERT INTO media_items(id, project_id, name, original_path, artifact_id, width, height, duration, size_bytes, status, created_at, updated_at) VALUES (?, ?, '验收视频', 'media/fixture.mp4', ?, 1280, 720, 4, 1000, 'ready', ?, ?)").run(id, project.id, artifactId, now, now);
  } finally { db.close(); }
  const sent = await runtime.send({ text: '把视频素材加入画布', references: [ref] }); await settle(runtime);
  assert.equal(runtime.get(sent.run.id).status, 'completed');
  assert.equal(workflowState(project).nodes.find(node => node.id === 'imported-video').data.mediaArtifactId, artifactId);
  await runtime.undoTurn(sent.run.id); assert.ok(!workflowState(project).nodes.some(node => node.id === 'imported-video'));
});


test('十二个复杂引用的正文保持在总预算内，裁剪关系有明确计数', async t => {
  const { project } = await fixture(t);
  const graph = workflowState(project), template = graph.nodes.find(node => node.data.kind === 'image' && !node.data.referenceVersionId);
  const extra = Array.from({ length: 40 }, (_, i) => ({ ...template, id: `budget-${i}`, position: { x: i * 400, y: 800 }, data: { ...template.data, label: '复杂节点'.repeat(30), meta: '节点说明'.repeat(100) } }));
  const edges = extra.slice(1).map(node => ({ id: `budget-edge-${node.id}`, source: graph.nodes.find(n => n.data.referenceVersionId).id, target: node.id, sourceHandle: 'image:out', targetHandle: 'image:in' }));
  saveWorkflow(project, { nodes: [...graph.nodes, ...extra], edges: [...graph.edges, ...edges] });
  const references = [graph.nodes.find(node => node.data.referenceVersionId), ...extra.slice(0, 11)].map(node => ({ projectId: project.id, kind: 'node', id: node.id }));
  const context = await objectReferenceContext(project, references);
  assert.ok(context.text.length < 33000, String(context.text.length));
  assert.ok(context.snapshot.some(ref => ref.omittedNodes > 0));
});

test('排队引用删除后保留失败条目，旧上下文的失效引用只报告不可用', async t => {
  let release;
  const { project, runtime, refs } = await fixture(t, async () => { await new Promise(resolve => { release = resolve; }); return { reply: '完成。' }; });
  const sent = await runtime.send({ text: '等待' }); await until(() => release);
  await runtime.send({ threadId: sent.threadId, text: '看看引用节点', references: [refs[0]] });
  const graph = workflowState(project);
  saveWorkflow(project, { nodes: graph.nodes.filter(n => n.id !== refs[0].id), edges: graph.edges.filter(e => e.source !== refs[0].id && e.target !== refs[0].id) });
  release(); await settle(runtime);
  assert.equal(runtime.inbox()[0].status, 'paused'); assert.match(runtime.inbox()[0].error, /引用对象不可用/);
  const context = await objectReferenceContext(project, [], { previous: [refs[0]] }); assert.equal(context.snapshot[0].unavailable, true);
});


test('连续引导在异步引用读取期间到达，最终请求包含最新的全部对象', async t => {
  let requests = 0;
  const { runtime, refs } = await fixture(t, async ({ input, signal }) => {
    requests++;
    if (requests === 1) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('steered')), { once: true }));
    else assert.ok(recordsOf(input).some(record => record.reference.kind === 'shot'));
    return { reply: '已读取两次引导中的引用。' };
  });
  const sent = await runtime.send({ text: '保持运行', references: [refs[0]] }); await until(() => requests > 0);
  const original = runtime.referenceContext.bind(runtime); let release, waiting = false;
  runtime.referenceContext = async (references, ...args) => {
    if (references.length === 2 && !waiting) { waiting = true; await new Promise(resolve => { release = resolve; }); }
    return original(references, ...args);
  };
  await runtime.send({ threadId: sent.threadId, text: '第一条引导', delivery: 'steer', references: [refs[2]] }); await until(() => release);
  await runtime.send({ threadId: sent.threadId, text: '第二条引导', delivery: 'steer', references: [refs[1]] });
  release(); await settle(runtime);
  assert.equal(runtime.get(sent.run.id).status, 'completed'); assert.equal(runtime.get(sent.run.id).input.steering.length, 2);
  assert.equal(requests, 2);
});


test('引用生成节点会读取真实生成图片产物，提供可追踪的视觉输入', async t => {
  const { project, refs, shot } = await fixture(t);
  const jobId = randomUUID(), now = new Date().toISOString();
  const db = openDatabase(project.rootPath);
  try { db.prepare("INSERT INTO generation_jobs(id, project_id, node_id, shot_id, status, idempotency_key, input_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'succeeded', ?, ?, ?, ?)").run(jobId, project.id, refs[0].id, shot.id, jobId, JSON.stringify({ kind: 'image' }), now, now); } finally { db.close(); }
  const { ImageArtifactLibrary } = require('./image-artifact-library.cjs');
  const { inspectImageBuffer } = require('./asset-reference-library.cjs');
  const library = new ImageArtifactLibrary(project, file => inspectImageBuffer(require('node:fs').readFileSync(file), '.png'));
  const artifact = await library.registerGeneratedArtifact(path.join(__dirname, 'fixtures/reference.png'), { shotId: shot.id, jobId });
  const context = await objectReferenceContext(project, [refs[0]]), record = recordsOf(context.text)[0];
  assert.ok(record.outputs.some(output => output.id === artifact.id && output.jobId === jobId));
  assert.ok(record.images.some(image => image.kind === 'artifact' && image.id === artifact.id && image.referenceImageIndex));
  assert.equal(context.images.length, 2);
});


test('视频采样、引导附件和对象图片的索引准确，引导保留视频证据', async t => {
  const media = require('./agent-media-context.cjs'), original = media.mediaContext;
  media.mediaContext = async () => ({ text: '\n<media-review>视频采样证据 imageIndex=1</media-review>\n', images: ['data:image/png;base64,fixture'], snapshot: { clips: [{ id: 'video-fixture' }] }, sources: [] });
  t.after(() => { media.mediaContext = original; });
  let requests = 0;
  const { runtime, refs } = await fixture(t, async ({ input, images, signal }) => {
    requests++;
    assert.match(input, /<media-review>视频采样证据/);
    const record = recordsOf(input)[0];
    assert.equal(record.images[0].referenceImageIndex, images.length);
    if (requests === 1) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('steered')), { once: true }));
    else { assert.equal(images.length, 3); assert.match(input, /"imageIndex":2/); }
    return { reply: '已经核对视频与引用图片。' };
  });
  const sent = await runtime.send({ text: '核对素材', references: [refs[2]] }); await until(() => requests > 0);
  const imported = await runtime.attachments.import([path.join(__dirname, 'fixtures/reference.png')]);
  await runtime.send({ threadId: sent.threadId, text: '补充图片', delivery: 'steer', attachments: [imported.attachments[0].relativePath] }); await settle(runtime);
  assert.equal(runtime.get(sent.run.id).status, 'completed'); assert.equal(requests, 2);
});

test('应用并继续保留原引用与最新对象状态，不重复写入已应用修改', async t => {
  let references;
  const { project, runtime, refs } = await fixture(t, async ({ input, tools }) => {
    const records = recordsOf(input);
    assert.ok(records.some(record => record.reference.id === references[0].id));
    if (input.includes('<applied-continuation>')) {
      assert.equal(records.find(record => record.reference.id === references[0].id).content.node.position.x, 777);
      assert.ok(records.every(record => record.previous));
      return { reply: '已核对刚应用的调整。' };
    }
    assert.equal((await call(tools, 'canvas_edit', { operations: [{ action: 'arrange', positions: [{ id: references[0].id, x: 777, y: 120 }] }] })).status, 'completed');
    return { reply: '已提出调整。' };
  }); references = refs;
  const sent = await runtime.send({ text: '调整这个节点并继续检查', mode: 'ask', references }); await settle(runtime);
  runtime.applyTurn(sent.run.id);
  runtime.clearConversation(sent.threadId);
  const continued = await runtime.continueAppliedTurn(sent.run.id); await settle(runtime);
  assert.equal(runtime.get(continued.run.id).status, 'completed');
  assert.equal(runtime.get(continued.run.id).output.pending.length, 0);
  assert.equal(workflowState(project).nodes.find(node => node.id === refs[0].id).position.x, 777);
});

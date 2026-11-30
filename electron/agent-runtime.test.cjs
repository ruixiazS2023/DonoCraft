const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { MaxTurnsExceededError } = require('@openai/agents');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { defineProvider } = require('./generation-provider.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { initializeProject, listShots, openDatabase, workflowState, saveWorkflow } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace, createAgentShots } = require('./workspace-store.cjs');
const memory = require('./memory-store.cjs');
const conversation = require('./agent-conversation.cjs');

const shots = [
  { title: '站台远景', description: '雨夜车站建立空间', prompt: '雨夜车站远景，缓慢推进', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null },
  { title: '人物中景', description: '人物等候并望向列车', prompt: '人物中景，雨水反光', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null },
];

async function until(check) {
  for (let index = 0; index < 300; index += 1) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  assert.fail('Agent did not reach the expected state');
}

// Waits until no turn is running.
async function settle(runtime) {
  while (runtime.turn) await runtime.turn.promise;
}

const messageOf = (input) => input.match(/<user-message>\n([\s\S]*?)\n<\/user-message>/)?.[1] || '';
const untilAborted = (signal) => new Promise((_resolve, reject) => {
  if (signal.aborted) reject(new Error('aborted'));
  signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
});

// A stand-in for the language model: `script` decides, per turn, which tools to call and what to reply.
// call(name, args) runs a tool the way the SDK would and returns what the model would read.
function scripted(script, extra = {}) {
  return {
    model: 'agent-test-v1',
    async converse({ instructions, input, images, tools, signal, onEvent }) {
      const call = async (name, args) => JSON.parse(await tools.find((item) => item.name === name).execute(args));
      const reply = await script({ instructions, input, images, message: messageOf(input), tools, call, signal, onEvent });
      return { reply: reply ?? '' };
    },
    ...extra,
  };
}

async function setup(t, script, { run = async () => ({ ok: true }), model = {}, ...options } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-agent-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const video = defineProvider({ id: 'generated-video-test', displayName: '测试视频', model: 'video-test-v1', sourceType: 'generated',
    executionLocation: 'remote', realGeneration: true, sendsAssets: false, kinds: ['video'], cost: { mode: 'unknown' }, run });
  const queue = new JobQueue(project, { providers: [video] });
  t.after(() => queue.stop());
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, modelFactory: () => scripted(script, model),
    prepareJobInput: (input) => ({ ...input, assetRefs: [] }), ...options });
  t.after(() => runtime.stopAll());
  return { project, queue, runtime };
}

async function say(runtime, text, threadId = null) {
  const sent = await runtime.send({ threadId, text });
  await settle(runtime);
  return { threadId: sent.threadId, turn: runtime.get(sent.run.id) };
}

test('已应用修改一键承接原请求并准备真实确认卡，双击和重启不重复，也不提交媒体', async t => {
  let followups = 0;
  const script = async ({ message, input, call }) => {
    if (message === '先拆镜，然后直接生成单镜头视频') {
      await call('storyboard_create', { summary: '测试', shots });
      return '分镜已提出，应用后继续。';
    }
    followups++;
    assert.match(input, /<applied-continuation>/);
    assert.match(input, /先拆镜，然后直接生成单镜头视频/);
    assert.match(input, /禁止自动确认或提交付费任务/);
    const read = await call('shot_read', { shot: 'S01' });
    assert.equal(read.status, 'completed');
    await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
    return '下一步确认卡已准备。';
  };
  const { runtime, project, queue } = await setup(t, script);
  const first = await runtime.send({ text: '先拆镜，然后直接生成单镜头视频', mode: 'ask', collaboration: 'specialists' });
  await settle(runtime);
  await assert.rejects(runtime.continueAppliedTurn(first.run.id), /已应用/);
  assert.equal(listShots(project).length, 0);
  runtime.applyTurn(first.run.id);
  const results = await Promise.all([runtime.continueAppliedTurn(first.run.id), runtime.continueAppliedTurn(first.run.id)]);
  assert.equal(results[0].run.id, results[1].run.id);
  assert.equal(results[0].run.input.collaboration, 'single', 'normal continuation does not inherit the experimental team mode');
  await settle(runtime);
  assert.equal(followups, 1);
  assert.equal(listShots(project).length, 2);
  assert.equal(queue.list().length, 0);
  assert.equal(runtime.list(first.threadId).filter(run => run.kind === 'generate' && run.status === 'awaiting_confirmation').length, 1);
  runtime.stopAll();
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, modelFactory: () => scripted(script), prepareJobInput: input => ({ ...input, assetRefs: [] }) });
  t.after(() => restarted.stopAll());
  assert.equal((await restarted.continueAppliedTurn(first.run.id)).run.id, results[0].run.id);
  assert.equal(followups, 1);
  await assert.rejects(restarted.send({ threadId: first.threadId, text: '继续', mode: 'auto', appliedRunId: first.run.id }), /权限模式/);
  await assert.rejects(restarted.send({ text: '继续', mode: 'ask', appliedRunId: first.run.id }), /原对话/);
  restarted.undoTurn(first.run.id);
  await assert.rejects(restarted.continueAppliedTurn(first.run.id), /已应用/);
});

test('承接模型失败保留已应用内容，可显式重试；运行中的承接必须先停止再撤销', async t => {
  let attempts = 0;
  const { runtime, project, queue } = await setup(t, async ({ message, call, signal }) => {
    if (message === '写好测试剧本，再继续') {
      await call('script_edit', { edits: [{ find: '', replace: '测试剧本' }] });
      return '修改已提出。';
    }
    if (++attempts === 1) throw new Error('fixture failed');
    await untilAborted(signal);
  });
  const source = await runtime.send({ text: '写好测试剧本，再继续', mode: 'ask' });
  await settle(runtime); runtime.applyTurn(source.run.id);
  const failed = await runtime.continueAppliedTurn(source.run.id);
  await settle(runtime);
  assert.equal(runtime.get(failed.run.id).status, 'failed');
  assert.equal(readWorkspace(project).script, '测试剧本');
  const retry = await runtime.continueAppliedTurn(source.run.id);
  assert.notEqual(retry.run.id, failed.run.id);
  assert.throws(() => runtime.undoTurn(source.run.id), /先停止/);
  await runtime.stop(retry.run.id);
  await settle(runtime); runtime.undoTurn(source.run.id);
  assert.equal(readWorkspace(project).script, '');
  assert.equal(queue.list().length, 0);
});

test('局部剧本应用后承接修订过的选区，不扩大到全文或吸收后来的外部修改', async t => {
  const { runtime, project } = await setup(t, async ({ message, call }) => {
    if (message === '改选中的剧本再继续') {
      await call('script_edit', { edits: [{ find: '迟到的车', replace: '末班车' }] });
      return '修改已提出。';
    }
    const outside = await call('script_edit', { edits: [{ find: '后文', replace: '越界' }] });
    assert.equal(outside.status, 'failed');
    return '已检查剩余步骤。';
  });
  writeWorkspace(project, { ...readWorkspace(project), script: '前文。迟到的车。后文。' });
  const source = await runtime.send({ text: '改选中的剧本再继续', mode: 'ask', target: { type: 'script', start: 3, end: 7, quote: '迟到的车' } });
  await settle(runtime); runtime.applyTurn(source.run.id);
  const child = await runtime.continueAppliedTurn(source.run.id);
  await settle(runtime);
  assert.deepEqual(child.run.input.target, { type: 'script', start: 3, end: 6, quote: '末班车' });
  assert.equal(readWorkspace(project).script, '前文。末班车。后文。');
  writeWorkspace(project, { ...readWorkspace(project), script: '前文。外部稿。后文。' });
  assert.throws(() => runtime.continueAppliedTurn(source.run.id), /已变化/);
});
const cardsOf = (runtime, threadId) => runtime.list(threadId).filter((run) => run.kind !== 'turn').reverse();

test('声称已提出却没有编辑时，本轮自动补做一次并产生完整节点提案', async t => {
  let attempts = 0;
  const { project, runtime, queue } = await setup(t, async ({ call, input, instructions }) => {
    attempts++;
    if (attempts === 1) { await call('project_overview', {}); return '已提出新增旁白节点，点击应用。'; }
    assert.match(instructions, /没有成功的编辑工具调用/);
    assert.match(input, /completion-review/);
    const configured = await call('generation_configure', { shot: 'S01', kind: 'audio', prompt: 'Test only.', model: '',
      aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: null, audioOffsetSeconds: 0.2, canvasNodeId: null });
    assert.equal(configured.status, 'completed', configured.error);
    assert.equal(configured.data.node.configuration.prompt, 'Test only.');
    return '已提出完整旁白节点配置，等待应用。';
  });
  createAgentShots(project, shots.slice(0, 1));
  const graph = workflowState(project);
  const sent = await runtime.send({ text: '准备一个旁白节点，不生成', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(attempts, 2);
  assert.equal(turn.status, 'completed');
  assert.equal(turn.output.pending.length, 1);
  assert.equal(turn.output.pending[0].changes.filter(change => change.type === 'canvas').length, 1);
  assert.deepEqual(workflowState(project), graph);
  assert.equal(queue.list().length, 0);
  runtime.applyTurn(turn.id);
  const audio = workflowState(project).nodes.find(node => node.data.kind === 'audio');
  assert.equal(readWorkspace(project).configs[audio.data.configId].audioOffsetSeconds, 0.2);
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), graph);
  assert.ok(!JSON.stringify(turn.events).includes('Test only.'));
});

test('普通修改请求仅收到待应用表格时自动补出真实修改卡，可应用与撤销', async t => {
  let attempts = 0;
  const description = '人物自然走到桌边并握住目标文件，文件仍留在桌面。';
  const { project, runtime, queue } = await setup(t, async ({ call, input }) => {
    attempts++;
    if (attempts === 1) {
      await call('project_overview', {});
      return '| 镜头 | 改法 |\n| 人物 | 正常速度 |\n\n以上是待应用修改，请点击「应用」后写入项目。';
    }
    assert.match(input, /completion-review/);
    const changed = await call('shot_update', { shot: 'S01', title: null, description, prompt: null,
      aspectRatio: null, durationSeconds: 4, scriptQuote: null });
    assert.equal(changed.status, 'completed');
    return '本轮修改卡已准备，等待应用。';
  });
  const { changes: [shot] } = createAgentShots(project, shots.slice(0, 1));
  const before = readWorkspace(project);
  const sent = await runtime.send({ text: '动作太慢，帮我改得自然些，旧版保留。', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.status, 'completed');
  assert.equal(attempts, 2);
  assert.equal(turn.output.pending.length, 1);
  assert.equal(readWorkspace(project).descriptions[shot.shotId], before.descriptions[shot.shotId]);
  assert.equal(queue.list().length, 0);
  runtime.applyTurn(turn.id);
  assert.equal(readWorkspace(project).descriptions[shot.shotId], description);
  runtime.undoTurn(turn.id);
  assert.equal(readWorkspace(project).descriptions[shot.shotId], before.descriptions[shot.shotId]);
});

test('解释已有应用入口不误判为本轮已经创建修改卡', async t => {
  let attempts = 0;
  const { runtime } = await setup(t, async () => { attempts++; return '确认编辑先准备修改卡，点击「应用」后才写入项目。'; });
  const sent = await runtime.send({ text: '确认编辑模式怎么用？', mode: 'ask' });
  await settle(runtime);
  assert.equal(runtime.get(sent.run.id).status, 'completed');
  assert.equal(attempts, 1);
});

test('多镜实际修改后的普通承接沿用整段，明确单镜和清空对话仍按其范围', async t => {
  const { project, runtime } = await setup(t, async ({ call, message }) => {
    if (message === '看一下进度') { await call('generation_status', { jobId: null, shot: null }); return '目前没有运行中的生成。'; }
    for (const number of ['S01', 'S02']) await call('shot_update', { shot: number, title: null, description: `已核对${number}的动作`,
      prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
    return '已修改两个镜头。';
  });
  const { changes } = createAgentShots(project, [...shots, { ...shots[0], title: '第三镜' }]);
  const first = await say(runtime, '帮我改 S01 和 S02 的动作');
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, activeShotId: changes[2].shotId, activeConfigId: changes[2].configId });
  await say(runtime, '看一下进度', first.threadId);
  const { turnContext } = require('./agent-context.cjs');
  const context = text => turnContext(project, { threadId: first.threadId, message: text, turnId: null }).snapshot;
  assert.deepEqual(context('图片也一起对齐，动作像平时那样利落。').focusShots, []);
  assert.equal(context('这个镜头的图片也改一下').focusShots[0].id, changes[2].shotId);
  assert.equal(context('S01的图片也改一下').focusShots[0].id, changes[0].shotId);
  conversation.clearConversation(project, first.threadId);
  assert.equal(context('图片也一起对齐').focusShots[0].id, changes[2].shotId, '清空后不能从已归档运行记录恢复范围');
});

test('只有画布或配置修改的单镜承接沿用实际目标，当前镜头与清空对话仍优先', async t => {
  const { project, runtime } = await setup(t, async ({ call, message }) => {
    if (message === '改首帧连接') {
      await call('canvas_edit', { operations: [{ action: 'disconnect', source: 'source', target: 'video' }] });
      return '已提出连接修正。';
    }
    await call('generation_configure', { shot: 'S01', kind: 'video', canvasNodeId: 'video', prompt: '正常速度拿起报告',
      model: '', aspectRatio: '16:9', durationSeconds: 6, seed: '' });
    return '已提出视频配置。';
  });
  const { changes } = createAgentShots(project, shots), workspace = readWorkspace(project);
  saveWorkflow(project, { nodes: [
    { id: 'source', type: 'media', shotId: changes[0].shotId, position: { x: 0, y: 0 }, data: { kind: 'image', label: '首帧', configId: null } },
    { id: 'video', type: 'media', shotId: changes[0].shotId, position: { x: 400, y: 0 }, data: { kind: 'video', label: '视频', configId: changes[0].configId } },
  ], edges: [{ id: 'frame', source: 'source', target: 'video' }] });
  writeWorkspace(project, { ...workspace, activeShotId: changes[1].shotId, activeConfigId: changes[1].configId });
  const first = await runtime.send({ text: '改首帧连接', mode: 'ask' }); await settle(runtime);
  runtime.applyTurn(first.run.id);
  const { turnContext } = require('./agent-context.cjs');
  const focus = text => turnContext(project, { threadId: first.threadId, message: text, turnId: null }).snapshot.focusShots;
  assert.equal(focus('已应用，继续生成这一段。')[0].id, changes[0].shotId, '画布目标从实际改动连线恢复');
  assert.equal(focus('继续改这个镜头')[0].id, changes[1].shotId);
  assert.equal(focus('继续生成S02')[0].id, changes[1].shotId);
  const configured = await runtime.send({ threadId: first.threadId, text: '改参数', mode: 'ask' }); await settle(runtime);
  assert.equal(runtime.get(configured.run.id).output.pending.length, 1);
  assert.equal(focus('继续这一段')[0].id, changes[0].shotId, '待应用制作配置也有真实镜头来源');
  runtime.discardTurn(configured.run.id);
  runtime.undoTurn(first.run.id);
  assert.equal(focus('继续这一段')[0].id, changes[1].shotId, '放弃和撤销不贡献范围');
  conversation.clearConversation(project, first.threadId);
  assert.equal(focus('继续这一段')[0].id, changes[1].shotId);
});

test('补做仍无实际编辑则明确失败，规划和成功的无变化编辑不触发补做', async t => {
  let attempts = 0;
  const { project, runtime, queue } = await setup(t, async ({ call, message }) => {
    attempts++;
    if (message === '保持已有标题') {
      await call('shot_update', { shot: 'S01', title: shots[0].title, description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
      return '已修改为当前标题。';
    }
    if (message === '只查看当前状态') {
      await call('project_overview', {});
      return '目前没有已提出的修改。之前已保存的镜头保持原样。';
    }
    return '已提出节点修改，点击应用。';
  });
  createAgentShots(project, shots.slice(0, 1));
  const sent = await runtime.send({ text: '新增配音节点', mode: 'ask' });
  await settle(runtime);
  const failed = runtime.get(sent.run.id);
  assert.equal(attempts, 2);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.output.reply, '');
  assert.equal(failed.output.pending.length, 0);
  assert.match(failed.error, /未完成/);
  const plan = await runtime.send({ text: '讨论节点方案', mode: 'plan' });
  await settle(runtime);
  assert.equal(runtime.get(plan.run.id).status, 'completed');
  assert.equal(attempts, 3);
  await say(runtime, '保持已有标题');
  assert.equal(attempts, 4);
  await say(runtime, '只查看当前状态');
  assert.equal(attempts, 5);
  assert.equal(queue.list().length, 0);
});

test('a turn reads attachments, remembers them across restart, isolates threads and forgets on clear', async t => {
  const seen = [];
  const { project, runtime, queue } = await setup(t, async ({ input, images }) => { seen.push({ input, images }); return '参考图和剧本已读。'; });
  const source = path.join(project.rootPath, 'scene.txt');
  await fs.writeFile(source, '附件原文：红色车票');
  const imported = await new AgentAttachments(project).import([source, path.join(__dirname, 'fixtures/reference.png')]);
  const first = await runtime.send({ threadId: null, text: '看看这些附件', attachments: imported.attachments.map(file => file.relativePath) });
  await settle(runtime);
  assert.match(seen[0].input, /红色车票/);
  assert.equal(seen[0].images.length, 1);
  const record = runtime.get(first.run.id);
  assert.equal(record.input.attachments.length, 2);
  assert.ok(!JSON.stringify(record.events).match(/红色车票|scene.txt|base64/), 'event records contain counts rather than file content');
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, modelFactory: () => scripted(async ({ input, images }) => { seen.push({ input, images }); return '继续参考。'; }), prepareJobInput: input => input });
  t.after(() => restarted.stopAll());
  const next = await say(restarted, '那张图呢', first.threadId);
  assert.equal(seen[1].images.length, 1);
  assert.match(seen[1].input, /previous-attached-files/);
  assert.ok(next.turn.input.context.attachmentRefs.every(file => file.previous));
  await say(restarted, '新话题');
  assert.equal(seen[2].images.length, 0);
  restarted.clearConversation(first.threadId);
  await say(restarted, '刚才的附件', first.threadId);
  assert.equal(seen[3].images.length, 0);
  assert.ok(!seen[3].input.includes('红色车票'));
});

test('an explicit script attachment becomes a full project asset, supports ask/apply, and can be undone', async t => {
  let attachment;
  const scriptText = `# 序章\n\n${'雾中的仓库。\n'.repeat(4000)}`;
  const { project, runtime } = await setup(t, async ({ call }) => {
    const result = await call('script_import', { attachment, replaceExisting: false });
    assert.equal(result.status, 'completed');
    assert.equal(result.data.changed, true);
    return '已把附件写入项目剧本。';
  });
  const source = path.join(project.rootPath, 'full-story-script.md');
  await fs.writeFile(source, scriptText);
  attachment = (await new AgentAttachments(project).import([source])).attachments[0].relativePath;
  const sent = await runtime.send({ text: '按这个剧本做', attachments: [attachment] });
  await settle(runtime);
  const imported = { threadId: sent.threadId, turn: runtime.get(sent.run.id) };
  assert.equal(readWorkspace(project).script, scriptText);
  assert.ok(readWorkspace(project).script.length > 24000, 'the import must not use the conversation text budget');
  assert.ok(!JSON.stringify(imported.turn.events).includes('雾中的仓库'));
  const undone = runtime.undoTurn(imported.turn.id);
  assert.equal(undone.workspace.script, '');

  const ask = await runtime.send({ text: '按这个剧本做', mode: 'ask', attachments: [attachment] });
  await settle(runtime);
  const proposal = runtime.get(ask.run.id);
  assert.equal(proposal.output.pending[0].tool, 'script_import');
  assert.equal(readWorkspace(project).script, '');
  runtime.applyTurn(proposal.id);
  assert.equal(readWorkspace(project).script, scriptText);
});

test('script attachment import refuses to overwrite an existing project script without an explicit replacement', async t => {
  let attachment;
  const { project, runtime } = await setup(t, async ({ call }) => {
    const result = await call('script_import', { attachment, replaceExisting: false });
    assert.equal(result.status, 'failed');
    assert.match(result.error, /明确要求替换/);
    return '项目已有剧本，我没有覆盖。';
  });
  writeWorkspace(project, { ...readWorkspace(project), script: '项目原剧本' });
  const source = path.join(project.rootPath, 'replacement.txt');
  await fs.writeFile(source, '新剧本');
  attachment = (await new AgentAttachments(project).import([source])).attachments[0].relativePath;
  await say(runtime, '使用这个剧本');
  assert.equal(readWorkspace(project).script, '项目原剧本');
});

test('invalid attachments do not interrupt a running turn or start a model call', async t => {
  const { runtime } = await setup(t, async ({ signal }) => untilAborted(signal));
  const first = await runtime.send({ text: '继续工作', threadId: null });
  await assert.rejects(runtime.send({ text: '新消息', threadId: first.threadId, attachments: ['../secret.txt'] }), /附件列表无效/);
  assert.equal(runtime.get(first.run.id).status, 'running');
  assert.equal(runtime.list(first.threadId).length, 1);
  await runtime.stop(first.run.id);
});

test('Agent reads and edits the canvas in auto mode, then the whole turn can be undone', async (t) => {
  const { project, runtime } = await setup(t, async ({ call }) => {
    const graph = await call('canvas_read', {});
    assert.equal(graph.status, 'completed');
    const image = graph.data.nodes.find(node => node.kind === 'image');
    const review = graph.data.nodes.find(node => node.kind === 'review');
    assert.equal(graph.data.nodes.some(node => node.kind === 'script'), false);
    assert.equal(image.ports.output.type, 'image');
    assert.equal(review.ports.output, null);
    assert.equal(graph.data.edges.find(edge => edge.source === image.id).dataType, 'image');
    const source = image.id;
    const edited = await call('canvas_edit', { operations: [
      { action: 'add_node', id: 'agent-review-1', kind: 'review', shot: null, label: '补充审核', meta: '', x: 600, y: 200 },
      { action: 'connect', source: graph.data.nodes.find((node) => node.kind === 'video').id, target: 'agent-review-1' },
    ] });
    assert.equal(edited.status, 'completed');
    assert.equal(edited.data.changed, true);
    assert.ok(source);
    return '画布已调整。';
  });
  const before = workflowState(project);
  const turn = await say(runtime, '画布加一个审核节点');
  assert.equal(turn.turn.output.changes[0].type, 'canvas');
  assert.ok(workflowState(project).nodes.some((node) => node.id === 'agent-review-1'));
  assert.equal(turn.turn.events.some((event) => event.type === 'canvas_edited'), true);
  runtime.undoTurn(turn.turn.id);
  assert.deepEqual(workflowState(project), before);
});

test('ask-mode canvas edits wait for approval and reject a graph changed meanwhile', async (t) => {
  const { project, runtime } = await setup(t, async ({ call }) => {
    const proposed = await call('canvas_edit', { operations: [
      { action: 'add_node', id: 'agent-image-ask', kind: 'image', shot: null, label: '参考画面', meta: '', x: 250, y: 300 },
    ] });
    assert.equal(proposed.status, 'completed');
    return '已提出画布修改。';
  });
  const before = workflowState(project);
  const sent = await runtime.send({ threadId: null, text: '加图片节点', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.output.pending[0].tool, 'canvas_edit');
  assert.deepEqual(workflowState(project), before);
  const changed = structuredClone(before);
  changed.nodes[0].position.x += 20;
  saveWorkflow(project, changed, before);
  assert.throws(() => runtime.applyTurn(turn.id), /画布在提出修改后又被改过/);
  assert.deepEqual(workflowState(project), changed);
  const next = await runtime.send({ threadId: sent.threadId, text: '现在加', mode: 'ask' });
  await settle(runtime);
  runtime.applyTurn(next.run.id);
  assert.ok(workflowState(project).nodes.some((node) => node.id === 'agent-image-ask'));
});

test('确认编辑先改标题再整理保留全部提案，回读与应用一致并可撤销', async t => {
  const { project, runtime, queue } = await setup(t, async ({ call }) => {
    const graph = await call('canvas_read', {});
    const node = graph.data.nodes.find(node => node.kind === 'review');
    const edited = await call('canvas_edit', { operations: [{ action: 'update_node', id: node.id,
      shot: null, unbindShot: false, label: '项目素材审核｜含历史镜头', meta: '本版三镜独立核对，旧镜头保留。', x: null, y: null }] });
    assert.equal(edited.status, 'completed');
    const arranged = await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null });
    assert.equal(arranged.status, 'completed');
    const preview = await call('canvas_read', {});
    assert.equal(preview.data.nodes.find(item => item.id === node.id).label, '项目素材审核｜含历史镜头');
    // Another arrangement with identical inputs must not withdraw the earlier edits.
    assert.equal((await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null })).data.changed, false);
    return '标题和排列均已提出。';
  });
  const before = workflowState(project), workspace = readWorkspace(project);
  const sent = await runtime.send({ text: '整理画布并修正审核说明', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.output.pending.length, 2);
  assert.deepEqual(workflowState(project), before);
  assert.deepEqual(readWorkspace(project), workspace);
  runtime.applyTurn(turn.id);
  const after = workflowState(project);
  assert.deepEqual(after, turn.output.pending.at(-1).changes[0].after);
  assert.deepEqual(after.edges, before.edges);
  assert.equal(after.nodes.find(node => node.data.kind === 'review').data.meta, '本版三镜独立核对，旧镜头保留。');
  assert.equal(queue.list().length, 0);
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
});

test('确认编辑跨调用新增节点和连接在同一轮预览、应用、撤销', async t => {
  const { project, runtime } = await setup(t, async ({ call }) => {
    const graph = await call('canvas_read', {});
    const video = graph.data.nodes.find(node => node.kind === 'video');
    assert.equal((await call('canvas_edit', { operations: [{ action: 'add_node', id: 'new-review', kind: 'review',
      shot: null, label: '本版审核', meta: '', x: 2400, y: 200 }] })).status, 'completed');
    assert.equal((await call('canvas_edit', { operations: [{ action: 'connect', source: video.id, target: 'new-review' }] })).status, 'completed');
    return '已提出节点和连接。';
  });
  const before = workflowState(project);
  const sent = await runtime.send({ text: '新增审核并连接', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.output.pending.length, 2);
  assert.deepEqual(workflowState(project), before);
  runtime.applyTurn(turn.id);
  const after = workflowState(project), proposed = turn.output.pending.at(-1).changes[0].after;
  assert.deepEqual(after.nodes, proposed.nodes);
  assert.deepEqual(after.edges.map(({ id, ...edge }) => edge), proposed.edges.map(({ id, ...edge }) => edge));
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
});

test('整理提案不写项目，应用使用冻结位置，撤销恢复，后续编辑拒绝覆盖', async t => {
  let measured = {};
  const { project, runtime, queue } = await setup(t, async ({ call }) => {
    const result = await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null });
    assert.equal(result.status, 'completed');
    assert.equal(result.data.pending, true);
    return '已提出整理。';
  }, { canvasMeasurements: () => measured });
  const before = workflowState(project);
  const sent = await runtime.send({ text: '整理画布', mode: 'ask' });
  await settle(runtime);
  const proposal = runtime.get(sent.run.id).output.pending[0];
  assert.equal(proposal.tool, 'canvas_edit');
  assert.equal(proposal.input.operations[0].action, 'arrange');
  assert.deepEqual(workflowState(project), before);
  measured = Object.fromEntries(before.nodes.map(node => [node.id, { width: 1600, height: 2000 }]));
  runtime.applyTurn(sent.run.id);
  assert.deepEqual(workflowState(project), proposal.changes[0].after);
  runtime.undoTurn(sent.run.id);
  assert.deepEqual(workflowState(project), before);
  const next = await runtime.send({ text: '再整理', mode: 'ask', threadId: sent.threadId });
  await settle(runtime);
  const later = structuredClone(before); later.nodes[0].position.y += 5;
  saveWorkflow(project, later, before);
  assert.throws(() => runtime.applyTurn(next.run.id), /画布在提出修改后又被改过/);
  assert.deepEqual(workflowState(project), later);
  assert.equal(queue.list().length, 0);
  assert.equal((runtime.get(next.run.id).output.cards || []).length, 0);
});

test('整理限定镜头，故事顺序只改变布局，其他镜头不动，越界被拒绝', async t => {
  let scope = null;
  const { project, runtime } = await setup(t, async ({ call }) => {
    const result = await call('canvas_arrange', { shots: scope, nodeIds: null, storyOrder: ['S02', 'S01'] });
    return result.status === 'completed' ? '已整理。' : result.error;
  });
  const created = createAgentShots(project, shots).changes;
  const { editAgentCanvas } = require('./canvas-store.cjs');
  const add = (id, number) => ({ action: 'add_node', id, kind: 'video', shot: number, label: id, meta: '', x: 0, y: 0 });
  editAgentCanvas(project, { operations: [add('v1', 'S01'), add('v2', 'S02'), { ...add('a2', 'S02'), kind: 'audio', y: 3000 }] });
  const before = workflowState(project), workspace = readWorkspace(project);
  scope = ['S02'];
  const sent = await runtime.send({ text: '整理第二镜', mode: 'auto', target: { type: 'shot', id: created[1].shotId } });
  await settle(runtime);
  const after = workflowState(project);
  assert.deepEqual(after.nodes.filter(node => node.shotId !== created[1].shotId), before.nodes.filter(node => node.shotId !== created[1].shotId));
  assert.deepEqual(readWorkspace(project), workspace);
  runtime.undoTurn(sent.run.id);
  scope = null;
  const rejected = await runtime.send({ text: '整理全部', mode: 'auto', target: { type: 'shot', id: created[1].shotId } });
  await settle(runtime);
  assert.ok(runtime.get(rejected.run.id).events.some(event => event.type === 'tool_failed'));
  assert.deepEqual(workflowState(project), before);
});

test('Dono 通过完整布局回读与一次整理分开当前和旧镜头，可应用撤销且不更改配置', async t => {
  const { project, runtime, queue } = await setup(t, async ({ call }) => {
    const graph = await call('canvas_read', { purpose: 'layout' });
    assert.equal(graph.data.purpose, 'layout');
    assert.ok(graph.data.nodes.some(node => node.id === 'current-last'));
    const layout = await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null, currentShots: ['S03', 'S02'] });
    assert.equal(layout.status, 'completed');
    assert.deepEqual(layout.data.regions.find(region => region.label === '当前方案').shots, ['后续动作', '人物中景']);
    assert.deepEqual(layout.data.regions.find(region => region.label === '旧镜头保留').shots, ['站台远景']);
    return '已提出公共素材、当前方案、旧镜头、审核分区，等待应用。';
  });
  createAgentShots(project, [...shots, { ...shots[1], title: '后续动作' }]);
  const { editAgentCanvas } = require('./canvas-store.cjs');
  editAgentCanvas(project, { operations: [
    { action: 'add_node', id: 'old', kind: 'video', shot: 'S01', label: '旧镜头', meta: '旧说明'.repeat(100), x: 0, y: 4000 },
    { action: 'add_node', id: 'current', kind: 'video', shot: 'S03', label: '当前第一镜', meta: '', x: 0, y: 5000 },
    { action: 'add_node', id: 'current-last', kind: 'video', shot: 'S02', label: '当前第二镜', meta: '', x: 0, y: 6000 },
  ] });
  const before = workflowState(project), workspace = readWorkspace(project);
  const sent = await runtime.send({ text: '当前第三、第二镜保留，其他镜头归旧区，整理画布', mode: 'ask' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.status, 'completed');
  assert.equal(turn.output.activity.length, 2);
  assert.deepEqual(workflowState(project), before);
  runtime.applyTurn(turn.id);
  const after = workflowState(project), get = id => after.nodes.find(node => node.id === id);
  assert.ok(get('old').position.x > get('current').position.x + 300);
  assert.ok(get('current').position.x < get('current-last').position.x, '当前镜头按故事顺序从左到右排列');
  assert.deepEqual(after.edges, before.edges);
  assert.deepEqual(readWorkspace(project), workspace);
  assert.equal(queue.list().length, 0);
  runtime.undoTurn(turn.id);
  assert.deepEqual(workflowState(project), before);
});

test('a message starts a thread titled after it; a chat turn replies without tools and is remembered in the thread', async (t) => {
  const inputs = [];
  const { runtime } = await setup(t, async ({ input, message }) => { inputs.push(input); return message === '你好' ? '你好，我是 Dono，你的创作搭档。' : '接着刚才说。'; });
  const first = await say(runtime, '你好');
  assert.equal(first.turn.kind, 'turn');
  assert.equal(first.turn.status, 'completed');
  assert.equal(first.turn.threadId, first.threadId);
  assert.equal(first.turn.model, 'agent-test-v1');
  assert.deepEqual(first.turn.output, { reply: '你好，我是 Dono，你的创作搭档。', activity: [], changes: [], remembered: [], pending: [], pluginDrafts: [], specialists: [] });
  assert.equal(first.turn.progress, null);
  assert.deepEqual(first.turn.events.map((event) => event.type), ['run_created', 'context_assembled', 'context_prepared', 'model_started', 'turn_completed']);
  assert.deepEqual(runtime.listThreads().map((thread) => [thread.title, thread.turns, thread.running]), [['你好', 1, false]]);
  assert.ok(!inputs[0].includes('<recent-conversation>'));

  // The same thread sees what was said before, never its own message twice; another thread starts clean.
  const second = await say(runtime, '刚才那个再说一遍', first.threadId);
  const recent = inputs[1].match(/<recent-conversation>\n([\s\S]*?)\n<\/recent-conversation>/)[1];
  assert.deepEqual(recent.split('\n'), ['用户：你好', 'Agent：你好，我是 Dono，你的创作搭档。']);
  assert.ok(!recent.includes('刚才那个'));
  assert.equal(second.turn.input.context.conversationCount, 2);
  assert.equal(runtime.listThreads()[0].turns, 2);
  const other = await say(runtime, '另起一段');
  assert.notEqual(other.threadId, first.threadId);
  assert.ok(!inputs[2].includes('<recent-conversation>'));
  assert.equal(runtime.listThreads().length, 2);
  assert.deepEqual(runtime.list(first.threadId).map((run) => run.goal), ['刚才那个再说一遍', '你好']);

  // Events and snapshots carry counts and ids, not what was said.
  for (const run of runtime.list()) assert.ok(!JSON.stringify(run.events).includes('你好'));
  await assert.rejects(() => runtime.send({ threadId: '00000000-0000-4000-8000-000000000000', text: '不存在的对话' }), /对话不存在/);
  await assert.rejects(() => runtime.send({ threadId: null, text: '   ' }), /消息无效/);
  await assert.rejects(() => runtime.send({ threadId: null, text: 'x'.repeat(4001) }), /消息无效/);
});

test('the Agent writes shots directly, records every change on the turn, and the whole turn can be undone', async (t) => {
  const results = [];
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '拆成分镜') {
      results.push(await call('project_overview', {}));
      results.push(await call('storyboard_create', { summary: '雨夜车站', shots }));
      results.push(await call('shot_update', { shot: 's1', title: null, description: null, prompt: null, aspectRatio: null, durationSeconds: 8, scriptQuote: null }));
      return '拆好了两个镜头。';
    }
    results.push(await call('shot_update', { shot: 'S02', title: '人物近景', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null }));
    return '改好了。';
  });
  const { threadId, turn } = await say(runtime, '拆成分镜');
  assert.equal(results[0].data.shotCount, 0);
  assert.deepEqual(results[1].data.shots.map((shot) => [shot.number, shot.title]), [['S01', '站台远景'], ['S02', '人物中景']]);
  assert.deepEqual(results[2].data, { number: 'S01', title: '站台远景', changed: true, fields: ['时长'] });
  assert.deepEqual(turn.output.activity.map((item) => [item.tool, item.status, item.label]), [
    ['project_overview', 'completed', '查看了项目现状'],
    ['storyboard_create', 'completed', '新建了 2 个镜头：「站台远景」、「人物中景」'],
    ['shot_update', 'completed', '修改了「站台远景」的时长'],
  ]);
  assert.deepEqual(turn.output.changes.map((change) => [change.type, change.shotNumber]), [['created', 'S01'], ['created', 'S02'], ['updated', 'S01']]);
  assert.deepEqual(turn.events.filter((event) => event.type.startsWith('shot')).map((event) => [event.type, event.payload.count]), [['shots_created', 2], ['shot_updated', 1]]);
  assert.ok(!JSON.stringify(turn.events).includes('站台远景'));
  const workspace = readWorkspace(project);
  const [first] = listShots(project);
  assert.equal(workspace.revision, 2);
  assert.equal(workspace.activeShotId, first.id);
  assert.equal(workspace.configs[workspace.configSelections[first.id]].durationSeconds, 8);
  assert.equal(workspace.descriptions[first.id], '雨夜车站建立空间');

  // A later turn edits S02; undoing the first turn now stops, because S02 changed since it was created.
  const later = await say(runtime, '第二镜改成近景', threadId);
  assert.deepEqual(later.turn.output.changes.map((change) => [change.shotNumber, change.before, change.after]), [['S02', { title: '人物中景' }, { title: '人物近景' }]]);
  assert.throws(() => runtime.undoTurn(turn.id), /没有撤销：S02的标题之后又被修改过/);
  assert.equal(listShots(project).length, 2);
  const undoneLater = runtime.undoTurn(later.turn.id);
  assert.equal(undoneLater.run.output.undone, true);
  assert.equal(listShots(project)[1].title, '人物中景');
  assert.throws(() => runtime.undoTurn(later.turn.id), /已经撤销过了/);

  const undone = runtime.undoTurn(turn.id);
  assert.equal(listShots(project).length, 0);
  assert.equal(undone.workspace.revision, readWorkspace(project).revision);
  assert.equal(undone.workspace.activeShotId, '');
  assert.deepEqual(undone.run.events.filter((event) => event.type === 'changes_undone').map((event) => event.payload.count), [3]);
  assert.match(runtime.recentConversation(threadId).messages.at(-1).text, /撤销了这一轮对镜头的 3 处修改/);
  const chat = await say(runtime, '随便聊聊', threadId);
  assert.throws(() => runtime.undoTurn(chat.turn.id), /没有可撤销的修改/);
});

test('the Agent writes a first draft and edits the script in place; events carry no text; the user editing it meanwhile stops the write', async (t) => {
  const results = [];
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '写初稿') results.push(await call('script_edit', { edits: [{ find: '', replace: '雨夜，车站。她在等一列迟到的车。' }] }));
    if (message === '改剧本') {
      results.push(await call('script_edit', { edits: [{ find: '迟到的车', replace: '末班车' }] }));
      results.push(await call('script_edit', { edits: [{ find: '车站', replace: '站台' }] }));
    }
    if (message === '再改') {
      writeWorkspace(project, { ...readWorkspace(project), script: '用户正在改的剧本' });
      results.push(await call('script_edit', { edits: [{ find: '用户', replace: '我' }] }));
    }
    return '好了。';
  });
  const draft = await say(runtime, '写初稿');
  assert.deepEqual(results[0].data, { changed: true, edits: 1, characters: 16, movedShots: 0 });
  assert.equal(readWorkspace(project).script, '雨夜，车站。她在等一列迟到的车。');

  const edited = await say(runtime, '改剧本', draft.threadId);
  assert.equal(results[2].status, 'completed', 'the turn\'s own edit does not count as the user changing the script');
  assert.equal(readWorkspace(project).script, '雨夜，站台。她在等一列末班车。');
  assert.deepEqual(edited.turn.output.activity.map((item) => item.label), ['改了剧本 1 处', '改了剧本 1 处']);
  assert.deepEqual(edited.turn.output.changes.map((change) => change.edits.map(({ before, after }) => [before, after])), [[['迟到的', '末班']], [['车站', '站台']]]);
  const events = edited.turn.events.filter((event) => event.type === 'script_edited');
  assert.deepEqual(events.map((event) => event.payload), [{ count: 1, edits: [{ start: 11, removed: 3, inserted: 2 }], movedShots: 0 }, { count: 1, edits: [{ start: 3, removed: 2, inserted: 2 }], movedShots: 0 }]);
  assert.ok(!/末班|迟到|车站|站台/.test(JSON.stringify(edited.turn.events)));

  const undone = runtime.undoTurn(edited.turn.id);
  assert.equal(undone.workspace.script, '雨夜，车站。她在等一列迟到的车。');
  assert.deepEqual(undone.run.events.find((event) => event.type === 'changes_undone').payload, { count: 2, shotIds: [], scriptEdits: 2 });
  assert.match(runtime.recentConversation(draft.threadId).messages.at(-1).text, /撤销了这一轮对剧本的 2 处修改/);

  const refused = await say(runtime, '再改', draft.threadId);
  assert.equal(results[3].status, 'failed');
  assert.match(results[3].error, /剧本在这一轮开始后被改过/);
  assert.equal(readWorkspace(project).script, '用户正在改的剧本');
  assert.throws(() => runtime.undoTurn(refused.turn.id), /没有可撤销的修改/);
  assert.throws(() => runtime.undoTurn(draft.turn.id), /剧本之后又被修改过/);
});

test('a plan turn only looks and answers with a plan; carrying it out runs in auto mode with the plan in the prompt', async (t) => {
  const seen = [];
  const { project, runtime } = await setup(t, async ({ instructions, input, message, tools, call }) => {
    seen.push({ instructions, input, tools: tools.map((tool) => tool.name) });
    if (tools.some((tool) => tool.name === 'storyboard_create')) {
      await call('storyboard_create', { summary: '雨夜车站', shots });
      return '按方案拆好了两个镜头。';
    }
    await call('project_overview', {});
    return message === '拆成分镜' ? '方案：\n1. 新建 S01 站台远景\n2. 新建 S02 人物中景' : '';
  });
  const planned = await runtime.send({ threadId: null, text: '拆成分镜', mode: 'plan' });
  await settle(runtime);
  const plan = runtime.get(planned.run.id);
  assert.equal(plan.status, 'completed');
  assert.equal(plan.input.mode, 'plan');
  assert.deepEqual(seen[0].tools, ['camera_movements_read', 'conversation_read', 'voices_read', 'generation_services_read', 'script_entities_read', 'video_export_status', 'project_overview', 'script_read', 'shot_read', 'canvas_read', 'generation_status', 'version_compare', 'continuity_check', 'need_note', 'plugin_read']);
  assert.match(seen[0].instructions, /「只出方案」模式/);
  assert.deepEqual(plan.output.changes, []);
  assert.equal(listShots(project).length, 0);
  assert.equal(plan.events[0].payload.mode, 'plan');

  // Only a plan turn's reply is a plan; it cannot be carried out in plan mode or from another thread.
  await assert.rejects(runtime.send({ threadId: planned.threadId, text: '按这个方案做', planRunId: randomUUID() }), /不存在/);
  await assert.rejects(runtime.send({ threadId: planned.threadId, text: '按这个方案做', planRunId: 'x' }), /编号无效/);
  await assert.rejects(runtime.send({ threadId: planned.threadId, text: '按这个方案做', mode: 'plan', planRunId: plan.id }), /只能在「直接改」模式/);
  await assert.rejects(runtime.send({ threadId: null, text: '按这个方案做', planRunId: plan.id }), /不属于当前对话/);
  await assert.rejects(runtime.send({ threadId: null, text: '你好', mode: 'bypass' }), /权限模式无效/);

  const carried = await runtime.send({ threadId: planned.threadId, text: '按这个方案做', planRunId: plan.id });
  await settle(runtime);
  const turn = runtime.get(carried.run.id);
  assert.equal(turn.input.mode, 'auto');
  assert.equal(turn.input.planRunId, plan.id);
  assert.ok(!seen.at(-1).instructions.includes('「只出方案」模式'));
  assert.ok(seen.at(-1).input.includes('<approved-plan>\n方案：\n1. 新建 S01 站台远景\n2. 新建 S02 人物中景\n</approved-plan>\n\n<user-message>\n按这个方案做'));
  assert.ok(turn.input.context.budget.plan > 0);
  assert.equal(listShots(project).length, 2);
  const approved = runtime.get(plan.id).events.at(-1);
  assert.deepEqual([approved.type, approved.payload], ['plan_approved', { runId: turn.id }]);
  await assert.rejects(runtime.send({ threadId: planned.threadId, text: '再做一遍', planRunId: turn.id }), /不是一份可以执行的方案/);
  assert.ok(![...turn.events, ...runtime.get(plan.id).events].some((event) => JSON.stringify(event.payload).includes('站台远景')));
});

test('an ask turn only proposes its writes; applying writes them against the project as it is then, whole or not at all', async (t) => {
  const seen = [];
  const results = [];
  const { project, runtime } = await setup(t, async ({ instructions, message, tools, call }) => {
    seen.push({ instructions, tools: tools.map((tool) => tool.name) });
    if (message === '先拆') {
      await call('storyboard_create', { summary: '雨夜车站', shots });
      await call('script_edit', { edits: [{ find: '', replace: '雨夜，车站。她在等一列迟到的车。' }] });
      return '好了。';
    }
    if (message === '都改一下') {
      results.push(await call('shot_update', { shot: 'S01', title: null, description: null, prompt: null, aspectRatio: null, durationSeconds: 8, scriptQuote: null }));
      results.push(await call('shot_update', { shot: 'S01', title: '站台全景', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null }));
      results.push(await call('script_edit', { edits: [{ find: '迟到的车', replace: '慢车' }] }));
      results.push(await call('script_edit', { edits: [{ find: '迟到的车', replace: '末班车' }] }));
      results.push(await call('storyboard_create', { summary: '补一镜', shots: [shots[1]] }));
      return '列好了，点「应用」后写入。';
    }
    await call('shot_update', { shot: 'S02', title: '人物近景', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
    await call('script_edit', { edits: [{ find: '末班车', replace: '夜车' }] });
    return '列好了。';
  });
  const first = await say(runtime, '先拆');
  const before = readWorkspace(project);
  const sent = await runtime.send({ threadId: first.threadId, text: '都改一下', mode: 'ask' });
  await settle(runtime);
  let turn = runtime.get(sent.run.id);

  assert.match(seen[1].instructions, /「改之前问我」模式/);
  assert.ok(seen[1].tools.includes('script_edit') && !seen[1].tools.includes('generation_cancel'));
  assert.deepEqual(results[0].data, { pending: true, note: '只是提出，还没有写入项目；用户点「应用」后才写入', number: 'S01', title: '站台远景', changed: true, fields: ['时长'] });
  assert.deepEqual(results[4].data.shots, [{ number: 'S03', title: '人物中景' }], 'a proposed shot has no id yet');
  assert.deepEqual(turn.output.activity.map((item) => item.label), ['提出修改「站台远景」的时长', '提出修改「站台全景」的标题、时长', '提出改剧本 1 处', '提出改剧本 1 处', '提出新建 1 个镜头：「人物中景」']);
  // The later proposal for the same shot, or for the script, replaces the earlier one and keeps what it set.
  assert.deepEqual(turn.output.pending.map((op) => op.tool), ['shot_update', 'script_edit', 'storyboard_create']);
  assert.deepEqual(turn.output.pending[0].changes[0].after, { title: '站台全景', durationSeconds: 8 });
  assert.deepEqual(turn.output.changes, []);
  assert.equal(readWorkspace(project).revision, before.revision);
  assert.equal(readWorkspace(project).script, before.script);
  assert.equal(listShots(project).length, 2);
  assert.deepEqual(turn.events.filter((event) => event.type === 'changes_proposed').map((event) => event.payload), [
    { tool: 'shot_update', count: 1 }, { tool: 'shot_update', count: 1 }, { tool: 'script_edit', count: 1 }, { tool: 'script_edit', count: 1 }, { tool: 'storyboard_create', count: 1 }]);
  assert.ok(!/站台|末班|迟到|人物/.test(JSON.stringify(turn.events)));
  assert.throws(() => runtime.undoTurn(turn.id), /没有可撤销的修改/);
  assert.throws(() => runtime.applyTurn(first.turn.id), /没有待应用的修改/);

  const applied = runtime.applyTurn(turn.id);
  assert.equal(applied.workspace.script, '雨夜，车站。她在等一列末班车。');
  assert.deepEqual(listShots(project).map((shot) => shot.title), ['站台全景', '人物中景', '人物中景']);
  assert.equal(applied.run.output.applied, true);
  assert.deepEqual(applied.run.output.changes.map((change) => change.type), ['updated', 'script', 'created']);
  assert.deepEqual(applied.run.events.find((event) => event.type === 'changes_applied').payload.count, 3);
  assert.throws(() => runtime.applyTurn(turn.id), /已经处理过了/);
  assert.throws(() => runtime.discardTurn(turn.id), /已经处理过了/);
  assert.match(runtime.recentConversation(first.threadId).messages.at(-1).text, /用户应用了这一轮提出的对镜头的 2 处修改和对剧本的 1 处修改/);
  const undone = runtime.undoTurn(turn.id);
  assert.equal(undone.workspace.script, before.script);
  assert.equal(listShots(project).length, 2);

  // The user changed the script after the proposal: the shot edit already written is taken back.
  const next = await runtime.send({ threadId: first.threadId, text: '再改', mode: 'ask' });
  await settle(runtime);
  turn = runtime.get(next.run.id);
  assert.equal(turn.output.pending.length, 1, 'the script edit found nothing to change in the script as it is');
  writeWorkspace(project, { ...readWorkspace(project), script: '用户改过的剧本，末班车' });
  const again = await runtime.send({ threadId: first.threadId, text: '再改', mode: 'ask' });
  await settle(runtime);
  turn = runtime.get(again.run.id);
  assert.deepEqual(turn.output.pending.map((op) => op.tool), ['shot_update', 'script_edit']);
  writeWorkspace(project, { ...readWorkspace(project), script: '用户又改了剧本，末班车' });
  assert.throws(() => runtime.applyTurn(turn.id), /没有应用：剧本在提出修改后又被改过，已写入的部分已经退回/);
  assert.deepEqual(listShots(project).map((shot) => shot.title), ['站台远景', '人物中景']);
  assert.equal(readWorkspace(project).script, '用户又改了剧本，末班车');
  turn = runtime.get(turn.id);
  assert.deepEqual(turn.output.changes, []);
  assert.ok(!turn.output.applied);
  assert.equal(turn.events.find((event) => event.type === 'apply_rolled_back').payload.count, 1);

  // A shot field changed since it was proposed stops the apply before anything is written; 放弃 leaves the project.
  const shot = listShots(project)[1];
  const edited = await runtime.send({ threadId: first.threadId, text: '再改', mode: 'ask' });
  await settle(runtime);
  turn = runtime.get(edited.run.id);
  writeWorkspace(project, { ...readWorkspace(project), script: '再改一次，末班车' });
  require('./workspace-store.cjs').updateAgentShot(project, shot.id, { title: '用户的标题' });
  assert.throws(() => runtime.applyTurn(turn.id), /没有应用：S02 的标题在提出修改后又被改过，项目没有改动/);
  const discarded = runtime.discardTurn(turn.id);
  assert.equal(discarded.output.discarded, true);
  assert.equal(discarded.events.at(-1).payload.count, 2);
  assert.throws(() => runtime.applyTurn(turn.id), /已经处理过了/);
  assert.equal(listShots(project)[1].title, '用户的标题');
  assert.match(runtime.recentConversation(first.threadId).messages.at(-1).text, /放弃了这一轮提出的修改/);
});

test('applying an ask proposal preserves a field that was unchanged in the preview and later edited by the user', async (t) => {
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '先拆') {
      await call('storyboard_create', { summary: '雨夜车站', shots: [shots[0]] });
    } else {
      await call('shot_update', { shot: 'S01', title: '站台远景', description: 'Agent 的新描述', prompt: null,
        aspectRatio: null, durationSeconds: null, scriptQuote: null });
    }
    return '好了。';
  });
  const first = await say(runtime, '先拆');
  const shot = listShots(project)[0];
  const sent = await runtime.send({ threadId: first.threadId, text: '改描述', mode: 'ask' });
  await settle(runtime);
  const proposal = runtime.get(sent.run.id);
  assert.deepEqual(proposal.output.pending[0].changes[0].after, { description: 'Agent 的新描述' });

  require('./workspace-store.cjs').updateAgentShot(project, shot.id, { title: '用户的新标题' });
  runtime.applyTurn(proposal.id);
  assert.equal(listShots(project)[0].title, '用户的新标题');
  assert.equal(readWorkspace(project).descriptions[shot.id], 'Agent 的新描述');
});

test('an ask turn withdraws an earlier shot or script proposal when the Agent restores the original value', async (t) => {
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '先拆') {
      await call('storyboard_create', { summary: '雨夜车站', shots: [shots[0]] });
      await call('script_edit', { edits: [{ find: '', replace: '雨夜，车站。' }] });
    } else if (message === '撤回镜头') {
      await call('shot_update', { shot: 'S01', title: 'Agent 临时标题', description: null, prompt: null,
        aspectRatio: null, durationSeconds: null, scriptQuote: null });
      await call('shot_update', { shot: 'S01', title: '站台远景', description: null, prompt: null,
        aspectRatio: null, durationSeconds: null, scriptQuote: null });
    } else {
      await call('script_edit', { edits: [{ find: '车站', replace: '站台' }] });
      await call('script_edit', { edits: [{ find: '车站', replace: '车站' }] });
    }
    return '好了。';
  });
  const first = await say(runtime, '先拆');
  for (const message of ['撤回镜头', '撤回剧本']) {
    const sent = await runtime.send({ threadId: first.threadId, text: message, mode: 'ask' });
    await settle(runtime);
    const run = runtime.get(sent.run.id);
    assert.deepEqual(run.output.pending, []);
    assert.deepEqual(run.events.filter((event) => event.type === 'changes_withdrawn').map((event) => event.payload.tool),
      [message === '撤回镜头' ? 'shot_update' : 'script_edit']);
    assert.throws(() => runtime.applyTurn(run.id), /没有待应用的修改/);
  }
  assert.equal(listShots(project)[0].title, '站台远景');
  assert.equal(readWorkspace(project).script, '雨夜，车站。');
});

test('shots split from the script are linked to the passages they quote, in auto and ask turns alike', async (t) => {
  const results = [];
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '拆') {
      results.push(await call('storyboard_create', { summary: '雨夜车站', shots: [{ ...shots[0], scriptQuote: '雨夜，车站。' }, { ...shots[1], scriptQuote: '她在等一列迟到的车。' }] }));
      return '拆好了。';
    }
    results.push(await call('shot_update', { shot: 'S01', title: null, description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: '雨夜，车站。她' }));
    return '列好了。';
  });
  writeWorkspace(project, { ...readWorkspace(project), script: '雨夜，车站。她在等一列迟到的车。' });
  const first = await say(runtime, '拆');
  const [s1, s2] = listShots(project);
  assert.deepEqual(readWorkspace(project).scriptRanges, { [s1.id]: { start: 0, end: 6 }, [s2.id]: { start: 6, end: 16 } });
  assert.deepEqual(results[0].data.shots.map((shot) => shot.scriptRange), [{ start: 0, end: 6 }, { start: 6, end: 16 }]);

  const sent = await runtime.send({ threadId: first.threadId, text: '关联', mode: 'ask' });
  await settle(runtime);
  let turn = runtime.get(sent.run.id);
  assert.deepEqual(results[1].data.fields, ['对应剧本段落']);
  assert.deepEqual(turn.output.activity.at(-1).label, '提出修改「站台远景」的对应剧本段落');
  assert.deepEqual(readWorkspace(project).scriptRanges[s1.id], { start: 0, end: 6 }, 'a proposal links nothing');
  runtime.applyTurn(turn.id);
  assert.deepEqual(readWorkspace(project).scriptRanges[s1.id], { start: 0, end: 7 });
  runtime.undoTurn(turn.id);
  assert.deepEqual(readWorkspace(project).scriptRanges[s1.id], { start: 0, end: 6 });

  // The user relinked the shot after the proposal: applying stops rather than overwrite it.
  const again = await runtime.send({ threadId: first.threadId, text: '关联', mode: 'ask' });
  await settle(runtime);
  turn = runtime.get(again.run.id);
  writeWorkspace(project, { ...readWorkspace(project), scriptRanges: { ...readWorkspace(project).scriptRanges, [s1.id]: { start: 0, end: 2 } } });
  assert.throws(() => runtime.applyTurn(turn.id), /S01 的对应剧本段落在提出修改后又被改过/);
  for (const run of runtime.list()) assert.ok(!/雨夜|车站|迟到/.test(JSON.stringify(run.events)), 'events carry no script text');
});

test('a failed tool call goes back to the model as data and the turn carries on', async (t) => {
  const results = [];
  const { project, runtime } = await setup(t, async ({ call }) => {
    results.push(await call('shot_update', { shot: 'S09', title: '新标题', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null }));
    results.push(await call('storyboard_create', { summary: '空', shots: [] }));
    results.push(await call('script_read', { start: 0, length: 100 }));
    return '没有找到这个镜头。';
  });
  const { turn } = await say(runtime, '改第九镜');
  assert.deepEqual(results[0], { status: 'failed', error: '没有找到镜头 S09', code: 'not_found', retryable: false, nextAction: 'read_available_objects' });
  assert.equal(results[1].status, 'failed');
  assert.match(results[1].error, /^参数不符合要求：shots/);
  assert.deepEqual(results[2], { status: 'completed', data: { total: 0, start: 0, end: 0, text: '' } });
  assert.equal(turn.status, 'completed');
  assert.deepEqual(turn.output.activity.map((item) => [item.status, item.label]), [
    ['failed', '修改镜头没有成功：没有找到镜头 S09'], ['failed', '新建镜头没有成功：参数不符合要求'], ['completed', '读了剧本（从第 1 字起）'],
  ]);
  assert.deepEqual(turn.events.filter((event) => event.type.startsWith('tool_')).map((event) => event.type), ['tool_started', 'tool_failed', 'tool_started', 'tool_failed', 'tool_started', 'tool_completed']);
  assert.equal(listShots(project).length, 0);
});

test('a write is rolled back when its turn already ended, so nothing is ever written unrecorded', async (t) => {
  let result;
  const { project, runtime } = await setup(t, async ({ call }) => {
    const db = openDatabase(project.rootPath);
    db.prepare("UPDATE agent_runs SET status = 'failed' WHERE kind = 'turn'").run();
    db.close();
    result = await call('storyboard_create', { summary: '雨夜', shots });
    return '';
  });
  await say(runtime, '拆成分镜');
  assert.deepEqual(result, { status: 'failed', error: '这一轮已经结束，没有写入', code: 'execution_failed', retryable: false, nextAction: 'inspect_state' });
  assert.equal(listShots(project).length, 0);
  assert.equal(readWorkspace(project).revision, 0);
});

test('a new message interrupts the running turn, which keeps and records what it already wrote; of several, the last wins', async (t) => {
  const { project, runtime } = await setup(t, async ({ message, call, signal }) => {
    if (message === '拆成分镜') {
      await call('storyboard_create', { summary: '雨夜', shots });
      await untilAborted(signal);
    }
    if (message === '等一下') await untilAborted(signal);
    return `收到：${message}`;
  });
  const first = await runtime.send({ threadId: null, text: '拆成分镜' });
  await until(() => listShots(project).length === 2);
  assert.equal(runtime.isBusy(), true);
  assert.equal(runtime.listThreads()[0].running, true);
  const [waiting, last] = await Promise.all([
    runtime.send({ threadId: first.threadId, text: '等一下', delivery: 'interrupt' }),
    runtime.send({ threadId: first.threadId, text: '改成白天', delivery: 'interrupt' }),
  ]);
  await settle(runtime);
  const interrupted = runtime.get(first.run.id);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.error, '这一轮被新消息打断；已做的修改保留，可以撤销');
  assert.equal(interrupted.output.changes.length, 2);
  assert.equal(runtime.get(waiting.run.id).status, 'interrupted');
  assert.equal(runtime.get(last.run.id).status, 'completed');
  assert.match(runtime.get(last.run.id).output.reply, /^收到：改成白天/);
  assert.ok(interrupted.events.some((event) => event.type === 'turn_interrupted'));
  assert.equal(runtime.isBusy(), false);
  // The interrupted turn's writes can still be undone.
  runtime.undoTurn(interrupted.id);
  assert.equal(listShots(project).length, 0);
});

// The project-level serial policy: one turn runs per project at a time, whichever thread it belongs to.
test('a message in another thread interrupts the running turn too; confirmation cards outlive the turn that made them', async (t) => {
  const { project, queue, runtime } = await setup(t, async ({ message, call, signal }) => {
    if (message === '拆成分镜并生成') {
      await call('storyboard_create', { summary: '雨夜', shots });
      await call('generation_prepare', { shot: 'S01', ...noVersion });
      await untilAborted(signal);
    }
    return `收到：${message}`;
  });
  const first = await runtime.send({ threadId: null, text: '拆成分镜并生成' });
  await until(() => cardsOf(runtime, first.threadId).length === 1);
  const second = await runtime.send({ threadId: null, text: '另一个想法', delivery: 'interrupt' });
  assert.notEqual(second.threadId, first.threadId);
  await settle(runtime);
  const interrupted = runtime.get(first.run.id);
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.output.changes.length, 2);
  assert.equal(runtime.get(second.run.id).status, 'completed');
  assert.deepEqual(runtime.listThreads().map((thread) => thread.running), [false, false]);
  // The card waits for the user's click regardless of which turn runs now, and still submits.
  const [card] = cardsOf(runtime, first.threadId);
  assert.equal(card.status, 'awaiting_confirmation');
  const submitted = runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision });
  assert.ok(['submitted', 'waiting'].includes(submitted.status));
  await until(() => queue.list().find((job) => job.id === submitted.linkedJobId)?.status === 'succeeded');
  assert.equal(listShots(project).length, shots.length);
});

test('stopping a turn ends it at once; a tool call after that is refused', async (t) => {
  let late, started;
  const ready = new Promise(resolve => { started = resolve; });
  const { project, runtime } = await setup(t, async ({ call, signal }) => {
    started();
    await untilAborted(signal).catch(() => {});
    late = await call('storyboard_create', { summary: '雨夜', shots }).catch((error) => error.message);
    throw new Error('aborted');
  });
  const sent = await runtime.send({ threadId: null, text: '拆成分镜' });
  await ready;
  const stopped = await runtime.stop(sent.run.id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.error, '这一轮已停止');
  assert.equal(late, '这一轮已经停止');
  assert.equal(listShots(project).length, 0);
  await assert.rejects(() => runtime.stop(sent.run.id), /不能停止/);
  assert.throws(() => runtime.undoTurn(sent.run.id), /没有可撤销的修改/);
});

test('a turn that cannot reach the model, or runs too long, ends failed and says why', async (t) => {
  const { runtime } = await setup(t, async ({ message, call }) => {
    if (message === '拆成分镜') {
      await call('storyboard_create', { summary: '雨夜', shots });
      throw new Error('socket hang up sk-secret');
    }
    if (message === '401') throw Object.assign(new Error('bad key sk-secret at https://gateway.example/v1'), { status: 401, code: 'invalid_api_key' });
    if (message === '502') throw Object.assign(new Error('upstream'), { status: 502, code: 'bad code with spaces' });
    throw new MaxTurnsExceededError('too many turns');
  }, { retryDelayMs: 0 });
  const failed = (await say(runtime, '拆成分镜')).turn;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'model');
  assert.equal(failed.error, 'Agent 回复失败，请检查语言模型连接和权限；已做的修改保留，可以撤销');
  assert.ok(!JSON.stringify(failed).includes('sk-secret'));
  assert.equal(failed.output.changes.length, 2);
  const cause = (turn) => turn.events.find((event) => event.type === 'model_failed')?.payload;
  assert.deepEqual(cause(failed), { kind: 'unknown', error: 'Error', status: null, code: null });
  assert.equal((await say(runtime, '一直做下去')).turn.error, 'Agent 这一轮的步骤超过上限，已经停下');
  // The recorded cause is the kind, status and code only; the message may carry the key or the gateway URL.
  const denied = (await say(runtime, '401')).turn;
  assert.equal(denied.error, '语言模型拒绝了请求，请在模型配置里检查密钥和权限；服务码 invalid_api_key');
  assert.deepEqual(cause(denied), { kind: 'refused', error: 'Error', status: 401, code: 'invalid_api_key' });
  assert.ok(!/sk-secret|gateway/.test(JSON.stringify(denied)));
  const upstream = (await say(runtime, '502')).turn;
  assert.equal(upstream.error, '语言模型服务暂时出错（HTTP 502），请稍后再试');
  assert.deepEqual(cause(upstream), { kind: 'service', error: 'Error', status: 502, code: null });
  const retried = (turn) => turn.events.filter((event) => event.type === 'model_retried').length;
  assert.deepEqual([retried(upstream), retried(denied)], [2, 0], 'a 5xx is retried, a refusal is not');


  const unconfigured = new AgentRuntime(runtime.project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue: runtime.queue, prepareJobInput: (input) => input,
    modelFactory: () => { throw new Error('请先在模型配置中设置 Dono'); } });
  t.after(() => unconfigured.stopAll());
  const setupFailed = (await say(unconfigured, '你好')).turn;
  assert.equal(setupFailed.status, 'failed');
  assert.equal(setupFailed.error, '请先在模型配置中设置 Dono');
});

test('a broken model stream is retried while the turn has written nothing; after a write it is reported instead', async (t) => {
  const attempts = {};
  const { project, runtime } = await setup(t, async ({ message, call, onEvent }) => {
    attempts[message] = (attempts[message] || 0) + 1;
    if (message === '你好') {
      await call('project_overview', {});
      onEvent({ type: 'output', delta: '半句' });
      if (attempts[message] < 3) throw new TypeError('terminated');
      return '你好，项目还是空的。';
    }
    await call('storyboard_create', { summary: '雨夜', shots });
    throw new TypeError("Cannot read properties of undefined (reading 'map')");
  }, { retryDelayMs: 0 });
  const recovered = (await say(runtime, '你好')).turn;
  assert.equal(recovered.status, 'completed');
  assert.equal(recovered.output.reply, '你好，项目还是空的。');
  assert.deepEqual(recovered.events.filter((event) => event.type === 'model_retried').map((event) => event.payload),
    [1, 2].map((attempt) => ({ attempt, kind: 'broken_stream', error: 'TypeError', status: null, code: null })));

  const wrote = (await say(runtime, '拆成分镜')).turn;
  assert.equal(attempts['拆成分镜'], 1, 'a rerun could write the shots twice');
  assert.equal(wrote.error, '语言模型服务的回复中断或不完整，请稍后再试；已做的修改保留，可以撤销');
  assert.equal(listShots(project).length, shots.length);
});

test('重试显示真实原因且停止退避等待不再调用模型或写入', async t => {
  let calls = 0;
  const { project, runtime } = await setup(t, async () => {
    calls += 1;
    throw Object.assign(new Error('upstream secret'), { status: 503 });
  }, { retryDelayMs: 10000 });
  const sent = await runtime.send({ text: '只查看项目' });
  const retry = await until(() => runtime.get(sent.run.id).progress?.retry);
  assert.deepEqual(retry, { attempt: 1, limit: 2, kind: 'service' });
  assert.equal(runtime.get(sent.run.id).progress.stage, 'retrying');
  const stopped = await runtime.stop(sent.run.id);
  assert.equal(stopped.status, 'stopped');
  assert.equal(stopped.progress, null);
  assert.equal(calls, 1);
  assert.equal(listShots(project).length, 0);
  assert.equal(readWorkspace(project).revision, 0);
  assert.ok(!JSON.stringify(stopped).includes('upstream secret'));
});

test('a restart marks a turn left running as interrupted, keeping its writes undoable; its cards still wait for the user', async (t) => {
  const { project, queue, runtime } = await setup(t, async ({ call, signal }) => {
    await call('storyboard_create', { summary: '雨夜', shots });
    await call('generation_prepare', { shot: 'S01', ...noVersion });
    await untilAborted(signal);
  });
  const sent = await runtime.send({ threadId: null, text: '拆成分镜' });
  await until(() => cardsOf(runtime, sent.threadId).length === 1);
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, modelFactory: () => scripted(async ({ message }) => `收到：${message}`),
    prepareJobInput: (input) => ({ ...input, assetRefs: [] }) });
  t.after(() => restarted.stopAll());
  const run = restarted.get(sent.run.id);
  assert.equal(run.status, 'interrupted');
  assert.match(run.error, /应用重启中断了这一轮/);
  assert.equal(restarted.isBusy(), false);
  assert.equal(restarted.listThreads()[0].running, false);
  runtime.stopAll();
  await settle(runtime);
  assert.equal(restarted.get(sent.run.id).status, 'interrupted');
  const [card] = cardsOf(restarted, sent.threadId);
  assert.equal(card.status, 'awaiting_confirmation', 'a restart does not void a card or submit it');
  // The same thread carries on after the restart.
  const next = await say(restarted, '继续', sent.threadId);
  assert.equal(next.turn.status, 'completed');
  assert.equal(next.turn.output.reply, '收到：继续');
  restarted.stop(card.id);
  restarted.undoTurn(sent.run.id);
  assert.equal(listShots(project).length, 0);
});

const noVersion = { parentJobId: null, changeNote: null };

test('paid generation only prepares a card; the user\'s confirmation submits it, and a revision builds on a version', async (t) => {
  const results = [];
  const { project, queue, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '拆成分镜并生成第一镜') {
      await call('storyboard_create', { summary: '雨夜', shots });
      results.push(await call('generation_prepare', { shot: 'S01', ...noVersion }));
      return '确认卡已经准备好。';
    }
    const status = await call('generation_status', { jobId: null, shot: 'S01' });
    const parentJobId = status.data.versions[0].id;
    results.push(await call('generation_prepare', { shot: 'S01', parentJobId: 'not-a-version', changeNote: '慢一点' }));
    results.push(await call('generation_prepare', { shot: 'S01', parentJobId, changeNote: null }));
    results.push(await call('generation_prepare', { shot: 'S01', parentJobId, changeNote: '保持人物，推进慢一点' }));
    return '修改版等你确认。';
  });
  const { threadId, turn } = await say(runtime, '拆成分镜并生成第一镜');
  assert.equal(results[0].status, 'waiting');
  assert.match(results[0].data.note, /还没有生成/);
  assert.equal(turn.output.activity[1].status, 'waiting');
  assert.equal(turn.output.activity[1].label, '准备生成「站台远景」，等你确认');
  assert.equal(turn.events.find((event) => event.type === 'turn_completed').payload.cards, 1);
  assert.equal(queue.list().length, 0, 'nothing is submitted before the user confirms');
  const [card] = cardsOf(runtime, threadId);
  const [shot] = listShots(project);
  assert.equal(card.kind, 'generate');
  assert.equal(card.status, 'awaiting_confirmation');
  assert.equal(card.parentRunId, turn.id);
  assert.equal(card.threadId, threadId);
  assert.equal(card.input.scope, 'S01 站台远景 · 生成 1 次');
  assert.deepEqual(card.input.provider, { id: 'generated-video-test', displayName: '测试视频', model: 'video-test-v1', executionLocation: 'remote', sendsAssets: false, cost: { mode: 'unknown', amount: null, currency: null } });
  // Memory never changes what a paid generation sends.
  assert.equal(card.input.jobInput.prompt, shots[0].prompt);
  assert.equal(card.input.jobInput.shotId, shot.id);

  const submitted = runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision });
  assert.match(submitted.status, /^(submitted|waiting)$/);
  assert.ok(submitted.linkedJobId);
  assert.throws(() => runtime.confirm(card.id), /已经处理过了/);
  await until(() => runtime.get(card.id).status === 'succeeded');
  assert.equal(queue.list().length, 1);
  assert.ok(runtime.get(card.id).events.some((event) => event.type === 'job_succeeded'));
  assert.match(runtime.recentConversation(threadId).messages.at(-1).text, /用户确认后，已提交 S01 的生成/);

  const revise = await say(runtime, '第一镜推进慢一点', threadId);
  assert.deepEqual(results[1], { status: 'failed', error: '修改来源必须是这个镜头已有的同类型版本', code: 'execution_failed', retryable: false, nextAction: 'inspect_state' });
  assert.deepEqual(results[2], { status: 'failed', error: '修改意见无效', code: 'execution_failed', retryable: false, nextAction: 'inspect_state' });
  const [, revision] = cardsOf(runtime, threadId);
  assert.equal(revision.kind, 'revise');
  assert.equal(revision.parentRunId, revise.turn.id);
  assert.equal(revision.goal, '保持人物，推进慢一点');
  assert.equal(revision.input.scope, 'S01 站台远景 · 按修改意见重新生成 1 次');
  runtime.confirm(revision.id, { expectedRevision: revision.input.parameterRevision });
  await until(() => runtime.get(revision.id).status === 'succeeded');
  const child = queue.list().find((job) => job.parentJobId);
  assert.equal(child.parentJobId, submitted.linkedJobId);
  assert.equal(child.changeNote, '保持人物，推进慢一点');
});

test('a repeated call replays; a newer card for a changed shot replaces the waiting one; a turn prepares at most three', async (t) => {
  const results = [];
  const slower = (shot) => ({ shot, title: null, description: null, prompt: null, aspectRatio: null, durationSeconds: 8, scriptQuote: null });
  const { runtime } = await setup(t, async ({ call }) => {
    await call('storyboard_create', { summary: '雨夜', shots });
    results.push(await call('generation_prepare', { shot: 'S01', ...noVersion }));
    results.push(await call('generation_prepare', { shot: 'S01', ...noVersion }));
    await call('shot_update', slower('S01'));
    results.push(await call('generation_prepare', { shot: 'S01', ...noVersion }));
    results.push(await call('generation_prepare', { shot: 'S02', ...noVersion }));
    await call('shot_update', slower('S02'));
    results.push(await call('generation_prepare', { shot: 'S02', ...noVersion }));
    return '';
  });
  const { threadId, turn } = await say(runtime, '都生成');
  assert.deepEqual(results.map((result) => result.status), ['waiting', 'waiting', 'waiting', 'waiting', 'failed']);
  assert.deepEqual([results[1].replayed, results[1].data.cardId], [true, results[0].data.cardId], 'the same call again prepares no second card');
  assert.equal(turn.output.activity[2].label, '准备生成：和本轮之前的调用相同，没有重复执行');
  assert.equal(turn.events.filter((event) => event.payload.replayed).length, 1);
  assert.match(results[4].error, /已经准备了 3 张确认卡/);
  const cards = cardsOf(runtime, threadId);
  assert.deepEqual(cards.map((card) => [card.input.shot.number, card.status, card.errorCode]), [
    ['S01', 'cancelled', 'superseded'], ['S01', 'awaiting_confirmation', null], ['S02', 'awaiting_confirmation', null],
  ]);
  assert.equal(cards[0].events.find((event) => event.type === 'superseded').payload.byRunId, cards[1].id);
  assert.throws(() => runtime.confirm(cards[0].id), /已经处理过了/);
});

test('a card whose shot changed after it was prepared cannot be confirmed', async (t) => {
  const { queue, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '生成') {
      await call('storyboard_create', { summary: '雨夜', shots: [shots[0]] });
      await call('generation_prepare', { shot: 'S01', ...noVersion });
    } else await call('shot_update', { shot: 'S01', title: null, description: null, prompt: '白天车站', aspectRatio: null, durationSeconds: null, scriptQuote: null });
    return '';
  });
  const { threadId } = await say(runtime, '生成');
  await say(runtime, '改成白天', threadId);
  const [card] = cardsOf(runtime, threadId);
  assert.throws(() => runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision }), /镜头方案在准备之后又改过/);
  assert.equal(runtime.get(card.id).status, 'awaiting_confirmation');
  assert.equal(queue.list().length, 0);
});

test('stopping a card voids it before submission; after submission the job keeps running on its own', async (t) => {
  const { queue, runtime } = await setup(t, async ({ call }) => {
    await call('storyboard_create', { summary: '雨夜', shots });
    await call('generation_prepare', { shot: 'S01', ...noVersion });
    await call('generation_prepare', { shot: 'S02', ...noVersion });
    return '';
  }, { run: async () => { await delay(80); return { ok: true }; } });
  const { threadId } = await say(runtime, '生成两镜');
  const [voided, followed] = cardsOf(runtime, threadId);
  const stopped = await runtime.stop(voided.id);
  assert.deepEqual([stopped.status, stopped.errorCode], ['cancelled', 'voided']);
  assert.equal(stopped.error, '已作废，没有提交');
  assert.equal(queue.list().length, 0);
  const submitted = runtime.confirm(followed.id, { expectedRevision: followed.input.parameterRevision });
  const unfollowed = await runtime.stop(followed.id);
  assert.equal(unfollowed.status, 'stopped');
  assert.match(unfollowed.error, /已提交的生成任务继续独立运行/);
  assert.equal(unfollowed.events.find((event) => event.type === 'stopped').payload.generationContinues, true);
  await until(() => queue.list().find((job) => job.id === submitted.linkedJobId)?.status === 'succeeded');
  assert.equal(runtime.get(followed.id).status, 'stopped');
});

test('long-term memory is written directly by the Agent; the user undoes it; corrections replace only what was shown', async (t) => {
  const { UserMemoryStore } = require('./user-memory.cjs');
  const inputs = [];
  const results = [];
  let userMemory;
  const { project, runtime } = await setup(t, async ({ input, message, call }) => {
    inputs.push(input);
    if (message === '记住：本项目夜景保持冷色') results.push(await call('memory_remember', { scope: 'project', text: '本项目夜景保持冷色', replaces: null }));
    if (message === '记住我习惯竖屏') {
      results.push(await call('memory_remember', { scope: 'user', text: '我习惯竖屏 9:16', replaces: null }));
      results.push(await call('memory_remember', { scope: 'user', text: '我习惯竖屏 9:16', replaces: null }));
    }
    if (message === '以后夜景都用暖色') {
      results.push(await call('memory_remember', { scope: 'project', text: '本项目夜景改为暖色', replaces: 'M1' }));
      results.push(await call('memory_remember', { scope: 'user', text: '我喜欢长镜头', replaces: 'M1' }));
    }
    return '记下了。';
  }, { get userMemory() { return userMemory; } });
  userMemory = new UserMemoryStore(path.join(project.rootPath, 'user-memory.json'));
  runtime.memory.userMemory = userMemory;

  const { threadId, turn } = await say(runtime, '记住：本项目夜景保持冷色');
  const [fact] = memory.retrieveProjectMemories(project);
  assert.equal(fact.text, '本项目夜景保持冷色');
  assert.equal(fact.data.via, 'remember');
  assert.deepEqual(turn.output.remembered, [{ scope: 'project', id: fact.id, text: '本项目夜景保持冷色', via: 'remember' }]);
  assert.equal(turn.output.activity[0].label, '记下了：本项目夜景保持冷色');
  assert.deepEqual(turn.events.filter((event) => event.type === 'memory_written').map((event) => [event.payload.scope, event.payload.memoryId]), [['project', fact.id]]);

  const preference = await say(runtime, '记住我习惯竖屏', threadId);
  const [saved] = userMemory.active();
  assert.equal(saved.source.projectId, project.id);
  assert.equal(results[2].replayed, true, 'saying it again writes nothing');
  assert.equal(preference.turn.output.activity[1].label, '记住约定：和本轮之前的调用相同，没有重复执行');
  assert.equal(preference.turn.output.remembered.length, 1);
  assert.equal(userMemory.list().length, 1);

  // The next turn is shown both, numbered U1 and M1. A correction replaces M1; a user item cannot replace a project one.
  const corrected = await say(runtime, '以后夜景都用暖色', threadId);
  assert.match(inputs[2], /<user-preferences>[\s\S]*U1 我习惯竖屏 9:16/);
  assert.match(inputs[2], /<project-memory>[\s\S]*M1 \[项目事实\] 本项目夜景保持冷色/);
  // Shares "夜景" with the message, so it is marked as relevant to this turn.
  assert.deepEqual(corrected.turn.input.context.memoryRefs, [{ ref: 'M1', id: fact.id, relevant: true }]);
  assert.deepEqual(corrected.turn.input.context.preferenceRefs, [{ ref: 'U1', id: saved.id }]);
  const warm = memory.retrieveProjectMemories(project).find((item) => item.type === 'fact');
  assert.equal(warm.text, '本项目夜景改为暖色');
  assert.equal(warm.supersedesId, fact.id);
  assert.equal(userMemory.active().find((item) => item.text === '我喜欢长镜头').supersedesId, null);
  for (const run of runtime.list()) for (const text of ['冷色', '暖色', '竖屏', '长镜头']) assert.ok(!JSON.stringify(run.events).includes(text));

  // Undo removes it and brings back what it replaced.
  runtime.undoMemory('project', warm.id);
  assert.deepEqual(memory.retrieveProjectMemories(project).map((item) => item.text), ['本项目夜景保持冷色']);
  assert.ok(runtime.get(corrected.turn.id).events.some((event) => event.type === 'memory_undone' && event.payload.memoryId === warm.id));
  assert.throws(() => runtime.undoMemory('shared', warm.id), /范围无效/);
});

test('without an explicit request a project convention is kept as inferred with its source; no preference and no correction', async (t) => {
  const { UserMemoryStore } = require('./user-memory.cjs');
  const results = [];
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '记住：夜景保持冷色') results.push(await call('memory_remember', { scope: 'project', text: '夜景保持冷色', replaces: null }));
    if (message === '这一镜夜景改成暖色，主角叫林夏') {
      results.push(await call('memory_remember', { scope: 'user', text: '喜欢暖色', replaces: null }));
      results.push(await call('memory_remember', { scope: 'project', text: '夜景改为暖色', replaces: 'M1' }));
      results.push(await call('memory_remember', { scope: 'project', text: '主角叫林夏', replaces: null }));
    }
    return '好的。';
  });
  runtime.memory.userMemory = new UserMemoryStore(path.join(project.rootPath, 'user-memory.json'));
  const { threadId } = await say(runtime, '记住：夜景保持冷色');
  const { turn } = await say(runtime, '这一镜夜景改成暖色，主角叫林夏', threadId);

  assert.deepEqual(results.slice(1, 3).map((result) => [result.status, result.code]), [['failed', 'unavailable'], ['failed', 'unavailable']]);
  assert.deepEqual(runtime.memory.userMemory.list(), [], 'a preference needs the user\'s own words');
  const facts = memory.retrieveProjectMemories(project);
  assert.deepEqual(facts.map((item) => [item.text, item.data.via]).sort(), [['主角叫林夏', 'learned'], ['夜景保持冷色', 'remember']]);
  const inferred = facts.find((item) => item.data.via === 'learned');
  assert.deepEqual([inferred.source.type, inferred.source.id], ['agent_run', turn.id]);
  assert.deepEqual(inferred.links.map((link) => [link.entityId, link.relation]), [[turn.id, 'learned_in']]);
  assert.deepEqual(turn.output.remembered, [{ scope: 'project', id: inferred.id, text: '主角叫林夏', via: 'learned' }]);
  assert.equal(turn.output.activity.at(-1).label, '从你的要求中记下（可撤销）：主角叫林夏');
  assert.equal(turn.events.find((event) => event.type === 'memory_written').payload.via, 'learned');

  runtime.undoMemory('project', inferred.id);
  assert.deepEqual(memory.retrieveProjectMemories(project).map((item) => item.text), ['夜景保持冷色']);
});

test('without a user memory store a preference is not claimed as remembered; a memory read failure leaves memory out', async (t) => {
  const inputs = [];
  const results = [];
  const { runtime } = await setup(t, async ({ input, call }) => {
    inputs.push(input);
    results.push(await call('memory_remember', { scope: 'user', text: '我喜欢长镜头', replaces: null }));
    return '';
  });
  const { turn } = await say(runtime, '记住我喜欢长镜头');
  assert.deepEqual(results[0], { status: 'failed', code: 'unavailable', error: '用户偏好存储不可用，这次只能记本项目的约定（scope 填 project）', retryable: false, nextAction: 'explain_blocker' });
  assert.equal(turn.events.find((event) => event.type === 'tool_failed').payload.code, 'unavailable');
  assert.deepEqual(turn.output.remembered, []);

  t.mock.method(memory, 'retrieveProjectMemories', () => { throw new Error('disk error'); });
  const next = await say(runtime, '继续');
  assert.equal(next.turn.input.context.memoryStatus, 'unavailable');
  assert.equal(next.turn.input.context.memoryCount, 0);
  assert.ok(!inputs[1].includes('<project-memory>'));
  assert.equal(next.turn.status, 'completed');
});

test('turn progress follows the stream: thinking, the running tool, the reply after the last tool; it is pushed and cleared', async (t) => {
  let release;
  const pushed = [];
  const { runtime } = await setup(t, async ({ call, onEvent }) => {
    onEvent({ type: 'responding' });
    onEvent({ type: 'output', delta: '我先看看项目' });
    await call('project_overview', {});
    onEvent({ type: 'output', delta: '看完了，' });
    await new Promise((resolve) => { release = resolve; });
    onEvent({ type: 'output', delta: '项目还是空的。' });
    return '看完了，项目还是空的。';
  }, { onProgress: (runId, progress, status) => pushed.push({ runId, progress, status }) });
  const sent = await runtime.send({ threadId: null, text: '看看项目' });
  const replying = await until(() => runtime.get(sent.run.id).progress?.stage === 'replying' && release && runtime.get(sent.run.id).progress);
  assert.equal(replying.reply, '看完了，', 'text before a tool call is not the reply');
  assert.equal(replying.model, 'agent-test-v1');
  assert.deepEqual(replying.activity.map((item) => [item.tool, item.status]), [['project_overview', 'completed']]);
  const stages = pushed.map((item) => item.progress?.stage).filter((stage, index, all) => stage !== all[index - 1]);
  assert.deepEqual(stages, ['thinking', 'replying', 'tool', 'thinking', 'replying']);
  assert.ok(pushed.some((item) => item.progress?.stage === 'tool' && item.progress.tool === 'project_overview'));
  assert.ok(pushed.every((item) => item.runId === sent.run.id));
  release();
  await settle(runtime);
  const done = runtime.get(sent.run.id);
  assert.equal(done.progress, null);
  assert.equal(done.output.reply, '看完了，项目还是空的。');
  assert.equal(pushed.at(-1).progress, null);
  assert.equal(pushed.at(-1).status, 'completed');
  assert.equal(pushed.filter(item => item.status === 'completed').length, 1);
  // Progress never goes into the audit trail.
  assert.ok(done.events.every((event) => !JSON.stringify(event.payload).includes('看完了')));

  const quiet = await setup(t, async () => '好的', { onProgress: () => { throw new Error('window closed'); } });
  assert.equal((await say(quiet.runtime, '你好')).turn.status, 'completed');
});

test('failed optional compaction retains complete history; a later request commits a summary without deleting originals', async t => {
  const summaries = [], prompts = [];
  let fail = true;
  const { project, runtime } = await setup(t, async ({ input }) => { prompts.push(input); return '第 1 条'; }, { model: {
    summarize: async ({ input }) => { summaries.push(input); if (fail) throw new Error('offline'); return '用户想做雨夜重逢，偏好慢节奏'; },
  } });
  const { threadId } = await say(runtime, '第 0 条');
  for (let index = 2; index < 30; index++) conversation.recordMessage(project, { threadId, role: index % 2 ? 'agent' : 'user', text: `第 ${index} 条` });
  await say(runtime, '继续核对', threadId);
  assert.equal(summaries.length, 1);
  assert.match(prompts.at(-1), /用户：第 0 条/);
  assert.match(prompts.at(-1), /Agent：第 29 条/);
  assert.equal(runtime.recentConversation(threadId).summary, null);
  fail = false;
  const resumed = await say(runtime, '再继续', threadId);
  const recent = runtime.recentConversation(threadId);
  assert.equal(recent.summary.text, '用户想做雨夜重逢，偏好慢节奏');
  assert.ok(conversation.readConversation(project, threadId, { messageId: 1 }).messages[0].text.includes('第 0 条'));
  assert.ok(resumed.turn.events.some(event => event.type === 'compaction_completed'));
  runtime.clearConversation(threadId);
  assert.deepEqual(runtime.recentConversation(threadId), { summary: null, messages: [] });
  assert.equal(conversation.readConversation(project, threadId, { messageId: 1 }).messages.length, 0);
});

test('a tool result too long for the context reaches the model clipped and marked, and the event says so', async (t) => {
  const results = [];
  const { project, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '看项目') results.push(await call('project_overview', {}));
    if (message === '看剧本') results.push(await call('script_read', { start: 0, length: 100 }));
    return '看完了。';
  });
  const long = Array.from({ length: 40 }, (_, index) => ({ title: `镜头${index}`, description: '雨'.repeat(400), prompt: '夜'.repeat(400), aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null }));
  for (let index = 0; index < long.length; index += 12) createAgentShots(project, long.slice(index, index + 12));
  const { threadId, turn } = await say(runtime, '看项目');
  assert.equal(results[0].status, 'completed');
  assert.equal(results[0].truncated, true);
  assert.match(results[0].note, /超出上限，只给出开头部分/);
  assert.ok(results[0].preview.length < 12000);
  const completed = turn.events.find((event) => event.type === 'tool_completed').payload;
  assert.equal(completed.truncated, true);
  assert.ok(completed.characters > 12000);

  const small = await say(runtime, '看剧本', threadId);
  assert.equal(results[1].truncated, undefined);
  assert.equal(small.turn.events.find((event) => event.type === 'tool_completed').payload.truncated, undefined);
});

test('the Agent reports an unconfirmed remote cancellation honestly and the card follows the job', async (t) => {
  const results = [];
  const { queue, runtime } = await setup(t, async ({ message, call }) => {
    if (message === '生成') {
      await call('storyboard_create', { summary: '雨夜', shots: [shots[0]] });
      await call('generation_prepare', { shot: 'S01', ...noVersion });
      return '';
    }
    const status = await call('generation_status', { jobId: null, shot: 'S01' });
    results.push(await call('generation_cancel', { jobId: status.data.versions[0].id }));
    return '已请求取消，等待远端确认。';
  }, { run: async (_input, context) => { await untilAborted(context.signal); } });
  const { threadId } = await say(runtime, '生成');
  const [card] = cardsOf(runtime, threadId);
  const { linkedJobId } = runtime.confirm(card.id, { expectedRevision: card.input.parameterRevision });
  await until(() => queue.list()[0]?.status === 'running');
  const { turn } = await say(runtime, '取消第一镜的生成', threadId);
  assert.deepEqual([results[0].status, results[0].data.status], ['unknown', 'reconciling']);
  assert.equal(turn.output.activity[1].label, '停止了 S01 的本地等待，远端待核对');
  assert.equal(queue.list().find((job) => job.id === linkedJobId).status, 'reconciling');
  assert.equal(queue.list().find((job) => job.id === linkedJobId).providerStatus, 'stopped_unknown');
  assert.equal(runtime.get(card.id).status, 'stopped');
  const { callId, elapsedMs, ...metadata } = turn.events.find(event => event.type === 'tool_completed' && event.payload.tool === 'generation_cancel').payload;
  assert.deepEqual(metadata, { tool: 'generation_cancel', title: '取消生成', version: 1, effect: 'stop', status: 'completed', context: {} });
  assert.equal(callId, turn.output.activity[1].callId);
  assert.ok(elapsedMs >= 0);
});

test('排队发送不打断当前轮，取消和转为引导只影响对应消息，下一轮读取新模型', async t => {
  let selectedModel = 'old-model';
  let requests = 0;
  const { runtime } = await setup(t, null, { modelFactory: () => scripted(async ({ input, message, signal }) => {
    requests++;
    if (message === '继续创作' && !input.includes('<user-steering>')) await untilAborted(signal);
    return input.includes('改成晴天') ? '晴天继续' : `收到：${message}`;
  }, { model: selectedModel }) });
  const first = await runtime.send({ text: '继续创作' });
  await until(() => requests === 1);
  const queued = await runtime.send({ threadId: first.threadId, text: '下一轮', delivery: 'queue' });
  assert.equal(queued.run, null);
  assert.equal(runtime.get(first.run.id).status, 'running');
  const cancel = await runtime.send({ threadId: first.threadId, text: '不要发送' });
  const entries = runtime.inbox(first.threadId);
  assert.deepEqual(entries.map(item => item.input.text), ['下一轮', '不要发送']);
  runtime.takeInbox(entries[1].id);
  await assert.rejects(runtime.steerQueued(entries[0].id + 'x'));
  selectedModel = 'new-model';
  await runtime.send({ threadId: first.threadId, text: '改成晴天', delivery: 'steer' });
  await until(() => runtime.list(first.threadId).filter(run => run.kind === 'turn' && run.status === 'completed').length === 2);
  assert.equal(runtime.get(first.run.id).model, 'old-model');
  assert.equal(runtime.get(first.run.id).output.reply, '晴天继续');
  assert.equal(runtime.get(first.run.id).input.steering.length, 1);
  const next = runtime.list(first.threadId).find(run => run.goal === '下一轮');
  assert.equal(next.model, 'new-model');
  assert.equal(runtime.inbox().length, 0);
  assert.equal(cancel.run, null);
});

test('引导续用本轮权限和目标，保留已写操作且拒绝旧请求的延迟工具调用', async t => {
  let lateCall, lateError;
  const { runtime, project } = await setup(t, async ({ input, call, signal }) => {
    if (!input.includes('<user-steering>')) {
      await call('storyboard_create', { summary: '只建一次', shots: shots.slice(0, 1) });
      lateCall = call;
      await untilAborted(signal);
    }
    assert.match(input, /completed-tools/);
    assert.match(input, /保留镜头/);
    try { await lateCall('storyboard_create', { summary: '不能创建', shots }); } catch (error) { lateError = error.message; }
    return '现有镜头保留';
  });
  const first = await runtime.send({ text: '拆镜头', mode: 'auto' });
  await until(() => listShots(project).length === 1);
  await assert.rejects(runtime.send({ threadId: first.threadId, text: '扩大权限', mode: 'ask', delivery: 'steer' }), /沿用/);
  const queued = await runtime.send({ threadId: first.threadId, text: '保留镜头，只讨论', mode: 'ask' });
  assert.equal(queued.run, null);
  await runtime.steerQueued(runtime.inbox()[0].id);
  await settle(runtime);
  const result = runtime.get(first.run.id);
  assert.equal(result.status, 'completed');
  assert.equal(result.input.mode, 'auto');
  assert.equal(result.input.steering.length, 1);
  assert.equal(result.output.changes.length, 1);
  assert.equal(listShots(project).length, 1);
  assert.equal(lateError, '这一轮已经停止');
  assert.equal(runtime.inbox().length, 0);
});

test('分叉复制截至选中轮的上下文，原运行保持不变且不复制待应用改动和确认卡', async t => {
  const { runtime } = await setup(t, async ({ message, call, signal }) => {
    if (message === '创建分镜') { await call('storyboard_create', { summary: '分镜提案', shots: shots.slice(0, 1) }); return '分镜提案'; }
    if (message === '长任务') await untilAborted(signal);
    return '讨论答复';
  });
  const first = await say(runtime, '讨论方向');
  const proposed = await runtime.send({ threadId: first.threadId, text: '创建分镜', mode: 'ask' });
  await settle(runtime);
  const running = await runtime.send({ threadId: first.threadId, text: '长任务' });
  const fork = runtime.fork(proposed.run.id);
  assert.equal(runtime.listThreads().find(thread => thread.id === fork.threadId).forked, true);
  assert.equal(runtime.listThreads().find(thread => thread.id === fork.threadId).title, '讨论方向');
  const copied = runtime.list(fork.threadId).reverse();
  assert.equal(copied.length, 2);
  assert.equal(copied[1].goal, '创建分镜');
  assert.equal(copied[1].input.inheritedFrom, proposed.run.id);
  assert.deepEqual(copied[1].output.pending, []);
  assert.deepEqual(copied[1].output.changes, []);
  assert.equal(runtime.get(running.run.id).status, 'running');
  const runningFork = runtime.fork(running.run.id);
  assert.equal(runtime.list(runningFork.threadId)[0].status, 'interrupted');
  await assert.rejects(runtime.send({ threadId: fork.threadId, text: '不能插入别的分支', delivery: 'steer' }), /没有可引导/);
  await runtime.stop(running.run.id);
});

test('停止暂停待发队列；重启不会自动提交待发消息，恢复后重新执行', async t => {
  let started = 0;
  const { runtime, project, queue } = await setup(t, async ({ message, signal }) => {
    started++;
    if (message === '长任务') await untilAborted(signal);
    return '完成';
  });
  const first = await runtime.send({ text: '长任务' });
  await runtime.send({ threadId: first.threadId, text: '后来' });
  await runtime.stop(first.run.id);
  assert.equal(started, 1);
  assert.equal(runtime.inbox()[0].status, 'paused');
  runtime.stopAll();
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, modelFactory: () => scripted(() => '恢复完成'), prepareJobInput: input => input });
  t.after(() => restarted.stopAll());
  assert.equal(restarted.turn, null);
  assert.equal(restarted.inbox()[0].status, 'paused');
  restarted.resumeQueued(restarted.inbox()[0].id);
  await until(() => restarted.list(first.threadId).some(run => run.goal === '后来' && run.status === 'completed'));
  assert.equal(restarted.inbox().length, 0);
});

test('引导后读取最新剧本继续编辑，同一已完成创建不会因恢复再次执行', async t => {
  const request = { summary: '一次创建', shots: shots.slice(0, 1) };
  const { runtime, project } = await setup(t, async ({ input, call, signal }) => {
    if (!input.includes('<user-steering>')) {
      await call('storyboard_create', request);
      await call('script_edit', { edits: [{ find: '', replace: '第一版剧本' }] });
      await untilAborted(signal);
    }
    assert.match(input, /第一版剧本/);
    const replay = await call('storyboard_create', request);
    assert.equal(replay.status, 'completed');
    const edit = await call('script_edit', { edits: [{ find: '第一版剧本', replace: '第二版剧本' }] });
    assert.equal(edit.status, 'completed');
    return '剧本调整完成';
  });
  const first = await runtime.send({ text: '建立镜头并编辑剧本' });
  await until(() => readWorkspace(project).script === '第一版剧本');
  await runtime.send({ threadId: first.threadId, text: '基于第一版继续修改', delivery: 'steer' });
  await settle(runtime);
  assert.equal(runtime.get(first.run.id).status, 'completed');
  assert.equal(listShots(project).length, 1);
  assert.equal(readWorkspace(project).script, '第二版剧本');
});

test('局部剧本引导继续沿用原目标，自身已改过的选区不会拒绝引导', async t => {
  const { runtime, project } = await setup(t, async ({ input, call, signal }) => {
    if (!input.includes('<user-steering>')) {
      await call('script_edit', { edits: [{ find: '旧剧本', replace: '第一版' }] });
      await untilAborted(signal);
    }
    const result = await call('script_edit', { edits: [{ find: '第一版', replace: '第二版' }] });
    assert.equal(result.status, 'completed');
    return '调整完成';
  });
  writeWorkspace(project, { ...readWorkspace(project), script: '旧剧本' });
  const target = { type: 'script', start: 0, end: 3, quote: '旧剧本' };
  const first = await runtime.send({ text: '修改选中的剧本', target });
  await until(() => readWorkspace(project).script === '第一版');
  await runtime.send({ threadId: first.threadId, text: '再调整一下', target, delivery: 'steer' });
  await settle(runtime);
  assert.equal(readWorkspace(project).script, '第二版');
  assert.deepEqual(runtime.get(first.run.id).input.target, target);
});

test('待发消息启动时附件失效会暂停，启动标记保留到成功；不能取消已启动项', async t => {
  const { runtime } = await setup(t, async ({ message, signal }) => {
    if (message === '长任务') await untilAborted(signal);
    return '完成';
  });
  const first = await runtime.send({ text: '长任务' });
  await runtime.send({ threadId: first.threadId, text: '待发消息' });
  await runtime.stop(first.run.id);
  const entry = runtime.inbox()[0];
  let release;
  runtime.attachments.read = async () => { await new Promise(resolve => { release = resolve; }); throw new Error('附件已移除'); };
  runtime.resumeQueued(entry.id);
  await until(() => runtime.inbox()[0]?.status === 'dispatching');
  assert.throws(() => runtime.takeInbox(entry.id), /已开始/);
  release();
  await until(() => runtime.inbox()[0]?.status === 'paused');
  assert.match(runtime.inbox()[0].error, /附件已移除/);
  assert.equal(runtime.list(first.threadId).filter(run => run.kind === 'turn').length, 1);
});

test('主模型用量包含已报告的失败重试和工具往返，未知用量不冒充零费用', async t => {
  let attempt = 0;
  const steps = [];
  const { runtime } = await setup(t, async () => '', { retryDelayMs: 0, model: {
    async converse({ onUsage, maxSteps }) {
      steps.push(maxSteps);
      attempt++;
      if (attempt === 1) {
        onUsage({ requests: 1, inputTokens: 100, outputTokens: 20, totalTokens: 120, cachedInputTokens: 64 });
        throw new TypeError('broken stream');
      }
      onUsage({ requests: 2, inputTokens: 200, outputTokens: 40, totalTokens: 240, cachedInputTokens: 32 });
      return { reply: '已回答。' };
    },
  } });
  const { turn } = await say(runtime, '你好');
  assert.equal(turn.status, 'completed');
  assert.deepEqual(turn.output.modelUsage, { requests: 3, inputTokens: 300, outputTokens: 60, totalTokens: 360, cachedInputTokens: 96 });
  assert.equal(turn.output.specialists.length, 0, 'simple chat does not invoke specialists');
  assert.equal(turn.input.collaboration, 'single');
  assert.deepEqual(steps, [10, 10]);
  await runtime.send({ text: '你好', collaboration: 'single' });
  await settle(runtime);
  assert.equal(steps.at(-1), 10);
});

test('failed and stopped turns publish their real terminal status, without a success completion signal', async t => {
  const updates = [];
  const listen = (id, progress, status) => { if (progress === null) updates.push(status); };
  const failed = await setup(t, async () => { throw Object.assign(new Error('denied'), { status: 401 }); }, { onProgress: listen });
  assert.equal((await say(failed.runtime, '测试失败')).turn.status, 'failed');
  const stopped = await setup(t, ({ signal }) => untilAborted(signal), { onProgress: listen });
  const sent = await stopped.runtime.send({ threadId: null, text: '等待停止' });
  await stopped.runtime.stop(sent.run.id);
  await settle(stopped.runtime);
  assert.deepEqual(updates, ['failed', 'stopped']);
});


test('clearMemory rejects busy turns and aborts old summaries without deleting history', async t => {
  let finishSummary;
  const { project, runtime } = await setup(t, () => '收到。', { model: {
    summarize: () => new Promise(resolve => { finishSummary = resolve; }),
  } });
  const { threadId } = await say(runtime, '旧上下文');
  for (let i = 0; i < conversation.WINDOW + conversation.FOLD_BATCH; i++) runtime.say(threadId, null, 'user', `旧消息 ${i}`);
  const preparing = runtime.session.prepare(threadId).catch(error => error);
  await until(() => finishSummary);
  const originalBusy = runtime.isBusy.bind(runtime);
  runtime.isBusy = () => true;
  assert.throws(() => runtime.clearMemory(), /请等待 Dono/);
  assert.ok(runtime.recentConversation(threadId).messages.length);
  runtime.isBusy = originalBusy;
  runtime.clearMemory();
  finishSummary('不应重新写回的旧摘要');
  await preparing;
  assert.deepEqual(runtime.recentConversation(threadId), { summary: null, messages: [] });
  assert.equal(runtime.list(threadId).length, 1);
  await say(runtime, '重新开始', threadId);
  assert.ok(runtime.recentConversation(threadId).messages.some(item => item.text === '重新开始'));
});

test('编辑替换原位置并重新回复，截断后续上下文/摘要/旧确认卡，项目修改与其他会话保留', async t => {
  const prompts = [];
  const { project, runtime } = await setup(t, async ({ message, input, call }) => {
    prompts.push(input);
    if (message === '旧请求标记') await call('storyboard_create', { summary: '旧提案', shots });
    return `回复：${message}`;
  });
  const prefix = await runtime.send({ text: '前文需要保留', mode: 'ask' }); await settle(runtime);
  const source = await runtime.send({ threadId: prefix.threadId, text: '旧请求标记', mode: 'ask' }); await settle(runtime);
  runtime.applyTurn(source.run.id);assert.equal(listShots(project).length, 2);
  const cardId = randomUUID();
  runtime.runs.withDb(db => runtime.runs.createCard(db, { id: cardId, threadId: prefix.threadId, parentRunId: source.run.id, kind: 'generate', goal: '旧确认卡', model: 'fixture', revision: 0, input: { shot: { id: 'fixture' }, jobInput: { kind: 'image' } }, shotId: 'fixture' }));
  const card = runtime.get(cardId);
  runtime.runs.withDb(db => db.prepare("UPDATE agent_runs SET status = 'submitted' WHERE id = ?").run(card.id));
  await assert.rejects(runtime.send({ threadId: prefix.threadId, text: '任务未完不能编辑', replaceRunId: source.run.id }), /先结束/);
  runtime.runs.withDb(db => db.prepare("UPDATE agent_runs SET status = 'awaiting_confirmation' WHERE id = ?").run(card.id));
  await runtime.send({ threadId: prefix.threadId, text: '后续污染标记', mode: 'ask' }); await settle(runtime);
  const other = await runtime.send({ text: '其他会话', mode: 'ask' }); await settle(runtime);
  const before = readWorkspace(project);
  const recent = conversation.recentConversation(project, prefix.threadId);
  assert.equal(conversation.saveFold(project, conversation.pendingFold(project, prefix.threadId, { force: true }), '旧请求摘要污染'), true);
  const edited = await runtime.send({ threadId: prefix.threadId, text: '替换后的请求', replaceRunId: source.run.id, mode: 'plan' }); await settle(runtime);
  const visible = runtime.list(prefix.threadId).filter(run => run.kind === 'turn').reverse();
  assert.deepEqual(visible.map(run => run.goal), ['前文需要保留', '替换后的请求']);
  assert.equal(edited.run.createdAt, source.run.createdAt);
  assert.equal(runtime.get(edited.run.id).input.mode, 'plan');
  assert.equal(runtime.get(edited.run.id).output.reply, '回复：替换后的请求');
  assert.match(prompts.at(-1), /前文需要保留/);assert.doesNotMatch(prompts.at(-1), /旧请求标记|后续污染标记|旧请求摘要污染/);
  assert.throws(() => runtime.get(source.run.id), /不存在/);assert.throws(() => runtime.get(card.id), /不存在/);
  assert.equal(runtime.listThreads().find(thread => thread.id === prefix.threadId).turns, 2);
  assert.equal(runtime.list(other.threadId)[0].goal, '其他会话');assert.deepEqual(readWorkspace(project), before);
  assert.doesNotMatch(JSON.stringify(conversation.readConversation(project, prefix.threadId)), /旧请求标记|后续污染标记|旧请求摘要污染/);
  const fork = runtime.fork(edited.run.id);assert.deepEqual(runtime.list(fork.threadId).reverse().map(run => run.goal), visible.map(run => run.goal));
  const { AgentRunStore } = require('./agent-run-store.cjs');assert.deepEqual(new AgentRunStore(project).list(prefix.threadId).map(run => run.id), runtime.list(prefix.threadId).map(run => run.id));
  await assert.rejects(runtime.send({ threadId: prefix.threadId, text: '引导编号无效', replaceRunId: edited.run.id, steeringId: '' }), /引导消息不存在/);
  await assert.rejects(runtime.send({ threadId: prefix.threadId, text: '编号无效', replaceRunId: '' }), /编号无效/);
  await assert.rejects(runtime.send({ threadId: other.threadId, text: '越界替换', replaceRunId: edited.run.id }), /当前对话/);
  await assert.rejects(runtime.send({ threadId: prefix.threadId, text: '再次替换旧记录', replaceRunId: source.run.id }), /不存在/);
});

test('编辑引导保留本轮原请求和此前引导，替换选中引导后重新回复；有运行/排队任务时不改历史', async t => {
  const prompts = [];
  const { runtime } = await setup(t, async ({ message, input, signal }) => {
    prompts.push(input);
    if (message === '等待引导') await untilAborted(signal);
    return '重新回复';
  });
  const source = await runtime.send({ text: '等待引导', mode: 'ask' });
  await runtime.send({ threadId: source.threadId, text: '之前引导保留', delivery: 'steer', mode: 'ask' });
  await runtime.send({ threadId: source.threadId, text: '旧引导标记', delivery: 'steer', mode: 'ask' });
  await assert.rejects(runtime.send({ threadId: source.threadId, text: '不允许运行时编辑', replaceRunId: source.run.id }), /先结束/);
  await runtime.send({ threadId: source.threadId, text: '排队任务', mode: 'ask' });
  await runtime.stop(source.run.id);await settle(runtime);
  await assert.rejects(runtime.send({ threadId: source.threadId, text: '不允许有待发消息时编辑', replaceRunId: source.run.id }), /先结束/);
  runtime.takeInbox(runtime.inbox()[0].id);
  const guides = runtime.get(source.run.id).input.steering;
  const edited = await runtime.send({ threadId: source.threadId, text: '新引导要求', replaceRunId: source.run.id, steeringId: guides[1].id });
  // The fixture deliberately waits on this goal; stop after the rebuilt request reached the model.
  await until(() => prompts.at(-1).includes('新引导要求'));
  assert.match(prompts.at(-1), /之前引导保留/);assert.doesNotMatch(prompts.at(-1), /旧引导标记/);
  const run = runtime.get(edited.run.id);assert.equal(run.goal, '等待引导');assert.deepEqual(run.input.steering.map(item => item.text), ['之前引导保留', '新引导要求']);
  await runtime.stop(run.id);await settle(runtime);assert.equal(runtime.list(source.threadId).filter(run => run.kind === 'turn').length, 1);
});

const editTitle = (shot, title) => ({ shot, title, description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
const reviewItem = (requirement, status, evidence = [], detail = '按实际回执核对') => ({ requirement, kind: 'operation', status, evidence, detail });

test('逐项核验发现遗漏第二镜后只补做一次，确认编辑保留全部提案并可应用撤销', async t => {
  let drafts = 0, reviews = 0;
  const { runtime, project, queue } = await setup(t, async ({ call, input, instructions }) => {
    if (++drafts === 1) {
      await call('shot_update', editTitle('S01', '新标题一'));
      return '两个镜头都已改好。';
    }
    assert.match(instructions, /只补齐原请求/);
    assert.match(input, /completion-review/);
    await call('shot_update', editTitle('S02', '新标题二'));
    return '两项修改已提出，等待应用。';
  }, { completionReviewer: undefined, model: { async specialize({ role, input, onUsage }) {
    assert.equal(role, 'completion'); reviews++;
    onUsage({ requests: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    const data = JSON.parse(input);
    assert.equal(data.request, '把 S01 和 S02 的标题分别改成新标题一、新标题二，不生成');
    assert.equal(data.mode, 'ask');
    return { replyConsistent: true, requirements: ['S01', 'S02'].map(shot => {
      const receipt = data.receipts.find(item => item.args.shot === shot);
      return reviewItem(`修改${shot}标题`, receipt ? 'pending' : 'missing', receipt ? [receipt.callId] : []);
    }) };
  } } });
  createAgentShots(project, shots);
  const before = listShots(project).map(shot => shot.title);
  const sent = await runtime.send({ text: '把 S01 和 S02 的标题分别改成新标题一、新标题二，不生成', mode: 'ask' });
  await settle(runtime);
  const result = runtime.get(sent.run.id);
  assert.equal(result.status, 'completed');
  assert.equal(drafts, 2); assert.equal(reviews, 2);
  assert.equal(result.output.pending.length, 2);
  assert.deepEqual(listShots(project).map(shot => shot.title), before);
  assert.match(result.output.reply, /待应用或确认/);
  assert.equal(result.output.modelUsage.requests, 2);
  assert.ok(!JSON.stringify(result.events).includes('新标题一'), '事件不保存核验正文');
  runtime.applyTurn(result.id);
  assert.deepEqual(listShots(project).map(shot => shot.title), ['新标题一', '新标题二']);
  runtime.undoTurn(result.id);
  assert.deepEqual(listShots(project).map(shot => shot.title), before);
  assert.equal(queue.list().length, 0);
});

test('部分操作成功但另一要求受阻时不宣称全部完成，也不重复已完成修改', async t => {
  let drafts = 0;
  const { runtime, project } = await setup(t, async ({ call }) => {
    drafts++;
    await call('shot_update', editTitle('S01', '已保存标题'));
    await call('shot_update', editTitle('S99', '缺失对象'));
    return '全部已经完成。';
  }, { completionReviewer: undefined, model: { async specialize({ input }) {
    const { receipts } = JSON.parse(input);
    return { replyConsistent: true, requirements: [reviewItem('修改第一镜', 'completed', [receipts[0].callId]),
      reviewItem('修改不存在的镜头', 'blocked', [], '找不到 S99，需要用户明确对象')] };
  } } });
  createAgentShots(project, shots);
  const { turn } = await say(runtime, '修改 S01 和 S99 的标题');
  assert.equal(drafts, 1); assert.equal(turn.status, 'failed');
  assert.equal(turn.errorCode, 'incomplete');
  assert.equal(turn.output.changes.length, 1);
  assert.equal(listShots(project)[0].title, '已保存标题');
  assert.match(turn.output.reply, /已完成.*第一镜/);
  assert.match(turn.output.reply, /受阻.*找不到 S99/);
  assert.doesNotMatch(turn.output.reply.split('核验前的原始答复')[0], /全部已经完成/);
  assert.match(turn.output.reply, /尚未核验/);
  assert.equal(turn.output.completion.previousReply, '全部已经完成。');
  runtime.undoTurn(turn.id);
  assert.equal(listShots(project)[0].title, shots[0].title);
});

test('结束核验失败不重跑已经写入的操作，也不把上游错误正文写入事件', async t => {
  let drafts = 0;
  const { runtime, project } = await setup(t, async ({ call }) => {
    drafts++;
    await call('shot_update', editTitle('S01', '保留修改'));
    return '已修改。';
  }, { completionReviewer: undefined, model: { async specialize() { throw new Error('https://private.example/?key=private-secret'); } } });
  createAgentShots(project, shots);
  const { turn } = await say(runtime, '修改 S01 标题');
  assert.equal(turn.status, 'failed'); assert.equal(drafts, 1);
  assert.equal(turn.errorCode, 'completion_check');
  assert.equal(turn.output.changes.length, 1);
  assert.match(turn.output.reply, /完成核验未成功/);
  assert.ok(!JSON.stringify(turn.events).includes('private-secret'));
  assert.ok(!JSON.stringify(turn.output).includes('private-secret'));
  runtime.undoTurn(turn.id);
  assert.equal(listShots(project)[0].title, shots[0].title);
});

test('只有文字计划也能发现遗漏并补做；伪造证据不能使缺项通过', async t => {
  let drafts = 0, reviews = 0;
  const { runtime } = await setup(t, async () => { drafts++; return '建议先修改第一项，再修改第二项。'; }, {
    completionReviewer: undefined, model: { async specialize() {
      reviews++;
      return { replyConsistent: true, requirements: [reviewItem('修改两项', 'completed', ['invented-call'])] };
    } },
  });
  const { turn } = await say(runtime, '修改两个镜头的标题');
  assert.equal(drafts, 2); assert.equal(reviews, 2);
  assert.equal(turn.status, 'failed');
  assert.equal(turn.output.completion.requirements[0].status, 'missing');
  assert.match(turn.output.reply, /未完成/);
  assert.doesNotMatch(turn.output.reply.split('核验前的原始答复')[0], /建议先修改/);
  assert.match(turn.output.reply, /尚未核验/);
  assert.equal(turn.output.completion.previousReply, '建议先修改第一项，再修改第二项。');
});

test('完成核验期间停止会取消核验，已完成修改仍可撤销', async t => {
  let reviewing;
  const started = new Promise(resolve => { reviewing = resolve; });
  const { runtime, project } = await setup(t, async ({ call }) => {
    await call('shot_update', editTitle('S01', '停止前修改')); return '已修改';
  }, { completionReviewer: undefined, model: { async specialize({ signal }) { reviewing(); return untilAborted(signal); } } });
  createAgentShots(project, shots);
  const sent = await runtime.send({ text: '修改 S01 标题' });
  await started;
  await runtime.stop(sent.run.id); await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.status, 'stopped');
  assert.equal(turn.output.changes.length, 1);
  runtime.undoTurn(turn.id);
  assert.equal(listShots(project)[0].title, shots[0].title);
});

test('提案已齐但草稿误称已写入时只纠正回复，不重复修改', async t => {
  let drafts = 0;
  const { runtime, project } = await setup(t, async ({ call }) => {
    drafts++; await call('shot_update', editTitle('S01', '待应用标题')); return '已写入全部修改。';
  }, { completionReviewer: undefined, model: { async specialize({ input }) {
    const { receipts } = JSON.parse(input);
    return { replyConsistent: false, requirements: [reviewItem('修改标题', 'pending', [receipts[0].callId], '提案已产生，等待应用')] };
  } } });
  createAgentShots(project, shots);
  const sent = await runtime.send({ text: '修改 S01 标题', mode: 'ask' }); await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.status, 'completed'); assert.equal(drafts, 1);
  assert.doesNotMatch(turn.output.reply, /已写入全部/);
  assert.match(turn.output.reply, /等待应用/);
  assert.equal(listShots(project)[0].title, shots[0].title);
});

test('核验期间的新引导取消旧核验，按最新要求核对并保留已有操作', async t => {
  let started;
  const checking = new Promise(resolve => { started = resolve; });
  let drafts = 0, reviews = 0;
  const { runtime, project } = await setup(t, async ({ call }) => {
    if (++drafts === 1) await call('shot_update', editTitle('S01', '保留第一镜'));
    return '保留第一镜修改。';
  }, { completionReviewer: undefined, model: { async specialize({ input, signal }) {
    reviews++;
    const data = JSON.parse(input);
    if (!data.steering.length) { started(); return untilAborted(signal); }
    assert.deepEqual(data.steering, ['只保留第一镜修改，不改第二镜']);
    return { replyConsistent: true, requirements: [reviewItem('保留第一镜', 'completed', [data.receipts[0].callId])] };
  } } });
  createAgentShots(project, shots);
  const sent = await runtime.send({ text: '修改 S01 和 S02 标题' }); await checking;
  await runtime.send({ threadId: sent.threadId, text: '只保留第一镜修改，不改第二镜', delivery: 'steer' });
  await settle(runtime);
  const turn = runtime.get(sent.run.id);
  assert.equal(turn.status, 'completed'); assert.equal(reviews, 2); assert.equal(drafts, 2);
  assert.equal(turn.output.changes.length, 1);
  assert.equal(turn.output.completion.requirements.length, 1);
  assert.equal(listShots(project)[1].title, shots[1].title);
});

test('核验期间项目被外部修改则不采信旧核验，也不重跑写入覆盖外部内容', async t => {
  let projectRef, drafts = 0;
  const { runtime, project } = await setup(t, async ({ call }) => {
    drafts++; await call('shot_update', editTitle('S01', '初次修改')); return '已修改。';
  }, { completionReviewer: undefined, model: { async specialize({ input }) {
    writeWorkspace(projectRef, { ...readWorkspace(projectRef), script: '用户新稿' });
    return { replyConsistent: true, requirements: [reviewItem('修改标题', 'completed', [JSON.parse(input).receipts[0].callId])] };
  } } });
  projectRef = project; createAgentShots(project, shots);
  const { turn } = await say(runtime, '修改 S01 标题');
  assert.equal(turn.status, 'failed'); assert.equal(drafts, 1);
  assert.equal(turn.output.completion.status, 'unavailable');
  assert.equal(readWorkspace(project).script, '用户新稿');
});

test('核验失败保留缺失目标的具体原答复并标记未核验，不重复执行或泄漏上游正文', async t => {
  let drafts = 0;
  const { runtime } = await setup(t, async ({ call }) => {
    drafts++; await call('project_overview', {});
    return '项目中找不到“钟楼爆炸”镜头，没有修改任何镜头。';
  }, { completionReviewer: undefined, model: { async specialize() { throw new Error('https://private.example/?key=private-secret'); } } });
  const { turn } = await say(runtime, '把“钟楼爆炸”改名，找不到就告知，不要新建');
  assert.equal(turn.status, 'failed'); assert.equal(drafts, 1);
  assert.match(turn.output.reply, /找不到“钟楼爆炸”/);
  assert.match(turn.output.reply, /尚未核验/);
  assert.equal(turn.output.completion.previousReply, '项目中找不到“钟楼爆炸”镜头，没有修改任何镜头。');
  assert.ok(!JSON.stringify(turn.output).includes('private-secret'));
  assert.ok(!JSON.stringify(turn.events).includes('private-secret'));
  assert.equal(turn.output.changes.length, 0); assert.equal(turn.output.pending.length, 0);
});

test('逐项核验仍缺失时保留最新文字交付和失败状态，不仅剩错误摘要', async t => {
  let drafts = 0;
  const { runtime } = await setup(t, async () => {
    drafts++; return `第${drafts}版：0–6秒翻页后抬头，不改项目。`;
  }, { completionReviewer: async () => ({ replyConsistent: true, requirements: [
    { ...reviewItem('补充切点', 'missing'), kind: 'information', detail: '尚未说明与上一镜的切点' },
  ] }) });
  const { turn } = await say(runtime, '给出修改建议，只讨论，不改项目');
  assert.equal(turn.status, 'failed'); assert.equal(drafts, 2);
  assert.match(turn.output.reply, /未完成：补充切点/);
  assert.match(turn.output.reply, /尚未核验/);
  assert.match(turn.output.reply, /第2版：0–6秒翻页后抬头/);
  assert.equal(turn.output.completion.previousReply, '第2版：0–6秒翻页后抬头，不改项目。');
  assert.equal(turn.output.changes.length, 0); assert.equal(turn.output.pending.length, 0);
});

test('无法安全压缩时主模型和项目工具均不执行，恢复服务后可以继续且不丢旧限制', async t => {
  let requests = 0, fail = true;
  const { project, runtime } = await setup(t, async () => { requests++; return '收到。'; }, { model: {
    summarize: async () => { if (fail) throw new Error('secret upstream'); return '必须保留原服装，禁止自动提交视频。'; },
  } });
  const first = await say(runtime, '建立会话');
  for (let i = 0; i < 32; i++) conversation.recordMessage(project, { threadId: first.threadId, role: i % 2 ? 'agent' : 'user', text: `${'长'.repeat(1000)}末尾限制${i}` });
  const blocked = await say(runtime, '继续', first.threadId);
  assert.equal(blocked.turn.status, 'failed');
  assert.equal(blocked.turn.errorCode, 'conversation_capacity');
  assert.equal(requests, 1);
  assert.equal(listShots(project).length, 0);
  assert.match(blocked.turn.error, /原始记录已保留/);
  assert.ok(runtime.recentConversation(first.threadId).messages.some(m => m.text.endsWith('末尾限制0')));
  fail = false;
  const resumed = await say(runtime, '继续处理', first.threadId);
  assert.equal(resumed.turn.status, 'completed');
  assert.equal(requests, 2);
  assert.ok(resumed.turn.events.some(e => e.type === 'compaction_completed'));
});

test('停止会取消不响应signal的历史压缩，没有主模型执行或迟到摘要提交', async t => {
  let resolve, requests = 0;
  const { project, runtime } = await setup(t, async () => { requests++; return '收到'; }, { model: {
    summarize: () => new Promise(done => { resolve = done; }),
  } });
  const first = await say(runtime, '起始');
  for (let i = 0; i < 30; i++) runtime.say(first.threadId, null, 'user', `旧消息${i}`);
  const sent = await runtime.send({ threadId: first.threadId, text: '继续' });
  await until(() => resolve);
  assert.throws(() => runtime.clearConversation(first.threadId), /先停止/);
  await runtime.stop(sent.run.id);
  assert.equal(runtime.get(sent.run.id).status, 'stopped');
  assert.equal(requests, 1);
  resolve('迟到摘要');
  await delay(5);
  assert.equal(runtime.recentConversation(first.threadId).summary, null);
});

test('编辑和分叉保留两千字符后的限制，清空后两条路径均不复活旧历史', async t => {
  const prompts = [];
  const { runtime } = await setup(t, async ({ input }) => { prompts.push(input); return '收到'; });
  const text = '前言'.repeat(1400) + '末尾重要限制：保留服装并等待确认。';
  const first = await say(runtime, text);
  const second = await say(runtime, '第二轮', first.threadId);
  const fork = runtime.fork(second.turn.id);
  assert.ok(runtime.recentConversation(fork.threadId).messages.some(m => m.text === text));
  const edited = await runtime.send({ threadId: first.threadId, text: '修改第二轮', replaceRunId: second.turn.id });
  await settle(runtime);
  assert.ok(prompts.at(-1).includes(text));
  runtime.clearConversation(first.threadId);
  const clearedFork = runtime.fork(edited.run.id);
  assert.deepEqual(runtime.recentConversation(clearedFork.threadId), { summary: null, messages: [] });
  await runtime.send({ threadId: first.threadId, text: '清空后编辑', replaceRunId: edited.run.id });
  await settle(runtime);
  assert.ok(!prompts.at(-1).includes('末尾重要限制'));
});

test('超过旧四千字符的完整答复进入历史，下一轮能看到结尾限制', async t => {
  const full = '长方案。'.repeat(1300) + '最后约束：等待用户确认。';
  const inputs = [];
  const { runtime } = await setup(t, async ({ input }) => { inputs.push(input); return inputs.length === 1 ? full : '收到'; });
  const first = await say(runtime, '讨论方案');
  assert.equal(first.turn.output.reply, full);
  assert.equal(runtime.recentConversation(first.threadId).messages.at(-1).text, full);
  await say(runtime, '接着讨论', first.threadId);
  assert.ok(inputs.at(-1).includes('最后约束：等待用户确认。'));
});

test('完成记录恢复未落盘时不允许清空或分叉，恢复后清空不会被迟到回写复活', async t => {
  const { runtime } = await setup(t, async () => '需要完整保留的答复');
  const original = runtime.runs.event.bind(runtime.runs);
  runtime.runs.event = (db, runId, type, payload) => {
    if (type === 'turn_completed') throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
    return original(db, runId, type, payload);
  };
  const sent = await runtime.send({ text: '测试历史恢复' });
  await settle(runtime);
  assert.equal(runtime.pendingCompletions.size, 1);
  assert.equal(runtime.isBusy(), true);
  assert.throws(() => runtime.clearMemory(), /请等待/);
  assert.throws(() => runtime.clearConversation(sent.threadId), /未保存记录/);
  assert.throws(() => runtime.fork(sent.run.id), /保存|提交/);
  runtime.runs.event = original;
  runtime.list(sent.threadId);
  assert.equal(runtime.pendingCompletions.size, 0);
  assert.ok(runtime.recentConversation(sent.threadId).messages.some(m => m.text === '需要完整保留的答复'));
  runtime.clearConversation(sent.threadId);
  runtime.list(sent.threadId);
  assert.deepEqual(runtime.recentConversation(sent.threadId), { summary: null, messages: [] });
});

test('超大最终答复明确报容量错误，不重试或冒充完整交付', async t => {
  let requests = 0;
  const { runtime } = await setup(t, async () => { requests++; return '甲'.repeat(128001); });
  const result = await say(runtime, '讨论一个方案');
  assert.equal(result.turn.status, 'failed');
  assert.equal(result.turn.errorCode, 'conversation_capacity');
  assert.match(result.turn.error, /超过安全保存上限/);
  assert.equal(requests, 1);
  assert.equal(result.turn.output.reply, '');
});

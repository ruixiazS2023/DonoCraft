const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { initializeProject, listShots } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { readSettings, saveSettings } = require('./playbook-store.cjs');
const { schemas } = require('./agent-specialists.cjs');

const args = { task: '写一场雨夜重逢', scriptStart: 0, scriptLength: 12000, shots: null, includeAttachments: false };
const quote = '她握着红色车票，走向站台。';
const draft = { summary: '补齐场景和人物动作', issues: [], edits: [{ find: '', replace: `# 重逢\n\n## 雨夜车站\n\n${quote}` }] };
const storyboard = { summary: '站台一镜', issues: [], shots: [{ title: '站台远景', description: '雨夜车站建立空间', prompt: '雨夜车站远景，缓慢推进', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: quote }] };
async function fixture(t, main, specialize, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-specialists-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const queue = { list: () => [] };
  let adapters = 0, closed = 0;
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, prepareJobInput: input => input, modelFactory: () => {
    adapters += 1;
    return { model: 'local-agent-test', async converse({ tools, input, signal }) {
      const call = async (name, value) => JSON.parse(await tools.find(tool => tool.name === name).execute(value));
      return { reply: await main({ project, tools, call, input, signal }) || '已处理。' };
    }, specialize: params => specialize(params, project), close: async () => { closed += 1; } };
  }, ...options });
  t.after(() => runtime.stopAll());
  const send = async input => {
    const sent = await runtime.send({ text: '请协作', collaboration: 'specialists', ...input });
    while (runtime.turn) await runtime.turn.promise;
    return runtime.get(sent.run.id);
  };
  return { project, runtime, send, adapters: () => adapters, closed: () => closed };
}

test('normal chat defaults to single even when asking for a team; explicit research mode applies/undoes proposals', async t => {
  const consulted = [];
  const { runtime, project, send, adapters, closed } = await fixture(t, async ({ call, tools, project }) => {
    if (!tools.some(tool => tool.name === 'screenwriter_consult')) return;
    const writer = await call('screenwriter_consult', args);
    assert.equal(readWorkspace(project).script, '', 'the specialist cannot write');
    assert.equal(writer.status, 'completed');
    await call('script_edit', { edits: writer.data.proposal.edits });
    const board = await call('storyboard_consult', { ...args, task: '按最新剧本拆镜' });
    assert.equal(listShots(project).length, 0);
    await call('storyboard_create', { summary: board.data.proposal.summary, shots: board.data.proposal.shots });
  }, async params => {
    consulted.push(params);
    assert.equal('tools' in params, false);
    assert.equal('threadId' in params, false);
    return params.role === 'screenwriter' ? draft : storyboard;
  });
  for (const mode of ['auto', 'ask', 'plan']) {
    const ordinary = await send({ text: '请编剧和分镜协作', mode, collaboration: undefined });
    assert.equal(ordinary.input.collaboration, 'single');
    assert.equal(ordinary.output.specialists.length, 0);
    assert.equal(consulted.length, 0);
  }
  await send({ collaboration: 'single' });
  await assert.rejects(runtime.send({ text: '协作', collaboration: 'unknown' }), /协作模式无效/);
  const turn = await send();
  assert.equal(turn.status, 'completed');
  assert.equal(turn.input.collaboration, 'specialists');
  assert.deepEqual(turn.output.specialists.map(item => [item.role, item.status]), [['screenwriter', 'completed'], ['storyboard', 'completed']]);
  assert.match(consulted[1].input, /她握着红色车票/);
  assert.ok(!consulted[1].input.includes('recent-conversation'));
  assert.equal(consulted[1].images.length, 0);
  assert.deepEqual(turn.output.changes.map(change => change.type), ['script', 'created']);
  const workspace = readWorkspace(project), range = Object.values(workspace.scriptRanges)[0];
  assert.equal(workspace.script.slice(range.start, range.end), quote);
  assert.ok(!JSON.stringify(turn.events).includes('红色车票'));
  assert.equal(adapters(), closed(), 'independent adapters are closed');
  runtime.undoTurn(turn.id);
  assert.equal(readWorkspace(project).script, '');
  assert.equal(listShots(project).length, 0);
});

test('plan/ask consultations reuse identical results, bound extra calls, and require normal apply for writes', async t => {
  const results = [];
  let calls = 0;
  const { send, runtime, project } = await fixture(t, async ({ call, tools }) => {
    for (const task of ['任务一', '任务一', '任务二', '任务三', '任务四']) results.push(await call('screenwriter_consult', { ...args, task }));
    if (tools.some(tool => tool.name === 'script_edit')) await call('script_edit', { edits: draft.edits });
  }, async () => { calls += 1; return draft; });
  for (const mode of ['plan', 'ask']) {
    results.length = 0;
    const turn = await send({ mode });
    assert.equal(turn.output.specialists.length, 3);
    assert.equal(results[1].data.replayed, true);
    assert.match(results[4].error, /已经委派了 3 次/);
    assert.equal(readWorkspace(project).script, '');
    assert.equal(turn.output.pending.length, mode === 'ask' ? 1 : 0);
    if (mode === 'ask') { runtime.applyTurn(turn.id); assert.equal(readWorkspace(project).script, draft.edits[0].replace); runtime.undoTurn(turn.id); }
  }
  assert.equal(calls, 6);
});

test('stale/invalid proposals and model errors leave project intact and do not expose credentials', async t => {
  let attempt = 0;
  const failures = [];
  const { send, project } = await fixture(t, async ({ call }) => {
    for (const task of ['过期', '格式错误', '供应商失败']) failures.push(await call('screenwriter_consult', { ...args, task }));
  }, async (_params, project) => {
    attempt += 1;
    if (attempt === 1) { writeWorkspace(project, { ...readWorkspace(project), script: '用户刚改的内容' }); return draft; }
    if (attempt === 2) return { summary: '缺少字段' };
    throw new Error('sk-private https://private-gateway.example/internal');
  });
  const turn = await send();
  assert.ok(failures.every(result => result.status === 'failed'));
  assert.match(failures[0].error, /资料已变化/);
  assert.match(failures[1].error, /格式不符合/);
  assert.ok(!JSON.stringify(turn).match(/sk-private|private-gateway/));
  assert.ok(turn.output.specialists.every(item => item.status === 'failed'));
  assert.equal(readWorkspace(project).script, '用户刚改的内容');
  assert.deepEqual(turn.output.changes, []);
});

test('timeout, stop and concurrent consultations cannot block the next turn', async t => {
  let entered = 0;
  const results = [];
  const { runtime, send } = await fixture(t, async ({ call, input }) => {
    if (!input.includes('请协作')) return;
    await Promise.all(['screenwriter_consult', 'storyboard_consult'].map(name => call(name, args).then(result => results.push(result))));
  }, async () => { entered += 1; return new Promise(() => {}); }, { specialistTimeoutMs: 40 });
  const first = await send();
  assert.equal(entered, 1);
  assert.ok(results.some(result => /已有专职任务/.test(result.error)));
  assert.ok(results.some(result => /超过时间限制/.test(result.error)));
  assert.equal(first.output.specialists[0].status, 'failed');
  const second = await runtime.send({ text: '请协作', collaboration: 'specialists' });
  for (let i = 0; entered < 2 && i < 100; i += 1) await delay(5);
  assert.equal(entered, 2);
  await runtime.stop(second.run.id);
  assert.equal(runtime.get(second.run.id).output.specialists[0].status, 'stopped');
  assert.deepEqual(runtime.get(second.run.id).output.changes, []);
  assert.equal((await send({ text: '继续', collaboration: 'single' })).status, 'completed');
});

test('only chosen script/shots and requested attachments reach the specialist with shared project guidance', async t => {
  const inputs = [];
  const { project, send } = await fixture(t, async ({ call }) => {
    await call('screenwriter_consult', { ...args, scriptStart: 2, scriptLength: 3 });
    await call('screenwriter_consult', { ...args, task: '参考附件', includeAttachments: true });
  }, async params => { inputs.push(params); return { summary: '已查看所给范围', issues: ['还需更多资料'], edits: [] }; });
  writeWorkspace(project, { ...readWorkspace(project), script: '前文红车票后文' });
  saveSettings(project, { scope: 'project', expectedRevision: readSettings(project).project.revision,
    values: { ...readSettings(project).project.values, visualStyle: '黑白胶片' } });
  const source = path.join(project.rootPath, 'notes.txt');
  await fs.writeFile(source, '附件资料：迟到的列车');
  const files = await new AgentAttachments(project).import([source, path.join(__dirname, 'fixtures/reference.png')]);
  await send({ attachments: files.attachments.map(file => file.relativePath) });
  assert.match(inputs[0].input, /"text":"红车票"/);
  assert.match(inputs[0].input, /黑白胶片/);
  assert.match(inputs[0].input, /"truncated":true/);
  assert.ok(!inputs[0].input.includes('迟到的列车'));
  assert.equal(inputs[0].images.length, 0);
  assert.match(inputs[1].input, /迟到的列车/);
  assert.equal(inputs[1].images.length, 1);
  assert.ok(schemas.screenwriter.safeParse({ ...draft, edits: [] }).success);
});

test('changes outside the chosen script range invalidate the consultation cache', async t => {
  let requests = 0;
  const results = [];
  const { project, send } = await fixture(t, async ({ call, project }) => {
    const input = { ...args, scriptStart: 0, scriptLength: 2 };
    results.push(await call('screenwriter_consult', input));
    writeWorkspace(project, { ...readWorkspace(project), script: '前文改了' });
    results.push(await call('screenwriter_consult', input));
  }, async () => { requests += 1; return { summary: '只看前两字', issues: [], edits: [] }; });
  writeWorkspace(project, { ...readWorkspace(project), script: '前文旧稿' });
  await send();
  assert.equal(requests, 2);
  assert.ok(results.every(result => !result.data.replayed));
});

test('a restart ends unfinished specialist records as well as the parent turn', async t => {
  const { runtime, send } = await fixture(t, async ({ call }) => { await call('screenwriter_consult', args); }, async () => draft);
  const turn = await send();
  runtime.runs.withDb(db => {
    const output = { ...turn.output, specialists: turn.output.specialists.map(item => ({ ...item, status: 'running', proposal: null })),
      activity: [{ tool: 'screenwriter_consult', label: '正在请编剧做提案', status: 'running' }] };
    db.prepare("UPDATE agent_runs SET status = 'running', output_json = ? WHERE id = ?").run(JSON.stringify(output), turn.id);
  });
  runtime.runs.interruptRunningTurns('应用重启');
  const restored = runtime.get(turn.id);
  assert.equal(restored.status, 'interrupted');
  assert.equal(restored.output.specialists[0].status, 'stopped');
  assert.match(restored.output.specialists[0].error, /应用重启/);
  assert.equal(restored.output.activity[0].status, 'failed');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { initializeProject, openDatabase } = require('./project-store.cjs');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { AgentSession } = require('./agent-session.cjs');
const history = require('./agent-conversation.cjs');

async function setup(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-history-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const store = new AgentRunStore(project);
  const threadId = randomUUID();
  store.withDb(db => db.prepare('INSERT INTO agent_threads(id,project_id,title,created_at,updated_at) VALUES(?,?,?,?,?)')
    .run(threadId, project.id, '历史测试', new Date().toISOString(), new Date().toISOString()));
  return { project, store, threadId };
}
function append(project, threadId, count, text = i => `完整消息${i}`, runId = null) {
  for (let i = 0; i < count; i++) history.recordMessage(project, { threadId, runId, role: i % 2 ? 'agent' : 'user', text: text(i) });
}
const sessionFor = (project, summarize, options = {}) => new AgentSession(project, { modelFactory: () => ({ summarize }), ...options });

test('正文末尾限制进入近期上下文和摘要；摘要后原文跨重启分页可读', async t => {
  const { project, threadId } = await setup(t);
  const original = '讨论风格'.repeat(600) + '最后限制：服装不能变，禁止生成视频。';
  append(project, threadId, 30, i => i ? `其他消息${i}` : original);
  assert.ok(history.conversationBlock(history.recentConversation(project, threadId)).includes(original));
  const inputs = [];
  await sessionFor(project, async ({ input }) => { inputs.push(input); return '目标：保持服装。限制：禁止生成视频。'; }).prepare(threadId);
  assert.ok(inputs[0].includes(original));
  assert.ok(history.readConversation(project, threadId, { messageId: 1 }).messages[0].text.includes(original));
  const reopened = sessionFor(project, async () => '不得调用');
  assert.match(reopened.recent(threadId).summary.text, /禁止生成/);
  const firstPage = history.readConversation(project, threadId);
  assert.ok(firstPage.nextBeforeId);
  const next = history.readConversation(project, threadId, { beforeId: firstPage.nextBeforeId });
  assert.equal(next.messages.at(-1).id, 1);
  assert.equal(history.readConversation(project, 'other-thread', { messageId: 1 }).messages.length, 0);
  assert.throws(() => history.readConversation({ ...project, id: 'other-project' }, threadId), /项目数据库不匹配/);
});

test('21到29条消息无摘要窗口缺口；可容纳时摘要失败保留每一条原文', async t => {
  const { project, threadId } = await setup(t);
  append(project, threadId, 29);
  assert.equal(history.recentConversation(project, threadId).messages.length, 29);
  append(project, threadId, 1, () => '第三十条');
  const result = await sessionFor(project, async () => { throw new Error('secret upstream body'); }).prepare(threadId);
  assert.equal(result.summary, null);
  assert.equal(result.messages.length, 30);
  assert.equal(result.messages[0].text, '完整消息0');
});

test('超预算且摘要失败时阻断；不截断、不推进边界、不泄漏上游错误', async t => {
  const { project, threadId } = await setup(t);
  append(project, threadId, 30, i => `${i} ${'长'.repeat(1000)}`);
  const events = [];
  await assert.rejects(sessionFor(project, async () => { throw new Error('key-secret'); }).prepare(threadId, { onEvent: (type, data) => events.push({ type, data }) }), error => {
    assert.equal(error.code, 'conversation_capacity');
    assert.doesNotMatch(error.message, /key-secret/);
    return true;
  });
  assert.equal(history.recentConversation(project, threadId).messages.length, 30);
  assert.equal(history.recentConversation(project, threadId).summary, null);
  assert.ok(events.some(e => e.type === 'compaction_failed' && e.data.blocked));
  assert.doesNotMatch(JSON.stringify(events), /长长|key-secret/);
});

test('分批压缩完整轮次，长任务前缀有显式承接，完整正文不会被切半', async t => {
  const { project, store, threadId } = await setup(t);
  const runId = randomUUID();
  store.createTurn({ id: runId, threadId, newThread: false, goal: '长任务', revision: 0, input: {}, output: {} }, []);
  store.withDb(db => store.finishTurn(db, runId, { status: 'completed', output: {}, model: 'fixture' }));
  append(project, threadId, 36, i => `第${i}条 ${'过程'.repeat(400)} 完整结束${i}。`, runId);
  const calls = [], events = [];
  const result = await sessionFor(project, async ({ input }) => { calls.push(input); return '长任务目标、已完成及待办的承接摘要。'; }).prepare(threadId, { onEvent: (type, data) => events.push({ type, data }) });
  assert.ok(calls.length > 1);
  assert.match(calls[0], /长任务的前缀/);
  for (const input of calls) {
    assert.ok(history.estimateTokens(input) <= history.FOLD_TOKEN_BUDGET);
    for (const match of input.matchAll(/第(\d+)条/g)) assert.ok(input.includes(`完整结束${match[1]}。`));
  }
  assert.ok(history.estimateTokens(history.conversationBlock(result)) <= history.HISTORY_TOKEN_BUDGET);
  assert.ok(result.messages.length);
  assert.ok(events.some(e => e.type === 'compaction_completed' && e.data.splitTurn));
  assert.equal(history.readConversation(project, threadId, { messageId: 1 }).messages[0].characters > 800, true);
});

test('轮次边界包含用户引导；运行中或明确排除的轮次不被压缩', async t => {
  const { project, store, threadId } = await setup(t);
  const runId = randomUUID();
  store.createTurn({ id: runId, threadId, newThread: false, goal: '旧任务', revision: 0, input: {}, output: {} }, []);
  append(project, threadId, 4, i => `同轮消息${i}`, runId);
  append(project, threadId, 30);
  assert.equal(history.pendingFold(project, threadId), null);
  store.withDb(db => store.finishTurn(db, runId, { status: 'completed', output: {}, model: 'fixture' }));
  const pending = history.pendingFold(project, threadId);
  assert.equal(pending.messages.filter(m => m.runId === runId).length, 4);
  assert.equal(history.pendingFold(project, threadId, { excludeRunIds: [runId] }), null);
});

test('过长或空摘要拒绝提交，失败取消与清空后的迟到响应不复活历史', async t => {
  const { project, threadId } = await setup(t);
  append(project, threadId, 30);
  const pending = history.pendingFold(project, threadId);
  for (const text of ['', '甲'.repeat(history.SUMMARY_LIMIT + 1)]) assert.throws(() => history.saveFold(project, pending, text), /摘要为空或超过/);
  const db = openDatabase(project.rootPath);
  db.prepare('UPDATE agent_messages SET text = ? WHERE id = ?').run('修改后的原话', pending.messages[0].id); db.close();
  assert.equal(history.saveFold(project, pending, '旧摘要'), false);
  let finish;
  const session = sessionFor(project, () => new Promise(resolve => { finish = resolve; }));
  const preparing = session.prepare(threadId);
  assert.ok(finish);
  session.clear(threadId);
  finish('不能复活的摘要');
  await assert.rejects(preparing, { code: 'conversation_capacity' });
  assert.deepEqual(session.recent(threadId), { summary: null, messages: [] });
  assert.equal(history.readConversation(project, threadId).messages.length, 0);
});

test('超时与外部停止可取消不响应signal的摘要；用量正常回传', async t => {
  const { project, threadId } = await setup(t);
  append(project, threadId, 30);
  await assert.rejects(sessionFor(project, () => new Promise(() => {}), { summaryTimeoutMs: 15 }).prepare(threadId), { code: 'conversation_capacity' });
  const controller = new AbortController();
  const preparing = sessionFor(project, () => { controller.abort(); return new Promise(() => {}); }).prepare(threadId, { signal: controller.signal });
  await assert.rejects(preparing, { name: 'AbortError' });
  const usage = [];
  await sessionFor(project, async ({ onUsage }) => { onUsage({ requests: 1, inputTokens: 100, outputTokens: 20, totalTokens: 120 }); return '安全摘要'; }).prepare(threadId, { onUsage: value => usage.push(value) });
  assert.equal(usage[0].totalTokens, 120);
});

test('承接状态来自真实回执；压缩和重启后保留待应用、未完成与撤销标记，清空后不回读', async t => {
  const { project, store, threadId } = await setup(t);
  const runId = randomUUID();
  const output = { applied: false, undone: true, pending: [{ tool: 'script_edit' }],
    activity: [{ callId: 'call1', tool: 'script_edit', status: 'completed', label: '提出修改，尚未应用' }],
    completion: { requirements: [{ requirement: '等待用户确认', status: 'pending', evidence: ['call1'] }] } };
  store.createTurn({ id: runId, threadId, newThread: false, goal: '先改剧本再生成', revision: 0, input: { mode: 'ask' }, output }, []);
  store.withDb(db => store.finishTurn(db, runId, { status: 'failed', output, model: 'fixture' }));
  append(project, threadId, 2, i => i ? '待应用' : '先改剧本再生成', runId);
  const checkpoint = history.continuationContext(project, threadId);
  assert.match(checkpoint, /"status":"failed"/);
  assert.match(checkpoint, /"undone":true/);
  assert.match(checkpoint, /等待用户确认/);
  assert.equal(history.continuationContext(project, threadId, [runId]), '');
  history.clearConversation(project, threadId);
  assert.equal(history.continuationContext(project, threadId), '');
});

test('摘要必须实际缩短原文，不能用更长摘要推进检查点', async t => {
  const { project, threadId } = await setup(t);
  append(project, threadId, 30);
  const pending = history.pendingFold(project, threadId);
  assert.throws(() => history.saveFold(project, pending, '冗长'.repeat(1500)), /未缩短上下文/);
  assert.equal(history.recentConversation(project, threadId).summary, null);
});

test('用户原文与轮次在同一事务保存，历史写入失败不能留下运行中的空轮次', async t => {
  const { project, store } = await setup(t);
  const threadId = randomUUID(), id = randomUUID();
  store.withDb(db => db.exec("CREATE TRIGGER reject_history BEFORE INSERT ON agent_messages BEGIN SELECT RAISE(ABORT, 'history full'); END"));
  assert.throws(() => store.createTurn({ id, threadId, newThread: true, title: '新任务', goal: '原始请求', revision: 0, input: {}, output: {}, messages: ['完整原话'] }, []), /history full/);
  assert.equal(store.hasRunningTurn(), false);
  assert.throws(() => store.thread(threadId), /对话不存在/);
});

test('可容纳的单个长轮次保留全部近期引导，不为消息条数把整个任务压成摘要', async t => {
  const { project, store, threadId } = await setup(t);
  const runId = randomUUID();
  store.createTurn({ id: runId, threadId, newThread: false, goal: '长轮次', revision: 0, input: {}, output: {} }, []);
  store.withDb(db => store.finishTurn(db, runId, { status: 'completed', output: {}, model: 'fixture' }));
  append(project, threadId, 32, i => `完整引导${i}`, runId);
  const result = await sessionFor(project, () => { throw new Error('不应摘要'); }).prepare(threadId);
  assert.equal(result.summary, null);
  assert.equal(result.messages.length, 32);
});

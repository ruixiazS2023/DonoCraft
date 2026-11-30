const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { initializeProject } = require('./project-store.cjs');

async function setup(t, options) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-run-store-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  return { project, store: new AgentRunStore(project, options) };
}

function turn(store, overrides = {}) {
  const id = randomUUID();
  const threadId = overrides.threadId || randomUUID();
  store.createTurn({ id, threadId, newThread: !overrides.threadId, title: '拆镜头', goal: '拆镜头', revision: 0, input: { mode: 'auto' },
    output: { reply: '', changes: [] } }, [[id, 'run_created', { threadId }]]);
  return { id, threadId };
}

test('turns and threads are recorded per project; a turn ends once, and a running one shows its live progress', async (t) => {
  const live = new Map();
  const { project, store } = await setup(t, { progress: (id) => live.get(id) ?? null });
  const first = turn(store);
  live.set(first.id, { stage: 'thinking' });
  assert.equal(store.hasRunningTurn(), true);
  assert.deepEqual(store.get(first.id).progress, { stage: 'thinking' });
  assert.deepEqual(store.get(first.id).events.map((item) => item.type), ['run_created']);
  assert.equal(store.listThreads(first.threadId)[0].running, true);

  const ended = store.withDb((db) => store.finishTurn(db, first.id, { status: 'completed', model: 'm', output: { reply: '好', changes: [] }, errorCode: null, message: null }));
  assert.equal(ended, true);
  assert.equal(store.withDb((db) => store.finishTurn(db, first.id, { status: 'failed', model: 'm', output: {}, errorCode: 'model', message: 'x' })), false);
  assert.equal(store.withDb((db) => store.saveRunning(db, first.id, { reply: '晚到的' })), false);
  assert.equal(store.get(first.id).status, 'completed');
  assert.equal(store.get(first.id).progress, null);

  const second = turn(store, { threadId: first.threadId });
  assert.deepEqual(store.list(first.threadId).map((run) => run.id), [second.id, first.id]);
  assert.equal(store.listThreads()[0].turns, 2);
  store.interruptRunningTurns('应用重启中断了这一轮');
  assert.equal(store.get(second.id).status, 'interrupted');
  assert.equal(store.hasRunningTurn(), false);

  const stranger = new AgentRunStore({ ...project, id: randomUUID() });
  assert.throws(() => stranger.list(), /项目数据库不匹配/);
  assert.throws(() => store.get('not-a-uuid'), /编号无效/);
  assert.throws(() => store.thread(randomUUID()), /对话不存在/);
});

test('an ended turn is updated only while its guard holds, and only by a known guard', async (t) => {
  const { store } = await setup(t);
  const { id } = turn(store);
  store.withDb((db) => store.finishTurn(db, id, { status: 'completed', model: null, output: { changes: [] }, errorCode: null, message: null }));
  assert.equal(store.withDb((db) => store.saveEnded(db, id, { changes: [], undone: true }, 'notUndone')), true);
  assert.equal(store.withDb((db) => store.saveEnded(db, id, { changes: [], undone: true }, 'notUndone')), false);
  assert.equal(store.withDb((db) => store.saveEnded(db, id, { changes: [1], applied: true }, 'applying', 0)), true);
  assert.equal(store.withDb((db) => store.saveEnded(db, id, { changes: [1, 2], applied: true }, 'applying', 0)), false);
  assert.equal(store.withDb((db) => store.saveEnded(db, id, { changes: [1], applied: true, discarded: true }, 'undecided')), false);
  assert.throws(() => store.withDb((db) => store.saveEnded(db, id, {}, '1 = 1')), /更新条件无效/);
});

test('a new card for a shot voids the one still waiting; cards follow the job they submitted', async (t) => {
  const { store } = await setup(t);
  const { id: turnId, threadId } = turn(store);
  const card = (id) => store.withDb((db) => store.createCard(db, { id, threadId, parentRunId: turnId, kind: 'generate', goal: '生成 S01', model: 'v', revision: 0,
    input: { shot: { id: 'shot-1' }, jobInput: { kind: 'video' } }, shotId: 'shot-1' }));
  const [older, newer] = [randomUUID(), randomUUID()];
  card(older);
  card(newer);
  assert.equal(store.get(older).status, 'cancelled');
  assert.deepEqual(store.get(older).events.map((item) => item.type), ['superseded']);

  const jobId = randomUUID();
  assert.equal(store.withDb((db) => store.submitCard(db, newer, jobId, true)), true);
  assert.equal(store.withDb((db) => store.submitCard(db, newer, jobId, true)), false);
  store.followJobs([{ id: jobId, status: 'running', providerStatus: 'queued', progress: 10 }]);
  assert.equal(store.get(newer).status, 'waiting');
  store.followJobs([{ id: jobId, status: 'succeeded', providerStatus: 'done', progress: 100 }]);
  const done = store.get(newer);
  assert.equal(done.status, 'succeeded');
  assert.ok(done.completedAt);
  assert.deepEqual(done.events.map((item) => item.type), ['job_running', 'job_succeeded']);
});

test('单节点确认卡按节点取代，跨节点和跨范围保留，重新打开仍保留三个待确认卡', async t => {
  const { store, project } = await setup(t), { id: parentRunId, threadId } = turn(store);
  const card = (scope, nodeId = null, shotId = null) => {
    const id = randomUUID();
    store.withDb(db => db.transaction(() => store.createCard(db, { id, threadId, parentRunId, kind: 'workflow',
      goal: '准备画布', model: 'fixture', revision: 0, input: { workflow: { scope, nodeId, shotId } } }))());
    return id;
  };
  const first = card('node', 'truck'), second = card('node', 'entrance'), third = card('node', 'display');
  const replacement = card('node', 'truck');
  assert.equal(store.get(first).status, 'cancelled');
  assert.equal(store.get(first).events[0].payload.byRunId, replacement);
  const shotCard = card('shot', null, 'shot-1'), allCard = card('all');
  for (const id of [second, third, replacement, shotCard, allCard]) assert.equal(store.get(id).status, 'awaiting_confirmation');
  const nextShot = card('shot', null, 'shot-1'), nextAll = card('all');
  assert.equal(store.get(shotCard).status, 'cancelled');
  assert.equal(store.get(allCard).status, 'cancelled');
  for (const id of [second, third, replacement, nextShot, nextAll]) assert.equal(new AgentRunStore(project).get(id).status, 'awaiting_confirmation');
});


test('deleting a thread rejects unfinished work and removes only its history and context', async t => {
  const { project, store } = await setup(t, { progress: () => null });
  const first = turn(store), other = turn(store);
  assert.throws(() => store.deleteThread(first.threadId), /仍有任务/);
  store.withDb(db => store.finishTurn(db, first.id, { status: 'completed', model: null, output: {}, errorCode: null, message: null }));
  store.withDb(db => db.prepare("INSERT INTO generation_jobs (id, project_id, agent_run_id, status, idempotency_key, created_at, updated_at) VALUES ('delete-test-job', ?, ?, 'queued', 'delete-test-key', ?, ?)").run(project.id, first.id, new Date().toISOString(), new Date().toISOString()));
  assert.throws(() => store.deleteThread(first.threadId), /仍有任务/);
  store.withDb(db => db.prepare("UPDATE generation_jobs SET status = 'completed' WHERE id = 'delete-test-job'").run());
  store.withDb(db => db.prepare("INSERT INTO agent_inbox (id, project_id, thread_id, input_json, status, created_at) VALUES ('delete-test-inbox', ?, ?, '{}', 'paused', ?)").run(project.id, first.threadId, new Date().toISOString()));
  assert.throws(() => store.deleteThread(first.threadId), /仍有任务/);
  store.withDb(db => db.prepare("DELETE FROM agent_inbox WHERE id = 'delete-test-inbox'").run());
  const { recordMessage } = require('./agent-conversation.cjs');
  recordMessage(project, { threadId: first.threadId, runId: first.id, role: 'user', text: '应删除的上下文' });
  store.withDb(db => db.prepare('INSERT INTO agent_thread_summaries (thread_id, project_id, text, through_id, updated_at) VALUES (?, ?, ?, 1, ?)').run(first.threadId, project.id, '摘要', new Date().toISOString()));
  store.deleteThread(first.threadId);
  assert.throws(() => store.thread(first.threadId), /不存在/);
  assert.throws(() => store.get(first.id), /不存在/);
  assert.equal(store.get(other.id).status, 'running');
  store.withDb(db => {
    assert.deepEqual(db.prepare("SELECT status, agent_run_id AS runId FROM generation_jobs WHERE id = 'delete-test-job'").get(), { status: 'completed', runId: null });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_messages').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_thread_summaries').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agent_events WHERE run_id = ?').get(first.id).n, 0);
  });
  const { store: outsider } = await setup(t, { progress: () => null });
  assert.throws(() => outsider.deleteThread(other.threadId), /不属于/);
  assert.throws(() => store.deleteThread('bad-id'), /编号无效/);
});


test('renaming a thread persists only its title, validates input and stays within its project', async t => {
  const { project, store } = await setup(t, { progress: () => null });
  const first = turn(store), other = turn(store);
  const before = store.listThreads().find(item => item.id === first.threadId);
  const run = store.get(first.id);
  const title = "站台 <script> & ' 分镜";
  store.renameThread(first.threadId, `  ${title}  `);
  const renamed = new AgentRunStore(project, { progress: () => null }).listThreads().find(item => item.id === first.threadId);
  assert.deepEqual(renamed, { ...before, title });
  assert.deepEqual(store.get(first.id), run);
  assert.equal(store.thread(other.threadId).title, '拆镜头');
  turn(store, { threadId: first.threadId });
  assert.equal(store.thread(first.threadId).title, title, 'later turns preserve the user title');
  for (const value of ['', '   ', 'a'.repeat(81), 'a\nb', 'a\0b', null, {}]) assert.throws(() => store.renameThread(first.threadId, value), /1–80/);
  store.renameThread(first.threadId, 'a'.repeat(80));
  assert.equal(store.thread(first.threadId).title.length, 80);
  assert.throws(() => store.renameThread('bad-id', '标题'), /编号无效/);
  const { store: outsider } = await setup(t, { progress: () => null });
  assert.throws(() => outsider.renameThread(first.threadId, '越界'), /不属于/);
  assert.equal(store.thread(first.threadId).title, 'a'.repeat(80));
});


test('branch markers come from inherited runs and survive rename without tagging ordinary titles', async t => {
  const { store } = await setup(t, { progress: () => null });
  const source = turn(store), branch = turn(store);
  store.withDb(db => db.prepare('UPDATE agent_runs SET input_json = ? WHERE id = ?').run(JSON.stringify({ inheritedFrom: source.id }), branch.id));
  store.renameThread(source.threadId, '普通名称 · 分叉');
  store.renameThread(branch.threadId, '旧标题 · 分叉 · 分叉');
  const listed = () => store.listThreads();
  assert.equal(listed().find(item => item.id === source.threadId).forked, false);
  assert.equal(listed().find(item => item.id === source.threadId).title, '普通名称 · 分叉');
  assert.equal(listed().find(item => item.id === branch.threadId).forked, true);
  assert.equal(listed().find(item => item.id === branch.threadId).title, '旧标题');
  store.renameThread(branch.threadId, '自定义分支名称');
  turn(store, { threadId: branch.threadId });
  assert.equal(listed().find(item => item.id === branch.threadId).forked, true);
  assert.equal(listed().find(item => item.id === branch.threadId).title, '自定义分支名称');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { initializeProject, openDatabase, createShot } = require('./project-store.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { clearShotAdoption } = require('./workspace-store.cjs');
const memory = require('./memory-store.cjs');

async function fixture(t, name = 'project') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-memory-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return initializeProject(path.join(root, name));
}
const withDb = (project, operation) => {
  const db = openDatabase(project.rootPath);
  try { return operation(db); } finally { db.close(); }
};
const retrieve = (project) => memory.retrieveProjectMemories(project);
async function until(check) {
  for (let index = 0; index < 150; index += 1) { const value = check(); if (value) return value; await delay(10); }
  assert.fail('Queue did not reach the expected state');
}

test('the memory tables are created again when an older project database is reopened', async (t) => {
  const project = await fixture(t);
  withDb(project, (db) => db.exec('DROP TABLE memory_links; DROP TABLE memory_items;'));
  const tables = withDb(project, (db) => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'memory_%' ORDER BY name").all().map((row) => row.name));
  assert.deepEqual(tables, ['memory_items', 'memory_links']);
});

const RUN_ID = '11111111-1111-4111-8111-111111111111';
const addRun = (project) => withDb(project, (db) => db.prepare(`INSERT INTO agent_runs (id, project_id, kind, status, goal, base_workspace_revision, created_at, updated_at)
  VALUES (?, ?, 'plan', 'proposal_ready', '目标', 0, ?, ?)`).run(RUN_ID, project.id, new Date().toISOString(), new Date().toISOString()));
const learn = (project, text, options = {}) => withDb(project, (db) => memory.learnFact(db, project.id, { text, runId: RUN_ID, via: 'learned', ...options }));

test('a learned fact is active at once with its source; the same text is not written twice', async (t) => {
  const project = await fixture(t);
  addRun(project);
  const told = learn(project, '  本项目夜景\n保持冷色 ', { via: 'remember' });
  assert.equal(told.existing, false);
  const [fact] = retrieve(project);
  assert.deepEqual([fact.id, fact.text, fact.type, fact.status, fact.source, fact.data, fact.expiresAt],
    [told.id, '本项目夜景 保持冷色', 'fact', 'active', { type: 'agent_run', id: RUN_ID }, { via: 'remember' }, null]);
  assert.deepEqual(fact.links, [{ entityType: 'agent_run', entityId: RUN_ID, relation: 'told_in' }]);
  assert.deepEqual(learn(project, '本项目夜景 保持冷色'), { id: told.id, existing: true });
  assert.equal(memory.listMemories(project).length, 1);
  for (const invalid of ['', '   ', 'x'.repeat(201), `控制${String.fromCharCode(7)}字符`, 42]) assert.throws(() => learn(project, invalid));
});

test('a correction supersedes the fact it replaces; undo brings that one back and delete removes the whole history', async (t) => {
  const project = await fixture(t);
  addRun(project);
  const cold = learn(project, '本项目夜景保持冷色');
  const warm = learn(project, '本项目夜景改为暖色', { replacesId: cold.id });
  const [current] = retrieve(project);
  assert.deepEqual([current.id, current.supersedesId, current.links[0].relation], [warm.id, cold.id, 'learned_in']);
  assert.deepEqual(memory.listMemories(project).map((item) => item.status).sort(), ['active', 'superseded']);
  assert.deepEqual(memory.undoMemory(project, warm.id), { sourceId: RUN_ID });
  assert.deepEqual(retrieve(project).map((item) => [item.id, item.text]), [[cold.id, '本项目夜景保持冷色']]);
  assert.throws(() => memory.undoMemory(project, warm.id), /已删除或已被替换/);
  // A replaces id that is not an active fact of this project replaces nothing.
  const other = learn(project, '主角总戴红围巾', { replacesId: warm.id });
  assert.equal(retrieve(project).find((item) => item.id === other.id).supersedesId, null);
  learn(project, '本项目夜景偏青色', { replacesId: cold.id });
  const latest = retrieve(project).find((item) => item.text === '本项目夜景偏青色');
  memory.deleteMemory(project, latest.id);
  assert.deepEqual(memory.listMemories(project).map((item) => item.text), ['主角总戴红围巾']);
  assert.throws(() => memory.deleteMemory(project, 'not-an-id'), /记忆编号无效/);
  assert.throws(() => memory.undoMemory(project, 'not-an-id'), /记忆编号无效/);
});

test('expired items are not retrieved and are cleaned up when the list is read', async (t) => {
  const project = await fixture(t);
  const past = new Date(Date.now() - 1000).toISOString();
  withDb(project, (db) => {
    memory.writeMemory(db, project.id, { type: 'experience', key: 'failure:x:y:z', text: '旧的失败', sourceType: 'job_failure', expiresAt: past });
    memory.writeMemory(db, project.id, { type: 'fact', key: 'fact:old', text: '过期的事实', sourceType: 'agent_run', expiresAt: past });
  });
  assert.deepEqual(retrieve(project), []);
  assert.deepEqual(memory.listMemories(project), []);
  assert.equal(withDb(project, (db) => db.prepare('SELECT count(*) AS n FROM memory_items').get().n), 0);
});

test('retrieval orders facts, decisions and experience, and each project only sees its own memory', async (t) => {
  const a = await fixture(t, 'A');
  const b = await fixture(t, 'B');
  withDb(a, (db) => {
    memory.writeMemory(db, a.id, { type: 'experience', key: 'failure:p:m:timeout', text: '模型 m 失败', sourceType: 'job_failure' });
    memory.writeMemory(db, a.id, { type: 'decision', key: 'adopted:s:video', text: 'S01 视频采用第 1 版', sourceType: 'adoption' });
  });
  addRun(a);
  const fact = learn(a, '夜景保持冷色');
  assert.deepEqual(retrieve(a).map((item) => item.type), ['fact', 'decision', 'experience']);
  assert.deepEqual(retrieve(b), []);
  assert.deepEqual(memory.listMemories(b), []);
  assert.throws(() => memory.undoMemory(b, fact.id), /已删除/);
  assert.throws(() => memory.deleteMemory(b, fact.id), /不存在/);
  assert.equal(retrieve(a).length, 3);
  assert.deepEqual(withDb(a, (db) => memory.retrieveMemories(db, a.id, { limit: 1 })).map((item) => item.type), ['fact']);
});

test('selecting a version records the adoption decision; reselecting supersedes it and clearing retires it', async (t) => {
  const project = await fixture(t);
  const shot = createShot(project, { title: '站台远景' });
  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => queue.stop());
  const input = { kind: 'video', shot: shot.shotNumber, script: '雨夜' };
  const first = queue.enqueue({ ...input, prompt: '固定机位' });
  const second = queue.enqueue({ ...input, prompt: '缓慢推进' });
  await until(() => queue.versions('video', shot.shotNumber).every((job) => job.status === 'succeeded'));
  queue.select(second);
  let [decision] = retrieve(project);
  assert.equal(decision.type, 'decision');
  assert.equal(decision.text, 'S01 视频选定第 2 版（演示记录）');
  assert.deepEqual(decision.source, { type: 'adoption', id: second });
  assert.deepEqual(decision.links.map((link) => [link.entityType, link.entityId]), [['shot', shot.id], ['job', second]]);
  queue.select(first);
  [decision] = retrieve(project);
  assert.equal(decision.text, 'S01 视频选定第 1 版（演示记录）');
  assert.equal(memory.listMemories(project).filter((item) => item.status === 'superseded').length, 1);
  clearShotAdoption(project, shot.id);
  assert.deepEqual(retrieve(project), []);
});

test('a failed generation records expiring experience with the error code only', async (t) => {
  const project = await fixture(t);
  const queue = new JobQueue(project, { provider: async () => { throw new Error('secret https://signed.example/url'); } });
  t.after(() => queue.stop());
  queue.enqueue({ kind: 'image', shot: 'S01', script: '雨夜' });
  await until(() => queue.list()[0]?.status === 'failed');
  const [experience] = retrieve(project);
  assert.equal(experience.type, 'experience');
  assert.equal(experience.confidence, 0.5);
  assert.equal(experience.source.type, 'job_failure');
  assert.match(experience.text, /^模型 .+ 生成 S01 图片失败（错误类型 .+）$/);
  const days = (Date.parse(experience.expiresAt) - Date.now()) / 86400000;
  assert.ok(days > 13.9 && days <= 14);
  assert.ok(!JSON.stringify(experience).includes('secret'));
  assert.ok(!JSON.stringify(experience).includes('signed.example'));
});


test('clear removes all learned facts and thread context, preserving runs and other projects', async t => {
  const project = await fixture(t);
  const other = await fixture(t, 'other');
  addRun(project); addRun(other);
  learn(other, '其他项目保留的事实');
  for (let i = 0; i < 205; i++) learn(project, `项目事实 ${i}`);
  withDb(project, db => {
    db.prepare("INSERT INTO agent_threads (id, project_id, title, created_at, updated_at) VALUES ('one', ?, '历史对话', ?, ?)").run(project.id, new Date().toISOString(), new Date().toISOString());
    db.prepare("INSERT INTO agent_messages (project_id, thread_id, role, text, created_at) VALUES (?, 'one', 'user', '上下文', ?)").run(project.id, new Date().toISOString());
    db.prepare("INSERT INTO agent_thread_summaries (thread_id, project_id, text, through_id, updated_at) VALUES ('one', ?, '摘要', 1, ?)").run(project.id, new Date().toISOString());
  });
  memory.clearProjectMemory(project);
  memory.clearProjectMemory(project);
  withDb(project, db => {
    for (const table of ['memory_items', 'memory_links', 'agent_messages', 'agent_thread_summaries']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count, 0, table);
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agent_runs').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM projects').get().count, 1);
  });
  assert.equal(retrieve(other)[0].text, '其他项目保留的事实');
});

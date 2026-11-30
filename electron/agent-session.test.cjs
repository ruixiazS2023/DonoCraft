const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { AgentSession } = require('./agent-session.cjs');
const { AgentMemoryCoordinator } = require('./agent-memory-coordinator.cjs');
const { AgentRunStore } = require('./agent-run-store.cjs');
const { WINDOW, FOLD_BATCH } = require('./agent-conversation.cjs');
const { initializeProject } = require('./project-store.cjs');
const memory = require('./memory-store.cjs');

async function project(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-session-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return initializeProject(root);
}

// A summary belongs to a thread, and a thread is created with its first turn.
function thread(current) {
  const threadId = randomUUID();
  new AgentRunStore(current, { progress: () => null }).createTurn({ id: randomUUID(), threadId, newThread: true, title: '对话', goal: '对话', revision: 0, input: {}, output: {} }, []);
  return threadId;
}

test('the session records messages, compacts complete old turns before a request, and forgets a cleared thread', async (t) => {
  const current = await project(t);
  const inputs = [];
  let closed = 0;
  const session = new AgentSession(current, { modelFactory: () => ({
    summarize: async ({ input }) => { inputs.push(input); return '用户想做雨夜重逢'; },
    close: async () => { closed += 1; },
  }) });
  const threadId = thread(current);
  for (let index = 0; index < WINDOW + FOLD_BATCH; index += 1) session.say(threadId, null, index % 2 ? 'agent' : 'user', `第 ${index} 条`);
  await session.prepare(threadId);
  assert.equal(inputs.length, 1, 'one fold at a time');
  assert.equal(closed, 1);
  const recent = session.recent(threadId);
  assert.equal(recent.summary.text, '用户想做雨夜重逢');
  assert.equal(recent.messages.length, WINDOW);
  assert.deepEqual(Object.keys(recent.messages[0]).sort(), ['createdAt', 'id', 'role', 'text']);

  session.clear(threadId);
  assert.deepEqual(session.recent(threadId), { summary: null, messages: [] });
});

test('a model without summarize retains fitting originals; invalid roles are ignored', async (t) => {
  const current = await project(t);
  const session = new AgentSession(current, { modelFactory: () => ({}) });
  const threadId = thread(current);
  for (let index = 0; index < WINDOW + FOLD_BATCH; index += 1) session.say(threadId, null, 'user', `第 ${index} 条`);
  await session.prepare(threadId);
  assert.equal(session.recent(threadId).summary, null);
  assert.doesNotThrow(() => session.say(threadId, null, 'robot', '无效角色'));
  session.stop();
});

test('the memory coordinator writes project facts with id-only events, skips what it cannot write, and undoes', async (t) => {
  const current = await project(t);
  const runs = new AgentRunStore(current, { progress: () => null });
  const runId = randomUUID();
  runs.createTurn({ id: runId, threadId: randomUUID(), newThread: true, title: '记住', goal: '记住', revision: 0, input: {}, output: {} }, []);
  const coordinator = new AgentMemoryCoordinator(current, { runs });

  const items = [{ scope: 'project', text: '夜景保持冷色' }, { scope: 'user', text: '我习惯竖屏' }];
  const remembered = runs.withDb((db) => coordinator.write(db, runId, items, 'remember'));
  assert.deepEqual(remembered.map((item) => [item.scope, item.text]), [['project', '夜景保持冷色']], 'no user store, no preference');
  const again = runs.withDb((db) => coordinator.write(db, runId, items.slice(0, 1), 'remember'));
  assert.equal(again[0].existing, true);
  const written = runs.get(runId).events.filter((event) => event.type === 'memory_written');
  assert.equal(written.length, 1);
  assert.ok(!JSON.stringify(written).includes('冷色'));

  coordinator.undo('project', remembered[0].id);
  assert.deepEqual(memory.retrieveProjectMemories(current), []);
  assert.ok(runs.get(runId).events.some((event) => event.type === 'memory_undone'));
  assert.throws(() => coordinator.undo('user', 'x'), /用户偏好不可用/);
  assert.throws(() => coordinator.undo('shared', 'x'), /范围无效/);
});

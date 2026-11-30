const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { initializeProject, openDatabase } = require("./project-store.cjs");
const { JobQueue } = require("./job-queue.cjs");
const { defineProvider, GenerationProviderError } = require("./generation-provider.cjs");
const input = { kind: "image", shot: "S01", script: "六月霜" };
const fixtureRoots = [], fixtureQueues = [];
function createQueue(...args) {
  const queue = new JobQueue(...args);
  fixtureQueues.push(queue);
  return queue;
}
after(async () => {
  for (const queue of fixtureQueues) queue.stop();
  for (let attempt = 0; fixtureQueues.some(queue => queue.isExecuting()); attempt++) {
    assert.ok(attempt < 1000, 'fixture queues must drain before project cleanup');
    await delay(10);
  }
  for (const root of fixtureRoots) await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-jobs-test-"));
  fixtureRoots.push(root);
  return initializeProject(root);
}
async function until(check) {
  for (let i = 0; i < 100; i++) { if (check()) return; await delay(10); }
  assert.fail("Queue did not reach expected state");
}

function remoteProvider(run, options = {}) {
  return defineProvider({
    id: "seedance-test", displayName: "Seedance 测试连接", model: options.model || "seedance-test-v1",
    sourceType: "generated", executionLocation: "remote", realGeneration: true, sendsAssets: true,
    kinds: ["video"], cost: { mode: "unknown" }, run,
    ...(options.estimateCost ? { estimateCost: options.estimateCost } : {}),
    ...(options.reconcile ? { reconcile: options.reconcile } : {}),
    ...(options.cancel ? { cancel: options.cancel } : {}),
  });
}

function heldProvider(t, options = {}) {
  const started = [], releases = new Map();
  t.after(() => { for (const release of releases.values()) release(); });
  const provider = defineProvider({ id: options.id || 'held-provider', displayName: '并行测试', model: 'fixture',
    kinds: ['image', 'video'], sourceType: 'generated', executionLocation: 'local', realGeneration: true,
    cost: { mode: 'none' }, ...options,
    async run(input, context) {
      started.push({ input, id: context.job.id });
      await new Promise((resolve, reject) => {
        const abort = () => { releases.delete(context.job.id); reject(context.signal.reason); };
        if (context.signal.aborted) { abort(); return; }
        context.signal.addEventListener('abort', abort, { once: true });
        releases.set(context.job.id, () => {
          context.signal.removeEventListener('abort', abort);
          resolve();
        });
      });
      return { state: 'succeeded' };
    } });
  return { provider, started, release: id => releases.get(id)?.() };
}

test('挂起的供应商夹具响应停止信号，排空任务后才能删除临时项目', async t => {
  const held = heldProvider(t);
  const queue = createQueue(await fixture(t), { providers: [held.provider] });
  const id = queue.enqueue(input);
  await until(() => held.started.some(job => job.id === id));
  queue.stop();
  await until(() => !queue.isExecuting());
  await fs.access(path.join(queue.project.rootPath, 'donocraft.db'));
});

test('independent jobs overlap within a persisted project limit and lowering it drains existing work', async t => {
  const project = await fixture(t);
  const held = heldProvider(t);
  const queue = createQueue(project, { providers: [held.provider] });
  t.after(() => queue.stop());
  assert.equal(queue.settings().concurrency, 2);
  const ids = queue.enqueueBatch(['S01', 'S02', 'S03'].map(shot => ({ input: { ...input, shot } }))).map(item => item.id);
  assert.deepEqual(held.started.map(item => item.id), ids.slice(0, 2));
  assert.equal(queue.isExecuting('image'), true);
  assert.equal(queue.isExecuting('video'), false);
  queue.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  held.release(ids[0]);
  await until(() => queue.list().find(item => item.id === ids[0]).status === 'succeeded');
  assert.equal(held.started.length, 2);
  held.release(ids[1]);
  await until(() => held.started.length === 3);
  held.release(ids[2]);
  await until(() => !queue.isExecuting());
  assert.equal(createQueue(project).settings().concurrency, 1);
});

test('same node and asset view versions stay ordered while another target can run', async t => {
  const held = heldProvider(t);
  const queue = createQueue(await fixture(t), { providers: [held.provider] });
  t.after(() => queue.stop());
  queue.saveSettings({ concurrency: 3, outstandingBudget: null, currency: 'CNY' });
  const first = queue.enqueue({ ...input, nodeId: 'image-1' });
  const second = queue.enqueue({ ...input, nodeId: 'image-1', prompt: '新版' });
  const other = queue.enqueue({ ...input, shot: 'S02' });
  assert.deepEqual(held.started.map(item => item.id), [first, other]);
  held.release(first);
  await until(() => held.started.some(item => item.id === second));
  held.release(second); held.release(other);
  await until(() => !queue.isExecuting());
  const assetTarget = { entityId: 'hero', view: 'front', type: 'character', name: '角色', description: '' };
  const assetInput = { ...input, scope: 'project', shot: 'PROJECT', assetTarget };
  const a = queue.enqueue(assetInput), b = queue.enqueue({ ...assetInput, prompt: '第二版' });
  const c = queue.enqueue({ ...assetInput, assetTarget: { ...assetTarget, view: 'side' } });
  assert.equal(queue.list().find(item => item.id === b).status, 'queued');
  assert.equal(queue.list().find(item => item.id === c).status, 'running');
  held.release(a);
  await until(() => queue.list().find(item => item.id === b).status === 'running');
  held.release(b); held.release(c);
  await until(() => !queue.isExecuting());
});

test('provider slots are shared across projects and released independently', async t => {
  const held = heldProvider(t, { maxConcurrency: 2 });
  const a = createQueue(await fixture(t), { providers: [held.provider] });
  const b = createQueue(await fixture(t), { providers: [held.provider] });
  t.after(() => { a.stop(); b.stop(); });
  a.saveSettings({ concurrency: 3, outstandingBudget: null, currency: 'CNY' });
  const first = a.enqueue(input), second = a.enqueue({ ...input, shot: 'S02' });
  const third = b.enqueue(input);
  assert.equal(held.started.length, 2);
  await a.cancel(first);
  assert.equal(a.isExecuting(), true, 'aborting a request still waits for the provider to return');
  held.release(first);
  await until(() => held.started.some(item => item.id === third));
  assert.equal(a.list().find(item => item.id === second).status, 'running');
  held.release(second); held.release(third);
  await until(() => !a.isExecuting() && !b.isExecuting());
});

test('batch reservations roll back every job before any provider runs and queued budgets survive reopening', async t => {
  const held = heldProvider(t, { cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const project = await fixture(t), queue = createQueue(project, { providers: [held.provider] });
  t.after(() => queue.stop());
  queue.saveSettings({ concurrency: 1, outstandingBudget: 5, currency: 'CNY' });
  assert.throws(() => queue.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, shot } }))), /预留超过/);
  assert.equal(queue.list().length, 0);
  assert.equal(held.started.length, 0);
  queue.saveSettings({ concurrency: 1, outstandingBudget: 6, currency: 'CNY' });
  const ids = queue.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, shot } }))).map(item => item.id);
  assert.deepEqual(queue.settings().reserved, { jobs: 2, unknownCount: 0, amounts: [{ currency: 'CNY', amount: 6 }] });
  assert.throws(() => queue.enqueue({ ...input, shot: 'S03' }), /预留超过/);
  assert.throws(() => queue.saveSettings({ concurrency: 2, outstandingBudget: 5, currency: 'CNY' }), /预留超过/);
  assert.equal(queue.enqueue(input), ids[0], 'deduplication does not reserve twice');
  assert.equal(createQueue(project).settings().outstandingBudget, 6);
  // Inspecting with a second queue simulates reopening and interrupts the local task.
  held.release(ids[0]);
  await until(() => held.started.length === 2);
  await queue.cancel(ids[1]); held.release(ids[1]);
  await until(() => !queue.isExecuting());
  assert.equal(queue.settings().reserved.jobs, 0);
});

test('unknown and mismatched prices cannot bypass a configured outstanding budget', async t => {
  const held = heldProvider(t, { cost: { mode: 'unknown' } });
  const queue = createQueue(await fixture(t), { providers: [held.provider] });
  t.after(() => queue.stop());
  queue.saveSettings({ concurrency: 2, outstandingBudget: 10, currency: 'CNY' });
  assert.throws(() => queue.enqueue(input), /费用未知/);
  assert.equal(held.started.length, 0);
  queue.saveSettings({ concurrency: 2, outstandingBudget: null, currency: 'CNY' });
  const first = queue.enqueue(input);
  assert.throws(() => queue.saveSettings({ concurrency: 2, outstandingBudget: 10, currency: 'CNY' }), /费用未知/);
  held.release(first); await until(() => !queue.isExecuting());
  const usd = heldProvider(t, { id: 'usd-provider', cost: { mode: 'estimated', amount: 1, currency: 'USD' } });
  const other = createQueue(await fixture(t), { providers: [usd.provider] });
  t.after(() => other.stop());
  other.saveSettings({ concurrency: 2, outstandingBudget: 10, currency: 'CNY' });
  assert.throws(() => other.enqueue(input), /币种/);
  for (const settings of [{ concurrency: 4, outstandingBudget: null, currency: 'CNY' },
    { concurrency: 2, outstandingBudget: -1, currency: 'CNY' }, { concurrency: 2, outstandingBudget: 10, currency: 'EUR' }]) {
    assert.throws(() => other.saveSettings(settings));
  }
});

const cumulativeSettings = (cumulativeBudget, concurrency = 1) => ({ concurrency, outstandingBudget: null, cumulativeBudget, currency: 'CNY' });

test('累计费用完成后不归还、重启仍在，停用再开启不清零，首次开启不伪造历史账单', async t => {
  const held = heldProvider(t, { cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const project = await fixture(t), queue = createQueue(project, { providers: [held.provider] });
  t.after(() => queue.stop());
  const old = queue.enqueue({ ...input, prompt: '旧任务' }); held.release(old);
  await until(() => !queue.isExecuting());
  queue.saveSettings(cumulativeSettings(6));
  assert.equal(queue.settings().cumulative.charged, 0);
  const first = queue.enqueue(input); held.release(first);
  await until(() => !queue.isExecuting());
  assert.equal(queue.settings().cumulative.charged, 3);
  const start = queue.settings().cumulative.startedAt;
  queue.stop();
  const restored = createQueue(project, { providers: [held.provider] }); t.after(() => restored.stop());
  assert.equal(restored.settings().cumulative.remaining, 3);
  restored.saveSettings(cumulativeSettings(null));
  const second = restored.enqueue({ ...input, shot: 'S02' }); held.release(second);
  await until(() => !restored.isExecuting());
  assert.throws(() => restored.saveSettings(cumulativeSettings(5)), /累计生成预算不足/);
  restored.saveSettings(cumulativeSettings(6));
  assert.equal(restored.settings().cumulative.startedAt, start);
  assert.equal(restored.settings().cumulative.charged, 6);
  assert.equal(restored.settings().cumulative.remaining, 0);
  assert.throws(() => restored.enqueue({ ...input, shot: 'S03' }), /累计生成预算不足/);
  assert.throws(() => restored.saveSettings({ ...cumulativeSettings(null), currency: 'USD' }), /不能更换/);
});

test('累计预算批量全回滚、去重不重复记账，多队列共享同一额度', async t => {
  const held = heldProvider(t, { cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const project = await fixture(t);
  const a = createQueue(project, { providers: [held.provider] }), b = createQueue(project, { providers: [held.provider] });
  t.after(() => { a.stop(); b.stop(); });
  a.saveSettings(cumulativeSettings(5));
  assert.throws(() => a.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, shot } }))), /累计生成预算不足/);
  const db = openDatabase(project.rootPath);
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM generation_budget_entries').get().n, 0); } finally { db.close(); }
  assert.equal(a.list().length, 0); assert.equal(held.started.length, 0);
  const first = a.enqueue(input);
  assert.equal(a.enqueue(input), first);
  assert.equal(b.settings().cumulative.total, 3);
  assert.throws(() => b.enqueue({ ...input, shot: 'S02' }), /累计生成预算不足/);
  held.release(first); await until(() => !a.isExecuting());
});

test('累计预算只释放未发送取消；未发送重试不重复记账，失败后每次重新提交都占新额度', async t => {
  const held = heldProvider(t, { cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const queue = createQueue(await fixture(t), { providers: [held.provider] }); t.after(() => queue.stop());
  queue.saveSettings(cumulativeSettings(6));
  const ids = queue.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, shot } }))).map(item => item.id);
  assert.deepEqual([queue.settings().cumulative.charged, queue.settings().cumulative.reserved], [3, 3]);
  await queue.cancel(ids[1]);
  assert.equal(queue.settings().cumulative.remaining, 3);
  queue.retry(ids[1]);
  assert.equal(queue.settings().cumulative.total, 6);
  held.release(ids[0]); await until(() => held.started.length === 2);
  held.release(ids[1]); await until(() => !queue.isExecuting());
  assert.equal(queue.settings().cumulative.charged, 6);

  const failed = defineProvider({ id: 'failed-budget', displayName: '失败夹具', model: 'fixture', kinds: ['image'], executionLocation: 'local',
    sourceType: 'generated', realGeneration: true, cost: { mode: 'estimated', amount: 3, currency: 'CNY' },
    async run() { throw new GenerationProviderError('service', '失败', { retryable: true }); } });
  const q = createQueue(await fixture(t), { providers: [failed] }); t.after(() => q.stop());
  q.saveSettings(cumulativeSettings(6));
  const id = q.enqueue(input); await until(() => q.list()[0].status === 'failed');
  q.retry(id); await until(() => q.list()[0].status === 'failed' && q.list()[0].attempts === 2);
  assert.equal(q.settings().cumulative.charged, 6);
  assert.throws(() => q.retry(id), /累计生成预算不足/);
  assert.equal(q.list()[0].status, 'failed');
});

test('累计预算不被未知报价、混币或小数精度绕过，免费任务可在零额度运行', async t => {
  for (const cost of [{ mode: 'unknown' }, { mode: 'estimated', amount: 1, currency: 'USD' }]) {
    const held = heldProvider(t, { cost });
    const q = createQueue(await fixture(t), { providers: [held.provider] }); t.after(() => q.stop());
    q.saveSettings(cumulativeSettings(10));
    assert.throws(() => q.enqueue(input), /未知费用|币种/);
    assert.equal(q.list().length, 0); assert.equal(held.started.length, 0);
  }
  const held = heldProvider(t, { estimateCost: ({ prompt }) => ({ mode: 'estimated', amount: Number(prompt), currency: 'CNY' }) });
  const q = createQueue(await fixture(t), { providers: [held.provider] }); t.after(() => q.stop());
  q.saveSettings(cumulativeSettings(0.3));
  q.enqueueBatch(['0.1', '0.2'].map(prompt => ({ input: { ...input, prompt } })));
  assert.equal(q.settings().cumulative.total, 0.3);
  assert.throws(() => q.enqueue({ ...input, prompt: '0.00000001' }), /累计生成预算不足/);
  const freeProvider = defineProvider({ id: 'free-budget', displayName: '免费夹具', model: 'fixture', kinds: ['image'], executionLocation: 'local',
    sourceType: 'generated', realGeneration: true, cost: { mode: 'none' }, run: async () => ({ state: 'succeeded' }) });
  const free = createQueue(await fixture(t), { providers: [freeProvider] }); t.after(() => free.stop()); free.saveSettings(cumulativeSettings(0));
  free.enqueue(input); await until(() => !free.isExecuting());
  assert.equal(free.settings().cumulative.total, 0);
});

test('旧任务费用未知时仍可保存累计保护，但重启后也不能提交新任务', async t => {
  const held = heldProvider(t, { cost: { mode: 'unknown' } });
  const project = await fixture(t);
  const q = createQueue(project, { providers: [held.provider] }); t.after(() => q.stop());
  const id = q.enqueue(input);
  q.saveSettings(cumulativeSettings(76));
  assert.equal(q.settings().cumulativeBudget, 76);
  assert.equal(q.settings().cumulative.unknownCount, 1);
  assert.equal(q.settings().cumulative.remaining, null);
  assert.throws(() => q.enqueue({ ...input, shot: 'S02' }), /未知费用/);
  held.release(id); await until(() => !q.isExecuting());
  const restored = createQueue(project, { providers: [held.provider] }); t.after(() => restored.stop());
  assert.equal(restored.settings().cumulativeBudget, 76);
  assert.throws(() => restored.enqueue({ ...input, shot: 'S02' }), /未知费用/);
});

test('启用累计预算计入现有在途任务，远端未确认或手动释放也不恢复累计额度', async t => {
  const remote = remoteProvider(async (_input, context) => {
    await context.report({ providerJobId: 'remote-budget-fixture', providerStatus: 'running' });
    await new Promise((resolve, reject) => context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
  }, { estimateCost: () => ({ mode: 'estimated', amount: 3, currency: 'CNY' }) });
  const q = createQueue(await fixture(t), { providers: [remote] }); t.after(() => q.stop());
  const id = q.enqueue({ ...input, kind: 'video' });
  await until(() => q.list()[0].providerJobId);
  assert.throws(() => q.saveSettings(cumulativeSettings(2)), /累计生成预算不足/);
  assert.equal(q.settings().cumulativeBudgetStartedAt, null);
  q.saveSettings(cumulativeSettings(3));
  await q.cancel(id); await until(() => !q.isExecuting());
  assert.equal(q.settings().cumulative.charged, 3);
  q.releaseUnknown({ id, acceptDuplicateCharge: true });
  assert.equal(q.settings().cumulative.charged, 3);
  const restored = createQueue(q.project, { providers: [remote] }); t.after(() => restored.stop());
  assert.equal(restored.settings().cumulative.charged, 3);
  assert.throws(() => q.enqueue({ ...input, kind: 'video', shot: 'S02' }), /累计生成预算不足/);
});

test('回传费用高于报价会挡住尚未发送任务；调高预算后可继续，最终费用不覆盖先前更高回传', async t => {
  let release; let calls = 0;
  const provider = defineProvider({ id: 'billing-budget', displayName: '费用夹具', model: 'fixture', kinds: ['image'], executionLocation: 'local',
    sourceType: 'generated', realGeneration: true, cost: { mode: 'estimated', amount: 3, currency: 'CNY' },
    async run(_input, context) {
      if (++calls === 1) {
        await new Promise(resolve => { release = resolve; });
        await context.report({ billing: { currency: 'CNY', amount: 8 } });
        return { state: 'succeeded', billing: { currency: 'CNY', amount: 5 } };
      }
      return { state: 'succeeded' };
    } });
  const q = createQueue(await fixture(t), { providers: [provider] }); t.after(() => q.stop());
  q.saveSettings(cumulativeSettings(7));
  const ids = q.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, shot } }))).map(item => item.id);
  release(); await until(() => q.list().find(job => job.id === ids[0]).status === 'succeeded');
  assert.equal(calls, 1); assert.equal(q.list().find(job => job.id === ids[1]).status, 'queued');
  assert.equal(q.settings().cumulative.charged, 8);
  assert.equal(q.settings().cumulative.exceeded, true); assert.match(q.error, /累计生成预算不足/);
  q.saveSettings(cumulativeSettings(11)); await until(() => q.list().every(job => job.status === 'succeeded'));
  assert.equal(calls, 2); assert.equal(q.settings().cumulative.charged, 11);
});

test('rate limits pause only that provider, persist across reopen and never automatically retry paid submissions', async t => {
  let calls = 0;
  const limited = defineProvider({ id: 'limited-provider', displayName: '限流测试', model: 'fixture', kinds: ['image'],
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, maxConcurrency: 1, cost: { mode: 'none' },
    async run() { if (++calls === 1) throw new GenerationProviderError('rate_limit', '限流', { retryable: true, retryAfterMs: 180 }); return { state: 'succeeded' }; } });
  const project = await fixture(t), queue = createQueue(project, { providers: [limited] });
  t.after(() => queue.stop());
  const first = queue.enqueue(input), second = queue.enqueue({ ...input, shot: 'S02' });
  const other = queue.enqueue({ ...input, kind: 'video' });
  await until(() => queue.list().find(item => item.id === first).status === 'failed');
  assert.equal(calls, 1);
  assert.equal(queue.list().find(item => item.id === second).status, 'queued');
  assert.equal(queue.list().find(item => item.id === other).status, 'running');
  queue.stop();
  const restored = createQueue(project, { providers: [limited] });
  t.after(() => restored.stop());
  restored.kick();
  assert.equal(calls, 1);
  await until(() => restored.list().find(item => item.id === second).status === 'succeeded');
  assert.equal(calls, 2);
  assert.equal(restored.list().find(item => item.id === first).attempts, 1);
});

test('parallel remote restart reconciles each identity without new submissions and keeps unknown work reserved', async t => {
  const project = await fixture(t), recovered = [];
  let submissions = 0;
  const provider = remoteProvider(async (_input, context) => {
    const number = ++submissions;
    await context.report({ providerJobId: `parallel-${number}`, progress: 0.1 });
    await delay(5000, undefined, { signal: context.signal });
    return { state: 'succeeded' };
  }, { estimateCost: () => ({ mode: 'estimated', amount: 2, currency: 'CNY' }),
    reconcile: async (_input, context) => { recovered.push(context.job.providerJobId); return { state: 'succeeded' }; } });
  const queue = createQueue(project, { providers: [provider] });
  queue.saveSettings({ concurrency: 2, outstandingBudget: 4, currency: 'CNY' });
  const ids = queue.enqueueBatch(['S01', 'S02'].map(shot => ({ input: { ...input, kind: 'video', shot } }))).map(item => item.id);
  await until(() => queue.list().every(item => item.providerJobId));
  queue.stop();
  const restored = createQueue(project, { providers: [provider] });
  t.after(() => restored.stop());
  assert.equal(restored.settings().reserved.amounts[0].amount, 4);
  assert.throws(() => restored.enqueue({ ...input, kind: 'video', shot: 'S03' }), /预留超过/);
  restored.kick();
  await until(() => restored.list().every(item => item.status === 'succeeded'));
  assert.equal(submissions, 2);
  assert.deepEqual(recovered.sort(), ['parallel-1', 'parallel-2']);
  assert.deepEqual(new Set(restored.list().map(item => item.id)), new Set(ids));
  assert.equal(restored.settings().reserved.jobs, 0);
});

test('unconfirmed remote cancellation without a task id retains its target and budget, not the local slot', async t => {
  const held = heldProvider(t, { executionLocation: 'remote', cost: { mode: 'estimated', amount: 3, currency: 'CNY' } });
  const queue = createQueue(await fixture(t), { providers: [held.provider] });
  t.after(() => queue.stop());
  queue.saveSettings({ concurrency: 2, outstandingBudget: 6, currency: 'CNY' });
  const first = queue.enqueue(input);
  await queue.cancel(first); held.release(first);
  await until(() => !queue.isExecuting());
  assert.equal(queue.list()[0].status, 'reconciling');
  assert.equal(queue.list()[0].retryable, false);
  const second = queue.enqueue({ ...input, prompt: '同一目标新版' });
  assert.equal(queue.list().find(item => item.id === second).status, 'queued');
  assert.throws(() => queue.enqueue({ ...input, shot: 'S02' }), /预留超过/);
  assert.equal(queue.settings().reserved.amounts[0].amount, 6);
  await queue.cancel(second);
  const other = queue.enqueue({ ...input, shot: 'S02' });
  assert.equal(queue.list().find(item => item.id === other).status, 'running');
  held.release(other); await until(() => !queue.isExecuting());
});

test('停止未知远端任务释放并发位，保留目标、预算和重复提交保护', async t => {
  const project = await fixture(t);
  let calls = 0;
  const provider = remoteProvider(async () => {
    calls++;
    throw new GenerationProviderError('service', '受理状态未知', { submissionUnknown: true });
  }, { estimateCost: () => ({ mode: 'estimated', amount: 3, currency: 'CNY' }) });
  const queue = createQueue(project, { providers: [provider] });
  t.after(() => queue.stop());
  queue.saveSettings({ concurrency: 1, outstandingBudget: 6, currency: 'CNY' });
  const request = { ...input, kind: 'video', nodeId: null };
  const id = queue.enqueue(request);
  await until(() => queue.list()[0]?.status === 'reconciling');
  const cancelled = await queue.cancel(id);
  assert.equal(cancelled.providerStatus, 'stopped_unknown');
  assert.match(cancelled.message, /本地等待已停止/);
  assert.equal(queue.list()[0].retryable, false);
  assert.equal(queue.enqueue(request), id);
  assert.throws(() => queue.retry(id), /不能直接重试/);
  assert.equal(queue.settings().reserved.amounts[0].amount, 3);
  const next = queue.enqueue({ ...request, shot: 'S02' });
  await until(() => queue.list().find(job => job.id === next)?.status === 'reconciling');
  assert.equal(calls, 2, 'independent work executes even with concurrency one');
  queue.stop();
  const reopened = createQueue(project, { providers: [provider] });
  t.after(() => reopened.stop());
  reopened.kick();
  assert.equal(reopened.list().find(job => job.id === id).providerStatus, 'stopped_unknown');
  assert.equal(reopened.settings().reserved.amounts[0].amount, 6);
  assert.equal(calls, 2, 'reopening never repeats the stopped request');
});

test('远端取消失败停止本地等待，成功回执才记为已取消', async t => {
  for (const accepted of [false, true]) {
    let calls = 0;
    const provider = remoteProvider(async (_input, context) => {
      await context.report({ providerJobId: 'remote-task' });
      throw new GenerationProviderError('service', '提交后异常');
    }, { cancel: async () => { calls++; if (!accepted) throw new Error('拒绝取消'); } });
    const queue = createQueue(await fixture(t), { providers: [provider] });
    t.after(() => queue.stop());
    const id = queue.enqueue({ ...input, kind: 'video' });
    await until(() => queue.list()[0].status === 'reconciling');
    const result = await queue.cancel(id);
    assert.equal(calls, 1);
    assert.equal(result.status, accepted ? 'cancelled' : 'reconciling');
    assert.equal(result.providerStatus, accepted ? 'cancelled' : 'stopped_unknown');
    assert.equal(queue.list()[0].retryable, accepted);
  }
});

test('取消进行中的核对后，迟到进度和结果不能复活任务，重开不再核对', async t => {
  const project = await fixture(t);
  let finish, report, reconciliations = 0;
  const provider = remoteProvider(async (_input, context) => {
    await context.report({ providerJobId: 'remote-image' });
    throw new GenerationProviderError('service', '受理未知');
  }, { reconcile: async (_input, context) => {
    reconciliations++; report = context.report;
    await new Promise(resolve => { finish = resolve; });
    return { state: 'succeeded' };
  } });
  const queue = createQueue(project, { providers: [provider] });
  t.after(() => { finish?.(); queue.stop(); });
  const id = queue.enqueue({ ...input, kind: 'video' });
  await until(() => Boolean(finish));
  await queue.cancel(id);
  await assert.rejects(report({ providerStatus: 'running', progress: 0.5 }), error => error.code === 'cancelled' && /任务已经结束/.test(error.message) && !/写盘/.test(error.message));
  finish(); await until(() => !queue.isExecuting());
  assert.equal(queue.list().find(job => job.id === id).providerStatus, 'stopped_unknown');
  assert.equal(queue.list().find(job => job.id === id).status, 'reconciling');
  queue.stop();
  const reopened = createQueue(project, { providers: [provider] });
  t.after(() => reopened.stop()); reopened.kick();
  assert.equal(reconciliations, 1);
  await reopened.cancel(id);
  assert.equal(reopened.list().find(job => job.id === id).providerStatus, 'stopped_unknown');
});

test('video budget blocks enqueue and retry before execution and stores the accepted quote', async t => {
  const { estimateVideoCost } = require('./video-pricing.cjs');
  let maxAmount = 1, calls = 0;
  const provider = defineProvider({ id: 'priced-video', displayName: '计价测试', model: 'doubao-seedance-2-0-260128',
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: false, kinds: ['video'],
    resolution: '720p', cost: { mode: 'unknown' },
    estimateCost: input => estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', billing: { maxAmount } }, input),
    run: async () => { calls++; throw new GenerationProviderError('service', '测试失败', { retryable: true }); } });
  const queue = createQueue(await fixture(t), { providers: [provider] });
  t.after(() => queue.stop());
  const video = { ...input, kind: 'video', durationSeconds: 4 };
  assert.throws(() => queue.enqueue(video), /超过单次预算/);
  assert.equal(queue.list().length, 0);
  assert.equal(calls, 0);
  maxAmount = 4;
  const id = queue.enqueue(video);
  await until(() => queue.list()[0].status === 'failed');
  assert.equal(queue.list(video).length, 1, 'implicit resolution is also used for lookup');
  assert.equal(queue.list()[0].costEstimate.amount, 3.9744);
  maxAmount = 1;
  assert.throws(() => queue.retry(id), /超过单次预算/);
  assert.equal(calls, 1);
  assert.equal(queue.list()[0].attempts, 1);
});

test('usage survives download failure and reconciliation without a second submission', async t => {
  const { estimateVideoCost } = require('./video-pricing.cjs');
  const estimate = estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128' }, { aspectRatio: '16:9', durationSeconds: 4 });
  const billing = { mode: 'calculated', amount: 4.14, currency: 'CNY', completionTokens: 90000 };
  let calls = 0;
  let release;
  const retrieved = new Promise(resolve => { release = resolve; });
  const provider = remoteProvider(async (_input, context) => {
    calls++;
    assert.deepEqual(context.job.costEstimate, estimate);
    await context.report({ providerJobId: 'charged-task', billing });
    throw new GenerationProviderError('storage', '下载失败', { retryable: true });
  }, { reconcile: async (_input, context) => {
    assert.equal(context.job.providerJobId, 'charged-task');
    await retrieved;
    return { state: 'succeeded' };
  }, estimateCost: () => estimate });
  const queue = createQueue(await fixture(t), { providers: [provider] });
  t.after(() => queue.stop());
  queue.enqueue({ ...input, kind: 'video', durationSeconds: 4 });
  await until(() => queue.list()[0].status === 'reconciling');
  assert.deepEqual(queue.list()[0].result.billing, billing);
  release();
  await until(() => queue.list()[0].status === 'succeeded');
  assert.deepEqual(queue.list()[0].result.billing, billing);
  assert.equal(calls, 1);
});

test("deduplicates active input and persists successful completion", async (t) => {
  const project = await fixture(t);
  const q = createQueue(project, { provider: async () => { await delay(20); return { demo: true }; } });
  t.after(() => q.stop());
  const id = q.enqueue(input);
  assert.equal(q.enqueue(input), id);
  await until(() => q.list()[0].status === "succeeded");
  assert.equal(q.list()[0].attempts, 1);
  assert.equal(q.versions("image", "S01").length, 1);
  q.select(id);
  assert.equal(q.versions("image", "S01")[0].selected, true);
  assert.equal(createQueue(project).list()[0].id, id);
  assert.equal(q.list({ ...input, script: "changed" }).length, 0);
});

test("switches the selected version atomically and preserves rollback after reopen", async (t) => {
  const project = await fixture(t);
  const q = createQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => q.stop());
  const first = q.enqueue({ ...input, prompt: "固定机位" });
  const second = q.enqueue({ ...input, prompt: "低机位推进" });
  await until(() => q.versions("image", "S01").every((job) => job.status === "succeeded"));

  q.select(first);
  q.select(second);
  let versions = q.versions("image", "S01");
  assert.deepEqual(versions.filter((job) => job.selected).map((job) => job.id), [second]);

  q.select(first);
  const reopened = createQueue(project);
  t.after(() => reopened.stop());
  versions = reopened.versions("image", "S01");
  assert.deepEqual(versions.filter((job) => job.selected).map((job) => job.id), [first]);
});

test("parallel cancellation and late completion cannot overwrite cancelled jobs", async (t) => {
  const q = createQueue(await fixture(t), { provider: async () => { await delay(40); return { demo: true }; } });
  t.after(() => q.stop());
  const first = q.enqueue(input);
  const second = q.enqueue({ ...input, kind: "video" });
  assert.equal(q.list().find((j) => j.id === second).status, "running");
  await q.cancel(first);
  await until(() => q.list().find((j) => j.id === second).status === "succeeded");
  assert.equal(q.list().find((j) => j.id === first).status, "cancelled");
});

test("failed task retries explicitly and increments attempt count", async (t) => {
  let attempts = 0;
  const q = createQueue(await fixture(t), { provider: async () => { if (++attempts === 1) throw new Error("secret"); return { demo: true }; } });
  t.after(() => q.stop());
  const id = q.enqueue(input);
  await until(() => q.list()[0].status === "failed");
  assert.ok(!q.list()[0].error.includes("secret"));
  q.retry(id);
  await until(() => q.list()[0].status === "succeeded");
  assert.equal(q.list()[0].attempts, 2);
  assert.throws(() => q.retry(id));
});

test("restart fails interrupted work and resumes queued demo tasks only", async (t) => {
  const project = await fixture(t);
  const q = createQueue(project, { provider: async (_input, signal) => delay(5000, {}, { signal }) });
  q.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  const running = q.enqueue(input);
  const queued = q.enqueue({ ...input, shot: "S02" });
  q.stop();
  const restored = createQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => restored.stop());
  assert.equal(restored.list().find((j) => j.id === running).status, "failed");
  assert.match(restored.list().find((j) => j.id === running).error, /中断/);
  restored.kick();
  await until(() => restored.list().find((j) => j.id === queued).status === "succeeded");
});

test("rejects invalid input and isolates another project's task IDs", async (t) => {
  const a = createQueue(await fixture(t), { provider: async () => ({ demo: true }) });
  const b = createQueue(await fixture(t));
  t.after(() => { a.stop(); b.stop(); });
  for (const value of [null, {}, { ...input, kind: "shell" }, { ...input, script: "x".repeat(200001) },
    { ...input, assetRefs: [{ assetId: "../bad" }] }]) assert.throws(() => a.enqueue(value));
  const mediaInput = {
    sourceNodeId: "image-1", artifactId: "11111111-1111-4111-8111-111111111111",
    jobId: "22222222-2222-4222-8222-222222222222", kind: "image", mimeType: "image/png",
    width: 16, height: 16, sizeBytes: 64, sha256: "a".repeat(64), sourcePort: "image:out", targetPort: "video:in",
  };
  assert.throws(() => a.enqueue({ ...input, kind: "video", mediaInputs: [mediaInput] }), /当前流程 Run/);
  assert.throws(() => a.enqueue({ ...input, kind: "video", mediaInputs: [{ ...mediaInput, artifactId: "../../file" }] }), /媒体输入/);
  const id = a.enqueue(input);
  b.cancel(id);
  assert.throws(() => b.retry(id));
  assert.equal(b.list().length, 0);
  await until(() => a.list()[0].status === "succeeded");
});

test("asset version snapshots participate in idempotency and remain traceable", async (t) => {
  const q = createQueue(await fixture(t), { provider: async () => ({ demo: true }) });
  t.after(() => q.stop());
  const base = {
    assetId: "11111111-1111-4111-8111-111111111111",
    versionId: "22222222-2222-4222-8222-222222222222",
    type: "character",
    name: "郭大石",
    version: 1,
    continuityNote: "深色圆领袍",
    locked: true,
  };
  const first = q.enqueue({ ...input, assetRefs: [base] });
  assert.equal(q.enqueue({ ...input, assetRefs: [{ ...base, locked: false }] }), first);
  assert.equal(q.input(first).assetRefs[0].name, "郭大石");
  const second = q.enqueue({ ...input, assetRefs: [{ ...base, versionId: "33333333-3333-4333-8333-333333333333", version: 2 }] });
  assert.notEqual(first, second);
  await until(() => q.list().every((job) => job.status === "succeeded"));
  assert.equal(q.versions("image", "S01")[0].assetRefs[0].version, 2);
  assert.equal(q.versions("image", "S01")[1].assetRefs[0].locked, true);
});

test("records modification lineage and only accepts a completed parent from the same shot", async (t) => {
  const q = createQueue(await fixture(t), { provider: async () => ({ demo: true }) });
  t.after(() => q.stop());
  const parent = q.enqueue({ ...input, prompt: "固定机位" });
  await until(() => q.versions("image", "S01").find((job) => job.id === parent)?.status === "succeeded");

  const child = q.enqueue({ ...input, prompt: "缓慢推进", parentJobId: parent,
    changeNote: "保留人物和衣服，让镜头推进更慢" });
  await until(() => q.versions("image", "S01").find((job) => job.id === child)?.status === "succeeded");
  const saved = q.versions("image", "S01").find((job) => job.id === child);
  assert.equal(saved.parentJobId, parent);
  assert.equal(saved.changeNote, "保留人物和衣服，让镜头推进更慢");
  assert.equal(q.input(child).parentJobId, parent);

  assert.throws(() => q.enqueue({ ...input, parentJobId: "11111111-1111-4111-8111-111111111111", changeNote: "改动作" }), /来源版本不存在/);
  assert.throws(() => q.enqueue({ ...input, shot: "S02", parentJobId: parent, changeNote: "换镜头" }), /同一镜头/);
  assert.throws(() => q.enqueue({ ...input, parentJobId: parent, changeNote: "" }), /生成配置无效/);
  assert.throws(() => q.enqueue({ ...input, changeNote: "没有来源版本" }), /生成配置无效/);
});

test("bounds the active queue without losing accepted work", async (t) => {
  const q = createQueue(await fixture(t), { provider: async (_input, signal) => delay(5000, {}, { signal }) });
  t.after(() => q.stop());
  for (let i = 1; i <= 20; i++) q.enqueue({ ...input, shot: `S${i}` });
  assert.throws(() => q.enqueue({ ...input, shot: "S21" }), /已满/);
  assert.equal(q.list().length, 20);
  q.stop();
});

test("persists remote task identity and monotonic progress with provider metadata", async (t) => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const q = createQueue(await fixture(t), { provider: remoteProvider(async (_input, context) => {
    await context.report({ providerJobId: "task-123", providerStatus: "processing", progress: 0.6 });
    await context.report({ providerJobId: "task-123", progress: 0.4 });
    await gate;
    return { state: "done", providerTaskId: "task-123" };
  }) });
  t.after(() => q.stop());
  q.enqueue({ ...input, kind: "video" });
  await until(() => q.list()[0]?.progress === 0.6);
  const running = q.list()[0];
  assert.equal(running.providerJobId, "task-123");
  assert.equal(running.providerStatus, "processing");
  assert.equal(running.sourceType, "generated");
  assert.equal(running.executionLocation, "remote");
  assert.equal(running.realGeneration, true);
  assert.deepEqual(q.info("video").kinds, ["video"]);
  finish();
  await until(() => q.list()[0].status === "succeeded");
  assert.equal(q.list()[0].progress, 1);
  assert.equal(q.list()[0].retryable, false);
});

test("routes image and video jobs to independently configured providers", async (t) => {
  const calls = [];
  const provider = (id, kind) => defineProvider({
    id, displayName: id, model: `${kind}-model`, sourceType: "generated", executionLocation: "remote",
    realGeneration: true, sendsAssets: false, kinds: [kind], cost: { mode: "unknown" },
    run: async (value) => { calls.push(`${id}:${value.kind}`); return { ok: true }; },
  });
  const queue = createQueue(await fixture(t), { providers: [provider("image-provider", "image"), provider("video-provider", "video")] });
  t.after(() => queue.stop());
  queue.enqueue(input);
  queue.enqueue({ ...input, kind: "video", shot: "S02" });
  await until(() => queue.list().every((job) => job.status === "succeeded"));
  assert.deepEqual(calls, ["image-provider:image", "video-provider:video"]);
  assert.equal(queue.info("image").id, "image-provider");
  assert.equal(queue.info("video").id, "video-provider");
});

test("persists a per-job model override and supports project-scoped images", async (t) => {
  const seen = [];
  const provider = defineProvider({
    id: "image-provider", displayName: "Image provider", model: "image-default", sourceType: "generated",
    executionLocation: "remote", realGeneration: true, sendsAssets: false, kinds: ["image"], cost: { mode: "unknown" },
    run: async (value, context) => { seen.push({ input: value, model: context.job.model }); return { ok: true }; },
  });
  const queue = createQueue(await fixture(t), { providers: [provider] });
  t.after(() => queue.stop());
  const id = queue.enqueue({ scope: "project", kind: "image", shot: "PROJECT", name: "海报探索", script: "山门海报", model: "image-experimental" });
  await until(() => queue.list().find((job) => job.id === id)?.status === "succeeded");
  const job = queue.versions("image", "PROJECT")[0];
  assert.equal(job.scope, "project");
  assert.equal(job.shotId, null);
  assert.equal(job.name, "海报探索");
  assert.equal(job.model, "image-experimental");
  assert.equal(seen[0].model, "image-experimental");
  assert.throws(() => queue.enqueue({ scope: "project", kind: "video", shot: "PROJECT", script: "bad" }));
  assert.throws(() => queue.enqueue({ scope: "project", kind: "image", shot: "PROJECT", shotId: "11111111-1111-4111-8111-111111111111", script: "bad" }));
});

test("remote work interrupted by restart is reconciled without duplicate submission", async (t) => {
  const project = await fixture(t);
  let submissions = 0;
  const provider = remoteProvider(async (_input, context) => {
    submissions += 1;
    await context.report({ providerJobId: `remote-${submissions}`, providerStatus: "processing", progress: 0.2 });
    await delay(5000, undefined, { signal: context.signal });
    return { state: "done" };
  });
  const q = createQueue(project, { provider });
  q.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  const running = q.enqueue({ ...input, kind: "video" });
  const queued = q.enqueue({ ...input, kind: "video", shot: "S02" });
  await until(() => q.list().find((job) => job.id === running)?.providerJobId === "remote-1");
  q.stop();

  const restored = createQueue(project, { provider });
  t.after(() => restored.stop());
  assert.equal(restored.list().find((job) => job.id === running).status, "reconciling");
  assert.equal(restored.list().find((job) => job.id === running).retryable, false);
  assert.equal(restored.list().find((job) => job.id === queued).status, "queued");
  assert.equal(restored.enqueue({ ...input, kind: "video" }), running);
  assert.equal(restored.isBusy(), true);
  restored.kick();
  await delay(60);
  assert.equal(submissions, 1);
  assert.equal(restored.list().find((job) => job.id === queued).status, "queued");
});

test("reconciles a saved remote task to completion and then resumes queued work", async (t) => {
  const project = await fixture(t);
  let submissions = 0;
  let reconciliations = 0;
  let firstRun = true;
  const makeProvider = () => remoteProvider(async (_input, context) => {
    submissions += 1;
    await context.report({ providerJobId: `remote-${submissions}`, providerStatus: "processing", progress: 0.2 });
    if (firstRun) {
      firstRun = false;
      await delay(5000, undefined, { signal: context.signal });
    }
    return { state: "done" };
  }, { reconcile: async (_input, context) => {
    reconciliations += 1;
    assert.equal(context.job.providerJobId, "remote-1");
    assert.equal(context.job.model, "seedance-test-v1");
    await context.report({ providerJobId: "remote-1", providerStatus: "succeeded", progress: 0.95 });
    return { state: "done", recovered: true };
  } });
  const firstQueue = createQueue(project, { provider: makeProvider() });
  firstQueue.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  const first = firstQueue.enqueue({ ...input, kind: "video" });
  const second = firstQueue.enqueue({ ...input, kind: "video", shot: "S02" });
  await until(() => firstQueue.list().find((job) => job.id === first)?.providerJobId === "remote-1");
  firstQueue.stop();

  const restored = createQueue(project, { provider: makeProvider() });
  t.after(() => restored.stop());
  restored.kick();
  await until(() => restored.list().find((job) => job.id === first)?.status === "succeeded");
  await until(() => restored.list().find((job) => job.id === second)?.status === "succeeded");
  assert.equal(reconciliations, 1);
  assert.equal(submissions, 2);
});

test("an unresolved remote task does not permanently block a later confirmed job", async (t) => {
  const project = await fixture(t);
  let submissions = 0;
  let reconciliations = 0;
  const provider = remoteProvider(async (_input, context) => {
    submissions += 1;
    await context.report({ providerJobId: `remote-${submissions}`, providerStatus: "running", progress: 0.2 });
    if (submissions === 1) await delay(5000, undefined, { signal: context.signal });
    return { state: "done" };
  }, { reconcile: async () => {
    reconciliations += 1;
    throw new GenerationProviderError("service", "远端状态仍不明", { retryable: true });
  } });
  const firstQueue = createQueue(project, { provider });
  firstQueue.saveSettings({ concurrency: 1, outstandingBudget: null, currency: 'CNY' });
  const first = firstQueue.enqueue({ ...input, kind: "video" });
  const second = firstQueue.enqueue({ ...input, kind: "video", shot: "S02" });
  await until(() => firstQueue.list().find((job) => job.id === first)?.providerJobId === "remote-1");
  firstQueue.stop();

  const restored = createQueue(project, { provider });
  t.after(() => restored.stop());
  restored.saveSettings({ concurrency: 2, outstandingBudget: null, currency: 'CNY' });
  restored.kick();
  await until(() => restored.list().find((job) => job.id === second)?.status === "succeeded");
  assert.equal(restored.list().find((job) => job.id === first).status, "reconciling");
  assert.equal(reconciliations, 1);
  assert.equal(submissions, 2);
});

test("uses provider cancellation when a remote task id is known", async (t) => {
  let cancelledTask = "";
  const provider = remoteProvider(async (_input, context) => {
    await context.report({ providerJobId: "remote-cancel-api", providerStatus: "processing", progress: 0.2 });
    await delay(5000, undefined, { signal: context.signal });
    return { state: "done" };
  }, { cancel: async (_input, context) => { cancelledTask = context.job.providerJobId; return { cancelled: true }; } });
  const queue = createQueue(await fixture(t), { provider });
  t.after(() => queue.stop());
  const id = queue.enqueue({ ...input, kind: "video" });
  await until(() => queue.list()[0]?.providerJobId === "remote-cancel-api");
  await queue.cancel(id);
  assert.equal(cancelledTask, "remote-cancel-api");
  assert.equal(queue.list()[0].status, "cancelled");
});

test('unconfirmed remote submission without a task ID cannot be resubmitted or retried', async t => {
  const project = await fixture(t);
  let submissions = 0;
  const queue = createQueue(project, { provider: remoteProvider(async () => {
    submissions++;
    throw new GenerationProviderError('service', '图片服务可能已受理，请先核对账单', { submissionUnknown: true });
  }) });
  t.after(() => queue.stop());
  const request = { ...input, kind: 'video' };
  const id = queue.enqueue(request);
  await until(() => queue.list()[0]?.status === 'reconciling');
  assert.equal(queue.list()[0].retryable, false);
  assert.equal(queue.list()[0].providerJobId, null);
  assert.throws(() => queue.retry(id), /不能直接重试/);
  assert.equal(queue.enqueue(request), id);
  await delay(30);
  assert.equal(submissions, 1);
});

test("remote cancellation and post-submission errors require reconciliation", async (t) => {
  const cancelProject = await fixture(t);
  const waiting = createQueue(cancelProject, { provider: remoteProvider(async (_input, context) => {
    await context.report({ providerJobId: "remote-cancel", providerStatus: "processing", progress: 0.3 });
    await delay(5000, undefined, { signal: context.signal });
    return { state: "done" };
  }) });
  t.after(() => waiting.stop());
  const cancelledId = waiting.enqueue({ ...input, kind: "video" });
  await until(() => waiting.list()[0]?.providerJobId === "remote-cancel");
  waiting.cancel(cancelledId);
  assert.equal(waiting.list()[0].status, "reconciling");
  assert.equal(waiting.list()[0].retryable, false);
  assert.throws(() => waiting.retry(cancelledId), /不能直接重试/);

  const failedProject = await fixture(t);
  let submissions = 0;
  const failed = createQueue(failedProject, { provider: remoteProvider(async (_input, context) => {
    submissions += 1;
    await context.report({ providerJobId: "remote-unknown", providerStatus: "processing", progress: 0.5 });
    throw new Error("Authorization: Bearer must-not-leak");
  }) });
  t.after(() => failed.stop());
  const failedId = failed.enqueue({ ...input, kind: "video" });
  await until(() => failed.list()[0]?.status === "reconciling");
  assert.equal(failed.list()[0].providerJobId, "remote-unknown");
  assert.ok(!failed.list()[0].error.includes("must-not-leak"));
  assert.equal(failed.enqueue({ ...input, kind: "video" }), failedId);
  await delay(30);
  assert.equal(submissions, 1);
});

test('manual release requires explicit risk acceptance, preserves unknown reservation and permits a new job', async t => {
 const project = await fixture(t);
 const provider = remoteProvider(async () => { throw new GenerationProviderError('network', 'unknown', { submissionUnknown: true }); });
 const q = createQueue(project, { providers: [provider] }); t.after(() => q.stop());
 const value = { ...input, kind: 'video' }; const id = q.enqueue(value);
 await until(() => q.list().find(j => j.id === id)?.status === 'reconciling');
 assert.throws(() => q.releaseUnknown({ id, acceptDuplicateCharge: true }));
 await q.cancel(id);
 assert.throws(() => q.releaseUnknown({ id, acceptDuplicateCharge: false }));
 const before = q.settings().reserved;
 q.releaseUnknown({ id, acceptDuplicateCharge: true });
 assert.equal(q.list().find(j => j.id === id).providerStatus, 'released_unknown');
 assert.equal(q.list().find(j => j.id === id).retryable, false);
 assert.deepEqual(q.settings().reserved, before);
 assert.throws(() => q.releaseUnknown({ id, acceptDuplicateCharge: true }));
 assert.notEqual(q.enqueue(value), id);
});

test('正式桌面关闭演示生成：新任务被拒绝，旧排队任务不会执行，服务目录无演示', async t => {
  const project=await fixture(t),dev=createQueue(project);dev.stop();const jobId=dev.enqueue(input);
  const queue=createQueue(project,{allowDemoGeneration:false});t.after(()=>queue.stop());
  assert.deepEqual(queue.generationServices(),[]);assert.deepEqual(queue.videoServices(),[]);
  assert.throws(()=>queue.enqueue({...input,prompt:'新任务'}),/添加并启用模型服务/);
  queue.kick();await until(()=>queue.list().find(j=>j.id===jobId)?.status==='failed');
  const job=queue.list().find(j=>j.id===jobId);assert.equal(job.result,null);assert.match(job.error,/添加并启用模型服务/);
});

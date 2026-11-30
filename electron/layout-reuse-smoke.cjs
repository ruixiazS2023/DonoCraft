// Real Electron lifecycle check; deliberately waits for the 60s idle expiry.
const { _electron } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-layout-lifecycle-'));
  let app;
  try {
    app = await _electron.launch({ args: [path.resolve('electron/workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
    const page = await app.firstWindow(); await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const result = await app.evaluate(async (_electron, filename) => {
      const require = process.getBuiltinModule('node:module').createRequire(filename);
      const threads = require('node:worker_threads'), OriginalWorker = threads.Worker, workers = [];
      threads.Worker = class extends OriginalWorker { constructor(...args) { super(...args); workers.push(this); } };
      let arrange;
      try { delete require.cache[require.resolve(filename)]; arrange = require(filename).arrangeCanvasElk; }
      finally { threads.Worker = OriginalWorker; }
      const nodes = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, shotId: `s${Math.floor(i / 5)}`,
        position: { x: i, y: 0 }, data: { kind: ['image', 'video', 'audio', 'video', 'review'][i % 5] } }));
      const options = { shotOrder: Array.from({ length: 20 }, (_, i) => `s${i}`) };
      const expected = JSON.stringify(await arrange(nodes, options));
      const memory = [{ step: 0, ...process.memoryUsage() }];
      let consistent = true;
      for (let i = 1; i <= 100; i++) {
        consistent &&= JSON.stringify(await arrange(nodes, options)) === expected;
        if (i % 25 === 0) memory.push({ step: i, ...process.memoryUsage() });
      }
      const serialWorkerCount = workers.length;
      const parallel = await Promise.all([arrange(nodes, options), arrange(nodes.slice(0, 30), { shotOrder: options.shotOrder.slice(0, 6) })]);
      const warmIds = workers.map(worker => worker.threadId);
      await new Promise(resolve => setTimeout(resolve, 61000));
      const expiredIds = workers.map(worker => worker.threadId);
      const memoryAfterIdle = process.memoryUsage();
      const afterIdle = JSON.stringify(await arrange(nodes, options));
      // Terminate a live idle worker externally to exercise real recovery.
      await workers.at(-1).terminate();
      const afterCrash = JSON.stringify(await arrange(nodes, options));
      return { consistent, serialWorkerCount, warmIds, expiredIds, workerCount: workers.length,
        parallelNodes: parallel.map(layout => layout.nodes.length), afterIdleConsistent: afterIdle === expected,
        afterCrashConsistent: afterCrash === expected, memory, memoryAfterIdle, memoryAfterRecovery: process.memoryUsage(), paidRequests: 0 };
    }, path.resolve('electron/canvas-layout-runner.cjs'));
    assert.equal(result.consistent, true); assert.equal(result.serialWorkerCount, 1);
    assert.equal(result.warmIds.length, 2); assert.ok(result.warmIds.every(id => id > 0));
    assert.deepEqual(result.expiredIds, [-1, -1]); assert.equal(result.workerCount, 4);
    assert.deepEqual(result.parallelNodes, [100, 30]);
    assert.equal(result.afterIdleConsistent, true); assert.equal(result.afterCrashConsistent, true);
    await fs.mkdir('test-results/layout-reuse', { recursive: true });
    await fs.writeFile('test-results/layout-reuse/lifecycle.json', JSON.stringify(result, null, 2));
    console.log(JSON.stringify({ ok: true, serialWorkerCount: result.serialWorkerCount, warmIds: result.warmIds,
      expiredIds: result.expiredIds, workerCount: result.workerCount, deterministicRuns: 100, recovered: true }));
  } finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

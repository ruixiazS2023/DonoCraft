const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arrangeCanvasElk } = require('./canvas-layout-runner.cjs');
const direct = require('../shared/canvas-layout-elk.cjs').arrangeCanvasElk;
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { EventEmitter } = require('node:events');
const { Worker } = require('node:worker_threads');
function isolatedRunner(WorkerType, timers = { setTimeout, clearTimeout }) {
  const context = { module: { exports: {} }, __dirname, ...timers,
    require: name => name === 'node:worker_threads' ? { Worker: WorkerType } : require(name) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'canvas-layout-runner.cjs'), 'utf8'), context);
  return context.module.exports.arrangeCanvasElk;
}
const nodes = Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, shotId: `s${Math.floor(i / 5)}`,
  position: { x: i, y: 10 }, data: { kind: ['image', 'video', 'audio', 'review', 'video'][i % 5], label: `节点${i}` } }));
test('worker preserves layout, leaves inputs untouched, remains asynchronous and recovers after errors', async () => {
  const before = structuredClone(nodes), options = { shotOrder: ['s3', 's1', 's2', 's0'], nodeIds: nodes.slice(0, 15).map(n => n.id) };
  let ticks = 0;
  const timer = setInterval(() => ticks++, 1);
  let result;
  try { result = await arrangeCanvasElk(nodes, options); } finally { clearInterval(timer); }
  assert.ok(ticks > 0);
  assert.deepEqual(result, await direct(nodes, options));
  assert.deepEqual(nodes, before);
  await assert.rejects(arrangeCanvasElk(nodes, { sizes: { n0: { width: Infinity, height: 1 } } }), /无效/);
  await assert.rejects(arrangeCanvasElk(Array(101).fill(nodes[0])), /100/);
  await assert.rejects(arrangeCanvasElk(nodes, { invalid: () => {} }));
  const first = arrangeCanvasElk(nodes), second = arrangeCanvasElk(nodes);
  await assert.rejects(arrangeCanvasElk(nodes), /正在整理/);
  await Promise.all([first, second]);
  assert.equal((await arrangeCanvasElk(nodes)).engine, 'elk');
});
test('warm workers reuse isolated engines across different graphs and concurrent requests', async t => {
  const workers = [];
  class TrackedWorker extends Worker { constructor(...args) { super(...args); workers.push(this); } }
  const arrange = isolatedRunner(TrackedWorker);
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  const options = { edges: [{ source: 'n0', target: 'n1' }] };
  const initial = await Promise.all([arrange(nodes, options), arrange(nodes.slice(0, 10))]);
  assert.deepEqual(initial[0], await direct(nodes, options));
  assert.deepEqual(initial[1], await direct(nodes.slice(0, 10)));
  const ids = workers.map(worker => worker.threadId);
  for (const input of [nodes.slice(5), [], nodes]) {
    const before = structuredClone(input);
    const config = { nodeIds: input.slice(0, 3).map(node => node.id), sizes: { n5: { width: 600, height: 450 } } };
    assert.deepEqual(await arrange(input, config), await direct(input, config));
    assert.deepEqual(input, before);
  }
  assert.equal(workers.length, 2);
  assert.deepEqual(workers.map(worker => worker.threadId), ids);
});
test('timeouts/crashes retain their concurrency slot until exit; idle eviction and clone errors recover', async () => {
  const workers = [], timers = [];
  class ControlledWorker extends EventEmitter {
    constructor() { super(); workers.push(this); this.refs = 1; }
    ref() { this.refs = 1; }
    unref() { this.refs = 0; }
    postMessage(value) { structuredClone(value); }
    terminate() { this.terminating = true; return Promise.resolve(0); }
  }
  const arrange = isolatedRunner(ControlledWorker, {
    setTimeout(callback, ms) { const timer = { callback, ms, cleared: false, unref() {} }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cleared = true; },
  });
  const first = arrange(nodes), second = arrange(nodes);
  const failed = assert.rejects(first, /超时/);
  timers.find(timer => timer.ms === 30000 && !timer.cleared).callback();
  assert.equal(workers[0].terminating, true);
  workers[0].emit('message', { layout: 'late result' });
  await assert.rejects(arrange(nodes), /正在整理/);
  workers[0].emit('exit', 1); await failed;
  workers[1].emit('message', { layout: 'second' });
  assert.equal(await second, 'second'); assert.equal(workers[1].refs, 0);
  const warm = arrange(nodes);
  assert.equal(workers.length, 2); assert.equal(workers[1].refs, 1);
  assert.ok(timers.find(timer => timer.ms === 60000).cleared);
  const crashed = assert.rejects(warm, /crash/);
  workers[1].emit('error', new Error('crash')); workers[1].emit('exit', 1); await crashed;
  const next = arrange(nodes);
  workers[2].emit('message', { layout: 'recovered' }); assert.equal(await next, 'recovered');
  timers.findLast(timer => timer.ms === 60000 && !timer.cleared).callback();
  assert.equal(workers[2].terminating, true); workers[2].emit('exit', 0);
  const invalid = assert.rejects(arrange(nodes, { invalid: () => {} }));
  workers[3].emit('exit', 1); await invalid;
  const recovered = arrange(nodes);
  workers[4].emit('message', { layout: 'fresh' }); assert.equal(await recovered, 'fresh');
  const unexpected = assert.rejects(arrange(nodes), /已退出/);
  workers[4].emit('exit', 0); await unexpected;
});

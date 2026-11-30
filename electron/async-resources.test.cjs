const test = require('node:test');
const assert = require('node:assert/strict');
const { trackAsync } = require('./async-resources.cjs');
test('资源清理等待真实异步收尾，包括前一操作触发的后续操作', async () => {
  let release, finished = false;
  const gate = new Promise(resolve => { release = resolve; });
  const resource = { async first() { await gate; void this.last(); }, async last() { await new Promise(resolve => setImmediate(resolve)); finished = true; }, read() { return 3; } };
  const wait = trackAsync(resource, ['first', 'last', 'read']);
  void resource.first();
  let settled = false;
  const closing = wait().then(() => { settled = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false); assert.equal(resource.read(), 3);
  release(); await closing; assert.equal(finished, true);
});
test('追踪不改变调用方接收的异步失败或同步错误', async () => {
  const failure = new Error('controlled');
  const resource = { async operation() { throw failure; }, sync() { throw failure; } };
  const wait = trackAsync(resource, ['operation', 'sync']);
  await assert.rejects(resource.operation(), error => error === failure);
  assert.throws(() => resource.sync(), error => error === failure);
  await wait();
});

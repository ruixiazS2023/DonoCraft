const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createRefreshQueue, workspacePollDelay } = require('../app/lib/refresh-queue.ts');
const tick = () => new Promise(resolve => setImmediate(resolve));
test('overlapping requests share one read and await the mutation trailing read', async () => {
  const release = []; let reads = 0, active = 0, max = 0;
  const refresh = createRefreshQueue(async () => { reads++; max = Math.max(max, ++active); await new Promise(resolve => release.push(resolve)); active--; }, () => 'a');
  const first = refresh(); await tick();
  const second = refresh(); assert.equal(first, second); refresh();
  release.shift()(); await tick(); assert.equal(reads, 2); assert.equal(max, 1);
  release.shift()(); await first; assert.equal(reads, 2);
});
test('a new project is not blocked by an old request; errors permit retry', async () => {
  let key = 'a', reads = 0, release;
  const refresh = createRefreshQueue(async () => { reads++; if (key === 'a') await new Promise(resolve => { release = resolve; }); }, () => key);
  const old = refresh(); await tick(); refresh(); key = 'b'; await refresh();
  release(); await old; assert.equal(reads, 2);
  let fail = true;
  const retry = createRefreshQueue(async () => { if (fail) throw Error('offline'); }, () => key);
  await assert.rejects(retry(), /offline/); fail = false; await retry();
  assert.equal(workspacePollDelay(true, false), 1800);
  assert.ok(workspacePollDelay(false, false) > workspacePollDelay(true, false));
  assert.ok(workspacePollDelay(true, true) > workspacePollDelay(false, false));
});

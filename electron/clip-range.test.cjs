const { test } = require('node:test');
const assert = require('node:assert/strict');
const { clipRange } = require('../shared/clip-range.cjs');
test('裁切覆盖默认请求区间，恢复默认遵守原请求，拒绝空、越界与非有限区间', () => {
  assert.deepEqual(clipRange(8.5, 8), { startSeconds: 0, endSeconds: 8, playbackDuration: 8 });
  assert.deepEqual(clipRange(8.5, 8, { startSeconds: 2, endSeconds: 8.25 }), { startSeconds: 2, endSeconds: 8.25, playbackDuration: 6.25 });
  assert.equal(clipRange(3, 8).playbackDuration, 3);
  for (const [startSeconds, endSeconds] of [[-1, 1], [0, 9], [1, 1], [3, 2], [NaN, 4], [0, Infinity], [0, .001]]) assert.throws(() => clipRange(8, null, { startSeconds, endSeconds }), /裁切/);
});

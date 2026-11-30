const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBufferedDraft } = require('../app/lib/buffered-draft.ts');
test('rapid input coalesces serialization, continuous typing has a bounded flush window', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const written = [], status = [];
  const draft = createBufferedDraft(value => written.push(JSON.stringify(value)), ok => status.push(ok));
  for (let i = 0; i < 100; i++) draft.save({ text: String(i) }, true);
  assert.equal(written.length, 0); t.mock.timers.tick(300);
  assert.deepEqual(written, ['{"text":"99"}']); assert.deepEqual(status, [true]);
  draft.save({ text: 'last' }, true); assert.equal(draft.flush(), true);
  t.mock.timers.tick(300); assert.equal(written.length, 2);
});
test('failed flush keeps the latest snapshot and can block navigation until retry', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let failing = true; const written = [], status = [];
  const draft = createBufferedDraft(value => { if (failing) throw Error('disk'); written.push(value); }, ok => status.push(ok));
  draft.save('before', true); assert.equal(draft.flush(), false);
  draft.save('latest', true); failing = false; assert.equal(draft.flush(), true);
  assert.deepEqual(written, ['latest']); assert.deepEqual(status, [false, true]);
  draft.save('metadata'); assert.deepEqual(written, ['latest', 'metadata']);
  t.mock.timers.tick(300); assert.equal(written.length, 2);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reuseRecords, jobVersionLabel, pageStart } = require('../app/lib/list-snapshots.ts');
test('unchanged rows survive one task progress update, insertion, deletion and reordering', () => {
  const previous = [{ id: 'a', progress: 0 }, { id: 'b', progress: 1 }];
  assert.equal(reuseRecords(previous, structuredClone(previous)), previous);
  const next = reuseRecords(previous, [{ id: 'a', progress: .5 }, { id: 'b', progress: 1 }]);
  assert.notEqual(next[0], previous[0]); assert.equal(next[1], previous[1]);
  assert.deepEqual(reuseRecords(next, [next[1], { id: 'c', progress: 0 }]), [next[1], { id: 'c', progress: 0 }]);
  assert.deepEqual(reuseRecords(next, []), []);
});
test('cached numbering preserves mixed shot/kind order and updates on new snapshots', () => {
  const jobs = Array.from({ length: 500 }, (_, i) => ({ id: String(i), shot: `S${i % 5}`, kind: i % 2 ? 'image' : 'video' }));
  for (const job of jobs) {
    const expected = jobs.filter(item => item.shot === job.shot && item.kind === job.kind).reverse().findIndex(item => item.id === job.id) + 1;
    assert.equal(jobVersionLabel(job, jobs), `V${expected}`);
  }
  const old = jobs.at(-1), updated = [...jobs, { ...old, id: 'older-import' }];
  assert.equal(jobVersionLabel(old, updated), 'V2');
  assert.equal(jobVersionLabel({ id: 'absent' }, jobs), 'V0');
});
test('pagination retains its first row when earlier records arrive, and handles deletion', () => {
  const items = Array.from({ length: 105 }, (_, i) => ({ id: String(i) }));
  assert.equal(pageStart(items, '50', 50), 50);
  assert.equal(pageStart([{ id: 'new' }, ...items], '50', 50), 51);
  assert.equal(pageStart(items, 'missing', 50), 0);
  assert.equal(pageStart([], '100', 50), 0);
});

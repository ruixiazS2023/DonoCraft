const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pendingGenerationBatches, batchSummary } = require('../app/lib/agent-batch.ts');

const cost = (amount, currency = 'CNY') => ({ mode: 'estimated', amount, currency });
const flow = (id, price, scope = 'node', count = 1) => ({ id, kind: 'workflow', status: 'awaiting_confirmation', input: {
  workflow: { scope, jobs: [{ kind: 'image', candidateCount: count, provider: { cost: price } }] },
} });
const single = (id, price) => ({ id, kind: 'generate', status: 'awaiting_confirmation', input: {
  jobInput: { kind: 'image' }, provider: { cost: price },
} });

test('批量入口覆盖真实单节点流程卡，排除已提交、全图流程及导出，普通卡独立分组', () => {
  const nodes = [flow('a', cost(1)), flow('b', cost(1)), flow('c', cost(1))];
  const normal = [single('d', cost(1)), single('e', cost(1))];
  const excluded = [flow('all', cost(100), 'all'), { ...flow('submitted', cost(1)), status: 'submitted' },
    { id: 'export', kind: 'export', status: 'awaiting_confirmation' }];
  assert.deepEqual(pendingGenerationBatches([...nodes, ...normal, ...excluded]), [normal, nodes]);
  assert.deepEqual(pendingGenerationBatches([nodes[0], ...excluded]), []);
});

test('批量费用不混合币种、不把未知当免费，候选数和预算阻断保持完整', () => {
  const summary = batchSummary([flow('a', cost(6), 'node', 3), flow('b', cost(2, 'USD')),
    flow('c', { mode: 'unknown', amount: null, currency: null })]);
  assert.equal(summary.generations, 5);
  assert.equal(summary.cost, '预计 ¥6 + $2；1 项费用未知 · 以供应商账单为准');
  assert.equal(summary.blocked, false);
  assert.equal(batchSummary([single('a', { ...cost(6), details: { blocked: true } }), single('b', cost(2))]).blocked, true);
  assert.equal(batchSummary([single('a', { mode: 'none' })]).cost, '无接口费用');
});

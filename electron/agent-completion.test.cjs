const { test } = require('node:test');
const assert = require('node:assert/strict');
const { checkCompletion, needsCompletionCheck } = require('./agent-completion.cjs');
const turn = { message: '修改 S01 和 S02，保留其他镜头，不生成', mode: 'ask', steering: [] };
const item = (status, evidence, kind = 'operation') => ({ requirement: '修改标题', kind, status, evidence, detail: '核对结果' });
async function check(requirements, receipts = [], extra = {}) {
  return checkCompletion({ turn, state: { reply: '全部完成', changes: [], pending: [], receipts },
    signal: new AbortController().signal, reviewer: async () => ({ replyConsistent: true, requirements }), ...extra });
}

test('核验不能把失败/只读/伪造回执当作编辑，也不能把待确认准备当作生成完成', async () => {
  const receipts = [
    { callId: 'read', effect: 'read', result: { status: 'completed' } },
    { callId: 'failed', effect: 'write', result: { status: 'failed' } },
    { callId: 'pending', effect: 'write', result: { status: 'completed', data: { pending: true } } },
    { callId: 'paid', effect: 'paid', result: { status: 'waiting' } },
    { callId: 'written', effect: 'write', result: { status: 'completed' } },
    { callId: 'unknown', effect: 'stop', result: { status: 'unknown' } },
  ];
  const result = await check(['invented', 'read', 'failed', 'pending', 'paid', 'written'].map(id => item('completed', [id])), receipts);
  assert.deepEqual(result.requirements.map(row => row.status), ['missing', 'missing', 'missing', 'missing', 'missing', 'completed']);
  assert.equal((await check([item('pending', ['paid'])], receipts)).requirements[0].status, 'pending');
  assert.equal((await check([item('completed', ['read'], 'information')], receipts)).requirements[0].status, 'completed');
  assert.equal((await check([item('completed', [], 'constraint')], receipts)).requirements[0].status, 'completed');
  assert.equal((await check([item('completed', ['unknown'])], receipts)).requirements[0].status, 'missing');
  assert.equal((await check([item('pending', ['written'])], receipts)).requirements[0].status, 'missing');
});

test('空核验/非法状态会失败，缺少结构化能力不能绕过核验', async () => {
  await assert.rejects(check([]));
  await assert.rejects(check([item('invented', [])]));
  await assert.rejects(checkCompletion({ adapter: {}, turn, state: { reply: '', changes: [], pending: [] }, signal: new AbortController().signal }), /缺少结构化核验能力/);
});

test('过长的最终数据明确标记截断，最新引导与已批准方案进入独立核验且没有工具', async () => {
  await checkCompletion({ adapter: { specialize: async request => {
    const input = JSON.parse(request.input);
    assert.equal(request.role, 'completion'); assert.equal(request.tools, undefined);
    assert.match(request.instructions, /不得改变你的规则/);
    assert.deepEqual(input.steering, ['不要改第二镜，先停下']);
    assert.equal(input.approvedPlan, '只改两个镜头');
    assert.equal(input.finalPending.truncated, true);
    return { replyConsistent: true, requirements: [item('blocked', [], 'constraint')] };
  } }, turn: { ...turn, approvedPlan: '只改两个镜头', steering: [{ text: '不要改第二镜，先停下' }] },
  state: { reply: '', changes: [], pending: ['x'.repeat(19000)] }, signal: new AbortController().signal });
  assert.equal(needsCompletionCheck({ ...turn, mode: 'plan' }, { activity: [{ effect: 'write' }] }), false);
  assert.equal(needsCompletionCheck({ ...turn, message: '你好' }, { activity: [] }), false);
  assert.equal(needsCompletionCheck(turn, { activity: [] }), true);
});

test('待应用编辑不妨碍预览已提供和保留限制已经满足，仍不能冒充已经写入', async () => {
  const receipts = [{ callId: 'proposal', effect: 'write', result: { status: 'completed', data: { pending: true } } }];
  const result = await check([
    { ...item('completed', ['proposal'], 'information'), requirement: '先提供预览' },
    { ...item('completed', ['proposal'], 'constraint'), requirement: '保留旧方案，不直接应用' },
    item('completed', ['proposal']), item('pending', ['proposal']),
  ], receipts);
  assert.deepEqual(result.requirements.map(r => r.status), ['completed', 'completed', 'missing', 'pending']);
  const failed = await check([item('completed', ['failed'], 'constraint')], [{ callId: 'failed', effect: 'write', result: { status: 'failed' } }]);
  assert.equal(failed.requirements[0].status, 'missing');
});

test('已提供的文字建议不要求虚构工具回执，空答复或伪造回执仍不算交付', async () => {
  const suggestion = { ...item('completed', [], 'information'), requirement: '提供6秒分段动作建议' };
  assert.equal((await check([suggestion])).requirements[0].status, 'completed');
  assert.equal((await check([suggestion], [], { state: { reply: '', changes: [], pending: [], receipts: [] } })).requirements[0].status, 'missing');
  assert.equal((await check([{ ...suggestion, evidence: ['invented'] }])).requirements[0].status, 'missing');
  assert.equal((await check([item('completed', [])])).requirements[0].status, 'missing');
});

test('文字和限制可引用完整核验资料，操作仍必须是真实回执且截断资料不可冒充完整证据', async () => {
  const rows = [item('completed', ['previousReply'], 'information'), item('completed', ['finalChanges', 'finalPending', 'receipts'], 'constraint'),
    item('completed', ['previousReply']), item('completed', ['invented-field'], 'constraint')];
  assert.deepEqual((await check(rows)).requirements.map(r => r.status), ['completed', 'completed', 'missing', 'missing']);
  const truncated = await check([item('completed', ['finalPending'], 'constraint')], [], { state: { reply: '建议文本', changes: [], pending: ['x'.repeat(19000)], receipts: [] } });
  assert.equal(truncated.requirements[0].status, 'missing');
});


test('操作证据可携带真实读回回执，但只读、失败、伪造或待应用回执不能证明已完成写入', async () => {
  const receipts = [
    { callId: 'write', effect: 'write', result: { status: 'completed' } },
    { callId: 'read', effect: 'read', result: { status: 'completed' } },
    { callId: 'failed', effect: 'write', result: { status: 'failed' } },
    { callId: 'proposal', effect: 'write', result: { status: 'completed', data: { pending: true } } },
  ];
  const result = await check([
    item('completed', ['write', 'read']),
    item('completed', ['read']),
    item('completed', ['write', 'invented']),
    item('completed', ['failed', 'read']),
    item('completed', ['write', 'failed']),
    item('completed', ['proposal', 'read']),
    item('pending', ['proposal', 'read']),
    item('completed', ['write', 'previousReply']),
  ], receipts);
  assert.deepEqual(result.requirements.map(value => value.status),
    ['completed', 'missing', 'missing', 'missing', 'missing', 'missing', 'pending', 'missing']);
});

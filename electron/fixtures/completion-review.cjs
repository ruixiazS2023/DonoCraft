// Controlled success/blocker reviewer for tests whose subject is another subsystem.
// Completion-specific tests use the real reviewer with explicit model outputs.
module.exports = async ({ input }) => {
  const { receipts } = JSON.parse(input);
  const successful = receipts.filter(item => ['completed', 'waiting'].includes(item.result.status) && ['write', 'paid', 'prepare', 'stop'].includes(item.effect));
  return { replyConsistent: true, requirements: [{ requirement: '受控夹具中的操作', kind: successful.length ? 'operation' : 'constraint',
    status: successful.some(item => item.result.status === 'waiting' || item.result.data?.pending) ? 'pending' : 'completed',
    evidence: successful.map(item => item.callId),
    detail: '受控夹具回执；不代表真实模型语义核验。' }] };
};

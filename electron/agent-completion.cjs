const { z } = require('zod');
const { COMPLETION_CHECK_INSTRUCTIONS } = require('./prompts/index.cjs');

const completionSchema = z.object({ replyConsistent: z.boolean(), requirements: z.array(z.object({
  requirement: z.string().min(1).max(240),
  kind: z.enum(['operation', 'information', 'constraint']),
  status: z.enum(['completed', 'pending', 'blocked', 'missing']),
  evidence: z.array(z.string().min(1).max(64)).max(40),
  detail: z.string().min(1).max(400),
})).min(1).max(20) });

const action = item => ['write', 'paid', 'prepare', 'stop'].includes(item.effect);
const needsCompletionCheck = (turn, state) => turn.mode !== 'plan' && (state.activity.some(action)
  || (/(修改|改成|补齐|配置|新建|导入|设置|生成|导出)/.test(turn.message)
    && !/怎么|如何|能否|可以吗/.test(turn.message)));

async function modelCompletionReviewer({ adapter, ...request }) {
  if (typeof adapter.specialize !== 'function') throw new Error('模型适配器缺少结构化核验能力');
  return adapter.specialize({ ...request, name: 'Dono 完成核验', role: 'completion', instructions: COMPLETION_CHECK_INSTRUCTIONS, schema: completionSchema });
}

// Keep the same source material and tool evidence the selected model already saw.
// A clipped source is explicitly incomplete, never silently treated as proof.
function bounded(value, limit) {
  if (value === undefined) return null;
  const text = JSON.stringify(value);
  return text.length <= limit ? value : { truncated: true, characters: text.length, preview: text.slice(0, limit) };
}

async function checkCompletion({ adapter, turn, state, signal, onUsage, reviewer = modelCompletionReviewer, currentWorkspace }) {
  const receipts = state.receipts || [];
  const material = { request: turn.message, mode: turn.mode, approvedPlan: turn.approvedPlan || null,
    continuation: bounded(turn.continuationText || '', 8000), steering: turn.steering.map(({ text }) => text),
    previousReply: state.reply, currentWorkspace: bounded(currentWorkspace || {}, 18000),
    finalChanges: bounded(state.changes, 18000), finalPending: bounded(state.pending, 18000),
    receipts: receipts.map(item => ({ callId: item.callId, tool: item.tool, effect: item.effect,
      args: bounded(item.args, 1600), result: bounded(item.result, 2400) })) };
  const input = JSON.stringify(material);
  const controller = new AbortController();
  const combined = AbortSignal.any([signal, controller.signal]);
  let timer, onAbort;
  try {
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(new Error('完成核验停止或超时'));
      combined.addEventListener('abort', onAbort, { once: true });
    });
    combined.throwIfAborted();
    timer = setTimeout(() => controller.abort(), 30000);
    const report = completionSchema.parse(await Promise.race([reviewer({ adapter, input, signal: combined, onUsage }), aborted]));
    combined.throwIfAborted();
    const byId = new Map(receipts.map(item => [item.callId, item]));
    for (const item of report.requirements) {
      if (!['completed', 'pending'].includes(item.status)) continue;
      const evidence = item.evidence.map(id => byId.get(id));
      const sourceEvidence = id => item.kind !== 'operation'
        && ['previousReply', 'currentWorkspace', 'finalChanges', 'finalPending', 'receipts'].includes(id)
        && material[id] != null && material[id].truncated !== true
        && (typeof material[id] !== 'string' || Boolean(material[id].trim()));
      const hasAction = evidence.some(receipt => receipt && action(receipt));
      const valid = (item.kind === 'operation' ? hasAction : item.kind === 'constraint' || Boolean(state.reply?.trim()) || evidence.length > 0)
        && evidence.every((receipt, index) => sourceEvidence(item.evidence[index]) || (receipt
          && ['completed', 'waiting'].includes(receipt.result.status)));
      const held = evidence.some(receipt => receipt?.result.status === 'waiting' || receipt?.result.data?.pending === true);
      if (!valid || (item.kind === 'operation' && held && item.status === 'completed') || (!held && item.status === 'pending')) {
        item.status = 'missing';
        item.detail = '完成声明缺少有效操作证据，或把待应用/待确认当作已完成；需要核对真实结果。';
      }
    }
    return report;
  } finally {
    clearTimeout(timer);
    combined.removeEventListener('abort', onAbort);
  }
}

function completionSummary(report) {
  const labels = { completed: '已完成', pending: '待应用或确认', blocked: '受阻', missing: '未完成' };
  return `逐项核对：\n${report.requirements.map(item => `- ${labels[item.status]}：${item.requirement}。${item.detail}`).join('\n')}`;
}

module.exports = { checkCompletion, completionSchema, modelCompletionReviewer, needsCompletionCheck, completionSummary };

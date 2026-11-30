import type { AgentCard, AgentConfirmationCard, AgentWorkflowCard, GenerationCost, GenerationKind } from './desktop-bridge';

export type AgentBatchCard = AgentCard | AgentWorkflowCard;

export function pendingGenerationBatches(cards: AgentConfirmationCard[]): AgentBatchCard[][] {
  return [
    cards.filter((card): card is AgentCard => (card.kind === 'generate' || card.kind === 'revise') && card.status === 'awaiting_confirmation'),
    cards.filter((card): card is AgentWorkflowCard => card.kind === 'workflow' && card.input.workflow.scope === 'node' && card.status === 'awaiting_confirmation'),
  ].filter(group => group.length > 1);
}

export function batchSummary(cards: AgentBatchCard[]) {
  const jobs = cards.flatMap<{ kind: GenerationKind; candidateCount?: number; provider: { cost: GenerationCost } }>(card => card.kind === 'workflow' ? card.input.workflow.jobs : [{
    kind: card.input.jobInput.kind, candidateCount: 1, provider: card.input.provider,
  }]);
  const kinds = [...new Set(jobs.map(job => ({ image: '图片', video: '视频', audio: '配音' }[job.kind])))];
  const amounts = new Map<string, number>();
  let unknown = 0;
  for (const { provider: { cost } } of jobs) {
    if (cost.mode === 'estimated' && cost.amount != null && cost.currency) amounts.set(cost.currency, (amounts.get(cost.currency) || 0) + cost.amount);
    else if (cost.mode !== 'none') unknown++;
  }
  const totals = [...amounts].map(([currency, amount]) => `${currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : ''}${amount.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}${['CNY', 'USD'].includes(currency) ? '' : ` ${currency}`}`);
  return {
    generations: jobs.reduce((sum, job) => sum + (job.candidateCount || 1), 0),
    kind: kinds.length === 1 ? kinds[0] : '生成',
    cost: [totals.length ? `预计 ${totals.join(' + ')}` : '', unknown ? `${unknown} 项费用未知 · 以供应商账单为准` : ''].filter(Boolean).join('；') || '无接口费用',
    blocked: jobs.some(job => job.provider.cost.details?.blocked),
  };
}

export function batchCardLabel(card: AgentBatchCard) {
  if (card.kind !== 'workflow') return `${card.input.shot.number} ${card.input.shot.title}`;
  const prepared = card.input.workflow;
  return prepared.scope === 'node' ? prepared.nodes.find(node => node.id === prepared.nodeId)?.label || card.input.scope : card.input.scope;
}

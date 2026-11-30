import type { GenerationProviderInfo } from './desktop-bridge';

export function providerCostLabel(provider?: Pick<GenerationProviderInfo, 'cost'>) {
  if (!provider) return '费用未知';
  if (provider.cost.mode === 'none') return '本地演示 · 不生成媒体 · 无接口费用';
  if (provider.cost.mode === 'estimated') return `预计 ${provider.cost.currency === 'CNY' ? '¥' : provider.cost.currency === 'USD' ? '$' : ''}${provider.cost.amount!.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 })}${!['CNY', 'USD'].includes(provider.cost.currency || '') ? ` ${provider.cost.currency}` : ''}`;
  return '费用未知 · 以供应商账单为准';
}

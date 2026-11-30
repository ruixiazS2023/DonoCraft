const { GenerationProviderError } = require('./generation-provider.cjs');

const PRICE_SOURCE = 'https://docs.volcengine.com/docs/ark/model-pricing?lang=zh';
const CHECKED_AT = '2026-10-04';
const DEFAULT_BILLING = Object.freeze({ resolution: '720p', generateAudio: true, mode: 'automatic', unit: 'million_tokens',
  unitPrice: null, currency: 'CNY', maxAmount: null, model: '', durationSeconds: null });
// Online list prices, without reference video. Account discounts are not assumed.
const RATES = {
  'doubao-seedance-2-0-260128': { '720p': 46, '1080p': 51 },
  'doubao-seedance-2-0-fast-260128': { '720p': 37 },
  'doubao-seedance-2-5-260628': { '720p': 70, '1080p': 77 },
};

function normalizeVideoBilling(value) {
  if (value == null) return { ...DEFAULT_BILLING };
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('视频计价配置无效');
  const result = { ...DEFAULT_BILLING, ...value };
  if (typeof result.generateAudio !== 'boolean' || !['480p', '720p', '768p', '1080p', '2k', '4k'].includes(result.resolution) || !['automatic', 'manual'].includes(result.mode) ||
      !['million_tokens', 'second', 'task'].includes(result.unit) || !['CNY', 'USD'].includes(result.currency) ||
      (result.unitPrice !== null && (!Number.isFinite(result.unitPrice) || result.unitPrice <= 0 || result.unitPrice > 1000000)) ||
      (result.maxAmount !== null && (!Number.isFinite(result.maxAmount) || result.maxAmount <= 0 || result.maxAmount > 1000000)) ||
      (result.mode === 'manual' && result.unitPrice === null) ||
      (result.durationSeconds !== null && (!Number.isInteger(result.durationSeconds) || result.durationSeconds < 2 || result.durationSeconds > 30)) ||
      typeof result.model !== 'string' || result.model.length > 200 || /[\u0000-\u001f\u007f]/.test(result.model)) {
    throw new Error('请检查视频单价、币种和单次预算，金额必须大于 0');
  }
  return { resolution: result.resolution, generateAudio: result.generateAudio, mode: result.mode, unit: result.unit, unitPrice: result.unitPrice,
    currency: result.mode === 'automatic' ? 'CNY' : result.currency, maxAmount: result.maxAmount, model: result.model.trim(), durationSeconds: result.durationSeconds };
}

function dimensions(resolution, ratio) {
  if (!['720p', '1080p'].includes(resolution)) return null;
  const landscape = resolution === '1080p' ? [1920, 1080] : [1280, 720];
  if (ratio === '16:9') return landscape;
  if (ratio === '9:16') return [...landscape].reverse();
  return null;
}

function estimateVideoCost({ baseUrl, model, billing }, input = {}) {
  const settings = normalizeVideoBilling(billing);
  const taskModel = input.model || model;
  const resolution = input.resolution || settings.resolution;
  const pixels = dimensions(resolution, input.aspectRatio);
  const seconds = input.durationSeconds;
  const official = new URL(baseUrl).origin === 'https://ark.cn-beijing.volces.com' &&
    new URL(baseUrl).pathname.replace(/\/$/, '') === '/api/v3';
  let unitPrice = settings.mode === 'manual' && settings.model === taskModel ? settings.unitPrice : null;
  if (settings.mode === 'automatic' && official) unitPrice = RATES[taskModel]?.[resolution] ?? null;
  const unit = settings.mode === 'automatic' ? 'million_tokens' : settings.unit;
  const details = {
    resolution, model: taskModel, unit, unitPrice, budgetLimit: settings.maxAmount,
    budgetCurrency: settings.currency, blocked: false,
    basis: settings.mode === 'automatic' ? (official ? '火山方舟在线推理刊例价 · 输入不含视频' : '当前接口尚未接入官方计价') : '自定义单价 · 仅适用于所配置模型',
    ...(settings.mode === 'automatic' && official ? { sourceUrl: PRICE_SOURCE, checkedAt: CHECKED_AT } : {}),
    notice: '仅估算本次视频生成；不含 Dono 对话费用，不抵扣套餐、赠送额度或账户折扣。实际扣费以供应商账单为准。',
  };
  const unknown = reason => {
    details.reason = reason;
    details.blocked = settings.maxAmount !== null;
    return { mode: 'unknown', amount: null, currency: null, details };
  };
  if (require('../shared/video-reference-inputs.cjs').videoReferencesFor(input).length) { details.basis='视频输入计价待核实';details.unitPrice=null;delete details.sourceUrl;delete details.checkedAt;return unknown('视频输入的计价可能包含参考视频费用，当前未核实；请核对供应商价格后确认，不能使用无视频输入的估价'); }
  if (input.generateAudio===false && (settings.mode==='automatic'||settings.generateAudio!==false) || input.generateAudio!==false && settings.mode==='manual' && settings.generateAudio===false) return unknown('当前单价与原生声音规格不匹配，请填写匹配单价');
  if (unitPrice === null) return unknown('当前接口或模型没有可用单价，请在模型配置中填写自定义计价');
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 30) return unknown('等待有效的视频时长');
  if (unit !== 'second' && !pixels) return unknown('当前画幅的输出像素尚未核实，无法估算 Token 费用');
  if ((input.mediaInputs || []).some(item => item.kind !== 'image')) return unknown('含视频参考的计价规则尚未接入');
  const [width, height] = pixels || [null, null];
  const fps = 24;
  const estimatedTokens = pixels ? Math.ceil(seconds * width * height * fps / 1024) : null;
  const amount = Math.ceil((unit === 'second' ? seconds * unitPrice : estimatedTokens * unitPrice / 1000000) * 1000000 - 1e-9) / 1000000;
  if (!Number.isFinite(amount) || amount > 1000000) return unknown('本次费用估算超出支持范围');
  Object.assign(details, { width, height, fps, estimatedTokens,
    formula: unit === 'second' ? `${seconds} 秒 × ${unitPrice} ${settings.currency}/秒`
      : `${width} × ${height} × ${fps} fps × ${seconds} 秒 ÷ 1024 ≈ ${estimatedTokens} Token；${unitPrice} ${settings.currency}/百万 Token`,
    blocked: settings.maxAmount !== null && amount > settings.maxAmount });
  if (details.blocked) details.reason = '预计费用超过单次预算，请缩短时长、调整规格或修改预算';
  return { mode: 'estimated', amount, currency: settings.currency, details };
}

function assertCostWithinBudget(cost) {
  if (cost?.details?.blocked) throw new GenerationProviderError('quota', cost.details.reason || '本次生成无法满足预算', { retryable: false });
}

function videoUsageCost(task, estimate) {
  const completionTokens = task.usage?.completion_tokens;
  const validTokens = Number.isSafeInteger(completionTokens) && completionTokens >= 0 && completionTokens <= 100000000000;
  const details = estimate?.details;
  const duration = task.duration;
  const measurable = details?.unit === 'second' ? Number.isFinite(duration) && duration > 0 && duration <= 300 : validTokens;
  const sameModel = !task.model || task.model === details?.model;
  const sameResolution = !task.resolution || task.resolution === details?.resolution;
  const canCalculate = estimate?.mode === 'estimated' && measurable && sameModel && sameResolution;
  const amount = canCalculate ? Math.round((details.unit === 'second' ? duration * details.unitPrice
    : completionTokens * details.unitPrice / 1000000) * 1000000) / 1000000 : null;
  return { mode: amount !== null && amount <= 1000000 ? 'calculated' : 'unavailable',
    amount: amount !== null && amount <= 1000000 ? amount : null,
    currency: canCalculate ? estimate.currency : null,
    completionTokens: validTokens ? completionTokens : null,
    basis: details?.basis || '供应商未提供可核算的计价信息',
    notice: '按供应商返回用量和提交时单价核算，不代表最终账单。' };
}

module.exports = { DEFAULT_BILLING, normalizeVideoBilling, estimateVideoCost, assertCostWithinBudget, videoUsageCost };

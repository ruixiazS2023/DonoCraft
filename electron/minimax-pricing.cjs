const { normalizeVideoBilling } = require('./video-pricing.cjs');

const CHECKED_AT = '2026-10-09';
const REGIONS = {
  CNY: { sourceUrl: 'https://platform.minimaxi.com/docs/guides/pricing-paygo',
    h3: { '768p': 0.5, '2k': 0.8 }, max: { '480p': 0.33, '768p': 0.5 },
    image: 0.2, maxImage: 0.5, legacy: [2, 4, 3.5], fast: [1.35, 2.25, 2.31], hd: 3.5, turbo: 2 },
  USD: { sourceUrl: 'https://platform.minimax.io/docs/guides/pricing-paygo',
    h3: { '768p': 0.08, '2k': 0.13 }, max: { '480p': 0.05, '768p': 0.08 },
    image: 0.04, maxImage: 0.074, legacy: [0.28, 0.56, 0.49], fast: [0.19, 0.32, 0.33], hd: 1, turbo: 0.6 },
};
const roundUp = value => Math.ceil(value * 1e6 - 1e-9) / 1e6;

function officialRegion(baseUrl) {
  try {
    const url = new URL(baseUrl);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/v1') return null;
    if (['api.minimax.cn', 'api.minimaxi.com'].includes(url.hostname)) return 'CNY';
    return url.hostname === 'api.minimax.io' ? 'USD' : null;
  } catch { return null; }
}

function estimateMiniMaxVideoCost({ baseUrl, model, billing }, input) {
  const settings = normalizeVideoBilling(billing || { resolution: '768p' });
  const taskModel = input.model || model, resolution = input.resolution || settings.resolution;
  const automatic = settings.mode === 'automatic', region = officialRegion(baseUrl);
  const currency = automatic ? region : settings.currency, rates = REGIONS[region];
  const details = { model: taskModel, resolution, unit: settings.unit, unitPrice: null,
    budgetLimit: settings.maxAmount, budgetCurrency: settings.currency, blocked: false,
    basis: automatic ? 'MiniMax 官方按量刊例价' : 'MiniMax 自定义单价 · 当前模型与规格',
    ...(automatic && rates ? { sourceUrl: rates.sourceUrl, checkedAt: CHECKED_AT } : {}),
    notice: '不含 Dono 对话费用，不抵扣套餐、赠送额度或账户折扣，实际费用以 MiniMax 账单为准。' };
  const unknown = reason => ({ mode: 'unknown', amount: null, currency: null,
    details: { ...details, blocked: settings.maxAmount !== null, reason } });
  if(require('../shared/video-reference-inputs.cjs').videoReferencesFor(input).length){details.basis='MiniMax 视频输入计价待核实';delete details.sourceUrl;delete details.checkedAt;return unknown('视频输入含额外参考视频费用，当前尚未核实，请核对供应商价格后确认');}
  let outputAmount, imageAmount = 0;
  if (automatic) {
    if (!rates) return unknown('当前地址不是已核实的 MiniMax 官方接口，请填写自定义单价');
    if ((input.mediaInputs || []).some(media => media.kind !== 'image')) return unknown('当前未接入视频参考的计价');
    const h3 = ['MiniMax-H3', 'MiniMax-H3-Max'].includes(taskModel);
    if (h3) {
      const max = taskModel === 'MiniMax-H3-Max';
      details.unit = 'second';
      details.unitPrice = (max ? rates.max : rates.h3)[resolution] ?? null;
      const images = (input.assetRefs || []).filter(ref => ref.image).length + (input.mediaInputs || []).length;
      const pending = (input.pendingImageRoles || []).length;
      const extraImages = Math.max(0, images + pending - (max ? 2 : 5));
      imageAmount = roundUp(extraImages * (max ? rates.maxImage : rates.image));
      details.formula = `${input.durationSeconds} 秒 × ${details.unitPrice} ${currency}/秒 + ${extraImages} 张超额图片 × ${max ? rates.maxImage : rates.image} ${currency}/张`;
      outputAmount = details.unitPrice === null ? null : input.durationSeconds * details.unitPrice;
    } else {
      const index = resolution === '768p' ? ({ 6: 0, 10: 1 }[input.durationSeconds]) : resolution === '1080p' && input.durationSeconds === 6 ? 2 : undefined;
      const prices = taskModel === 'MiniMax-Hailuo-2.3-Fast' ? rates.fast
        : ['MiniMax-Hailuo-2.3', 'MiniMax-Hailuo-02'].includes(taskModel) ? rates.legacy : null;
      details.unit = 'task';
      details.unitPrice = prices?.[index] ?? null;
      outputAmount = details.unitPrice;
      details.formula = `1 次 × ${details.unitPrice} ${currency}`;
    }
  } else {
    if (settings.model !== taskModel || resolution !== settings.resolution || !['task', 'second'].includes(settings.unit)
      || (settings.unit === 'task' && settings.durationSeconds !== input.durationSeconds)) {
      return unknown('自定义单价与当前模型、分辨率或时长不匹配，请重新配置');
    }
    details.unitPrice = settings.unitPrice;
    outputAmount = settings.unitPrice * (settings.unit === 'task' ? 1 : input.durationSeconds);
    details.formula = settings.unit === 'task' ? `1 次 × ${settings.unitPrice} ${currency}` : `${input.durationSeconds} 秒 × ${settings.unitPrice} ${currency}/秒`;
    details.notice += '自定义单价应包含输入素材等附加费用。';
  }
  if (outputAmount === null || !Number.isFinite(outputAmount) || outputAmount <= 0) return unknown('当前模型与规格没有已核实的单价');
  const amount = roundUp(outputAmount + imageAmount);
  const wrongCurrency = settings.maxAmount !== null && currency !== settings.currency;
  details.blocked = wrongCurrency || (settings.maxAmount !== null && amount > settings.maxAmount);
  if (details.blocked) details.reason = wrongCurrency ? '官方报价币种与预算不一致，请使用相同币种的自定义计价设置预算' : '预计费用超过单次预算';
  return { mode: 'estimated', amount, currency, details };
}

function estimateMiniMaxAudioCost({ baseUrl, model }, input) {
  const region = officialRegion(baseUrl), rates = REGIONS[region], taskModel = input.model || model;
  const unitPrice = /^speech-2\.(8|6)-hd$/.test(taskModel) ? rates?.hd : /^speech-2\.(8|6)-turbo$/.test(taskModel) ? rates?.turbo : null;
  if (unitPrice == null) return { mode: 'unknown', amount: null, currency: null };
  const characters = [...input.prompt].reduce((count, char) => count + (/\p{Script=Han}/u.test(char) ? 2 : 1), 0);
  return { mode: 'estimated', amount: roundUp(characters * unitPrice / 10000), currency: region,
    details: { model: taskModel, resolution: '', unit: 'characters', unitPrice, budgetLimit: null, budgetCurrency: region, blocked: false,
      basis: 'MiniMax 官方语音合成按量刊例价', sourceUrl: rates.sourceUrl, checkedAt: CHECKED_AT,
      formula: `${characters} 计费字符 × ${unitPrice} ${region}/万字符（汉字按 2，其他字符按 1 预估）`,
      notice: '仅预估语音合成费用，不含自定义音色首次使用的设计或复刻费；不抵扣套餐、赠送额度或折扣，实际字符数及扣费以供应商账单为准。' } };
}

module.exports = { estimateMiniMaxVideoCost, estimateMiniMaxAudioCost };

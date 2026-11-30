const { normalizeVideoBilling } = require('./video-pricing.cjs');
const { normalizeWanBaseUrl } = require('../shared/video-services.cjs');
const SOURCE = 'https://help.aliyun.com/zh/model-studio/model-pricing';
const CHECKED_AT = '2026-10-17';
const RATES = {
  beijing: { name: '北京', video: { '720p': 0.6, '1080p': 1 }, image: { 'wan2.7-image': 0.2, 'wan2.7-image-pro': 0.5 } },
  singapore: { name: '新加坡', video: { '720p': 0.733924, '1080p': 1.100886 }, image: { 'wan2.7-image': 0.224826, 'wan2.7-image-pro': 0.562065 } },
};
const roundUp = amount => Math.ceil(amount * 1e6 - 1e-9) / 1e6;
function officialRegion(baseUrl) {
  try {
    const url = new URL(normalizeWanBaseUrl(baseUrl));
    if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash || url.pathname.replace(/\/$/, '') !== '/api/v1') return null;
    if (url.hostname === 'dashscope.aliyuncs.com' || /^[a-z0-9][a-z0-9-]{0,63}\.cn-beijing\.maas\.aliyuncs\.com$/.test(url.hostname)) return 'beijing';
    if (url.hostname === 'dashscope-intl.aliyuncs.com' || /^[a-z0-9][a-z0-9-]{0,63}\.ap-southeast-1\.maas\.aliyuncs\.com$/.test(url.hostname)) return 'singapore';
  } catch {}
  return null;
}
function detailsFor(baseUrl, model, resolution, settings) {
  const region = officialRegion(baseUrl), rates = RATES[region];
  return { model, resolution, unit: resolution ? 'second' : 'task', unitPrice: null,
    budgetLimit: settings?.maxAmount ?? null, budgetCurrency: settings?.currency || 'CNY', blocked: false,
    basis: rates ? `阿里云万相${rates.name}官方按量刊例价` : '当前万相地址的官方价格未核实',
    ...(rates ? { sourceUrl: SOURCE, checkedAt: CHECKED_AT } : {}),
    notice: '仅按官方原价估算，不抵扣套餐、赠送额度或账户折扣；不含 Dono 对话费用，实际扣费以阿里云账单为准。' };
}
function quote(details, amount) {
  const unknown = amount == null || !Number.isFinite(amount) || amount <= 0 || amount > 1000000;
  details.blocked = details.budgetLimit !== null && (unknown || amount > details.budgetLimit);
  if (unknown) details.reason ||= '当前地址、模型或规格没有已核实的官方价格，请核对供应商价格';
  else if (details.blocked) details.reason = '预计费用超过单次预算';
  return { mode: unknown ? 'unknown' : 'estimated', amount: unknown ? null : roundUp(amount), currency: unknown ? null : 'CNY', details };
}
function estimateWanImageCost({ baseUrl, model }, input = {}) {
  const taskModel = input.model || model, details = detailsFor(baseUrl, taskModel, '');
  details.unitPrice = RATES[officialRegion(baseUrl)]?.image[taskModel] ?? null;
  if (details.unitPrice !== null) details.formula = `1 张 × ${details.unitPrice} CNY/张（仅输出计费）`;
  return quote(details, details.unitPrice);
}
function estimateWanVideoCost({ baseUrl, model, billing }, input = {}) {
  const settings = normalizeVideoBilling(billing), taskModel = input.model || model, resolution = input.resolution || settings.resolution;
  const details = detailsFor(baseUrl, taskModel, resolution, settings);
  const unknown = reason => { details.reason = reason; return quote(details, null); };
  if (!['wan2.6-t2v', 'wan2.6-i2v', 'wan2.7-videoedit'].includes(taskModel)) return unknown('当前模型没有已核实的万相单价');
  const outputSeconds = input.durationSeconds;
  if (!Number.isInteger(outputSeconds) || outputSeconds < 2 || outputSeconds > 15) return unknown('等待有效的视频时长');
  if (input.generateAudio === false) return unknown('当前已核实的万相模型为有声规格，请核对模型与声音设置');
  const videos = require('../shared/video-reference-inputs.cjs').videoReferencesFor(input);
  const editing = taskModel === 'wan2.7-videoedit';
  if (editing ? videos.length !== 1 || !input.videoReference : videos.length > 0) return unknown('输入视频与所选万相模型不匹配');
  const inputSeconds = editing ? input.videoReference.duration : 0;
  if (editing && (!Number.isFinite(inputSeconds) || inputSeconds < 2 || inputSeconds > 10 || outputSeconds > inputSeconds)) return unknown('视频编辑需要有效输入时长，且输出不能长于输入');
  if (settings.mode === 'manual') {
    details.basis = '阿里云万相自定义单价 · 当前模型与规格';delete details.sourceUrl;delete details.checkedAt;
    if (editing) return unknown('视频编辑自定义单价须包含输入视频费用，当前仅核实官方按量计价');
    if (settings.model !== taskModel || settings.resolution !== resolution || !['task', 'second'].includes(settings.unit) || settings.unit === 'task' && settings.durationSeconds !== outputSeconds) return unknown('自定义单价与当前模型、分辨率或时长不匹配，请重新配置');
    details.unit = settings.unit;details.unitPrice = settings.unitPrice;
    const amount = roundUp(settings.unitPrice * (settings.unit === 'task' ? 1 : outputSeconds));
    details.formula = `${settings.unit === 'task' ? 1 : outputSeconds} ${settings.unit === 'task' ? '次' : '秒'} × ${settings.unitPrice} ${settings.currency}`;
    const result = quote(details, amount);if (result.mode === 'estimated') result.currency = settings.currency;return result;
  }
  details.unitPrice = RATES[officialRegion(baseUrl)]?.video[resolution] ?? null;
  if (details.unitPrice === null) return quote(details, null);
  details.formula = editing ? `（输入 ${inputSeconds} 秒 + 输出 ${outputSeconds} 秒）× ${details.unitPrice} CNY/秒` : `${outputSeconds} 秒 × ${details.unitPrice} CNY/秒（仅输出计费）`;
  return quote(details, roundUp((inputSeconds + outputSeconds) * details.unitPrice));
}
module.exports = { estimateWanImageCost, estimateWanVideoCost };

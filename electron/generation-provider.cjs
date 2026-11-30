const { setTimeout: delay } = require("node:timers/promises");

const PROVIDER_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ERROR_CODES = new Set(["auth", "quota", "rate_limit", "input", "network", "service", "cancelled", "storage", "unknown"]);
const SENSITIVE_RESULT_KEY = /api.?key|authorization|cookie|credential|secret|signed.?url|download.?url|access.?token|refresh.?token/i;
const SENSITIVE_TEXT = /(?:bearer\s+[a-z0-9._~+/=-]{8,}|(?:api.?key|authorization|cookie|credential|secret|access.?token|refresh.?token)\s*[:=]\s*\S{4,}|\b(?:sk|rk|ak)-[a-z0-9_-]{8,})/i;
const SENSITIVE_QUERY_KEY = /key|token|signature|credential|authorization|cookie/i;

function containsSensitiveUrl(value) {
  for (const match of value.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    try {
      const url = new URL(match[0]);
      if (url.username || url.password || [...url.searchParams.keys()].some((key) => SENSITIVE_QUERY_KEY.test(key))) return true;
    } catch {}
  }
  return false;
}

function safeMessage(value) {
  return typeof value === "string" && value.trim() && value.length <= 240 &&
    !/[\u0000-\u001f\u007f]/.test(value) && !SENSITIVE_TEXT.test(value) && !containsSensitiveUrl(value)
    ? value.trim() : "生成服务暂时不可用，请稍后重试";
}

function safeDiagnosticDetails(value = {}) {
  const result = {};
  if (!value || typeof value !== 'object') return result;
  if (typeof value.systemCode === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(value.systemCode)) result.systemCode = value.systemCode;
  if (Number.isInteger(value.httpStatus) && value.httpStatus >= 100 && value.httpStatus <= 599) result.httpStatus = value.httpStatus;
  for (const field of ['supplierCode', 'requestId', 'providerStatus']) {
    const item = typeof value[field] === 'number' && Number.isSafeInteger(value[field]) ? String(value[field]) : value[field];
    if (typeof item === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(item) && !SENSITIVE_TEXT.test(item)) result[field] = item;
  }
  if (['submit', 'poll', 'download', 'decode', 'register', 'recover'].includes(value.stage)) result.stage = value.stage;
  if (Array.isArray(value.causes)) result.causes = value.causes.slice(0, 6).map(item => ({
    ...safeDiagnosticDetails({ systemCode: item?.systemCode, supplierCode: item?.supplierCode, requestId: item?.requestId, httpStatus: item?.httpStatus, stage: item?.stage }),
    ...(['receipt_file', 'receipt_database', 'receipt_memory', 'queue_commit', 'queue_journal', 'diagnostics', 'workflow', 'provider', 'cleanup'].includes(item?.layer) ? { layer: item.layer } : {}),
  }));
  return result;
}

class GenerationProviderError extends Error {
  constructor(code, message, { retryable = false, remoteTerminal = false, submissionUnknown = false, retryAfterMs, details } = {}) {
    const safeCode = ERROR_CODES.has(code) ? code : "unknown";
    super(safeMessage(message));
    this.name = "GenerationProviderError";
    this.details = safeDiagnosticDetails(details);
    this.code = safeCode;
    this.retryable = Boolean(retryable);
    this.remoteTerminal = Boolean(remoteTerminal);
    this.submissionUnknown = Boolean(submissionUnknown);
    this.retryAfterMs = Number.isFinite(retryAfterMs) ? Math.max(1, Math.min(3_600_000, retryAfterMs)) : null;
  }
}

function retryAfterMs(headers) {
  const value = headers?.get('retry-after');
  if (!value) return null;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) && milliseconds > 0 ? Math.min(3_600_000, milliseconds) : null;
}

function text(value, label, maxLength) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error(`${label}无效`);
  }
  return value.trim();
}

function assertSafeResult(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Provider 结果必须是对象");
  const seen = new Set();
  let properties = 0;
  const visit = (item, depth = 0) => {
    if (depth > 10) throw new Error("Provider 结果层级过深");
    if (item === null || typeof item === "boolean") return;
    if (typeof item === "number") {
      if (!Number.isFinite(item)) throw new Error("Provider 结果包含无效数字");
      return;
    }
    if (typeof item === "string") {
      if (SENSITIVE_TEXT.test(item) || containsSensitiveUrl(item)) throw new Error("Provider 结果包含不允许持久化的敏感信息");
      return;
    }
    if (typeof item !== "object" || seen.has(item)) throw new Error("Provider 结果必须是可序列化对象");
    seen.add(item);
    if (Array.isArray(item)) {
      if (item.length > 200) throw new Error("Provider 结果项目过多");
      for (const child of item) visit(child, depth + 1);
      return;
    }
    const prototype = Object.getPrototypeOf(item);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("Provider 结果必须由普通对象和数组组成");
    for (const [key, child] of Object.entries(item)) {
      if (++properties > 500 || SENSITIVE_RESULT_KEY.test(key)) throw new Error("Provider 结果包含不允许持久化的字段");
      visit(child, depth + 1);
    }
  };
  visit(value);
  const serialized = JSON.stringify(value);
  if (serialized === undefined || Buffer.byteLength(serialized) > 64 * 1024) throw new Error("Provider 结果超过 64KB 限制");
  return JSON.parse(serialized);
}

function normalizeCost(value, realGeneration) {
  const mode = value?.mode || (realGeneration ? "unknown" : "none");
  if (!["none", "unknown", "estimated"].includes(mode)) throw new Error("Provider 费用信息无效");
  if (mode === "estimated") {
    const amount = value?.amount;
    const currency = typeof value?.currency === "string" ? value.currency.trim().toUpperCase() : "";
    if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000 || !/^[A-Z]{3}$/.test(currency)) {
      throw new Error("Provider 费用估算无效");
    }
    return { mode, amount, currency, ...(value.details ? { details: assertSafeResult(value.details) } : {}) };
  }
  return { mode, amount: null, currency: null, ...(value?.details ? { details: assertSafeResult(value.details) } : {}) };
}

function defineProvider(definition) {
  if (!definition || !PROVIDER_ID.test(definition.id || "") || typeof definition.run !== "function") {
    throw new Error("Provider 定义无效");
  }
  const sourceType = definition.sourceType;
  const executionLocation = definition.executionLocation;
  const realGeneration = Boolean(definition.realGeneration);
  if (!["demo", "generated"].includes(sourceType) || !["local", "remote"].includes(executionLocation) ||
      realGeneration !== (sourceType === "generated")) throw new Error("Provider 来源定义无效");
  const kinds = [...new Set(definition.kinds || [])];
  if (!kinds.length || kinds.some((kind) => !["image", "video", "audio"].includes(kind))) throw new Error("Provider 能力定义无效");
  const cost = normalizeCost(definition.cost, realGeneration);
  const maxConcurrency = definition.maxConcurrency ?? (executionLocation === 'remote' ? 2 : 3);
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 3) throw new Error('Provider 并发上限无效');
  const provider = {
    id: definition.id,
    ...(definition.protocol ? { protocol: definition.protocol } : {}),
    ...(definition.supplierId ? { supplierId: definition.supplierId } : {}),
    ...(definition.connectionId ? { connectionId: definition.connectionId, models: Object.freeze([...definition.models]) } : {}),
    displayName: text(definition.displayName, "Provider 名称", 80),
    model: text(definition.model, "模型名称", 120),
    sourceType,
    executionLocation,
    maxConcurrency,
    realGeneration,
    sendsAssets: Boolean(definition.sendsAssets),
    kinds: Object.freeze(kinds),
    cost: Object.freeze(cost),
    ...(typeof definition.estimateCost === 'function' ? { estimateCost: definition.estimateCost } : {}),
    ...(definition.resolution ? { resolution: definition.resolution } : {}),
    run: definition.run,
    ...(definition.reconcileWithoutTaskId === true ? { reconcileWithoutTaskId: true } : {}),
    ...(typeof definition.reconcile === "function" ? { reconcile: definition.reconcile } : {}),
    ...(typeof definition.cancel === "function" ? { cancel: definition.cancel } : {}),
  };
  return Object.freeze(provider);
}

function createDemoProvider(run) {
  return defineProvider({
    id: "local-demo",
    displayName: "本地演示",
    model: "demo-v1",
    sourceType: "demo",
    executionLocation: "local",
    realGeneration: false,
    sendsAssets: false,
    kinds: ["image", "video", "audio"],
    cost: { mode: "none" },
    run: run || (async (_input, context) => {
      await context.report({ providerStatus: "running", progress: 0.5 });
      await delay(1600, undefined, { signal: context.signal });
      return { demo: true, message: "演示流程已完成，未生成或上传媒体文件" };
    }),
  });
}

function normalizeProvider(value) {
  if (!value) return createDemoProvider();
  if (typeof value === "function") {
    return createDemoProvider((input, context) => value(input, context.signal));
  }
  return defineProvider(value);
}

function publicProviderInfo(provider, input) {
  return {
    id: provider.id,
    ...(provider.connectionId ? { connectionId: provider.connectionId, models: [...provider.models] } : {}),
    displayName: provider.displayName,
    model: provider.model,
    sourceType: provider.sourceType,
    executionLocation: provider.executionLocation,
    realGeneration: provider.realGeneration,
    sendsAssets: provider.sendsAssets,
    kinds: [...provider.kinds],
    cost: input && provider.estimateCost ? normalizeCost(provider.estimateCost(input), provider.realGeneration) : { ...provider.cost },
    ...(provider.resolution ? { resolution: provider.resolution } : {}),
    ...(provider.kinds.includes('video') ? { videoCapabilities: require('../shared/video-services.cjs').videoCapabilities(
      (provider.supplierId || provider.id).replace(/-video$/, ''), input?.model || provider.model, input?.resolution || provider.resolution) } : {}),
  };
}

function normalizeProgressUpdate(value) {
  if (!value || typeof value !== "object") throw new Error("Provider 进度无效");
  const update = {};
  if (value.providerJobId !== undefined) {
    update.providerJobId = text(value.providerJobId, "远端任务编号", 256);
    if (SENSITIVE_TEXT.test(update.providerJobId) || containsSensitiveUrl(update.providerJobId)) throw new Error('远端任务编号包含敏感信息');
  }
  if (value.providerStatus !== undefined) {
    update.providerStatus = text(value.providerStatus, "Provider 状态", 80);
    if (SENSITIVE_TEXT.test(update.providerStatus) || containsSensitiveUrl(update.providerStatus)) throw new Error("Provider 状态包含敏感信息");
  }
  if (value.progress !== undefined) {
    if (!Number.isFinite(value.progress) || value.progress < 0 || value.progress > 1) throw new Error("Provider 进度无效");
    update.progress = value.progress;
  }
  if (value.billing !== undefined) update.billing = assertSafeResult(value.billing);
  if (!Object.keys(update).length) throw new Error("Provider 进度无效");
  return update;
}

module.exports = {
  GenerationProviderError,
  safeDiagnosticDetails,
  safeMessage,
  assertSafeResult,
  createDemoProvider,
  defineProvider,
  normalizeProgressUpdate,
  normalizeProvider,
  publicProviderInfo,
  retryAfterMs,
};

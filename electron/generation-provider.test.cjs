const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  GenerationProviderError,
  assertSafeResult,
  defineProvider,
  normalizeProgressUpdate,
  publicProviderInfo,
  retryAfterMs,
} = require("./generation-provider.cjs");

function remoteProvider(overrides = {}) {
  return defineProvider({
    id: "seedance-test",
    displayName: "Seedance 测试连接",
    model: "seedance-test-v1",
    sourceType: "generated",
    executionLocation: "remote",
    realGeneration: true,
    sendsAssets: true,
    kinds: ["video"],
    cost: { mode: "unknown" },
    run: async () => ({ state: "done" }),
    ...overrides,
  });
}

test("validates and exposes only public provider capabilities", () => {
  const provider = remoteProvider();
  assert.deepEqual(publicProviderInfo(provider), {
    id: "seedance-test", displayName: "Seedance 测试连接", model: "seedance-test-v1",
    sourceType: "generated", executionLocation: "remote", realGeneration: true,
    videoCapabilities: require('../shared/video-services.cjs').videoCapabilities('seedance-test', 'seedance-test-v1'),
    sendsAssets: true, kinds: ["video"], cost: { mode: "unknown", amount: null, currency: null },
  });
  assert.ok(Object.isFrozen(provider));
  assert.ok(Object.isFrozen(provider.kinds));
  assert.ok(Object.isFrozen(provider.cost));
  assert.throws(() => remoteProvider({ id: "Not Safe" }), /定义无效/);
  assert.throws(() => remoteProvider({ sourceType: "demo" }), /来源定义无效/);
  assert.throws(() => remoteProvider({ kinds: ["music"] }), /能力定义无效/);
  assert.throws(() => remoteProvider({ cost: { mode: "estimated", amount: -1, currency: "USD" } }), /费用估算无效/);
  assert.equal(provider.maxConcurrency, 2);
  assert.throws(() => remoteProvider({ maxConcurrency: 4 }), /并发上限/);
});

test('Retry-After accepts seconds and dates, bounds cooldowns and rejects malformed values', () => {
  assert.equal(retryAfterMs(new Headers({ 'Retry-After': '2' })), 2000);
  assert.equal(retryAfterMs(new Headers({ 'Retry-After': '999999' })), 3_600_000);
  const future = new Date(Date.now() + 10_000).toUTCString();
  assert.ok(retryAfterMs(new Headers({ 'Retry-After': future })) > 8000);
  for (const value of ['invalid', '-2', '0']) assert.equal(retryAfterMs(new Headers({ 'Retry-After': value })), null);
});

test("rejects secrets, temporary URLs and unsafe result structures before persistence", () => {
  assert.deepEqual(assertSafeResult({ state: "done", metrics: { duration: 8 }, outputs: [] }),
    { state: "done", metrics: { duration: 8 }, outputs: [] });
  for (const value of [
    null,
    "done",
    { apiKey: "do-not-store" },
    { nested: { access_token: "do-not-store" } },
    { message: "Authorization: Bearer abcdefghijklmnop" },
    { url: "https://example.test/video.mp4?X-Amz-Signature=secret" },
    { createdAt: new Date() },
    { score: Number.NaN },
    { payload: "x".repeat(65 * 1024) },
  ]) assert.throws(() => assertSafeResult(value));
  const circular = {}; circular.self = circular;
  assert.throws(() => assertSafeResult(circular), /可序列化/);
});

test("redacts sensitive provider errors and validates progress updates", () => {
  const safe = new GenerationProviderError("rate_limit", "请求过于频繁，请稍后重试", { retryable: true });
  assert.equal(safe.message, "请求过于频繁，请稍后重试");
  assert.equal(safe.code, "rate_limit");
  assert.equal(safe.retryable, true);
  const redacted = new GenerationProviderError("other", "Authorization: Bearer abcdefghijklmnop");
  assert.equal(redacted.code, "unknown");
  assert.equal(redacted.message, "生成服务暂时不可用，请稍后重试");
  assert.deepEqual(normalizeProgressUpdate({ providerJobId: "task-123", providerStatus: "processing", progress: 0.4 }),
    { providerJobId: "task-123", providerStatus: "processing", progress: 0.4 });
  assert.throws(() => normalizeProgressUpdate({ progress: 2 }), /进度无效/);
  assert.throws(() => normalizeProgressUpdate({ providerStatus: "cookie=secret-value" }), /敏感信息/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { estimateVideoCost, normalizeVideoBilling, assertCostWithinBudget, videoUsageCost } = require('./video-pricing.cjs');
const official = { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128' };
const input = { model: official.model, aspectRatio: '16:9', durationSeconds: 4 };

test('official online list price follows duration, resolution and actual model, without assuming account discounts', () => {
  const quote = estimateVideoCost(official, input);
  assert.equal(quote.amount, 3.9744);
  assert.equal(quote.currency, 'CNY');
  assert.equal(quote.details.estimatedTokens, 86400);
  assert.equal(quote.details.unitPrice, 46);
  assert.equal(quote.details.checkedAt, '2026-10-04');
  assert.equal(estimateVideoCost(official, { ...input, durationSeconds: 8 }).amount, 7.9488);
  assert.equal(estimateVideoCost(official, { ...input, aspectRatio: '9:16' }).amount, 3.9744);
  assert.equal(estimateVideoCost(official, { ...input, aspectRatio: '1:1' }).mode, 'unknown');
  assert.equal(estimateVideoCost(official, { ...input, resolution: '1080p' }).amount, 9.9144);
  assert.equal(estimateVideoCost(official, { ...input, model: 'doubao-seedance-2-0-fast-260128' }).details.unitPrice, 37);
});

test('unverified endpoints, unknown models, unsupported resolution or reference video never receive an official quote', () => {
  for (const baseUrl of ['https://api.guyscode.com/api/v3', 'https://ark.cn-beijing.volces.com.attacker.test/api/v3', 'https://ark.cn-beijing.volces.com/v1']) {
    assert.equal(estimateVideoCost({ ...official, baseUrl }, input).mode, 'unknown');
  }
  for (const change of [{ model: 'ep-unknown' }, { resolution: '4k' }, { aspectRatio: 'auto' }, { durationSeconds: -1 }, { mediaInputs: [{ kind: 'video' }] }]) {
    assert.equal(estimateVideoCost(official, { ...input, ...change }).mode, 'unknown');
  }
});

test('custom per-second and per-token prices are bound to the configured model and currency', () => {
  const billing = { mode: 'manual', model: 'ep-private', unit: 'second', unitPrice: 0.15, currency: 'USD', maxAmount: 0.6 };
  const options = { ...official, billing };
  const quote = estimateVideoCost(options, { ...input, model: billing.model });
  assert.equal(quote.amount, 0.6);
  assert.equal(quote.details.blocked, false);
  assert.equal(quote.details.sourceUrl, undefined);
  assert.equal(estimateVideoCost(options, { ...input, model: billing.model, aspectRatio: '1:1' }).amount, 0.6);
  assert.equal(estimateVideoCost(options, input).mode, 'unknown');
  const tokens = estimateVideoCost({ ...options, billing: { ...billing, unit: 'million_tokens', unitPrice: 10, maxAmount: null } }, { ...input, model: billing.model });
  assert.equal(tokens.amount, 0.864);
  assert.equal(tokens.currency, 'USD');
});

test('budget rejects both an over-budget quote and unknown costs, while accepting an equal estimate', () => {
  const atLimit = estimateVideoCost({ ...official, billing: { maxAmount: 3.9744 } }, input);
  assert.doesNotThrow(() => assertCostWithinBudget(atLimit));
  for (const options of [{ ...official, billing: { maxAmount: 1 } }, { ...official, model: 'unknown', billing: { maxAmount: 100 } }]) {
    const quote = estimateVideoCost(options, { ...input, model: options.model });
    assert.equal(quote.details.blocked, true);
    assert.throws(() => assertCostWithinBudget(quote), error => error.code === 'quota' && !error.retryable);
  }
});

test('billing validation rejects invalid amounts and resets automatic prices to CNY', () => {
  for (const value of [{ unitPrice: -1 }, { maxAmount: 0 }, { maxAmount: '2' }, { maxAmount: Infinity }, { mode: 'manual' }, { resolution: '8k' }, { currency: 'BTC' }]) {
    assert.throws(() => normalizeVideoBilling(value));
  }
  assert.equal(normalizeVideoBilling({ currency: 'USD' }).currency, 'CNY');
});

test('usage accounting uses returned completion tokens with the saved price, without treating estimates as actual usage', () => {
  const estimate = estimateVideoCost(official, input);
  const actual = videoUsageCost({ model: official.model, resolution: '720p', usage: { completion_tokens: 90000, total_tokens: 99999 } }, estimate);
  assert.equal(actual.mode, 'calculated');
  assert.equal(actual.amount, 4.14);
  assert.equal(actual.completionTokens, 90000);
  for (const task of [{}, { usage: { completion_tokens: '90000' } }, { usage: { completion_tokens: -5 } }, { model: 'other', usage: { completion_tokens: 90000 } }, { resolution: '1080p', usage: { completion_tokens: 90000 } }]) {
    assert.equal(videoUsageCost(task, estimate).mode, 'unavailable');
    assert.equal(videoUsageCost(task, estimate).amount, null);
  }
});

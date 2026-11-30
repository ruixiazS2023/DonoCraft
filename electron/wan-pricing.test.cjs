const { test } = require('node:test');
const assert = require('node:assert/strict');
const { estimateWanVideoCost: video, estimateWanImageCost: image } = require('./wan-pricing.cjs');
const beijing = 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1';
const singapore = 'https://dashscope-intl.aliyuncs.com/api/v1';
const options = { baseUrl: beijing, model: 'wan2.6-t2v', billing: { resolution: '720p' } };
const input = { durationSeconds: 5, aspectRatio: '16:9' };

test('Wan Beijing and Singapore list prices quote the selected image model and one output only', () => {
  for (const [baseUrl, rates] of [[beijing, [0.2, 0.5]], [singapore, [0.224826, 0.562065]]]) {
    for (const [index, model] of ['wan2.7-image', 'wan2.7-image-pro'].entries()) {
      const cost = image({ baseUrl, model }, { assetRefs: [{ image: {} }] });
      assert.equal(cost.mode, 'estimated');assert.equal(cost.amount, rates[index]);assert.equal(cost.currency, 'CNY');
      assert.equal(cost.details.checkedAt, '2026-10-17');assert.match(cost.details.formula, /1 张/);
    }
  }
  assert.equal(image({ baseUrl: beijing, model: 'wan2.7-image-pro' }, { model: 'wan2.7-image' }).amount, 0.2);
});

test('Wan video price follows output duration, resolution and exact region, independent of image references or ratio', () => {
  for (const model of ['wan2.6-t2v', 'wan2.6-i2v']) {
    assert.equal(video({ ...options, model }, input).amount, 3);
    assert.equal(video({ ...options, model }, { ...input, resolution: '1080p', aspectRatio: '1:1' }).amount, 5);
    assert.equal(video({ ...options, baseUrl: singapore, model }, input).amount, 3.66962);
    assert.equal(video({ ...options, baseUrl: singapore, model }, { ...input, resolution: '1080p' }).amount, 5.50443);
  }
  assert.equal(video(options, { ...input, durationSeconds: 10 }).amount, 6);
});

test('Wan video editing charges full frozen input plus selected output duration, not just output or a reference cap', () => {
  const cost = video({ ...options, model: 'wan2.7-videoedit' }, { ...input, videoReference: { duration: 8.25 } });
  assert.equal(cost.amount, 7.95);assert.match(cost.details.formula, /输入 8.25 秒 \+ 输出 5 秒/);
  assert.equal(video({ ...options, model: 'wan2.7-videoedit' }, { ...input, videoReference: { duration: 4 } }).mode, 'unknown');
  assert.equal(video({ ...options, model: 'wan2.7-videoedit' }, input).mode, 'unknown');
});

test('Wan unverified hosts, regions, model and specs stay unknown; budgets also reject unknown prices', () => {
  for (const baseUrl of ['https://proxy.example/api/v1', 'http://workspace.cn-beijing.maas.aliyuncs.com/api/v1', 'https://dashscope.aliyuncs.com.attacker.test/api/v1', 'https://workspace.cn-beijing.maas.aliyuncs.com:8443/api/v1', 'https://u:p@dashscope.aliyuncs.com/api/v1', 'https://dashscope.aliyuncs.com/api/v1?key=secret', 'https://workspace.us-east-1.maas.aliyuncs.com/api/v1', 'https://dashscope.aliyuncs.com/other']) {
    const cost = video({ ...options, baseUrl, billing: { ...options.billing, maxAmount: 10 } }, input);
    assert.equal(cost.mode, 'unknown');assert.equal(cost.details.blocked, true);assert.equal(cost.details.sourceUrl, undefined);
    assert.equal(image({ baseUrl, model: 'wan2.7-image' }).mode, 'unknown');
  }
  for (const change of [{ model: 'wan-future' }, { resolution: '4k' }, { generateAudio: false }, { durationSeconds: NaN }, { videoReference: { duration: 5 } }]) assert.equal(video(options, { ...input, ...change }).mode, 'unknown');
  assert.equal(image({ baseUrl: beijing, model: 'wan-future' }).mode, 'unknown');
  assert.equal(video({ ...options, billing: { ...options.billing, maxAmount: 3 } }, input).details.blocked, false);
  assert.equal(video({ ...options, billing: { ...options.billing, maxAmount: 2.99 } }, input).details.blocked, true);
});

test('Wan manual task/second prices retain currency and model/spec binding and never claim an official quote', () => {
  const settings = { ...options, baseUrl: 'https://proxy.example/v1', billing: { mode: 'manual', model: options.model, resolution: '720p', unit: 'second', unitPrice: 0.1, currency: 'USD', maxAmount: 0.5 } };
  const cost = video(settings, input);assert.equal(cost.amount, 0.5);assert.equal(cost.currency, 'USD');assert.equal(cost.details.blocked, false);assert.equal(cost.details.sourceUrl, undefined);
  assert.equal(video(settings, { ...input, resolution: '1080p' }).mode, 'unknown');
  assert.equal(video({ ...settings, billing: { ...settings.billing, unit: 'task', durationSeconds: 5, unitPrice: 2, maxAmount: 2 } }, input).amount, 2);
});

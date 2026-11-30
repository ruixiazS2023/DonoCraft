const { test } = require('node:test');
const assert = require('node:assert/strict');
const { estimateMiniMaxVideoCost, estimateMiniMaxAudioCost } = require('./minimax-pricing.cjs');
const { createMiniMaxVideoProvider } = require('./minimax-video-provider.cjs');
const { createMiniMaxAudioProvider } = require('./minimax-audio-provider.cjs');
const { candidateProviderInfo } = require('../shared/creation-options.cjs');
const { assertCostWithinBudget } = require('./video-pricing.cjs');

const baseUrl = 'https://api.minimax.cn/v1';
const video = (fields = {}, config = {}) => estimateMiniMaxVideoCost({ baseUrl, model: 'MiniMax-H3', ...config },
  { durationSeconds: 10, resolution: '768p', assetRefs: [], mediaInputs: [], ...fields });
const speech = (prompt, model = 'speech-2.8-hd', endpoint = baseUrl) => estimateMiniMaxAudioCost({ baseUrl: endpoint, model }, { prompt });

test('MiniMax official H3 output rates cover both models and regions without currency conversion', () => {
  for (const [model, resolution, cny, usd] of [
    ['MiniMax-H3', '768p', 5, 0.8], ['MiniMax-H3', '2k', 8, 1.3],
    ['MiniMax-H3-Max', '480p', 3.3, 0.5], ['MiniMax-H3-Max', '768p', 5, 0.8],
  ]) {
    for (const [endpoint, amount, currency] of [[baseUrl, cny, 'CNY'], ['https://api.minimax.io/v1', usd, 'USD']]) {
      const quote = video({ model, resolution }, { baseUrl: endpoint });
      assert.equal(quote.amount, amount);
      assert.equal(quote.currency, currency);
      assert.equal(quote.details.unit, 'second');
      assert.equal(quote.details.checkedAt, '2026-10-09');
      assert.match(quote.details.sourceUrl, /pricing-paygo$/);
    }
  }
  assert.equal(video({}, { baseUrl: 'https://api.minimaxi.com/v1/' }).amount, 5);
});

test('MiniMax counts direct, upstream and pending image inputs and charges only images above the free threshold', () => {
  const refs = count => Array.from({ length: count }, () => ({ image: {}, role: 'reference_image' }));
  assert.equal(video({ assetRefs: [{ image: {}, role: 'first_frame' }] }).amount, 5);
  assert.equal(video({ assetRefs: refs(5) }).amount, 5);
  const fields = { assetRefs: [...refs(4), { name: 'text-only' }], mediaInputs: [{ kind: 'image' }], pendingImageRoles: ['reference_image'] };
  assert.equal(video(fields).amount, 5.2);
  const resolved = { ...fields, mediaInputs: [{ kind: 'image' }, { kind: 'image' }], pendingImageRoles: [] };
  assert.deepEqual(video(fields), video(resolved));
  assert.equal(video(fields, { baseUrl: 'https://api.minimax.io/v1' }).amount, 0.84);
  assert.equal(video({ model: 'MiniMax-H3-Max', assetRefs: refs(2) }).amount, 5);
  assert.equal(video({ model: 'MiniMax-H3-Max', assetRefs: refs(3) }).amount, 5.5);
  assert.equal(video({ model: 'MiniMax-H3-Max', assetRefs: refs(3) }, { baseUrl: 'https://api.minimax.io/v1' }).amount, 0.874);
  assert.equal(video({ audioReference: { jobId: 'voice' } }).amount, 5);
});

test('MiniMax legacy per-task prices cover supported resolutions and durations', () => {
  const specs = [['768p', 6], ['768p', 10], ['1080p', 6]];
  for (const [model, cny, usd] of [
    ['MiniMax-Hailuo-2.3', [2, 4, 3.5], [0.28, 0.56, 0.49]],
    ['MiniMax-Hailuo-02', [2, 4, 3.5], [0.28, 0.56, 0.49]],
    ['MiniMax-Hailuo-2.3-Fast', [1.35, 2.25, 2.31], [0.19, 0.32, 0.33]],
  ]) {
    specs.forEach(([resolution, durationSeconds], index) => {
      assert.equal(video({ model, resolution, durationSeconds }).amount, cny[index]);
      assert.equal(video({ model, resolution, durationSeconds }, { baseUrl: 'https://api.minimax.io/v1' }).amount, usd[index]);
    });
  }
  for (const fields of [{ model: 'unknown' }, { resolution: '1080p' }, { model: 'MiniMax-Hailuo-02', resolution: '1080p' }]) {
    assert.equal(video(fields).mode, 'unknown');
  }
});

test('MiniMax does not apply official prices to proxies or unrecognized inputs', () => {
  for (const endpoint of ['https://proxy.example/v1', 'http://api.minimax.cn/v1', 'https://api.minimax.cn.evil.example/v1',
    'https://api.minimax.cn/custom/v1', 'https://api.minimax.cn/v1?discount=1']) {
    assert.equal(video({}, { baseUrl: endpoint }).mode, 'unknown');
    assert.equal(speech('Hello', 'speech-2.8-hd', endpoint).mode, 'unknown');
  }
  assert.equal(video({ mediaInputs: [{ kind: 'video' }] }).mode, 'unknown');
  assert.equal(video({ durationSeconds: NaN }).mode, 'unknown');
});

test('MiniMax budgets block unknown, excessive and mismatched-currency quotes, including multiple candidates', () => {
  const billing = { resolution: '768p', maxAmount: 5 };
  assert.doesNotThrow(() => assertCostWithinBudget(video({}, { billing })));
  assert.throws(() => assertCostWithinBudget(video({ durationSeconds: 11 }, { billing })), /预算/);
  assert.throws(() => assertCostWithinBudget(video({}, { billing, baseUrl: 'https://proxy.example/v1' })), /自定义单价/);
  assert.throws(() => assertCostWithinBudget(video({}, { billing, baseUrl: 'https://api.minimax.io/v1' })), /币种/);
  const queue = { info: (_kind, input) => ({ cost: video(input, { billing }) }) };
  const total = candidateProviderInfo(queue, 'video', {}, 2).cost;
  assert.equal(total.amount, 10);
  assert.equal(total.details.blocked, true);
  const exactQueue = { info: (_kind, input) => ({ cost: video(input, { billing: { resolution: '768p', maxAmount: 4.05 } }) }) };
  const exact = candidateProviderInfo(exactQueue, 'video', { model: 'MiniMax-Hailuo-2.3-Fast', durationSeconds: 6 }, 3).cost;
  assert.equal(exact.amount, 4.05);
  assert.equal(exact.details.blocked, false);
});

test('MiniMax manual prices override official prices and stay bound to model, resolution and task duration', () => {
  const billing = { resolution: '768p', mode: 'manual', unit: 'task', model: 'MiniMax-H3', durationSeconds: 10,
    currency: 'USD', unitPrice: 0.3, maxAmount: 1 };
  assert.equal(video({}, { billing }).amount, 0.3);
  assert.equal(video({}, { billing }).currency, 'USD');
  assert.equal(video({}, { billing, baseUrl: 'https://proxy.example/v1' }).amount, 0.3);
  for (const fields of [{ model: 'MiniMax-H3-Max' }, { resolution: '2k' }, { durationSeconds: 6 }]) {
    assert.equal(video(fields, { billing }).mode, 'unknown');
    assert.equal(video(fields, { billing }).details.blocked, true);
  }
  assert.equal(video({ durationSeconds: 6 }, { billing: { ...billing, unit: 'second' } }).amount, 1.8);
});

test('MiniMax speech estimates billable Unicode characters and all supported model prices', () => {
  // Han includes astral-plane ideographs; emoji is one code point, not two UTF-16 units.
  const prompt = '你A \n。𠀀🙂';
  assert.match(speech(prompt).details.formula, /^9 计费字符/);
  assert.equal(speech(prompt).amount, 0.00315);
  for (const version of ['2.8', '2.6']) {
    assert.equal(speech('Hello', `speech-${version}-hd`).amount, 0.00175);
    assert.equal(speech('Hello', `speech-${version}-turbo`).amount, 0.001);
    assert.equal(speech('Hello', `speech-${version}-hd`, 'https://api.minimax.io/v1').amount, 0.0005);
    assert.equal(speech('Hello', `speech-${version}-turbo`, 'https://api.minimax.io/v1').amount, 0.0003);
  }
  assert.match(speech(prompt).details.notice, /不含自定义音色首次使用/);
  assert.equal(speech('hello', 'unsupported-model').mode, 'unknown');
});

test('MiniMax blocks changed confirmed prices and over-budget video before any API call', async t => {
  let requests = 0;
  const config = { baseUrl, apiKey: 'test-key', model: 'MiniMax-H3', fetchImpl: async () => { requests++; assert.fail('unexpected request'); } };
  const input = { model: config.model, durationSeconds: 10, resolution: '768p', aspectRatio: '16:9', seed: null, prompt: 'Ocean', assetRefs: [], mediaInputs: [] };
  const provider = createMiniMaxVideoProvider(config);
  const ctx = await require('./fixtures/provider-context.cjs').providerContext({ job: { model: config.model, costEstimate: { mode: 'unknown', amount: null, currency: null } } }, t);
  await assert.rejects(provider.run(input, ctx), /计价已变化/);
  const capped = createMiniMaxVideoProvider({ ...config, billing: { resolution: '768p', maxAmount: 4.99 } });
  await assert.rejects(capped.run(input, { ...ctx, job: { id: 'test', model: config.model } }), /预算/);
  const audio = createMiniMaxAudioProvider({ ...config, model: 'speech-2.8-hd' });
  await assert.rejects(audio.run({ prompt: 'Hello', voice: { provider: 'minimax' } }, { ...ctx, job: { ...ctx.job, model: 'speech-2.8-hd' } }), /计价已变化/);
  assert.equal(requests, 0);
});

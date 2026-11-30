const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCustomVideoProvider } = require('./custom-video-provider.cjs');
const input = { kind: 'video', script: 'test', prompt: 'test', aspectRatio: '16:9', durationSeconds: 4, seed: null, assetRefs: [] };
const ctx = id => require('./fixtures/provider-context.cjs').providerContext({ job: { model: 'vendor/video', providerJobId: id } });
const make = options => createCustomVideoProvider({ baseUrl: 'https://gateway.example/v1', apiKey: 'fixture-video-key', model: 'vendor/video', registerArtifact: async () => ({ id: 'artifact' }), ...options });
test('retired official Videos endpoint cannot quote or submit, compatible services remain available', async () => {
  let calls = 0;
  for (const baseUrl of ['https://api.openai.com/v1', 'https://API.OPENAI.COM:443/v1/']) {
    const provider = make({ baseUrl, fetchImpl: async () => { calls++; throw new Error(); } });
    assert.throws(() => provider.estimateCost(input), /2026-09-24.*停用/);
    await assert.rejects(provider.run(input, await ctx()), /停用/);
  }
  assert.equal(calls, 0);
  assert.doesNotThrow(() => make().estimateCost(input));
});
test('unsupported video parameters fail before any remote submission and budget blocks unknown costs', async () => {
  let calls = 0;
  const provider = make({ fetchImpl: async () => { calls++; throw new Error(); } });
  for (const invalid of [{ durationSeconds: 6 }, { aspectRatio: '1:1' }, { seed: 1 }, { audioReference: {} }, { pendingImageRoles: ['last_frame'] }, { resolution: '1080p' }]) await assert.rejects(provider.run({ ...input, ...invalid }, await ctx()), /支持/);
  assert.equal(calls, 0);
  const limited = make({ billing: { maxAmount: 1 } });
  await assert.rejects(limited.run(input, await ctx()), /单价/);
  const manual = make({ billing: { mode: 'manual', unit: 'second', unitPrice: .5, model: 'vendor/video' } });
  assert.equal(manual.estimateCost(input).amount, 2);
  assert.equal(manual.estimateCost({ ...input, model: 'another/video' }).mode, 'unknown');
});
test('unknown submission never automatically creates another task; recorded task reconciliation only reads', async () => {
  let calls = 0;
  const failed = make({ fetchImpl: async () => { calls++; throw new Error('secret-key'); } });
  await assert.rejects(failed.run(input, await ctx()), error => error.submissionUnknown && !error.message.includes('secret-key'));
  await assert.rejects(failed.reconcile(input, await ctx()), /不会重新提交/);
  assert.equal(calls, 1);
  const reads = [];
  const provider = make({ fetchImpl: async (url, options) => { reads.push(options.method); return url.endsWith('/content') ? new Response(Buffer.from([0,0,0,24,102,116,121,112,109,112,52,50,0,0,0,0]), { headers: { 'content-type': 'video/mp4' } }) : Response.json({ id: 'recorded-task', status: 'completed' }); } });
  assert.equal((await provider.reconcile(input, await ctx('recorded-task'))).artifactId, 'artifact');
  assert.deepEqual(reads, ['GET', 'GET']);
});
test('malformed task creation remains unknown; terminal failure and oversized downloads stay bounded', async () => {
  await assert.rejects(make({ fetchImpl: async () => Response.json({ id: '../escape' }) }).run(input, await ctx()), error => error.submissionUnknown);
  await assert.rejects(make({ fetchImpl: async () => Response.json({ id: 'recorded-task', status: 'failed' }) }).reconcile(input, await ctx('recorded-task')), error => error.remoteTerminal);
  const big = make({ maxVideoBytes: 3, fetchImpl: async url => url.endsWith('/content') ? new Response('oversized', { headers: { 'content-type': 'video/mp4' } }) : Response.json({ id: 'recorded-task', status: 'completed' }) });
  await assert.rejects(big.reconcile(input, await ctx('recorded-task')), /大小限制/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createResponseDiagnostics } = require('./provider-response.cjs');
const { GenerationProviderError } = require('./generation-provider.cjs');
const { providerContext } = require('./fixtures/provider-context.cjs');

const key = 'echo-credential-abcdef123456';
test('真实密钥及编码回显不进入错误文本、诊断、嵌套原因；合法关联编号仍保留', () => {
  const diagnostics = createResponseDiagnostics(key);
  for (const echo of [key, `trace:${key}`, Buffer.from(key).toString('base64url')]) {
    const error = diagnostics.withResponseDetails(new GenerationProviderError('service', `上游失败 ${echo}`, {
      details: { causes: [{ layer: 'provider', requestId: echo }] },
    }), 503, { error: { code: echo }, request_id: echo, status: echo }, new Headers({ 'x-request-id': echo }), 'submit');
    assert.doesNotMatch(JSON.stringify(error) + error.message, /echo-credential|ZWNoby1jcmVk/);
    assert.equal(error.details.httpStatus, 503);
    assert.equal(error.submissionUnknown, true);
    assert.equal(error.retryable, false);
    const twice = diagnostics.withResponseDetails(error, 503, null, null, 'submit');
    assert.equal(twice.message, error.message, 're-wrapping must not duplicate uncertainty warnings');
  }
  const safe = diagnostics.withResponseDetails(new GenerationProviderError('input', '检查参数'), 422,
    { error: { code: 'InvalidApiKey' }, request_id: 'trace-42' }, null, 'submit');
  assert.equal(safe.details.supplierCode, 'InvalidApiKey');
  assert.equal(safe.details.requestId, 'trace-42');
  const network = diagnostics.requestFailure({ details: { requestId: key } }, { headers: new Headers({ 'x-request-id': key }) }, 'submit', '响应中断');
  assert.ok(!JSON.stringify(network).includes(key));
});

const cases = [
  ['Ark video', options => require('./ark-video-provider.cjs').createArkVideoProvider({ ...options, baseUrl: 'https://ark.example/api/v3', readReference: async () => null }), 'ep-seedance-2', 'video', 8],
  ['Kling video', options => require('./cloud-video-providers.cjs').createCloudVideoProvider({ ...options, providerId: 'kling', baseUrl: 'https://api.klingai.com/v1' }), 'kling-v3', 'video', 5],
  ['Wan video', options => require('./cloud-video-providers.cjs').createCloudVideoProvider({ ...options, providerId: 'aliyun-wan', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' }), 'wan2.6-t2v', 'video', 5],
  ['Custom video', options => require('./custom-video-provider.cjs').createCustomVideoProvider(options), 'vendor/video', 'video', 4],
  ['OpenAI image', options => require('./openai-image-provider.cjs').createOpenAIImageProvider(options), 'gpt-image-2', 'image', 4],
  ...['volcengine-ark', 'minimax', 'aliyun-wan'].map((providerId, i) => [providerId + ' image', options => require('./native-image-providers.cjs').createNativeImageProvider({ ...options, providerId }), ['doubao-seedream-5-0-pro-260628', 'image-01', 'wan2.7-image-pro'][i], 'image', 4]),
  ['MiniMax video', options => require('./minimax-video-provider.cjs').createMiniMaxVideoProvider(options), 'MiniMax-Hailuo-2.3', 'video', 6],
  ['MiniMax audio', options => require('./minimax-audio-provider.cjs').createMiniMaxAudioProvider(options), 'speech-2.8-hd', 'audio', 4],
  ['ElevenLabs audio', options => require('./elevenlabs-audio-provider.cjs').createElevenLabsAudioProvider(options), 'eleven_multilingual_v2', 'audio', 4],
];
for (const [name, create, model, kind, durationSeconds] of cases) test(`${name}: HTTP错误回显密钥不会出现在异常或可持久化诊断`, async t => {
  let calls = 0;
  const provider = create({ baseUrl: 'https://gateway.example/v1', apiKey: key, model,
    registerArtifact: async () => assert.fail('must not register'), readReference: async () => null,
    fetchImpl: async () => { calls++; return Response.json({ error: { code: key, message: key }, code: key, request_id: key }, { status: 422, headers: { 'x-request-id': key } }); },
  });
  const context = await providerContext({ job: { model } }, t);
  const input = { kind, prompt: '测试错误处理', script: '', aspectRatio: '16:9', durationSeconds, seed: null, assetRefs: [], mediaInputs: [],
    voice: { id: 'fixture-voice', revision: 1, provider: name.startsWith('MiniMax') ? 'minimax' : 'elevenlabs', voiceId: 'fixture-voice' } };
  await assert.rejects(provider.run(input, context), error => {
    assert.ok(error instanceof GenerationProviderError);
    assert.equal(error.details.httpStatus, 422);
    assert.ok(!error.message.includes(key));
    assert.ok(!JSON.stringify(error).includes(key));
    return true;
  });
  assert.equal(calls, 1, 'test must reach the real request/error path once');
});

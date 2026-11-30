const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { createMediaConnectionProvider } = require('./media-connection.cjs');
const { createNativeImageProvider } = require('./native-image-providers.cjs');
const { ProviderSettingsStore, PROVIDERS } = require('./provider-settings.cjs');
const { modelConnections } = require('../shared/model-connections.cjs');
const cases = [
  ['volcengine-ark', 'doubao-seedream-5-0-pro-260628', '/api/v3/images/generations', ['agent', 'image', 'video']],
  ['minimax', 'image-01', '/v1/image_generation', ['agent', 'image', 'video', 'audio']],
  ['aliyun-wan', 'wan2.7-image-pro', '/api/v1/services/aigc/multimodal-generation/generation', ['image', 'video']],
];
const input = extra => ({ kind: 'image', shot: 'S01', shotId: 'shot', script: '', prompt: '雨夜站台', aspectRatio: '16:9', seed: 7, assetRefs: [], mediaInputs: [], ...extra });
const context = (t, model) => require('./fixtures/provider-context.cjs').providerContext({ job: { model } }, t);

async function fixture(t, handler) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'native-image-test-'));
  const png = await sharp({ create: { width: 1536, height: 864, channels: 3, background: '#345678' } }).png().toBuffer();
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const request = { url: req.url, headers: req.headers, body: chunks.length ? JSON.parse(Buffer.concat(chunks)) : null };
    requests.push(request);
    try { await handler(request, res, png); } catch (error) { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(folder, { recursive: true, force: true }); });
  return { folder, png, requests, baseUrl: `http://127.0.0.1:${server.address().port}/api/v3`, origin: `http://127.0.0.1:${server.address().port}` };
}
const json = (res, value) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
for (const [providerId, model, route, capabilities] of cases) test(`${providerId}: real HTTP native request, reference, decoded output and media-connection routing`, async t => {
  const f = await fixture(t, async (req, res, png) => {
    if (req.url === '/result.png?signature=fixture') { res.setHeader('content-type', 'image/png'); res.end(png); return; }
    json(res, providerId === 'minimax' ? { base_resp: { status_code: 0 }, data: { image_base64: [png.toString('base64')] } }
      : providerId === 'aliyun-wan' ? { output: { choices: [{ message: { content: [{ image: 'https://cdn.example/result.png?signature=fixture' }] } }] } }
      : { data: [{ b64_json: png.toString('base64') }] });
  });
  const file = path.join(f.folder, 'reference.png'); await fs.writeFile(file, f.png);
  const image = { mimeType: 'image/png', width: 1536, height: 864, sizeBytes: f.png.length, sha256: createHash('sha256').update(f.png).digest('hex') };
  let registered = 0;
  const channel = { providerId, profileId: providerId, profileName: providerId, model, models: [model], baseUrl: providerId === 'aliyun-wan' ? f.origin + '/api/v1' : providerId === 'minimax' ? f.origin + '/v1' : f.baseUrl, apiKey: 'fixture-secret-key' };
  const provider = createMediaConnectionProvider('image', channel, {
    fetchImpl: (url, init) => fetch(url.startsWith('https://cdn.example/') ? url.replace('https://cdn.example', f.origin) : url, init),
    resolveHost: async () => [{ address: '8.8.8.8' }], readReference: async () => ({ ...image, file }),
    readMediaInput: async () => ({ ...image, file }), registerArtifact: async (output, options) => {
      const result = await fs.readFile(output); const metadata = await sharp(result).metadata();
      assert.equal(metadata.width, 1536); assert.equal(metadata.height, 864);
      assert.equal(options.metadata.provider, `${providerId}-image`); registered++;return { id: `artifact-${registered}` };
    },
  });
  assert.deepEqual(modelConnections[providerId].capabilities, capabilities);
  assert.equal(provider.supplierId, `${providerId}-image`);
  for (const referenced of [false, true]) {
    const result = await provider.run(input({ assetRefs: referenced ? [{ name: '人物', type: 'character', version: 1, versionId: 'ref', image }] : [] }), await context(t, model));
    assert.equal(result.artifactId, `artifact-${referenced ? 2 : 1}`);
  }
  const posts = f.requests.filter(r => r.body);
  assert.equal(posts.length, 2);assert.equal(posts[0].url, route);
  assert.equal(posts[0].headers.authorization, 'Bearer fixture-secret-key');
  if (providerId === 'volcengine-ark') {
    assert.equal(posts[0].body.response_format, 'b64_json');assert.equal(posts[0].body.size, '1536x864');
    assert.equal(posts[0].body.sequential_image_generation, 'disabled');assert.equal(posts[1].body.image.length, 1);
    assert.equal(posts[1].body.image[0], `data:image/png;base64,${f.png.toString('base64')}`);
    assert.equal(posts[1].body.n, undefined);assert.ok(!posts[1].url.includes('/edits'));
  } else if (providerId === 'minimax') {
    assert.equal(posts[0].body.n, 1);assert.equal(posts[0].body.response_format, 'base64');
    assert.equal(posts[1].body.subject_reference[0].type, 'character');assert.match(posts[1].body.subject_reference[0].image_file, /^data:image\/png;base64,/);
  } else {
    assert.equal(posts[0].body.parameters.n, 1);assert.equal(posts[0].body.parameters.size, '1536*864');
    assert.deepEqual(posts[0].body.input.messages[0].content, [{ text: '雨夜站台' }]);
    assert.ok(posts[1].body.input.messages[0].content[1].image);
    for (const download of f.requests.filter(r => !r.body)) assert.equal(download.headers.authorization, undefined);
    assert.equal(posts[0].headers['x-dashscope-async'], undefined);
  }
  // Flow-linked images are included too; MiniMax explicitly rejects this unsupported edit mode.
  const linked = input({ mediaInputs: [{ ...image, artifactId: 'upstream' }] });
  if (providerId === 'minimax') await assert.rejects(provider.run(linked, await context(t, model)), /人物主体/);
  else await provider.run(linked, await context(t, model));
});

test('named capability matrix persists a shared key and independent models/defaults, rejects unsupported kinds atomically', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-profiles-'));t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'settings.json');const store = new ProviderSettingsStore(file);
  for (const [providerId, imageModel, , kinds] of cases) {
    const values = { agent: providerId === 'minimax' ? 'MiniMax-M2.7' : 'doubao-seed-2-1-pro-260628', image: imageModel,
      video: providerId === 'minimax' ? 'MiniMax-H3' : providerId === 'aliyun-wan' ? 'wan2.6-t2v' : 'doubao-seedance-2-0-260128', audio: 'speech-2.8-hd' };
    const save = apiKey => store.save({ agent: {}, image: {}, video: {}, profile: { id: providerId, name: providerId, connection: { providerId, baseUrl: providerId === 'aliyun-wan' ? 'workspace.cn-beijing.maas.aliyuncs.com' : modelConnections[providerId].baseUrl, apiKey } }, profileCapabilities: kinds,
      ...Object.fromEntries(kinds.map(kind => [kind, { providerId, model: values[kind], models: [values[kind]], ...(kind === 'video' ? { billing: { resolution: providerId === 'minimax' ? '768p' : '720p', unit: providerId === 'minimax' ? 'task' : providerId === 'volcengine-ark' ? 'million_tokens' : 'second' } } : {}) }])) });
    save('fixture-shared-secret');save('');
    const reopened = new ProviderSettingsStore(file);
    for (const kind of kinds) {
      assert.ok(PROVIDERS[kind][providerId]);
      const channel = reopened.publicInfo().connections[kind][providerId];assert.equal(channel.model, values[kind]);assert.equal(channel.configured, true);
      assert.equal(kind === 'agent' ? reopened.readStored().agentConnections[providerId].apiKey : reopened.mediaCredentials(kind).find(p => p.profileId === providerId).apiKey, 'fixture-shared-secret');
      if (providerId === 'aliyun-wan') assert.equal(channel.baseUrl, 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1');
    }
  }
  assert.equal(PROVIDERS.audio['volcengine-ark'], undefined);assert.equal(PROVIDERS.agent['aliyun-wan'], undefined);
});

test('native images reject invalid references, excessive prompt and missing curated model before billing', async t => {
  const f = await fixture(t, () => {});let posts = 0;
  const provider = createNativeImageProvider({ providerId: 'minimax', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'image-01',
    fetchImpl: async () => { posts++;throw Error('must not send'); }, registerArtifact: async () => ({ id: 'unused' }) });
  for (const value of [input({ prompt: 'a'.repeat(1501) }), input({ seed: -1 }), input({ assetRefs: [{ image: {}, type: 'scene' }] }), input({ mediaInputs: [{}] })]) {
    await assert.rejects(provider.run(value, await context(t, 'image-01')), error => error.code === 'input');
  }
  assert.equal(posts, 0);
  const bound = createMediaConnectionProvider('image', { providerId: 'minimax', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'image-01', models: ['image-01'], profileId: 'mini', profileName: 'mini' }, { registerArtifact: async () => ({ id: 'unused' }) });
  const unlistedContext = await context(t, 'other');
  assert.throws(() => bound.run(input({ model: 'other' }), unlistedContext), /添加所选模型/);
});

test('native image failures are sanitized and uncertain submissions never suggest automatic paid retries', async t => {
  const f = await fixture(t, () => {});
  for (const [response, code, unknown] of [
    [() => new Response('upstream fixture-secret-key', { status: 401 }), 'auth', false],
    [() => Response.json({ base_resp: { status_code: 1008, status_msg: 'fixture-secret-key' } }), 'quota', false],
    [() => new Response('bad', { status: 500 }), 'service', true],
    [() => Response.json({ base_resp: { status_code: 0 }, data: { image_base64: ['%%%'] } }), 'service', true],
    [() => { throw Error('fixture-secret-key'); }, 'network', true],
  ]) {
    let calls = 0;
    const provider = createNativeImageProvider({ providerId: 'minimax', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'image-01', fetchImpl: async () => { calls++;return response(); }, registerArtifact: async () => { throw Error('must not register'); } });
    await assert.rejects(provider.run(input(), await context(t, 'image-01')), error => error.code === code && error.retryable === false && error.submissionUnknown === unknown && !error.message.includes('fixture-secret-key'));
    assert.equal(calls, 1);
  }
});

test('Wan result URL checks block private destinations and redirects without leaking API credentials', async t => {
  const f = await fixture(t, () => {});
  for (const address of ['127.0.0.1', '::1', '169.254.169.254']) {
    let calls = 0;
    const provider = createNativeImageProvider({ providerId: 'aliyun-wan', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'wan2.7-image', resolveHost: async () => [{ address }], fetchImpl: async () => { calls++;return Response.json({ output: { choices: [{ message: { content: [{ image: 'https://cdn.example/private.png' }] } }] } }); }, registerArtifact: async () => ({ id: 'unused' }) });
    await assert.rejects(provider.run(input(), await context(t, 'wan2.7-image')), error => error.code === 'service' && error.submissionUnknown);
    assert.equal(calls, 1);
  }
});

test('every UI provider capability equals the backend registry, including duplicate provider IDs across kinds', () => {
  for (const [id, connection] of Object.entries(modelConnections)) {
    const kinds = Object.keys(PROVIDERS).filter(kind => Object.hasOwn(PROVIDERS[kind], id));
    assert.deepEqual([...connection.capabilities].sort(), kinds.sort(), id);
  }
});

test('native image cancellation, corrupt output and size limits fail closed after only one submission', async t => {
  const f = await fixture(t, () => {});
  for (const [mode, code] of [['json', 'service'], ['image', 'service'], ['size', 'storage'], ['abort', 'cancelled']]) {
    const controller = new AbortController();let calls = 0;let registered = 0;
    const provider = createNativeImageProvider({ providerId: 'volcengine-ark', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'doubao-seedream-5-0-pro-260628',
      fetchImpl: async () => {
        calls++;
        if (mode === 'json') return new Response('invalid upstream fixture-key');
        if (mode === 'size') return new Response('small', { headers: { 'content-length': String(100 * 1024 * 1024) } });
        if (mode === 'abort') { controller.abort();return new Response('{}'); }
        return Response.json({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] });
      }, registerArtifact: async () => { registered++;return { id: 'unused' }; } });
    await assert.rejects(provider.run(input(), { ...await context(t, provider.model), signal: controller.signal }), error => error.code === code && !error.retryable && error.submissionUnknown && !error.message.includes('fixture-key'));
    assert.equal(calls, 1);assert.equal(registered, 0);
  }
  let calls = 0;
  const provider = createNativeImageProvider({ providerId: 'minimax', baseUrl: f.baseUrl, apiKey: 'fixture-key', model: 'image-01', fetchImpl: async () => { calls++; }, registerArtifact: async () => {} });
  const controller = new AbortController();controller.abort();
  await assert.rejects(provider.run(input(), { ...await context(t, 'image-01'), signal: controller.signal }), error => error.code === 'cancelled' && !error.submissionUnknown);
  assert.equal(calls, 0);
});

test('a modified local reference cannot be sent and result redirects are not followed with credentials', async t => {
  const f = await fixture(t, () => {});
  const file = path.join(f.folder, 'reference.png');await fs.writeFile(file, f.png);
  const image = { mimeType: 'image/png', width: 1536, height: 864, sizeBytes: f.png.length, sha256: '0'.repeat(64) };
  let calls = 0;
  const provider = createNativeImageProvider({ providerId: 'volcengine-ark', baseUrl: f.baseUrl, apiKey: 'fixture-secret-key', model: 'doubao-seedream-5-0-pro-260628',
    readReference: async () => ({ ...image, file }), fetchImpl: async () => { calls++; }, registerArtifact: async () => {} });
  await assert.rejects(provider.run(input({ assetRefs: [{ type: 'character', name: '人物', versionId: 'ref', image }] }), await context(t, provider.model)), /发生变化/);assert.equal(calls, 0);
  const wan = createNativeImageProvider({ providerId: 'aliyun-wan', baseUrl: f.baseUrl, apiKey: 'fixture-secret-key', model: 'wan2.7-image', resolveHost: async () => [{ address: '8.8.8.8' }], fetchImpl: async (url, init) => {
    if (init.method === 'POST') return Response.json({ output: { choices: [{ message: { content: [{ image: 'https://cdn.example/output.png' }] } }] } });
    assert.equal(init.headers.Authorization, undefined);assert.equal(init.redirect, 'manual');return Response.redirect('http://169.254.169.254/secret');
  }, registerArtifact: async () => { throw Error('must not save redirect'); } });
  await assert.rejects(wan.run(input(), await context(t, 'wan2.7-image')), error => error.code === 'service' && error.submissionUnknown);
});

test('Wan native image exposes selected official model prices and refuses a changed quote before POST', async t => {
  let requests = 0;
  const provider = createNativeImageProvider({ providerId: 'aliyun-wan', model: 'wan2.7-image-pro', baseUrl: 'https://workspace.cn-beijing.maas.aliyuncs.com/api/v1', apiKey: 'fixture-wan-key', registerArtifact: async () => ({ id: 'unused' }), fetchImpl: async () => { requests++;throw Error('must not submit'); } });
  const quoted = provider.estimateCost(input());assert.equal(quoted.amount, 0.5);
  assert.equal(provider.estimateCost(input({ model: 'wan2.7-image' })).amount, 0.2);
  const ctx = await context(t, 'wan2.7-image-pro');ctx.job.costEstimate = { ...quoted, amount: 0.2 };
  await assert.rejects(provider.run(input(), ctx), error => error.code === 'input' && /计价已变化/.test(error.message));
  assert.equal(requests, 0);
});

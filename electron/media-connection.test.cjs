const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ProviderSettingsStore } = require('./provider-settings.cjs');
const { createMediaConnectionProvider, connectionRuntimeId } = require('./media-connection.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { initializeProject } = require('./project-store.cjs');
const kinds = ['agent', 'image', 'video', 'audio'];
const models = { agent: ['deepseek/chat', 'qwen/chat'], image: ['vendor-a/image', 'vendor-b/image'], video: ['vendor-a/video', 'vendor-b/video'], audio: ['vendor-a/speech', 'vendor-b/speech'] };
let png;
require('node:test').before(async () => { png = await require('sharp')({ create: { width: 1536, height: 864, channels: 3, background: '#345678' } }).png().toBuffer(); });
function profile(id, key, extra = {}) {
  return { ...Object.fromEntries(kinds.map(kind => [kind, { providerId: 'custom', model: models[kind][0], models: models[kind], ...(kind === 'video' ? { billing: { resolution: '720p', unit: 'second' } } : {}) }])),
    profile: { id, name: id, connection: { providerId: 'custom', baseUrl: 'https://gateway.example/v1', apiKey: key } }, profileCapabilities: kinds, ...extra };
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-connections-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, store: new ProviderSettingsStore(path.join(root, 'settings.json')) };
}
const input = { kind: 'image', shot: 'S01', script: 'test', prompt: 'test', aspectRatio: '16:9', durationSeconds: 4, seed: null, assetRefs: [] };
const context = model => require('./fixtures/provider-context.cjs').providerContext({ job: { id: '22222222-2222-4222-8222-222222222222', model } });

test('two custom profiles share endpoint/key across four capabilities but retain independent curated lists and defaults', async t => {
  const { store, root } = await fixture(t);
  store.save(profile('team', 'fixture-team-key'));
  store.save(profile('personal', 'fixture-personal-key', { defaultVideoProfileId: 'personal' }));
  const reopened = new ProviderSettingsStore(path.join(root, 'settings.json'));
  for (const kind of kinds) {
    const channels = reopened.publicInfo().connections[kind];
    assert.equal(channels.team.model, models[kind][0]);
    assert.deepEqual(channels.personal.models, models[kind]);
    assert.equal(channels.team.baseUrl, channels.personal.baseUrl);
    const saved = kind === 'agent' ? reopened.readStored().agentConnections : reopened.readStored().mediaConnections[kind];
    assert.equal(saved.team.apiKey, 'fixture-team-key'); assert.equal(saved.personal.apiKey, 'fixture-personal-key');
  }
  assert.equal(reopened.publicInfo().video.profileId, 'personal');
  assert.doesNotMatch(JSON.stringify(reopened.publicInfo()), /fixture-(?:team|personal)-key/);
  reopened.setAgentModel('qwen/chat', 'personal');
  assert.equal(reopened.credentials('agent').apiKey, 'fixture-personal-key');
  assert.equal(reopened.publicInfo().connections.agent.personal.model, 'deepseek/chat');
  reopened.save(profile('personal', '', { image: { model: models.image[1], models: models.image } }));
  assert.equal(reopened.publicInfo().connections.image.personal.model, models.image[1]);
  assert.equal(reopened.readStored().mediaConnections.image.personal.apiKey, 'fixture-personal-key');
  reopened.setProfileEnabled('team', false);
  for (const kind of ['image', 'video', 'audio']) assert.deepEqual(reopened.mediaCredentials(kind).map(channel => channel.profileId), ['personal']);
  reopened.removeApiKey('image', 'custom', 'personal');
  for (const kind of kinds) assert.equal(reopened.publicInfo().connections[kind].personal.hasApiKey, false);
});

test('custom protocol and default-model validation is atomic', async t => {
  const { store } = await fixture(t); store.save(profile('team', 'fixture-team-key'));
  const before = store.readStored();
  assert.throws(() => store.save(profile('team', '', { image: { model: 'other', models: models.image } })), /默认模型/);
  assert.throws(() => store.save(profile('team', '', { video: { model: models.video[0], protocol: 'guess-anything' } })), /协议/);
  const retired = profile('retired', 'fixture-key', { video: { model: 'vendor/video', models: ['vendor/video'], protocol: 'videos', billing: { resolution: '720p', unit: 'second' } } });
  retired.profile.connection.baseUrl = 'https://api.openai.com/v1';
  assert.throws(() => store.save(retired), /2026-09-24.*停用/);
  assert.deepEqual(store.readStored(), before);
});

for (const kind of kinds) test(`${kind} discovery works before model selection and isolates retained keys by profile and endpoint`, async t => {
  const { store } = await fixture(t); store.save(profile('team', 'fixture-team-key')); store.save(profile('personal', 'fixture-personal-key'));
  let requests = 0;
  const fetchImpl = async (url, options) => { requests++; assert.equal(url, 'https://gateway.example/v1/models'); assert.equal(options.headers.Authorization, 'Bearer fixture-personal-key'); return Response.json({ data: models[kind].map(id => ({ id })) }); };
  assert.deepEqual(await store.listAgentModels(fetchImpl, { kind, providerId: 'custom', baseUrl: 'https://gateway.example/v1', profileId: 'personal' }), [...models[kind]].sort());
  await assert.rejects(store.listAgentModels(fetchImpl, { kind, providerId: 'custom', baseUrl: 'https://other.example/v1', profileId: 'personal' }), /API Key/);
  assert.equal(requests, 1);
});

for (const kind of ['image', 'video', 'audio']) test(`${kind} production factory submits the chosen model with the chosen profile key`, async t => {
  const { store } = await fixture(t); store.save(profile('team', 'fixture-team-key')); store.save(profile('personal', 'fixture-personal-key'));
  for (const channel of store.mediaCredentials(kind)) {
    const requests = [], reports = [];
    const provider = createMediaConnectionProvider(kind, channel, { pollIntervalMs: 0, readReference: async () => { throw new Error('unused'); },
      fetchImpl: async (url, options) => {
        assert.equal(options.headers.Authorization, `Bearer fixture-${channel.profileId}-key`); requests.push(url);
        if (url.endsWith('/images/generations')) { assert.equal(JSON.parse(options.body).model, models[kind][1]); return Response.json({ data: [{ b64_json: png.toString('base64') }] }); }
        if (url.endsWith('/audio/speech')) { assert.deepEqual(JSON.parse(options.body), { input: 'test', model: models[kind][1], voice: 'alloy', response_format: 'mp3' }); return new Response('audio-bytes', { headers: { 'content-type': 'audio/mpeg' } }); }
        if (url.endsWith('/videos')) { assert.equal(options.body.get('model'), models[kind][1]); assert.equal(options.body.get('seconds'), '4'); return Response.json({ id: 'video-task-1' }); }
        if (url.endsWith('/content')) return new Response(Buffer.from([0,0,0,24,102,116,121,112,109,112,52,50,0,0,0,0]), { headers: { 'content-type': 'video/mp4' } });
        return Response.json({ id: 'video-task-1', status: 'completed' });
      },
      registerArtifact: async file => { assert.ok((await fs.readFile(file)).length); return { id: 'artifact-1', duration: 2 }; }, findArtifact: async () => null,
    });
    assert.equal(provider.connectionId, channel.profileId); assert.deepEqual([...provider.models], models[kind]);
    const ctx = { ...await context(models[kind][1]), report: async update => reports.push(update) };
    const payload = { ...input, kind, model: models[kind][1], ...(kind === 'audio' ? { voice: { id: 'voice', revision: 1, provider: 'custom', voiceId: 'alloy' } } : {}) };
    assert.equal((await provider.run(payload, ctx)).artifactId, 'artifact-1');
    assert.ok(requests.every(url => url.startsWith(channel.baseUrl)));
    assert.throws(() => provider.estimateCost({ ...payload, model: 'unlisted' }), /添加/);
    if (kind === 'audio') assert.throws(() => provider.estimateCost({ ...payload, voice: { ...payload.voice, provider: 'elevenlabs' } }), /音色/);
    if (kind === 'video') { assert.equal(reports[0].providerJobId, 'video-task-1'); await provider.reconcile(payload, { ...ctx, job: { ...ctx.job, providerJobId: 'video-task-1' } }); assert.equal(requests.filter(url => url.endsWith('/videos')).length, 1); }
  }
});

test('queue freezes profile routing; restart retains IDs and missing/disabled configurations do not fall back to another key', async t => {
  const { store, root } = await fixture(t); store.save(profile('team', 'fixture-team-key')); store.save(profile('personal', 'fixture-personal-key'));
  const project = await initializeProject(path.join(root, 'project')); const requests = [];
  const providers = store.mediaCredentials('image').map(channel => createMediaConnectionProvider('image', channel, {
    readReference: async () => { throw new Error('unused'); }, fetchImpl: async (_url, options) => { requests.push({ key: options.headers.Authorization, model: JSON.parse(options.body).model }); return Response.json({ data: [{ b64_json: png.toString('base64') }] }); }, registerArtifact: async () => ({ id: 'artifact-1' }),
  }));
  let queue = new JobQueue(project, { providers, defaultProviderIds: { image: providers[0].id } }); t.after(() => queue.stop());
  assert.equal(queue.info('image', { connectionId: 'personal' }).connectionId, 'personal');
  const catalog = queue.generationServices().filter(item => item.kind === 'image' && item.connectionId);
  assert.deepEqual(catalog.map(item => item.connectionId), ['team', 'personal']);
  assert.deepEqual(catalog[1].models, models.image);
  assert.equal(catalog[1].protocol, 'images');
  assert.doesNotMatch(JSON.stringify(catalog), /fixture-.*-key|gateway.example/);
  assert.throws(() => queue.info('image', { connectionId: 'missing' }), /所选配置/);
  assert.throws(() => queue.info('image', { connectionId: 'personal', providerId: providers[0].id }), /不匹配/);
  const id = queue.enqueue({ ...input, connectionId: 'personal', model: models.image[1] });
  for (let i = 0; i < 100 && queue.list()[0]?.status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(queue.list()[0].status, 'succeeded'); assert.equal(queue.list()[0].id, id);
  assert.deepEqual(requests, [{ key: 'Bearer fixture-personal-key', model: models.image[1] }]);
  assert.equal(queue.list()[0].provider, providers[1].id); queue.stop();
  queue = new JobQueue(project, { providers }); assert.equal(queue.list()[0].provider, providers[1].id);
  assert.equal(connectionRuntimeId('image', store.mediaCredentials('image')[1]), providers[1].id);
  store.setProfileEnabled('personal', false); queue.stop(); queue = new JobQueue(project, { providers: [providers[0]] });
  assert.throws(() => queue.info('image', { connectionId: 'personal' }), /所选配置/);
});

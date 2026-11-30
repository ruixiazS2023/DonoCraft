const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ProviderSettingsStore, normalizeBaseUrl } = require("./provider-settings.cjs");
const { AGENT_PROVIDERS } = require('../shared/agent-providers.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "donocraft-provider-settings-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "provider-settings.json");
  return { file, store: new ProviderSettingsStore(file) };
}

const input = (overrides = {}) => ({
  agent: { providerId: "openai", baseUrl: "https://api.openai.com/v1/", model: "gpt-5.2", apiKey: "sk-agent-secret" },
  image: { providerId: "openai", baseUrl: "https://api.openai.com/v1/", model: "gpt-image-2", apiKey: "sk-image-secret" },
  video: { providerId: "volcengine-ark", baseUrl: "https://ark.example.com/v3/", model: "video-endpoint-1", apiKey: "video-secret-key" },
  ...overrides,
});

test('Image 2.5 models persist and reopen without replacing the saved image key', t => {
  const { store, file } = fixture(t);
  store.save(input());
  for (const model of ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst']) {
    store.save(input({ image: { ...input().image, model, apiKey: '' } }));
    const reopened = new ProviderSettingsStore(file);
    assert.equal(reopened.publicInfo().image.model, model);
    assert.equal(reopened.credentials('image').apiKey, 'sk-image-secret');
    assert.match(fs.readFileSync(file, 'utf8'), /sk-image-secret/);
  }
  assert.throws(() => store.save(input({ image: { ...input().image, model: 'gpt-image-2.5-fly' } })), /不支持/);
});

test('four video services retain independent keys and rates across switching, reopening and removal', t => {
  const { store, file } = fixture(t);
  store.save(input());
  const services = [
    { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-H3', apiKey: 'fixture-minimax-key', billing: { resolution: '768p', unit: 'task', mode: 'manual', unitPrice: 2, durationSeconds: 6, currency: 'CNY' } },
    { providerId: 'kling', baseUrl: 'https://api-singapore.klingai.com/v1', model: 'kling-v3', apiKey: 'fixture-kling-key', billing: { resolution: '1080p', unit: 'second', mode: 'manual', unitPrice: 0.4, currency: 'USD' } },
    { providerId: 'aliyun-wan', baseUrl: 'https://dashscope.aliyuncs.com/api/v1', model: 'wan2.6-t2v', apiKey: 'fixture-wan-key' },
  ];
  for (const video of services) store.save(input({ video, defaultVideoProviderId: 'volcengine-ark' }));
  const reopened = new ProviderSettingsStore(file);
  assert.equal(reopened.publicInfo().video.providerId, 'volcengine-ark');
  assert.equal(Object.keys(reopened.publicInfo().videoServices).length, 4);
  for (const video of services) assert.equal(reopened.credentials('video', video.providerId).apiKey, video.apiKey);
  assert.equal(reopened.videoCredentials().length, 4);
  const before = reopened.readStored().videoServices;
  reopened.save(input({ video: { ...services[1], apiKey: '' }, defaultVideoProviderId: 'kling' }));
  assert.deepEqual(reopened.readStored().videoServices, before);
  reopened.removeApiKey('video', 'minimax');
  assert.equal(reopened.credentials('video', 'minimax').apiKey, '');
  assert.equal(reopened.credentials('video').apiKey, 'fixture-kling-key');
  const publicText = JSON.stringify(reopened.publicInfo()), disk = fs.readFileSync(file, 'utf8');
  for (const service of services) {
    assert.ok(!publicText.includes(service.apiKey));
    assert.equal(disk.includes(service.apiKey), service.providerId !== 'minimax', 'removed keys leave disk while retained keys remain');
  }
  assert.equal(reopened.publicInfo().videoServices['aliyun-wan'].billing.unit, 'second');
  reopened.save(input({ video: { ...services[2], billing: { resolution: '720p', unit: 'task', mode: 'manual', unitPrice: 1, durationSeconds: 2 } }, defaultVideoProviderId: 'kling' }));
  assert.equal(reopened.publicInfo().videoServices['aliyun-wan'].billing.durationSeconds, 2);
  assert.throws(() => reopened.save(input({ video: { ...services[1], model: 'wan2.6-t2v' } })), /不支持/);
  assert.throws(() => reopened.save(input({ video: { ...services[1], billing: { resolution: '480p', unit: 'second' } } })), /分辨率/);
});

test('audio credentials stay local, are preserved by other model edits and can be removed independently', t => {
  const { file, store } = fixture(t);
  const audio = { providerId: 'elevenlabs', baseUrl: 'https://api.elevenlabs.io/v1', model: 'eleven_multilingual_v2', apiKey: 'speech-secret-key' };
  const result = store.save(input({ audio }));
  assert.equal(result.audio.configured, true);
  assert.equal(store.credentials('audio').apiKey, audio.apiKey);
  assert.match(fs.readFileSync(file, 'utf8'), /speech-secret-key/);
  store.save(input());
  assert.equal(new ProviderSettingsStore(file).credentials('audio').apiKey, audio.apiKey);
  assert.equal(store.previewSave(input()).audio.providerId, 'elevenlabs-audio');
  store.removeApiKey('audio');
  assert.equal(store.publicInfo().audio.hasApiKey, false);
  assert.equal(store.credentials('video').apiKey, 'video-secret-key');
  assert.throws(() => store.save(input({ audio: { ...audio, model: 'unsupported-model' } })), /不支持该模型/);
});

test('MiniMax video and audio settings use independent local keys and preview the actual runtime providers', t => {
  const { store, file } = fixture(t);
  const video = { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-Hailuo-2.3', apiKey: 'minimax-video-secret',
    billing: { resolution: '768p', mode: 'manual', unit: 'task', unitPrice: 2, currency: 'CNY', maxAmount: 5, durationSeconds: 6 } };
  const audio = { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', model: 'speech-2.8-hd', apiKey: 'minimax-audio-secret' };
  const preview = store.previewSave(input({ video, audio }));
  assert.equal(preview.video.providerId, 'minimax-video');
  assert.equal(preview.audio.providerId, 'minimax-audio');
  store.save(input({ video, audio }));
  const reopened = new ProviderSettingsStore(file);
  assert.equal(reopened.credentials('audio').apiKey, audio.apiKey);
  assert.equal(reopened.credentials('video').billing.durationSeconds, 6);
  assert.equal(reopened.previewRemove('image').video.providerId, 'minimax-video');
  assert.equal(reopened.previewRemove('audio').audio.providerId, 'local-demo');
  assert.match(fs.readFileSync(file, 'utf8'), /minimax-video-secret|minimax-audio-secret/);
  assert.throws(() => store.save(input({ video: { ...video, billing: { resolution: '720p' } }, audio })), /支持的分辨率/);
});

test('H3 settings validate model-specific resolution and pricing duration', t => {
  const { store } = fixture(t);
  const video = { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-H3', apiKey: 'fixture-key',
    billing: { resolution: '2k', mode: 'manual', unit: 'task', unitPrice: 2, currency: 'CNY', maxAmount: 3, durationSeconds: 4 } };
  assert.equal(store.save(input({ video })).video.model, 'MiniMax-H3');
  assert.throws(() => store.save(input({ video: { ...video, billing: { ...video.billing, resolution: '480p' } } })), /分辨率/);
  assert.throws(() => store.save(input({ video: { ...video, model: 'MiniMax-H3-Max', billing: { ...video.billing, resolution: '768p' } } })), /时长/);
});

test("stores separate agent, image and video keys and exposes only safe metadata", (t) => {
  const { file, store } = fixture(t);
  const result = store.save(input());
  assert.deepEqual(result.agent, {
    providerId: "openai", providerName: "OpenAI", profileId: "agent:openai", profileName: "OpenAI", enabled: true,
    baseUrl: "https://api.openai.com/v1", model: "gpt-5.2", models: ["gpt-5.2"],
    configured: true, hasApiKey: true, apiKeyHint: "••••cret",
    videoCapability: { status: "unknown", model: "gpt-5.2" }, videoCapabilities: { "gpt-5.2": { status: "unknown", model: "gpt-5.2" } },
  });
  assert.deepEqual(result.image, {
    providerId: "openai", providerName: "OpenAI", profileId: "image:openai", profileName: "OpenAI", enabled: true,
    baseUrl: "https://api.openai.com/v1", model: "gpt-image-2", models: ["gpt-image-2"],
    configured: true, hasApiKey: true, apiKeyHint: "••••cret",
  });
  assert.deepEqual(result.video, {
    providerId: "volcengine-ark", providerName: "火山方舟", profileId: "video:volcengine-ark", profileName: "火山方舟", enabled: true,
    baseUrl: "https://ark.example.com/v3", model: "video-endpoint-1", models: ["video-endpoint-1"],
    configured: true, hasApiKey: true, apiKeyHint: "••••-key",
    billing: require('./video-pricing.cjs').DEFAULT_BILLING,
  });
  assert.equal(result.configured, true);
  const onDisk = fs.readFileSync(file, "utf8");
  assert.match(onDisk, /sk-agent-secret|sk-image-secret|video-secret-key/);
  assert.equal(store.credentials("agent").apiKey, "sk-agent-secret");
  assert.equal(store.credentials("image").apiKey, "sk-image-secret");
  assert.equal(store.credentials("video").apiKey, "video-secret-key");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('one named profile can serve multiple capabilities and be disabled as a unit', t => {
  const { store, file } = fixture(t);
  store.save(input());
  const saved = store.save(input({
    video: { providerId: 'minimax', model: 'MiniMax-H3', billing: { resolution: '768p' } },
    audio: { providerId: 'minimax', model: 'speech-2.8-hd' },
    defaultVideoProfileId: 'studio-primary',
    profile: { id: 'studio-primary', name: '工作室主力', enabled: true,
      connection: { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'fixture-shared-key' } },
    profileCapabilities: ['video', 'audio'],
  }));
  assert.equal(saved.audio.profileName, '工作室主力');
  assert.equal(saved.video.profileName, '工作室主力');
  assert.equal(saved.audio.profileId, saved.video.profileId);
  assert.notEqual(saved.audio.profileId, saved.agent.profileId);
  assert.deepEqual(saved.profiles.find(profile => profile.id === saved.audio.profileId), {
    id: saved.audio.profileId, name: '工作室主力', enabled: true, capabilities: ['video', 'audio'],
  });
  assert.equal(store.credentials('audio').apiKey, 'fixture-shared-key');
  assert.equal(new ProviderSettingsStore(file).credentials('video').apiKey, 'fixture-shared-key');
  assert.equal(store.readStored().audio.apiKey, store.readStored().video.apiKey);
  assert.match(fs.readFileSync(file, 'utf8'), /fixture-shared-key/);
  const disabled = store.setProfileEnabled(saved.audio.profileId, false);
  assert.equal(disabled.audio.enabled, false);
  assert.equal(disabled.video.enabled, false);
  assert.equal(disabled.agent.enabled, true);
  assert.equal(store.credentials('audio'), null);
  assert.equal(store.credentials('video'), null);
  const reenabled = store.setProfileEnabled(saved.audio.profileId, true);
  assert.equal(reenabled.audio.enabled, true);
  assert.equal(store.credentials('video').apiKey, 'fixture-shared-key');
  assert.equal(store.previewRemove('audio').video.providerId, 'local-demo');
  store.removeApiKey('audio');
  assert.equal(store.publicInfo().video.hasApiKey, false);
  assert.equal(store.publicInfo().audio.hasApiKey, false);
  assert.equal(store.publicInfo().agent.hasApiKey, true);
});

test('editing a shared connection updates every capability and can extend it using its retained key', t => {
  const { store } = fixture(t);
  const connection = { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'fixture-shared-openai' };
  const initial = store.save(input({ profile: { name: '共享 OpenAI', connection }, profileCapabilities: ['agent'] }));
  const editing = input({ profile: { id: initial.agent.profileId, name: '共享 OpenAI 新名字', connection: { ...connection, apiKey: '' } }, profileCapabilities: ['agent', 'image'] });
  const extended = store.save(editing);
  assert.equal(extended.image.profileId, extended.agent.profileId);
  assert.equal(store.credentials('image').apiKey, 'fixture-shared-openai');
  store.save({ ...editing, profile: { ...editing.profile, connection: { ...connection, baseUrl: 'https://gateway.example/v1', apiKey: 'fixture-rotated-openai' } } });
  for (const kind of ['agent', 'image']) {
    assert.equal(store.credentials(kind).baseUrl, 'https://gateway.example/v1');
    assert.equal(store.credentials(kind).apiKey, 'fixture-rotated-openai');
    assert.equal(store.publicInfo()[kind].profileName, '共享 OpenAI 新名字');
  }
  const detached = store.save({ ...editing, profile: { ...editing.profile, connection: { ...connection, apiKey: '' } }, profileCapabilities: ['agent'] });
  assert.notEqual(detached.agent.profileId, detached.image.profileId);
  assert.equal(store.credentials('image').apiKey, 'fixture-rotated-openai');
});

test('shared profiles reject unsupported capabilities and invalid connections without changing saved settings', t => {
  const { store, file } = fixture(t);
  store.save(input());
  const before = fs.readFileSync(file, 'utf8');
  const profile = { name: 'MiniMax', connection: { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'fixture-key' } };
  assert.throws(() => store.save(input({ profile, profileCapabilities: ['image', 'video'] })), /不支持该模型/);
  assert.throws(() => store.save(input({ profile: { ...profile, connection: { ...profile.connection, providerId: 'volcengine-ark' } }, profileCapabilities: ['audio'] })), /有效的模型服务商/);
  assert.throws(() => store.save(input({ profile, profileCapabilities: {} })), /有效能力/);
  assert.throws(() => store.save(input({ profile: { ...profile, connection: { ...profile.connection, baseUrl: 'http://remote.example' } }, profileCapabilities: ['video'] })), /HTTPS/);
  assert.throws(() => store.save(input({ profile: { ...profile, connection: { ...profile.connection, apiKey: '' } }, profileCapabilities: ['video'] })), /API Key/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('the first non-video profile saves without a configured default video or unrelated credentials', t => {
  for (const [kind, providerId, model] of [['agent', 'openai', 'gpt-5.2'], ['image', 'openai', 'gpt-image-2'], ['audio', 'elevenlabs', 'eleven_multilingual_v2']]) {
    const { store, file } = fixture(t);
    const saved = store.save(input({
      [kind]: { providerId, model }, defaultVideoProviderId: 'volcengine-ark',
      profile: { name: '首次连接', connection: { providerId, baseUrl: `https://api.${providerId}.com/v1`, apiKey: 'fixture-first-shared' } },
      profileCapabilities: [kind],
    }));
    assert.equal(saved[kind].configured, true);
    assert.equal(saved.video.providerId, 'local-demo');
    const reopened = new ProviderSettingsStore(file);
    assert.equal(reopened.credentials(kind).apiKey, 'fixture-first-shared');
    for (const other of ['agent', 'image', 'video', 'audio'].filter(value => value !== kind)) assert.equal(reopened.publicInfo()[other].hasApiKey, false);
  }
});

test('changing a shared video provider separates the previous service and retains its key', t => {
  const { store } = fixture(t);
  const first = store.save(input({
    video: { providerId: 'minimax', model: 'MiniMax-H3', billing: { resolution: '768p' } },
    profile: { name: '主力视频', connection: { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', apiKey: 'fixture-original-key' } },
    profileCapabilities: ['video'],
  }));
  const switched = store.save(input({
    video: { providerId: 'kling', model: 'kling-v3', billing: { resolution: '1080p', mode: 'manual', unit: 'second', unitPrice: 0.4, currency: 'USD' } }, defaultVideoProviderId: 'minimax',
    profile: { id: first.video.profileId, name: '可灵配置', connection: { providerId: 'kling', baseUrl: 'https://api-singapore.klingai.com/v1', apiKey: 'fixture-next-key' } },
    profileCapabilities: ['video'],
  }));
  assert.notEqual(switched.videoServices.minimax.profileId, switched.videoServices.kling.profileId);
  assert.equal(store.credentials('video', 'minimax').apiKey, 'fixture-original-key');
  assert.equal(store.credentials('video', 'kling').apiKey, 'fixture-next-key');
  store.setProfileEnabled(switched.videoServices.kling.profileId, false);
  assert.equal(store.publicInfo().video.enabled, true);
  assert.equal(store.credentials('video', 'kling'), null);
});

test('profile names are validated and never expose credentials', t => {
  const { store } = fixture(t);
  assert.throws(() => store.save(input({ profile: { name: '' }, profileCapabilities: ['agent'] })), /配置名称/);
  assert.throws(() => store.save(input({ profile: { name: '   ' }, profileCapabilities: ['agent'] })), /配置名称/);
  assert.throws(() => store.save(input({ profile: { name: 'x'.repeat(81) }, profileCapabilities: ['agent'] })), /配置名称/);
  const result = store.save(input({ profile: { name: '安全配置', enabled: false, connection: input().agent }, profileCapabilities: ['agent'] }));
  assert.equal(result.agent.enabled, false);
  assert.doesNotMatch(JSON.stringify(result), /sk-agent-secret/);
});

test("keeps each existing key when left blank and removes only the requested key", (t) => {
  const { store } = fixture(t);
  store.save(input());
  const updated = store.save(input({
    agent: { providerId: "openai", baseUrl: "https://gateway.example.com/v1", model: "gpt-5.2", apiKey: "" },
    image: { providerId: "openai", baseUrl: "https://gateway.example.com/v1", model: "gpt-image-2", apiKey: "" },
    video: { providerId: "volcengine-ark", baseUrl: "https://ark-two.example/api", model: "endpoint-2", apiKey: "" },
  }));
  assert.equal(updated.agent.apiKeyHint, "••••cret");
  assert.equal(updated.image.apiKeyHint, "••••cret");
  assert.equal(updated.video.apiKeyHint, "••••-key");
  const removed = store.removeApiKey("image");
  assert.equal(removed.image.hasApiKey, false);
  assert.equal(removed.video.hasApiKey, true);
  assert.equal(store.credentials("image").apiKey, "");
  assert.equal(store.credentials("video").apiKey, "video-secret-key");
});

test('video pricing survives settings edits and reopening, while a changed model loses an omitted custom rate', t => {
  const { store, file } = fixture(t);
  const video = { ...input().video, billing: { mode: 'manual', unit: 'second', unitPrice: 0.5, currency: 'USD', maxAmount: 5, resolution: '1080p' } };
  store.save(input({ video }));
  assert.equal(new ProviderSettingsStore(file).publicInfo().video.billing.unitPrice, 0.5);
  store.save(input());
  assert.equal(store.publicInfo().video.billing.maxAmount, 5);
  assert.equal(store.credentials('video').billing.model, video.model);
  store.save(input({ video: { ...input().video, model: 'different-model' } }));
  assert.equal(store.publicInfo().video.billing.mode, 'automatic');
  assert.equal(store.publicInfo().video.billing.unitPrice, null);
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.save(input({ video: { ...video, billing: { maxAmount: -1 } } })), /预算/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test("supports explicit local demo selection without storing credentials", (t) => {
  const { store } = fixture(t);
  const result = store.save({
    image: { providerId: "local-demo", baseUrl: "", model: "", apiKey: "ignored-secret" },
    video: { providerId: "local-demo", baseUrl: "", model: "", apiKey: "ignored-secret" },
    agent: { providerId: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-5.2", apiKey: "agent-secret-key" },
  });
  assert.equal(result.image.configured, true);
  assert.equal(result.video.configured, true);
  assert.equal(result.image.model, "demo-v1");
  assert.equal(result.image.hasApiKey, false);
  assert.equal(store.credentials("image"), null);
});

test("rejects unsafe remote URLs and credentials in URLs", () => {
  for (const value of ["http://api.example.com", "ftp://example.com", "https://user:pass@example.com", "https://example.com/v1?key=x", "not-a-url"]) {
    assert.throws(() => normalizeBaseUrl(value));
  }
  assert.equal(normalizeBaseUrl("http://localhost:8188/v1"), "http://localhost:8188/v1");
  assert.equal(normalizeBaseUrl("http://127.0.0.1:8188"), "http://127.0.0.1:8188");
});

test("requires the Official V3 base path for Guyscode video keys", (t) => {
  const { store } = fixture(t);
  const video = { ...input().video, baseUrl: "https://api.guyscode.com", model: "doubao-seedance-2-0-260128" };
  assert.throws(() => store.save(input({ video })), /api\/v3/);
  assert.equal(store.save(input({ video: { ...video, baseUrl: "https://api.guyscode.com/api/v3" } })).video.configured, true);
});

test("local storage never accesses an OS keychain and public metadata hides full keys", (t) => {
  const { file } = fixture(t);
  const store = new ProviderSettingsStore(file);
  store.save(input());
  const reopened = new ProviderSettingsStore(file);
  for (const kind of ['agent', 'image', 'video']) assert.equal(reopened.credentials(kind).apiKey, input()[kind].apiKey);
  const publicText = JSON.stringify(reopened.publicInfo());
  for (const kind of ['agent', 'image', 'video']) assert.ok(!publicText.includes(input()[kind].apiKey));
  assert.equal(reopened.publicInfo().requiresKeyReentry, false);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("retired encrypted formats require reentry without decoding or changing the file", (t) => {
  const { file, store } = fixture(t);
  for (const version of [2, 3, 4, 5]) {
    const old = JSON.stringify({ version, encryptedApiKey: "old-encrypted-value", updatedAt: "2026-09-01T00:00:00.000Z" });
    fs.writeFileSync(file, old);
    const result = store.publicInfo();
    assert.equal(result.requiresKeyReentry, true);
    assert.equal(result.agent.hasApiKey, false);
    assert.equal(result.video.hasApiKey, false);
    assert.equal(store.credentials('agent').apiKey, '');
    assert.equal(fs.readFileSync(file, 'utf8'), old);
  }
  assert.equal(store.save(input()).requiresKeyReentry, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 6);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /old-encrypted-value|encryptedApiKey/);
});

test("fails closed when the settings file is malformed", (t) => {
  const { file, store } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 6, image: {}, video: {}, updatedAt: "2026-09-01T00:00:00.000Z" }));
  const original = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.publicInfo(), /配置不可读取/);
  assert.throws(() => store.save(input()), /配置不可读取/);
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'invalid settings must not be overwritten');
});

test('switching the agent model preserves local keys and generation settings', t => {
  const { store } = fixture(t);
  store.save(input({ agent: { ...input().agent, models: ['gpt-5.2', 'custom-agent-v2'] } }));
  const before = store.readStored();
  const result = store.setAgentModel('custom-agent-v2');
  const after = store.readStored();
  assert.equal(result.agent.model, 'custom-agent-v2');
  assert.equal(store.credentials('agent').model, 'custom-agent-v2');
  assert.equal(after.agent.apiKey, before.agent.apiKey);
  assert.deepEqual(after.image, before.image);
  assert.deepEqual(after.video, before.video);
  assert.throws(() => store.setAgentModel('bad\nmodel'), /模型/);
  assert.deepEqual(store.readStored(), after);
});

test('model listing uses the configured endpoint and keeps keys and malformed entries out of results', async t => {
  const { store } = fixture(t);
  store.save(input({ agent: { ...input().agent, baseUrl: 'https://gateway.example.com/v1' } }));
  const before = store.readStored();
  const models = await store.listAgentModels(async (url, options) => {
    assert.equal(url, 'https://gateway.example.com/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer sk-agent-secret');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return Response.json({ data: [{ id: 'agent-b' }, { id: 'agent-a' }, { id: 'agent-b' }, { id: 'gpt-image-2' }, { id: 'gemini-flash-image' }, { id: 'sora-2' }, { id: 'gpt-4o-mini-tts' }, { id: 'text-embedding-3-large' }, { id: 'Qwen3-VL-custom' }, { id: '\n' }, { id: 5 }, null] });
  });
  assert.deepEqual(models, ['Qwen3-VL-custom', 'agent-a', 'agent-b']);
  assert.deepEqual(store.readStored(), before);
  await assert.rejects(store.listAgentModels(async () => { throw new Error('sk-agent-secret'); }), error => !error.message.includes('sk-agent-secret'));
  await assert.rejects(store.listAgentModels(async () => Response.json({ error: { message: 'sk-agent-secret' } }, { status: 401 })), /API Key 和权限/);
  await assert.rejects(store.listAgentModels(async () => new Response('', { status: 404 })), /手动输入/);
  await assert.rejects(store.listAgentModels(async () => Response.json({ models: [] })), /手动输入/);
  await assert.rejects(store.listAgentModels(async () => new Response('x', { headers: { 'content-length': String(2 * 1024 * 1024) } })), /过大/);
  await assert.rejects(store.listAgentModels(async () => new Response('x'.repeat(1024 * 1024 + 1))), /过大/);
});

test('all agent providers persist local keys, allow custom models and never reuse a different provider key', async t => {
  const { store, file } = fixture(t);
  for (const [providerId, provider] of Object.entries(AGENT_PROVIDERS)) {
    const agent = { providerId, baseUrl: provider.baseUrl || "https://custom.example/v1", model: provider.models[0] || "gateway-model", models: [provider.models[0] || "gateway-model", 'custom-agent-v2'], apiKey: `secret-for-${providerId}` };
    const saved = store.save(input({ agent }));
    assert.equal(saved.agent.providerName, provider.name);
    assert.equal(saved.agent.configured, true);
    assert.equal(store.previewSave(input({ agent: { ...agent, apiKey: '' } })).agent.providerId, `${providerId}-agent`);
    assert.equal(store.previewRemove('image').agent.providerId, `${providerId}-agent`);
    assert.equal(new ProviderSettingsStore(file).credentials('agent').apiKey, agent.apiKey);
    assert.match(fs.readFileSync(file, 'utf8'), new RegExp(agent.apiKey));
    assert.doesNotMatch(JSON.stringify(saved), new RegExp(agent.apiKey));
    const models = await store.listAgentModels(async (url, options) => {
      assert.equal(url, `${agent.baseUrl}/models`);
      if (providerId === 'anthropic') {
        assert.equal(options.headers['x-api-key'], agent.apiKey);
        assert.equal(options.headers['anthropic-version'], '2023-06-01');
        assert.equal(options.headers.Authorization, undefined);
      } else assert.equal(options.headers.Authorization, `Bearer ${agent.apiKey}`);
      return Response.json({ data: [{ id: 'custom-agent-v2' }] });
    });
    assert.deepEqual(models, ['custom-agent-v2']);
    const previous = store.readStored();
    store.setAgentModel('custom-agent-v2');
    assert.equal(store.readStored().agent.apiKey, previous.agent.apiKey);
    assert.deepEqual(store.readStored().image, previous.image);
    assert.deepEqual(store.readStored().video, previous.video);
    const nextId = providerId === 'deepseek' ? 'kimi' : 'deepseek';
    const next = AGENT_PROVIDERS[nextId];
    assert.equal(store.save(input({ agent: { providerId: nextId, baseUrl: next.baseUrl, model: next.models[0], apiKey: '' } })).agent.hasApiKey, false);
    assert.equal(store.credentials('agent').apiKey, '');
  }
});

test('curated connections switch credentials independently, preserve defaults and survive edits and restart', t => {
  const { store, file } = fixture(t);
  const save = (id, providerId, key, models = ['shared-model', 'second-model']) => store.save(input({
    agent: { providerId, baseUrl: AGENT_PROVIDERS[providerId].baseUrl, model: models[0], models },
    profile: { id, name: id, connection: { providerId, baseUrl: AGENT_PROVIDERS[providerId].baseUrl, apiKey: key } }, profileCapabilities: ['agent'],
  }));
  save('studio-a', 'deepseek', 'secret-studio-a');
  save('studio-b', 'deepseek', 'secret-studio-b');
  save('studio-c', 'aliyun', 'secret-studio-c');
  assert.equal(Object.keys(store.publicInfo().agentConnections).length, 3);
  assert.equal(store.publicInfo().agent.profileId, 'studio-a');
  store.setAgentModel('second-model', 'studio-b');
  assert.equal(store.credentials('agent').apiKey, 'secret-studio-b');
  assert.equal(store.publicInfo().agentConnections['studio-b'].model, 'shared-model');
  save('studio-a', 'deepseek', '', ['shared-model']);
  assert.equal(store.publicInfo().agent.model, 'second-model');
  assert.equal(store.credentials('agent').apiKey, 'secret-studio-b');
  const reopened = new ProviderSettingsStore(file);
  reopened.setAgentModel('shared-model', 'studio-c');
  assert.equal(reopened.credentials('agent').providerId, 'aliyun');
  assert.equal(reopened.credentials('agent').apiKey, 'secret-studio-c');
  assert.throws(() => reopened.setAgentModel('not-curated', 'studio-c'), /添加/);
  reopened.setProfileEnabled('studio-b', false);
  assert.throws(() => reopened.setAgentModel('shared-model', 'studio-b'), /未启用/);
  reopened.removeApiKey('agent', undefined, 'studio-a');
  assert.equal(reopened.publicInfo().agentConnections['studio-a'].hasApiKey, false);
  assert.equal(reopened.credentials('agent').apiKey, 'secret-studio-c');
  assert.doesNotMatch(JSON.stringify(reopened.publicInfo()), /secret-studio/);
});

test('draft model discovery needs no model or save and never sends a retained key to another endpoint', async t => {
  const { store } = fixture(t);
  const draft = { providerId: 'deepseek', baseUrl: 'https://gateway.example/v1', apiKey: 'draft-secret' };
  const fetcher = async (url, options) => {
    assert.equal(url, 'https://gateway.example/v1/models');
    assert.equal(options.headers.Authorization, 'Bearer draft-secret');
    return Response.json({ data: [{ id: 'custom-model' }] });
  };
  assert.deepEqual(await store.listAgentModels(fetcher, draft), ['custom-model']);
  assert.equal(store.readStored(), null);
  const saved = store.save(input({ agent: { ...draft, model: 'custom-model' } }));
  const retained = { ...draft, apiKey: '', profileId: saved.agent.profileId };
  assert.deepEqual(await store.listAgentModels(fetcher, retained), ['custom-model']);
  let called = false;
  for (const change of [{ baseUrl: 'https://other.example/v1' }, { profileId: 'wrong' }, { providerId: 'kimi' }]) {
    await assert.rejects(store.listAgentModels(async () => { called = true; }, { ...retained, ...change }), /API Key/);
  }
  assert.equal(called, false);
});


test('draft discovery can use a saved image connection when adding Dono to the shared profile', async t => {
  const { store } = fixture(t);
  const value = store.save(input());
  const models = await store.listAgentModels(async (_url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer sk-image-secret');
    return Response.json({ data: [{ id: 'shared-language-model' }] });
  }, { providerId: 'openai', baseUrl: value.image.baseUrl, profileId: value.image.profileId, apiKey: '' });
  assert.deepEqual(models, ['shared-language-model']);
});

test('万相新配置引导专属域名，API Host保存为原生接口并保持地域和已保存通用地址', t => {
  const {normalizeWanBaseUrl}=require('../shared/video-services.cjs'),{modelConnections}=require('../shared/model-connections.cjs');
  assert.equal(modelConnections['aliyun-wan'].baseUrl,'');
  for(const region of ['cn-beijing','ap-southeast-1']){
    const host=`llm-fixture.${region}.maas.aliyuncs.com`;
    assert.equal(normalizeWanBaseUrl(host),`https://${host}/api/v1`);
    assert.equal(normalizeWanBaseUrl(`https://${host}/`),`https://${host}/api/v1`);
    assert.equal(normalizeWanBaseUrl(`https://${host}/api/v1/`),`https://${host}/api/v1`);
    for (const suffix of ['/compatible-mode/v1', '/compatible-mode/v1/']) assert.equal(normalizeWanBaseUrl(`https://${host}${suffix}`), `https://${host}/api/v1`);
  }
  for(const value of ['https://gateway.example','http://llm-fixture.cn-beijing.maas.aliyuncs.com','https://user:password@llm-fixture.cn-beijing.maas.aliyuncs.com','https://llm-fixture.cn-beijing.maas.aliyuncs.com:8443','https://llm-fixture.cn-beijing.maas.aliyuncs.com?key=secret','https://gateway.example/compatible-mode/v1','https://llm-fixture.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/models'])assert.equal(normalizeWanBaseUrl(value),value);
  const {store}=fixture(t),base={agent:{providerId:'openai',baseUrl:'https://api.openai.com/v1',model:AGENT_PROVIDERS.openai.models[0],apiKey:'fixture-agent-key'},image:{providerId:'local-demo'}};
  store.save({...base,video:{providerId:'aliyun-wan',baseUrl:'llm-fixture.cn-beijing.maas.aliyuncs.com',model:'wan2.7-videoedit',apiKey:'fixture-wan-key'}});
  assert.equal(store.credentials('video').baseUrl,'https://llm-fixture.cn-beijing.maas.aliyuncs.com/api/v1');
  store.save({...base,video:{providerId:'aliyun-wan',baseUrl:'https://dashscope.aliyuncs.com/api/v1',model:'wan2.7-videoedit',apiKey:''}});
  assert.equal(store.credentials('video').baseUrl,'https://dashscope.aliyuncs.com/api/v1');
});

test('Wan native model catalogue uses model fields, capability filters and all pages over HTTP', async t => {
  const { store } = fixture(t);
  const requests = [];
  const server = require('node:http').createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');requests.push(url);
    assert.equal(request.headers.authorization, 'Bearer fixture-wan-key');
    assert.equal(url.pathname, '/api/v1/models');assert.equal(url.searchParams.get('providers'), 'wan');
    assert.equal(url.searchParams.get('page_size'), '100');
    const page = Number(url.searchParams.get('page_no'));
    const models = url.searchParams.get('capabilities') === 'IG' ? ['wan2.7-image-pro', 'wan2.7-image'] : ['wan2.6-t2v', 'wan2.6-i2v'];
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ success: true, code: null, output: { total: 2, page_no: page, page_size: 1, models: [{ model: models[page - 1] }] } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));t.after(() => server.close());
  for (const kind of ['image', 'video']) {
    const models = await store.listAgentModels(fetch, { kind, providerId: 'aliyun-wan', baseUrl: `http://127.0.0.1:${server.address().port}/api/v1`, apiKey: 'fixture-wan-key' });
    assert.deepEqual(models, kind === 'image' ? ['wan2.7-image', 'wan2.7-image-pro'] : ['wan2.6-i2v', 'wan2.6-t2v']);
  }
  assert.equal(requests.length, 4);
});

test('Wan catalogue rejects malformed, failed and unbounded pagination without leaking secrets', async t => {
  const { store } = fixture(t);
  const connection = { kind: 'image', providerId: 'aliyun-wan', baseUrl: 'fixture.cn-beijing.maas.aliyuncs.com', apiKey: 'fixture-wan-secret' };
  for (const payload of [
    { success: false, code: 'InvalidApiKey', message: connection.apiKey },
    { output: { total: 1, page_no: 1, models: [] } },
    { output: { total: 1, page_no: 2, models: [{ model: 'wan2.7-image' }] } },
    { output: { total: '1', page_no: 1, models: [{ model: 'wan2.7-image' }] } },
    { data: [{ id: 'wan2.7-image' }] },
  ]) await assert.rejects(store.listAgentModels(async () => Response.json(payload), connection), error => !error.message.includes(connection.apiKey));
  let calls = 0;
  await assert.rejects(store.listAgentModels(async url => {
    calls++;assert.ok(url.startsWith('https://fixture.cn-beijing.maas.aliyuncs.com/api/v1/models?'));
    return Response.json({ output: { total: 10000, page_no: calls, models: [{ model: 'wan2.7-image' }] } });
  }, connection), /过大/);
  assert.equal(calls, 20);
  await assert.rejects(store.listAgentModels(async () => Response.json({ message: connection.apiKey }, { status: 403 }), connection), /API Key 和权限/);
});


test('Wan pasted Qwen compatible URL and previously saved URL use the native path without moving keys across hosts', async t => {
  const { store, file } = fixture(t);
  const host = 'https://workspace.cn-beijing.maas.aliyuncs.com';
  store.save(input({ image: { providerId: 'aliyun-wan', profileId: 'wan-image', baseUrl: host + '/compatible-mode/v1', model: 'wan2.7-image', apiKey: 'wan-fixture-secret' } }));
  assert.equal(store.credentials('image').baseUrl, host + '/api/v1');
  const profileId = store.publicInfo().image.profileId;
  // Simulate the exact address persisted by the previous build, including shared profile entries.
  const old = JSON.parse(fs.readFileSync(file, 'utf8').replaceAll(host + '/api/v1', host + '/compatible-mode/v1'));
  fs.writeFileSync(file, JSON.stringify(old));
  assert.equal(store.publicInfo().image.baseUrl, host + '/api/v1');
  for (const suffix of ['/compatible-mode/v1', '/api/v1']) {
    assert.deepEqual(await store.listAgentModels(async (url, options) => {
      assert.ok(url.startsWith(host + '/api/v1/models?'));assert.equal(options.headers.Authorization, 'Bearer wan-fixture-secret');
      return Response.json({ success: true, output: { total: 1, page_no: 1, models: [{ model: 'wan2.7-image' }] } });
    }, { kind: 'image', providerId: 'aliyun-wan', profileId, apiKey: '', baseUrl: host + suffix }), ['wan2.7-image']);
  }
  await assert.rejects(store.listAgentModels(() => assert.fail('Never send a retained key to a different host'), {
    kind: 'image', providerId: 'aliyun-wan', profileId, apiKey: '', baseUrl: 'https://another.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
  }), /API Key/);
  assert.equal(JSON.stringify(store.publicInfo()).includes('wan-fixture-secret'), false);
});

test('disabled image defaults resolve to an enabled connection, while disabled explicit bindings stay unavailable', t => {
  const { store, file } = fixture(t);
  const save = (id, key) => store.save(input({
    profile: { id, name: id, connection: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: key } },
    profileCapabilities: ['image'],
  }));
  save('image-a', 'image-key-a'); save('image-b', 'image-key-b');
  assert.equal(store.publicInfo().image.profileId, 'image-a');
  store.setProfileEnabled('image-a', false);
  assert.equal(store.publicInfo().image.profileId, 'image-b');
  assert.equal(store.credentials('image').apiKey, 'image-key-b');
  assert.equal(store.publicInfo().connections.image['image-a'].enabled, false);
  assert.equal(new ProviderSettingsStore(file).publicInfo().image.profileId, 'image-b');
  store.setProfileEnabled('image-b', false);
  assert.equal(store.credentials('image'), null);
  assert.equal(store.publicInfo().image.enabled, false);
  assert.equal(store.mediaCredentials('image').length, 0);
  store.setProfileEnabled('image-b', true);
  assert.equal(store.publicInfo().image.profileId, 'image-b');
  assert.equal(store.credentials('image').apiKey, 'image-key-b');
});

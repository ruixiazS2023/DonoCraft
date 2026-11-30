const { writeAtomic } = require('./atomic-file.cjs');
const { operationError } = require('./operation-error.cjs');
const { normalizeProtocol } = require('../shared/connection-protocols.cjs');
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { normalizeVideoBilling } = require('./video-pricing.cjs');
const minimax = require('../shared/minimax-options.cjs');
const { videoServices, runtimeVideoProviderId, videoResolutions, videoDurations, normalizeWanBaseUrl } = require('../shared/video-services.cjs');
const { AGENT_PROVIDERS } = require('../shared/agent-providers.cjs');
const { imageServices } = require('../shared/image-services.cjs');
const { audioServices } = require('../shared/audio-services.cjs');

const PROVIDER_KINDS = ["agent", "image", "video", "audio"];
const PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,63}$/;
const PROFILE_NAME_MAX = 80;
const PROVIDERS = Object.freeze({
  agent: Object.freeze({
    ...Object.fromEntries(Object.entries(AGENT_PROVIDERS).map(([id, provider]) =>
      [id, Object.freeze({ name: provider.name, defaultBaseUrl: provider.baseUrl, models: [] })])),
  }),
  image: Object.freeze({
    custom: Object.freeze({ name: "自定义服务", defaultBaseUrl: "", models: [] }),
    "local-demo": Object.freeze({ name: "本地演示", defaultBaseUrl: "", models: ["demo-v1"] }),
    ...imageServices,
  }),
  video: Object.freeze({
    custom: Object.freeze({ name: "自定义服务", defaultBaseUrl: "", models: [] }),
    "local-demo": Object.freeze({ name: "本地演示", defaultBaseUrl: "", models: ["demo-v1"] }),
    ...videoServices,
  }),
  audio: Object.freeze({
    custom: Object.freeze({ name: "自定义服务", defaultBaseUrl: "", models: [] }),
    'local-demo': Object.freeze({ name: '未启用配音', defaultBaseUrl: '', models: ['demo-v1'] }),
    ...Object.fromEntries(Object.entries(audioServices).map(([id, service]) => [id, { name: service.name, defaultBaseUrl: service.baseUrl, models: service.models }])),
  }),
});
const DEFAULTS = Object.freeze({
  agent: Object.freeze({ providerId: "openai", baseUrl: AGENT_PROVIDERS.openai.baseUrl, model: AGENT_PROVIDERS.openai.models[0] }),
  image: Object.freeze({ providerId: "openai", baseUrl: PROVIDERS.image.openai.defaultBaseUrl, model: "gpt-image-2" }),
  video: Object.freeze({ providerId: "volcengine-ark", baseUrl: PROVIDERS.video["volcengine-ark"].defaultBaseUrl, model: "" }),
  audio: Object.freeze({ providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }),
});

class ProviderSettingsError extends Error {
  constructor(message) {
    super(message);
    this.name = "ProviderSettingsError";
  }
}

function plainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function normalizeBaseUrl(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 2048 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new ProviderSettingsError("请输入有效的 API 地址");
  }
  let url;
  try { url = new URL(value.trim()); }
  catch { throw new ProviderSettingsError("请输入完整的 API 地址，例如 https://api.example.com/v1"); }
  const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
  if (url.protocol !== "https:" && !(url.protocol === "http:" && localHost)) {
    throw new ProviderSettingsError("远程 API 必须使用 HTTPS；本机 localhost 可以使用 HTTP");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ProviderSettingsError("API 地址不能包含账号、密码、查询参数或片段");
  }
  return url.toString().replace(/\/$/, "");
}

function normalizeApiKey(value) {
  if (typeof value !== "string") throw new ProviderSettingsError("API Key 无效");
  const key = value.trim();
  if (key.length < 8 || key.length > 1024 || !/^[\x21-\x7e]+$/.test(key)) {
    throw new ProviderSettingsError("API Key 需为 8 至 1024 个非空白 ASCII 字符");
  }
  return key;
}

function normalizeModel(value, kind = "video", providerId = DEFAULTS[kind]?.providerId) {
  if (!PROVIDER_KINDS.includes(kind) || !Object.hasOwn(PROVIDERS[kind], providerId)) throw new ProviderSettingsError("模型服务类型无效");
  if (typeof value !== "string") throw new ProviderSettingsError("模型 ID 无效");
  const model = value.trim();
  if (!model || model.length > (kind === 'agent' ? 200 : 120) || /[\u0000-\u001f\u007f]/.test(model)) {
    throw new ProviderSettingsError(kind === "image" ? "请选择图片模型" : kind === "agent" ? "请输入语言模型 ID" : "请输入视频模型或推理接入点 ID");
  }
  const fixedModels = PROVIDERS[kind][providerId].models;
  if (providerId !== "local-demo" && fixedModels.length && !fixedModels.includes(model)) {
    throw new ProviderSettingsError("所选服务商不支持该模型");
  }
  return model;
}

const normalizeVideoModel = (value) => normalizeModel(value, "video", "volcengine-ark");

function normalizeProviderId(value, kind) {
  if (typeof value !== "string" || !Object.hasOwn(PROVIDERS[kind], value)) throw new ProviderSettingsError("请选择有效的模型服务商");
  return value;
}

function defaultProfileId(kind, providerId) {
  return `${kind}:${providerId}`;
}

function normalizeProfileId(value, fallback) {
  const id = value == null || value === "" ? fallback : value;
  if (typeof id !== "string" || !PROFILE_ID.test(id)) throw new ProviderSettingsError("模型配置编号无效");
  return id;
}

function normalizeProfileName(value, fallback) {
  const name = value == null ? fallback : value;
  if (typeof name !== "string") throw new ProviderSettingsError("模型配置名称无效");
  const normalized = name.trim();
  if (!normalized || normalized.length > PROFILE_NAME_MAX || /[\u0000-\u001f\u007f]/.test(normalized)) {
    throw new ProviderSettingsError(`模型配置名称需为 1 至 ${PROFILE_NAME_MAX} 个字符`);
  }
  return normalized;
}

function normalizeProfileEnabled(value, fallback = true) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new ProviderSettingsError("模型配置启用状态无效");
  return value;
}

function normalizeProfileInput(value, fallback) {
  if (!plainObject(value)) throw new ProviderSettingsError("模型配置无效");
  const fallbackId = crypto.randomUUID();
  const fallbackName = fallback?.profileName || "模型配置";
  return {
    id: normalizeProfileId(value.id, fallbackId),
    name: normalizeProfileName(value.name, fallbackName),
    enabled: normalizeProfileEnabled(value.enabled, fallback?.enabled !== false),
  };
}

function defaultChannel(kind) {
  return { ...DEFAULTS[kind], apiKey: "", ...(kind === 'video' ? { billing: normalizeVideoBilling() } : {}) };
}

function runtimeProviderId(kind, providerId) {
  if (providerId === 'local-demo') return 'local-demo';
  if (kind === 'video') return runtimeVideoProviderId(providerId);
  return kind === 'agent' ? `${providerId}-agent` : kind === 'image' ? (['custom', 'openai'].includes(providerId) ? 'openai-image' : `${providerId}-image`)
    : providerId === 'minimax' ? `minimax-${kind}` : kind === 'audio' ? 'elevenlabs-audio' : 'volcengine-ark-video';
}

function normalizeAgentModels(value, model, providerId, kind = 'agent') {
  const models = value === undefined ? [model] : value;
  if (!Array.isArray(models) || !models.length || models.length > 100) throw new ProviderSettingsError('请添加 1 至 100 个模型');
  const normalized = [...new Set(models.map(item => normalizeModel(item, kind, providerId)))];
  if (!normalized.includes(model)) throw new ProviderSettingsError('默认模型必须在已添加的模型中');
  return normalized;
}

function normalizeStoredChannel(value, kind) {
  if (!plainObject(value)) throw new ProviderSettingsError("模型服务配置已损坏，请重新保存");
  const providerId = normalizeProviderId(value.providerId, kind);
  const profileId = normalizeProfileId(value.profileId, defaultProfileId(kind, providerId));
  const profileName = normalizeProfileName(value.profileName, PROVIDERS[kind][providerId].name);
  const enabled = normalizeProfileEnabled(value.enabled);
  if (providerId === "local-demo") {
    return { providerId, baseUrl: "", model: "demo-v1", apiKey: "", profileId, profileName, enabled };
  }
  if (typeof value.apiKey !== "string") throw new ProviderSettingsError("模型服务配置已损坏，请重新保存");
  const apiKey = value.apiKey ? normalizeApiKey(value.apiKey) : "";
  return {
    providerId,
    baseUrl: normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(value.baseUrl) : value.baseUrl),
    model: normalizeModel(value.model, kind, providerId),
    apiKey,
    profileId,
    profileName,
    enabled,
    models: normalizeAgentModels(value.models, value.model, providerId, kind),
    ...(providerId === 'custom' ? { protocol: normalizeProtocol(kind, providerId, value.protocol) } : {}),
    ...(kind === 'video' ? { billing: normalizeVideoBilling(value.billing) } : {}),
  };
}

class ProviderSettingsStore {
  constructor(filePath, { videoCapability = require("../shared/agent-video-capabilities.cjs").agentVideoCapability } = {}) {
    if (typeof filePath !== "string" || !filePath) throw new Error("模型服务配置存储初始化失败");
    this.filePath = filePath;
    this.videoCapability = videoCapability;
    this.requiresKeyReentry = false;
  }

  readStored() {
    this.requiresKeyReentry = false;
    let value;
    try { value = JSON.parse(fs.readFileSync(this.filePath, "utf8")); }
    catch (error) {
      if (error?.code === "ENOENT") return null;
      throw new ProviderSettingsError("模型服务配置无法读取，请重新保存");
    }
    try {
      if (!plainObject(value) || typeof value.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))) throw new Error();
      this.requiresKeyReentry = [2, 3, 4, 5].includes(value.version);
      if (this.requiresKeyReentry) return null;
      if (value.version !== 6) throw new Error();
      const video = normalizeStoredChannel(value.video, 'video');
      if (!plainObject(value.videoServices)) throw new Error();
      const videoServices = {};
      for (const [id, channel] of Object.entries(value.videoServices)) {
        const normalized = normalizeStoredChannel(channel, 'video');
        if (normalized.providerId !== id) throw new Error();
        videoServices[id] = normalized;
      }
      videoServices[video.providerId] = video;
      const agent = normalizeStoredChannel(value.agent, 'agent');
      const agentConnections = {};
      if (value.agentConnections !== undefined && !plainObject(value.agentConnections)) throw new Error();
      for (const [id, channel] of Object.entries(value.agentConnections || { [agent.profileId]: agent })) {
        const normalized = normalizeStoredChannel(channel, 'agent');
        if (normalized.profileId !== id) throw new Error();
        agentConnections[id] = normalized;
      }
      const image = normalizeStoredChannel(value.image, 'image'), audio = normalizeStoredChannel(value.audio, 'audio');
      const mediaConnections = {};
      for (const kind of ['image', 'video', 'audio']) {
        const defaults = kind === 'video' ? Object.values(videoServices) : [kind === 'image' ? image : audio];
        const source = value.mediaConnections?.[kind] || Object.fromEntries(defaults.map(channel => [channel.profileId, channel]));
        if (!plainObject(source)) throw new Error();
        mediaConnections[kind] = {};
        for (const [id, channel] of Object.entries(source)) {
          const normalized = normalizeStoredChannel(channel, kind);
          if (normalized.profileId !== id) throw new Error();
          mediaConnections[kind][id] = normalized;
        }
      }
      return { version: 6, agent, agentConnections, mediaConnections, image, video, videoServices, audio, updatedAt: value.updatedAt };
    } catch (error) { throw new ProviderSettingsError(operationError(error, '模型服务配置不可读取，原文件保留；请恢复原配置或修复权限')); }
  }

  normalizedInput(input, kind, current, profile = null) {
    if (!plainObject(input)) throw new ProviderSettingsError("模型服务配置无效");
    const providerId = normalizeProviderId(input.providerId, kind);
    const profileId = profile?.id || current?.profileId || defaultProfileId(kind, providerId);
    const profileName = profile?.name || current?.profileName || PROVIDERS[kind][providerId].name;
    const enabled = profile?.enabled ?? current?.enabled ?? true;
    if (providerId === "local-demo") return { providerId, baseUrl: "", model: "demo-v1", apiKey: "", profileId, profileName, enabled };
    const baseUrl = normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(input.baseUrl) : input.baseUrl);
    if (kind === "video" && providerId === "volcengine-ark") {
      const url = new URL(baseUrl);
      if (url.hostname === "api.guyscode.com" && url.pathname !== "/api/v3") {
        throw new ProviderSettingsError("Guyscode Seedance Official V3 的 API 地址应填写 https://api.guyscode.com/api/v3");
      }
    }
    const model = normalizeModel(input.model, kind, providerId);
    let storedApiKey = profile ? profile.apiKey : current?.providerId === providerId ? current.apiKey : "";
    if (input.apiKey !== undefined && input.apiKey !== "") {
      const apiKey = normalizeApiKey(input.apiKey);
      storedApiKey = apiKey;
    }
    let billing;
    if (kind === 'video') {
      try {
        billing = normalizeVideoBilling(input.billing === undefined ? current?.billing || (['kling', 'aliyun-wan'].includes(providerId)
          ? { resolution: videoResolutions(providerId, model)[0], unit: 'second' } : undefined) : input.billing);
        if (providerId === 'minimax' && (!minimax.videoResolutions(model).includes(billing.resolution) || (billing.mode === 'manual' && !['task', 'second'].includes(billing.unit)))) {
          throw new Error('MiniMax 视频请使用支持的分辨率和每次或每秒计价');
        }
        if (providerId === 'minimax' && billing.mode === 'manual' && billing.unit === 'task' && !minimax.videoDurations(model, billing.resolution).includes(billing.durationSeconds)) throw new Error('MiniMax 每次单价对应时长不符合当前模型规格');
        if (['kling', 'aliyun-wan'].includes(providerId) && (!videoResolutions(providerId, model).includes(billing.resolution) || !['task', 'second'].includes(billing.unit))) throw new Error('可灵和万相请使用支持的分辨率和每次或每秒计价');
        if (['kling', 'aliyun-wan'].includes(providerId) && billing.mode === 'manual' && billing.unit === 'task' && !videoDurations(providerId, model, billing.resolution).includes(billing.durationSeconds)) throw new Error('每次单价对应时长不符合当前模型规格');
        if (providerId === 'volcengine-ark' && (!videoResolutions('volcengine-ark',model).includes(billing.resolution) || billing.unit === 'task')) throw new Error('方舟视频请使用支持的分辨率和每秒或Token计价');
        if (providerId === 'custom' && normalizeProtocol(kind, providerId, input.protocol) === 'videos') require('../shared/connection-protocols.cjs').assertCustomVideoEndpoint(baseUrl);
        if (providerId === 'custom' && normalizeProtocol(kind, providerId, input.protocol) === 'videos' && (billing.resolution !== '720p' || billing.mode === 'manual' && billing.unit !== 'second')) throw new Error('Videos 兼容协议支持 720p 和每秒计价');
        if (billing.mode === 'manual') {
          if (input.billing === undefined && (current?.model !== model || current?.baseUrl !== baseUrl || current?.providerId !== providerId)) billing = normalizeVideoBilling({ resolution: billing.resolution });
          else billing.model = model;
        }
      } catch (error) { throw new ProviderSettingsError(error.message); }
    }
    return { providerId, baseUrl, model, apiKey: storedApiKey, profileId, profileName, enabled, models: normalizeAgentModels(input.models, model, providerId, kind), ...(providerId === 'custom' ? { protocol: normalizeProtocol(kind, providerId, input.protocol) } : {}), ...(billing ? { billing } : {}) };
  }

  channelInfo(channel, kind) {
    const value = channel || defaultChannel(kind);
    const hasApiKey = Boolean(value.apiKey);
    const apiKeyHint = hasApiKey ? `••••${value.apiKey.slice(-4)}` : "";
    const configured = value.providerId === "local-demo" || Boolean(value.baseUrl && value.model && hasApiKey);
    return {
      providerId: value.providerId,
      providerName: PROVIDERS[kind][value.providerId].name,
      profileId: value.profileId || defaultProfileId(kind, value.providerId),
      profileName: value.profileName || PROVIDERS[kind][value.providerId].name,
      enabled: value.enabled !== false,
      baseUrl: value.baseUrl,
      model: value.model,
      ...(value.protocol ? { protocol: value.protocol } : {}),
      models: value.models || (value.model ? [value.model] : []),
      configured,
      hasApiKey,
      apiKeyHint,
      ...(kind === 'agent' ? { videoCapability: this.videoCapability(value), videoCapabilities: Object.fromEntries((value.models || [value.model]).map(model => [model, this.videoCapability({ ...value, model })])) } : {}),
      ...(kind === 'video' ? { billing: normalizeVideoBilling(value.billing) } : {}),
    };
  }

  defaultChannelFor(stored, kind) {
    const preferred = stored?.[kind];
    if (kind !== 'image' || !preferred || preferred.enabled !== false) return preferred;
    return Object.values(stored?.mediaConnections?.[kind] || {}).find(channel => channel.enabled !== false
      && channel.providerId !== 'local-demo' && channel.apiKey && channel.baseUrl && channel.model) || preferred;
  }

  publicInfo() {
    const stored = this.readStored();
    const agent = this.channelInfo(stored?.agent, "agent");
    const image = this.channelInfo(this.defaultChannelFor(stored, 'image'), "image");
    const video = this.channelInfo(this.defaultChannelFor(stored, 'video'), "video");
    const audio = this.channelInfo(this.defaultChannelFor(stored, 'audio'), 'audio');
    const profileChannels = [
      ...Object.values(stored?.agentConnections || { [agent.profileId]: stored?.agent || defaultChannel('agent') }).map(channel => ['agent', this.channelInfo(channel, 'agent')]), ...['image', 'video', 'audio'].flatMap(kind => Object.values(stored?.mediaConnections[kind] || { [this.channelInfo(null, kind).profileId]: defaultChannel(kind) }).map(channel => [kind, this.channelInfo(channel, kind)])),
    ];
    const profiles = [...profileChannels.reduce((map, [kind, channel]) => {
      const id = channel.profileId;
      const current = map.get(id) || { id, name: channel.profileName, enabled: channel.enabled, capabilities: [] };
      current.name = channel.profileName || current.name;
      current.enabled = current.enabled && channel.enabled;
      if (!current.capabilities.includes(kind)) current.capabilities.push(kind);
      map.set(id, current);
      return map;
    }, new Map()).values()];
    return {
      connections: Object.fromEntries(PROVIDER_KINDS.map(kind => [kind, Object.fromEntries(profileChannels.filter(([type]) => type === kind).map(([, channel]) => [channel.profileId, channel]))])),
      agent,
      agentConnections: Object.fromEntries(profileChannels.filter(([kind]) => kind === 'agent').map(([, channel]) => [channel.profileId, channel])),
      image,
      video,
      videoServices: Object.fromEntries(Object.entries(stored?.videoServices || { [video.providerId]: stored?.video || defaultChannel('video') }).map(([id, channel]) => [id, this.channelInfo(channel, 'video')])),
      audio,
      profiles,
      configured: agent.configured && image.configured && video.configured,
      requiresKeyReentry: this.requiresKeyReentry,
      updatedAt: stored?.updatedAt || null,
    };
  }

  prepare(input, writeKeys) {
    if (!plainObject(input) || !plainObject(input.agent) || !plainObject(input.image) || !plainObject(input.video)) throw new ProviderSettingsError("模型服务配置无效");
    const current = this.readStored();
    const channels = [...Object.values(current?.agentConnections || {}), ...Object.values(current?.mediaConnections || {}).flatMap(Object.values)].filter(Boolean);
    const existingProfile = input.profile?.id ? channels.find(channel => channel.profileId === input.profile.id) : null;
    const profile = input.profile === undefined ? null : normalizeProfileInput(input.profile, existingProfile);
    if (input.profileCapabilities !== undefined && (!Array.isArray(input.profileCapabilities) || !input.profileCapabilities.length || input.profileCapabilities.some(kind => !PROVIDER_KINDS.includes(kind)))) {
      throw new ProviderSettingsError("模型配置至少需要一种有效能力");
    }
    const selected = new Set(input.profileCapabilities || []);
    if (profile) {
      if (!selected.size || !plainObject(input.profile.connection)) throw new ProviderSettingsError('请输入共享的模型连接信息');
      const { providerId, baseUrl: address, apiKey } = input.profile.connection;
      for (const kind of selected) normalizeProviderId(providerId, kind);
      const baseUrl = providerId === 'local-demo' ? '' : normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(address) : address);
      // Only this profile's matching provider may supply a retained key to new capabilities.
      const saved = channels.filter(channel => channel.profileId === profile.id && channel.providerId === providerId && channel.apiKey);
      const retainedKeys = new Set(saved.map(channel => channel.apiKey));
      if (retainedKeys.size > 1 && !apiKey) throw new ProviderSettingsError('这份配置曾保存不同密钥，请填写统一的 API Key');
      const key = providerId === 'local-demo' ? '' : apiKey === undefined || apiKey === '' ? [...retainedKeys][0] || '' : normalizeApiKey(apiKey);
      if (providerId !== 'local-demo' && !key) throw new ProviderSettingsError('请输入模型配置的 API Key');
      profile.apiKey = key;
      input = { ...input };
      for (const kind of PROVIDER_KINDS) {
        if (selected.has(kind)) {
          if (!plainObject(input[kind])) throw new ProviderSettingsError('模型能力参数无效');
          input[kind] = { ...input[kind], providerId, baseUrl, apiKey: '' };
        } else {
          input[kind] = current?.[kind] || (kind === 'video'
            ? { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } : defaultChannel(kind));
        }
      }
    }
    const profileFor = kind => profile && selected.has(kind) ? profile : null;
    const editedAgent = this.normalizedInput(input.agent, "agent", profileFor('agent') ? current?.agentConnections?.[profile.id] : current?.agent, profileFor("agent"));
    const agentConnections = { ...(current?.agentConnections || {}) };
    if (!profile || selected.has('agent') || !current) agentConnections[editedAgent.profileId] = editedAgent;
    // Saving another connection does not silently switch an ongoing conversation's choice.
    const agent = profile && current && !selected.has('agent') ? current.agent
      : profileFor('agent') && current?.agent?.apiKey && current.agent.profileId !== editedAgent.profileId ? current.agent
      : profileFor('agent') && current?.agent?.profileId === editedAgent.profileId && editedAgent.models.includes(current.agent.model)
        ? { ...editedAgent, model: current.agent.model } : editedAgent;
    const image = this.normalizedInput(input.image, "image", current?.image, profileFor("image"));
    const videoServices = { ...(current?.videoServices || (current ? { [current.video.providerId]: current.video } : {})) };
    const editedVideo = this.normalizedInput(input.video, 'video', videoServices[input.video.providerId], profileFor("video"));
    videoServices[editedVideo.providerId] = editedVideo;
    const defaultId = input.defaultVideoProviderId === undefined || (profile && !current) ? editedVideo.providerId : normalizeProviderId(input.defaultVideoProviderId, 'video');
    const video = videoServices[defaultId];
    if (!video) throw new ProviderSettingsError('请先保存默认视频服务的配置');
    const audio = input.audio ? this.normalizedInput(input.audio, 'audio', current?.audio, profileFor("audio")) : current?.audio || defaultChannel('audio');
    const mediaConnections = Object.fromEntries(['image', 'video', 'audio'].map(kind => [kind, { ...(current?.mediaConnections[kind] || {}) }]));
    const prepared = { agent, agentConnections, image, video, audio, videoServices, mediaConnections };
    for (const kind of ['image', 'video', 'audio']) {
      if ((!profile || selected.has(kind) || !current) && (input[kind] || !current)) {
        const previous = profile ? current?.mediaConnections[kind]?.[profile.id]
          : kind === 'video' ? current?.videoServices[input.video.providerId] : current?.[kind];
        const edited = this.normalizedInput(input[kind] || defaultChannel(kind), kind, previous, profileFor(kind));
        if (previous?.apiKey && previous.profileId === edited.profileId && previous.providerId !== edited.providerId) {
          const detached = { ...previous, profileId: crypto.randomUUID() };
          mediaConnections[kind][detached.profileId] = detached;
          if (kind === 'video') videoServices[previous.providerId] = detached;
        }
        mediaConnections[kind][edited.profileId] = edited;
        prepared[kind] = kind === 'video' && input.defaultVideoProviderId !== undefined && !input.defaultVideoProfileId ? video
          : profile && current?.[kind]?.apiKey && current[kind].profileId !== edited.profileId ? current[kind] : edited;
        if (kind === 'video' && input.defaultVideoProfileId === edited.profileId) prepared.video = edited;
      }
    }
    if (profile) {
      // Deselecting a capability retains its connection as a separate configuration.
      const detach = (channel, kind) => channel?.profileId === profile.id && !selected.has(kind)
        ? { ...channel, profileId: crypto.randomUUID() } : channel;
      prepared.agentConnections = {};
      for (const channel of Object.values(agentConnections)) {
        const detached = detach(channel, 'agent');
        prepared.agentConnections[detached.profileId] = detached;
        if (channel.profileId === agent.profileId) prepared.agent = { ...detached, model: agent.model };
      }
      for (const kind of ['image', 'video', 'audio']) {
        const next = {};
        for (const channel of Object.values(mediaConnections[kind])) {
          const detached = detach(channel, kind); next[detached.profileId] = detached;
          if (channel.profileId === prepared[kind].profileId) prepared[kind] = detached;
        }
        prepared.mediaConnections[kind] = next;
      }

    }
    prepared.videoServices = Object.fromEntries(Object.values(prepared.mediaConnections.video).map(channel => [channel.providerId, channel]));
    if (input.defaultVideoProviderId !== undefined && !input.defaultVideoProfileId && prepared.videoServices[defaultId]) prepared.video = prepared.videoServices[defaultId];
    prepared.videoServices[prepared.video.providerId] = prepared.video;
    if (!writeKeys) return Object.fromEntries(PROVIDER_KINDS.map(kind => [kind, { ...prepared[kind], apiKey: prepared[kind].apiKey ? 'present' : '' }]));
    return prepared;
  }

  save(input) {
    const prepared = this.prepare(input, true);
    this.writeStored({ version: 6, ...prepared, updatedAt: new Date().toISOString() });
    return this.publicInfo();
  }

  setAgentModel(value, profileId) {
    const current = this.readStored();
    if (!current) throw new ProviderSettingsError("请先在设置中配置语言模型连接");
    const connection = current.agentConnections[profileId || current.agent.profileId];
    if (!connection || connection.enabled === false || !connection.apiKey) throw new ProviderSettingsError('这份模型配置尚未启用或未配置密钥');
    const model = normalizeModel(value, "agent", connection.providerId);
    if (!connection.models.includes(model)) throw new ProviderSettingsError('请先在模型配置中添加该模型');
    this.writeStored({ ...current, agent: { ...connection, model }, updatedAt: new Date().toISOString() });
    return this.publicInfo();
  }

  async listAgentModels(fetchImpl = fetch, input) {
    const kind = input?.kind || 'agent';
    if (!PROVIDER_KINDS.includes(kind)) throw new ProviderSettingsError('模型服务类型无效');
    let credentials;
    if (input === undefined) credentials = this.credentials("agent");
    else {
      if (!plainObject(input)) throw new ProviderSettingsError('模型连接无效');
      const providerId = normalizeProviderId(input.providerId, kind);
      const baseUrl = normalizeBaseUrl(providerId === 'aliyun-wan' ? normalizeWanBaseUrl(input.baseUrl) : input.baseUrl);
      const stored = this.readStored();
      // Retained secrets may only go to the exact saved profile and endpoint, including shared image keys.
      const matches = [...Object.values(stored?.agentConnections || {}), ...Object.values(stored?.mediaConnections || {}).flatMap(Object.values)]
        .filter(channel => channel?.profileId === input.profileId && channel?.providerId === providerId && channel?.baseUrl === baseUrl && channel?.apiKey);
      const keys = [...new Set(matches.map(channel => channel.apiKey))];
      if (!input.apiKey && keys.length > 1) throw new ProviderSettingsError('这份配置曾保存不同密钥，请填写统一的 API Key');
      const apiKey = input.apiKey ? normalizeApiKey(input.apiKey) : keys[0] || '';
      credentials = { providerId, baseUrl, apiKey, protocol: normalizeProtocol(kind, providerId, input.protocol) };
    }
    if (!credentials?.apiKey) throw new ProviderSettingsError("请先在设置中配置 API Key");
    try {
      const wan = credentials.providerId === 'aliyun-wan';
      const models = new Set();
      let received = 0, bytes = 0;
      const signal = AbortSignal.timeout(15000);
      for (let page = 1; page <= 20; page++) {
        const endpoint = wan ? `${credentials.baseUrl}/models?providers=wan&capabilities=${kind === 'image' ? 'IG' : 'VG'}&page_no=${page}&page_size=100` : (credentials.providerId === 'elevenlabs' || credentials.protocol === 'elevenlabs') ? `${credentials.baseUrl}/models` : (credentials.providerId === 'anthropic' || credentials.protocol === 'messages') ? `${credentials.baseUrl.replace(/\/v1$/, '')}/v1/models` : `${credentials.baseUrl}/models`;
        const response = await fetchImpl(endpoint, {
          headers: (credentials.providerId === 'elevenlabs' || credentials.protocol === 'elevenlabs') ? { 'xi-api-key': credentials.apiKey, Accept: 'application/json' } : (credentials.providerId === 'anthropic' || credentials.protocol === 'messages')
            ? { 'x-api-key': credentials.apiKey, 'anthropic-version': '2023-06-01', Accept: 'application/json' }
            : { Authorization: `Bearer ${credentials.apiKey}`, Accept: "application/json" },
          redirect: "error", signal,
        });
        if (!response.ok) {
          await response.body?.cancel();
          throw new ProviderSettingsError(response.status === 401 || response.status === 403
            ? "无法读取模型列表，请检查 API Key 和权限"
            : `当前接口未能提供模型列表（HTTP ${response.status}），可以手动输入模型 ID`);
        }
        const limit = 1024 * 1024;
        if (Number(response.headers.get("content-length")) > limit) {
          await response.body?.cancel();
          throw new ProviderSettingsError("模型列表过大，请手动输入模型 ID");
        }
        if (!response.body) throw new Error();
        const reader = response.body.getReader();
        const chunks = [];
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > limit) throw new ProviderSettingsError("模型列表过大，请手动输入模型 ID");
            chunks.push(Buffer.from(value));
          }
        } finally { await reader.cancel().catch(() => {}); }
        const payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (wan && (payload.success === false || payload.code)) throw new ProviderSettingsError('万相模型列表读取失败，请检查地址、API Key 所属地域与模型权限');
        const entries = wan ? payload.output?.models : credentials.providerId === 'elevenlabs' || credentials.protocol === 'elevenlabs' ? payload : payload.data;
        if (!Array.isArray(entries)) throw new Error();
        for (const item of entries) {
          try {
            const model = normalizeModel(wan ? item?.model : item?.id || item?.model_id, kind, credentials.providerId);
            // Model catalogs also include media and embedding endpoints. Keep unknown custom language IDs selectable.
            if (kind !== 'agent' || !/(?:^|[-_/.])(image|imagen|dall-e|sora|seedance|flux|stable-diffusion|whisper|tts|audio|realtime|transcribe|transcription|embed|embedding|embeddings|moderation)(?:$|[-_/.])/i.test(model)) models.add(model);
          } catch { /* Ignore malformed entries. */ }
        }
        if (!wan) return [...models].sort();
        const total = payload.output?.total;
        if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(payload.output?.page_no) || payload.output.page_no !== page) throw new Error();
        received += entries.length;
        if (received >= total) return [...models].sort();
        if (!entries.length) throw new Error();
      }
      throw new ProviderSettingsError('模型列表过大，请手动输入模型 ID');
    } catch (error) {
      if (error instanceof ProviderSettingsError) throw error;
      throw new ProviderSettingsError("模型列表读取失败，可以手动输入模型 ID");
    }
  }

  runtimeSnapshot(stored = this.readStored()) {
    const mediaRuntime = {};
    for (const kind of ['image', 'video', 'audio']) for (const channel of Object.values(stored?.mediaConnections?.[kind] || {})) {
      if (channel.enabled !== false && channel.apiKey && channel.providerId !== 'local-demo') {
        mediaRuntime[require('./media-connection.cjs').connectionRuntimeId(kind, channel)] = channel.models;
      }
    }
    const agent = stored?.agent;
    const agentRuntime = crypto.createHash('sha256').update(JSON.stringify(agent ? [agent.providerId, agent.baseUrl, agent.apiKey, agent.model, agent.enabled, agent.reasoningEffort] : null)).digest('hex');
    return { mediaRuntime, agentRuntime };
  }

  previewProfileEnabled(profileId, enabled) {
    const stored = this.readStored();
    const update = channel => channel?.profileId === profileId ? { ...channel, enabled } : channel;
    return this.runtimeSnapshot({ ...stored, agent: update(stored?.agent), mediaConnections: Object.fromEntries(['image', 'video', 'audio'].map(kind =>
      [kind, Object.fromEntries(Object.entries(stored?.mediaConnections?.[kind] || {}).map(([id, channel]) => [id, update(channel)]))])) });
  }

  previewSave(input) {
    const prepared = this.prepare(input, true);
    return {
      ...this.runtimeSnapshot(prepared),
      agent: this.previewChannel(prepared.agent, "agent"),
      image: this.previewChannel(this.defaultChannelFor(prepared, "image"), "image"),
      video: this.previewChannel(this.defaultChannelFor(prepared, "video"), "video"),
      audio: this.previewChannel(this.defaultChannelFor(prepared, 'audio'), 'audio'),
    };
  }

  previewChannel(channel, kind) {
    const hasApiKey = Boolean(channel.apiKey);
    const configured = channel.providerId === "local-demo" || Boolean(channel.baseUrl && channel.model && hasApiKey);
    return {
      providerId: configured && channel.enabled !== false && channel.providerId !== "local-demo"
        ? runtimeProviderId(kind, channel.providerId)
        : "local-demo",
      configured: configured && channel.enabled !== false,
    };
  }

  setProfileEnabled(profileId, enabled) {
    const id = normalizeProfileId(profileId, '');
    if (typeof enabled !== 'boolean') throw new ProviderSettingsError('模型配置启用状态无效');
    const current = this.readStored();
    if (!current) throw new ProviderSettingsError('模型配置不存在');
    let found = false;
    const update = channel => {
      if (!channel || channel.profileId !== id) return channel;
      found = true;
      return { ...channel, enabled };
    };
    const videoServices = Object.fromEntries(Object.entries(current.videoServices || {}).map(([key, channel]) => [key, update(channel)]));
    const next = {
      ...current,
      mediaConnections: Object.fromEntries(Object.entries(current.mediaConnections).map(([kind, entries]) => [kind, Object.fromEntries(Object.entries(entries).map(([id, channel]) => [id, update(channel)]))])),
      agent: update(current.agent), agentConnections: Object.fromEntries(Object.entries(current.agentConnections).map(([id, channel]) => [id, update(channel)])), image: update(current.image), audio: update(current.audio),
      videoServices,
      video: update(current.video),
      updatedAt: new Date().toISOString(),
    };
    if (!found) throw new ProviderSettingsError('模型配置不存在');
    this.writeStored({ ...next, version: 6 });
    return this.publicInfo();
  }

  previewRemove(kind, providerId, selectedProfileId) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ProviderSettingsError("模型服务类型无效");
    const info = this.publicInfo();
    const profileId = selectedProfileId || (kind === 'video' ? info.videoServices[providerId || info.video.providerId] : info[kind])?.profileId;
    const runtime = (channel, channelKind) => ({ providerId: channel.profileId === profileId || !channel.configured || channel.enabled === false || channel.providerId === "local-demo"
      ? "local-demo" : runtimeProviderId(channelKind, channel.providerId) });
    const stored = this.readStored();
    const remove = channel => channel?.profileId === profileId ? { ...channel, apiKey: '' } : channel;
    const snapshot = this.runtimeSnapshot({ ...stored, agent: remove(stored?.agent), mediaConnections: Object.fromEntries(['image', 'video', 'audio'].map(type =>
      [type, Object.fromEntries(Object.entries(stored?.mediaConnections?.[type] || {}).map(([id, channel]) => [id, remove(channel)]))])) });
    return { ...snapshot, agent: runtime(info.agent, "agent"), image: runtime(info.image, "image"), video: runtime(info.video, "video"), audio: runtime(info.audio, 'audio') };
  }

  removeApiKey(kind, providerId, profileId) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ProviderSettingsError("模型服务类型无效");
    const current = this.readStored();
    if (!current) return this.publicInfo();
    const selected = profileId ? (kind === 'agent' ? current.agentConnections[profileId] : current.mediaConnections[kind]?.[profileId]) : kind === 'video' ? current.videoServices?.[normalizeProviderId(providerId || current.video.providerId, 'video')] || (current.video.providerId === (providerId || current.video.providerId) ? current.video : null) : current[kind];
    if (!selected) throw new ProviderSettingsError('模型服务尚未保存');
    const remove = channel => channel?.profileId === selected.profileId ? { ...channel, apiKey: '' } : channel;
    const videoServices = Object.fromEntries(Object.entries(current.videoServices || { [current.video.providerId]: current.video }).map(([id, channel]) => [id, remove(channel)]));
    this.writeStored({ ...current, mediaConnections: Object.fromEntries(Object.entries(current.mediaConnections).map(([kind, entries]) => [kind, Object.fromEntries(Object.entries(entries).map(([id, channel]) => [id, remove(channel)]))])), agent: remove(current.agent), agentConnections: Object.fromEntries(Object.entries(current.agentConnections).map(([id, channel]) => [id, remove(channel)])), image: remove(current.image), audio: remove(current.audio),
      videoServices, video: remove(current.video), updatedAt: new Date().toISOString() });
    return this.publicInfo();
  }

  credentials(kind, providerId) {
    if (!PROVIDER_KINDS.includes(kind)) throw new ProviderSettingsError("模型服务类型无效");
    const stored = this.readStored();
    const channel = kind === 'video' && providerId ? stored?.videoServices?.[providerId] : this.defaultChannelFor(stored, kind) || defaultChannel(kind);
    if (!channel || channel.enabled === false) return null;
    if (channel.providerId === "local-demo") return null;
    return { providerId: channel.providerId, baseUrl: channel.baseUrl, model: channel.model, apiKey: channel.apiKey, ...(channel.protocol ? { protocol: channel.protocol } : {}),
      ...(kind === 'video' ? { billing: normalizeVideoBilling(channel.billing) } : {}) };
  }

  mediaCredentials(kind) {
    if (!['image', 'video', 'audio'].includes(kind)) throw new ProviderSettingsError('模型服务类型无效');
    return Object.values(this.readStored()?.mediaConnections[kind] || {}).filter(channel => channel.enabled !== false && channel.apiKey && channel.providerId !== 'local-demo');
  }

  videoCredentials() {
    const stored = this.readStored();
    if (!stored?.videoServices) return [this.credentials('video')].filter(Boolean);
    return Object.keys(stored.videoServices).map(id => this.credentials('video', id)).filter(Boolean);
  }

  writeStored(value) {
    try { writeAtomic(this.filePath, `${JSON.stringify(value, null, 2)}\n`); }
    catch (error) { throw error instanceof ProviderSettingsError ? error : new ProviderSettingsError(operationError(error, '模型服务配置无法写入磁盘')); }
  }
}

module.exports = {
  DEFAULTS,
  PROVIDERS,
  ProviderSettingsError,
  ProviderSettingsStore,
  normalizeApiKey,
  normalizeBaseUrl,
  normalizeModel,
  normalizeVideoModel,
};

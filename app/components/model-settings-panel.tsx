"use client";

import { useUiTranslation } from "./ui-language-provider";
import { DonoIcon } from "./dono-icon";
import { ProviderSelect } from './provider-select';
import { ProviderResources } from './provider-resources';
import { CuratedModelFields } from './curated-model-fields';
import { customProtocols } from '../../shared/connection-protocols.cjs';
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Film,
  Globe2,
  Image as ImageIcon,
  KeyRound,
  LoaderCircle,
  HardDrive,
  Mic,
  MonitorX,
  Pencil,
  Play,
  Plus,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { FormEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { getDesktopBridge, ProviderChannelSettings, ProviderSettings, VideoBillingSettings, VideoProviderId } from "../lib/desktop-bridge";
import { videoServices, videoResolutions, videoDurations, normalizeWanBaseUrl } from '../../shared/video-services.cjs';
import { AGENT_PROVIDERS, type AgentProviderId } from '../../shared/agent-providers.cjs';
import { audioServices as AUDIO_PROVIDERS } from '../../shared/audio-services.cjs';
import { modelConnections } from '../../shared/model-connections.cjs';
import { imageServices } from '../../shared/image-services.cjs';

type Kind = "agent" | "image" | "video" | "audio";
type Capability = Kind;
type ChannelDraft = { providerId: string; baseUrl: string; model: string; apiKey: string; showApiKey: boolean; protocol?: string };
type ConnectionDraft = Omit<ChannelDraft, 'model'>;
type FieldName = `${Kind}Model` | "profileName" | "connectionBaseUrl" | "connectionApiKey";
type FieldErrors = Partial<Record<FieldName, string>>;
type Feedback = { tone: "success" | "error"; message: string } | null;
const BILLING_DEFAULT: VideoBillingSettings = { resolution: '720p', mode: 'automatic', unit: 'million_tokens', unitPrice: null, currency: 'CNY', maxAmount: null, model: '' };

const IMAGE_DEFAULT: ChannelDraft = {
  providerId: "openai",
  baseUrl: "https://api.openai.com/v1",
  model: "gpt-image-2",
  apiKey: "",
  showApiKey: false,
};
const AGENT_DEFAULT: ChannelDraft = {
  providerId: "openai",
  baseUrl: AGENT_PROVIDERS.openai.baseUrl,
  model: AGENT_PROVIDERS.openai.models[0],
  apiKey: "",
  showApiKey: false,
};
const VIDEO_DEFAULT: ChannelDraft = {
  providerId: "volcengine-ark",
  baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
  model: "",
  apiKey: "",
  showApiKey: false,
};
const AUDIO_DEFAULT: ChannelDraft = {
  providerId: 'elevenlabs', baseUrl: AUDIO_PROVIDERS.elevenlabs.baseUrl,
  model: AUDIO_PROVIDERS.elevenlabs.models[0], apiKey: '', showApiKey: false,
};
function errorMessage(error: unknown, fallback: string) {
  if (!(error instanceof Error) || !error.message) return fallback;
  return error.message
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "")
    .replace(/^Error:\s*/, "") || fallback;
}

function validRemoteUrl(value: string) {
  try {
    const url = new URL(value.trim());
    const localHost = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase());
    return (url.protocol === "https:" || (url.protocol === "http:" && localHost)) &&
      !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function validateChannel(kind: Kind, draft: ChannelDraft) {
  const errors: FieldErrors = {};
  if (draft.providerId === "local-demo") return errors;
  const prefix = kind;
  if (!draft.model.trim() || draft.model.length > 200 || /[\u0000-\u001f\u007f]/.test(draft.model)) {
    errors[`${prefix}Model` as FieldName] = kind === "agent" ? "请输入语言模型 ID" : kind === "image" ? "请选择图片模型" : kind === "audio" ? "请选择配音模型" : "请选择模型或填写推理接入点 ID";
  }
  return errors;
}

function draftFrom(value: ProviderChannelSettings): ChannelDraft {
  return { protocol: value.protocol, providerId: value.providerId, baseUrl: value.baseUrl, model: value.model, apiKey: "", showApiKey: false };
}

function audioDraftFrom(value: ProviderChannelSettings): ChannelDraft {
  return value.providerId === 'local-demo' ? { ...AUDIO_DEFAULT } : draftFrom(value);
}

function StatusBadge({ channel, audio = false }: { channel?: ProviderChannelSettings; audio?: boolean }) {
  const { t, language } = useUiTranslation();
  const demo = channel?.providerId === "local-demo";
  if (channel?.enabled === false) return <span className="model-channel-status is-disabled"><i aria-hidden="true" />{t("已停用")}</span>;
  const ready = channel?.configured && !(audio && demo);
  return <span className={`model-channel-status ${ready ? "is-ready" : ""} ${demo && !audio ? "is-demo" : ""}`}>
    <i aria-hidden="true" />{demo ? audio ? t("未启用") : t("演示") : ready ? t("已启用") : t("待配置")}
  </span>;
}

function SelectShell({ children }: { children: ReactNode }) {
  return <span className="model-select-shell">{children}</span>;
}

export function ModelSettingsPanel({ onChanged, onBusyChange }: { onChanged: () => void; onBusyChange: (busy: boolean) => void }) {
  const { t, language } = useUiTranslation();
  const [settings, setSettings] = useState<ProviderSettings | null>(null);
  const [agent, setAgent] = useState<ChannelDraft>(AGENT_DEFAULT);
  const [image, setImage] = useState<ChannelDraft>(IMAGE_DEFAULT);
  const [video, setVideo] = useState<ChannelDraft>(VIDEO_DEFAULT);
  const [audio, setAudio] = useState<ChannelDraft>(AUDIO_DEFAULT);
  const [connection, setConnection] = useState<ConnectionDraft>(AGENT_DEFAULT);
  const [modelLists, setModelLists] = useState<Record<Kind, string[]>>({ agent: [], image: [], video: [], audio: [] });
  const [makeDefault, setMakeDefault] = useState(true);
  const [videoBilling, setVideoBilling] = useState<VideoBillingSettings>(BILLING_DEFAULT);
  const [unitPrice, setUnitPrice] = useState('');
  const [maxAmount, setMaxAmount] = useState('');
  const [billingError, setBillingError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [desktopAvailable, setDesktopAvailable] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState<Kind | null>(null);
  const [capabilities, setCapabilities] = useState<Record<Capability, boolean>>({ agent: true, image: false, video: false, audio: false });
  const [editing, setEditing] = useState<Kind | "new" | null>(null);
  const [profileId, setProfileId] = useState("");
  const [profileName, setProfileName] = useState("");
  const [profileEnabled, setProfileEnabled] = useState(true);
  const [togglingProfile, setTogglingProfile] = useState<string | null>(null);
  useEffect(() => { onBusyChange(saving || removing !== null || togglingProfile !== null); }, [saving, removing, togglingProfile, onBusyChange]);
  const supported = modelConnections[connection.providerId].capabilities;
  const channels = settings ? (['agent', 'image', 'video', 'audio'] as Kind[]).flatMap(kind => Object.values(settings.connections[kind]).map(channel => ({ kind, channel }))) : [];
  const profiles = [...channels.filter(entry => entry.channel.providerId !== 'local-demo').reduce((groups, entry) => {
    const group = groups.get(entry.channel.profileId) || [];
    group.push(entry);
    groups.set(entry.channel.profileId, group);
    return groups;
  }, new Map<string, typeof channels>()).values()];
  const savedConnection = channels.find(({ channel }) => channel.profileId === profileId && channel.providerId === connection.providerId && channel.hasApiKey)?.channel;

  const customAddress = connection.providerId === 'custom' || connection.providerId === 'aliyun-wan' || connection.baseUrl.replace(/\/$/, '') !== modelConnections[connection.providerId].baseUrl.replace(/\/$/, '');
  const canReadCatalog = validRemoteUrl(connection.baseUrl) && Boolean(connection.apiKey.trim() ||
    (savedConnection?.hasApiKey && savedConnection.baseUrl.replace(/\/$/, '') === connection.baseUrl.trim().replace(/\/$/, '')));
  useEffect(() => {
    let active = true;
    const bridge = getDesktopBridge();
    if (!bridge) {
      setDesktopAvailable(false);
      setLoading(false);
      return () => { active = false; };
    }
    setDesktopAvailable(true);
    void bridge.getProviderSettings().then((value) => {
      if (!active) return;
      setSettings(value);
      setAgent(draftFrom(value.agent));
      setImage(draftFrom(value.image));
      setVideo(draftFrom(value.video));
      setAudio(audioDraftFrom(value.audio));
      setVideoBilling(value.video.billing || BILLING_DEFAULT);
      setUnitPrice(value.video.billing?.unitPrice?.toString() || '');
      setMaxAmount(value.video.billing?.maxAmount?.toString() || '');
    }).catch((error) => {
      if (active) setFeedback({ tone: "error", message: errorMessage(error, "无法读取模型服务配置") });
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, []);

  const clearError = (field: FieldName) => setFieldErrors((current) => ({ ...current, [field]: undefined }));
  const toggleCapability = (kind: Capability) => {
    setCapabilities((current) => ({ ...current, [kind]: !current[kind] }));
    setFieldErrors({});
    setFeedback(null);
  };
  const updateProvider = (kind: Kind, providerId: string) => {
    const setter = kind === "agent" ? setAgent : kind === "image" ? setImage : kind === "audio" ? setAudio : setVideo;
    if (providerId === 'custom') {
      setter({ providerId, baseUrl: '', model: '', apiKey: '', showApiKey: false, protocol: customProtocols[kind][0].id });
      return;
    }
    if (providerId === 'local-demo') {
      setter(current => ({ ...current, providerId, baseUrl: '', model: 'demo-v1', apiKey: '', showApiKey: false }));
      if (kind === 'video') { setVideoBilling(BILLING_DEFAULT); setUnitPrice(''); setMaxAmount(''); }
      setFieldErrors({}); setFeedback(null);
      return;
    }
    const saved = kind === 'video' ? settings?.videoServices?.[providerId as VideoProviderId] : undefined;
    const service = videoServices[providerId];
    const agentProvider = AGENT_PROVIDERS[providerId as AgentProviderId];
    const audioProvider = AUDIO_PROVIDERS[providerId as keyof typeof AUDIO_PROVIDERS];
    const fallback = saved ? draftFrom(saved) : kind === "agent"
      ? { ...AGENT_DEFAULT, providerId, baseUrl: agentProvider.baseUrl, model: agentProvider.models[0] }
      : kind === "audio" ? { ...AUDIO_DEFAULT, providerId, baseUrl: audioProvider.baseUrl, model: audioProvider.models[0] }
      : kind === "image" ? { ...IMAGE_DEFAULT, providerId, baseUrl: imageServices[providerId].defaultBaseUrl, model: imageServices[providerId].suggestions[0] || '' } : service
        ? { ...VIDEO_DEFAULT, providerId, baseUrl: service.defaultBaseUrl, model: service.models[0] || '' } : VIDEO_DEFAULT;
    setter((current) => ({ ...fallback, apiKey: current.providerId === providerId ? current.apiKey : "" }));
    setFieldErrors({});
    setFeedback(null);
    if (kind === 'video') {
      const billing = saved?.billing || { ...BILLING_DEFAULT, resolution: videoResolutions(providerId, fallback.model)[0] as VideoBillingSettings['resolution'], unit: providerId === 'minimax' ? 'task' as const : providerId === 'volcengine-ark' ? 'million_tokens' as const : 'second' as const, durationSeconds: 5 };
      setVideoBilling(billing);
      setUnitPrice(billing.unitPrice?.toString() || ''); setMaxAmount(billing.maxAmount?.toString() || ''); setBillingError('');
    }
  };

  const changeConnectionProvider = (providerId: string) => {
    const provider = modelConnections[providerId];
    setProfileName(current => !current.trim() || current === modelConnections[connection.providerId].name ? provider.name : current);
    setConnection({ providerId, baseUrl: provider.baseUrl, apiKey: '', showApiKey: false });
    setCapabilities(current => {
      const next = Object.fromEntries((['agent', 'image', 'video', 'audio'] as Kind[]).map(kind => [kind, provider.capabilities.includes(kind) && current[kind]])) as Record<Kind, boolean>;
      if (!Object.values(next).some(Boolean)) next[provider.capabilities[0]] = true;
      return next;
    });
    for (const kind of provider.capabilities) updateProvider(kind, providerId);
    setAgent(current => ({ ...current, model: '' }));
    setModelLists({ agent: [], image: [], video: [], audio: [] });
    for (const kind of provider.capabilities) (kind === 'agent' ? setAgent : kind === 'image' ? setImage : kind === 'audio' ? setAudio : setVideo)(current => ({ ...current, model: providerId === 'local-demo' ? 'demo-v1' : '' }));
    setFieldErrors({});
  };

  const openEditor = (kind: Kind | "new", channel?: ProviderChannelSettings) => {
    setEditing(kind);
    const currentProfileId = kind !== 'new' ? channel?.profileId || (kind === 'agent' ? settings?.agent.profileId : kind === 'image' ? settings?.image.profileId : kind === 'audio' ? settings?.audio.profileId : settings?.video.profileId) || '' : '';
    const profileChannels = currentProfileId ? {
      agent: settings?.connections.agent[currentProfileId],
      image: settings?.connections.image[currentProfileId],
      video: settings?.connections.video[currentProfileId],
      audio: settings?.connections.audio[currentProfileId],
    } : {};
    setProfileId(currentProfileId || crypto.randomUUID());
    setProfileName(channel?.profileName || profileChannels.agent?.profileName || profileChannels.image?.profileName || profileChannels.video?.profileName || profileChannels.audio?.profileName || modelConnections[channel?.providerId || (kind === 'new' ? 'custom' : 'openai')].name);
    setProfileEnabled(channel?.enabled ?? profileChannels.agent?.enabled ?? profileChannels.image?.enabled ?? profileChannels.video?.enabled ?? profileChannels.audio?.enabled ?? true);
    const source = channel || profileChannels.agent || profileChannels.image || profileChannels.video || profileChannels.audio;
    setConnection(source ? { providerId: source.providerId, baseUrl: source.baseUrl, apiKey: '', showApiKey: false } : { ...AGENT_DEFAULT, providerId: 'custom', baseUrl: '' });
    const allowed = modelConnections[source?.providerId || 'custom'].capabilities;
    const initialCapabilities = currentProfileId ? {
      agent: Boolean(profileChannels.agent) && allowed.includes('agent'), image: Boolean(profileChannels.image) && allowed.includes('image'),
      video: Boolean(profileChannels.video) && allowed.includes('video'), audio: Boolean(profileChannels.audio) && allowed.includes('audio'),
    } : { agent: kind === "agent" || kind === "new", image: kind === "image", video: kind === "video", audio: kind === "audio" };
    if (!Object.values(initialCapabilities).some(Boolean)) initialCapabilities[allowed[0]] = true;
    setCapabilities(initialCapabilities);
    setAgent(profileChannels.agent ? draftFrom(profileChannels.agent) : { ...AGENT_DEFAULT, model: '' });
    setModelLists(Object.fromEntries((['agent', 'image', 'video', 'audio'] as Kind[]).map(kind => [kind, profileChannels[kind]?.models || []])) as Record<Kind, string[]>);
    setImage(profileChannels.image ? draftFrom(profileChannels.image) : kind === 'new' || !settings ? IMAGE_DEFAULT : draftFrom(settings.image));
    setVideo(profileChannels.video ? draftFrom(profileChannels.video) : kind === 'new' || !settings ? VIDEO_DEFAULT : draftFrom(settings.video));
    setAudio(profileChannels.audio ? draftFrom(profileChannels.audio) : kind === 'new' || !settings ? AUDIO_DEFAULT : draftFrom(settings.audio));
    for (const capability of allowed) if (!profileChannels[capability]) updateProvider(capability, source?.providerId || 'custom');
    for (const kind of allowed) if (!profileChannels[kind]) (kind === 'agent' ? setAgent : kind === 'image' ? setImage : kind === 'audio' ? setAudio : setVideo)(current => ({ ...current, model: source?.providerId === 'local-demo' ? 'demo-v1' : '' }));
    if (kind === 'video' && channel) setVideo(draftFrom(channel));
    setMakeDefault(!channel || channel.profileId === settings?.video.profileId);
    const billing = kind === 'new' ? BILLING_DEFAULT : profileChannels.video?.billing || channel?.billing || settings?.video.billing || BILLING_DEFAULT;
    setVideoBilling(billing);
    setUnitPrice(billing.unitPrice?.toString() || '');
    setMaxAmount(billing.maxAmount?.toString() || '');
    setBillingError('');
    setFieldErrors({});
    setFeedback(null);
  };

  const closeEditor = () => {
    setEditing(null);
    setAgent(settings ? draftFrom(settings.agent) : AGENT_DEFAULT);
    setImage(settings ? draftFrom(settings.image) : IMAGE_DEFAULT);
    setVideo(settings ? draftFrom(settings.video) : VIDEO_DEFAULT);
    setAudio(settings ? audioDraftFrom(settings.audio) : AUDIO_DEFAULT);
    setProfileId("");
    setProfileName("");
    setProfileEnabled(true);
    setConnection({ ...AGENT_DEFAULT });
    setFieldErrors({});
    setFeedback(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const revealInvalid = () => requestAnimationFrame(() => {
      const field = form.querySelector<HTMLElement>('[aria-invalid="true"]');
      for (let parent = field?.parentElement; parent; parent = parent.parentElement) {
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      }
      field?.focus();
    });
    if (!Object.values(capabilities).some(Boolean)) {
      setFeedback({ tone: "error", message: "至少选择一种服务能力" });
      return;
    }
    if (!profileName.trim() || profileName.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(profileName)) {
      setFieldErrors({ profileName: "配置名称需为 1 至 80 个字符" });
      revealInvalid(); return;
    }
    const submittedBaseUrl = connection.providerId === 'aliyun-wan' ? normalizeWanBaseUrl(connection.baseUrl) : connection.baseUrl;
    const errors = {
      ...(capabilities.agent ? validateChannel("agent", agent) : {}),
      ...(capabilities.image ? validateChannel("image", image) : {}),
      ...(capabilities.video ? validateChannel("video", video) : {}),
      ...(capabilities.audio ? validateChannel("audio", audio) : {}),
    };
    if (connection.providerId !== 'local-demo') {
      if (!validRemoteUrl(submittedBaseUrl)) errors.connectionBaseUrl = '请输入 HTTPS API 地址；仅本机服务可使用 HTTP';
      const key = connection.apiKey.trim();
      if (!key && !savedConnection?.hasApiKey) errors.connectionApiKey = '请输入 API Key';
      else if (key && (key.length < 8 || key.length > 1024 || !/^[\x21-\x7e]+$/.test(key))) errors.connectionApiKey = 'API Key 需为 8 至 1024 个非空白字符';
    }
    setFieldErrors(errors);
    setFeedback(null);
    if (Object.keys(errors).length) { revealInvalid(); return; }
    const billing: VideoBillingSettings = { ...videoBilling, model: video.model.trim(),
      unitPrice: videoBilling.mode === 'manual' ? Number(unitPrice) : null,
      maxAmount: maxAmount.trim() ? Number(maxAmount) : null };
    if (capabilities.video && video.providerId !== 'local-demo' &&
        ((billing.mode === 'manual' && (!Number.isFinite(billing.unitPrice) || billing.unitPrice! <= 0 || billing.unitPrice! > 1000000)) ||
        (billing.maxAmount !== null && (!Number.isFinite(billing.maxAmount) || billing.maxAmount <= 0 || billing.maxAmount > 1000000)))) {
      setBillingError('请输入大于 0、不超过 1000000 的单价或预算');
      revealInvalid(); return;
    }
    setBillingError('');
    const bridge = getDesktopBridge();
    if (!bridge) {
      setFeedback({ tone: "error", message: "模型配置仅可在桌面应用中保存" });
      return;
    }
    setSaving(true);
    try {
      const persistedAgent = settings?.agent;
      const persistedImage = settings?.image;
      const persistedVideo = settings?.video;
      const inactiveInput = (persisted?: ProviderChannelSettings) => ({
        providerId: persisted?.providerId || "local-demo" as ProviderChannelSettings["providerId"],
        baseUrl: persisted?.baseUrl || "",
        model: persisted?.model || "demo-v1",
        apiKey: "",
      });
      const selected = (['agent', 'image', 'video', 'audio'] as Kind[]).filter(kind => capabilities[kind]);
      const value = await bridge.saveProviderSettings({
        defaultVideoProfileId: capabilities.video && makeDefault ? profileId || undefined : undefined,
        defaultVideoProviderId: capabilities.video && makeDefault ? video.providerId as VideoProviderId : settings?.video.providerId as VideoProviderId,
        agent: capabilities.agent
          ? { providerId: agent.providerId as ProviderChannelSettings["providerId"], baseUrl: submittedBaseUrl, model: agent.model, models: modelLists.agent, protocol: agent.protocol }
          : inactiveInput(persistedAgent),
        image: capabilities.image
          ? { providerId: image.providerId as ProviderChannelSettings["providerId"], baseUrl: submittedBaseUrl, model: image.model, models: modelLists.image, protocol: image.protocol }
          : inactiveInput(persistedImage),
        video: capabilities.video
          ? { providerId: video.providerId as ProviderChannelSettings["providerId"], baseUrl: submittedBaseUrl, model: video.model, models: modelLists.video, protocol: video.protocol, billing }
          : inactiveInput(persistedVideo),
        ...(capabilities.audio ? { audio: { providerId: audio.providerId as ProviderChannelSettings['providerId'], baseUrl: submittedBaseUrl, model: audio.model, models: modelLists.audio, protocol: audio.protocol } } : {}),
        profile: { id: profileId || undefined, name: profileName.trim(), enabled: profileEnabled,
          connection: { providerId: connection.providerId as ProviderChannelSettings['providerId'], baseUrl: submittedBaseUrl, apiKey: connection.apiKey.trim() } },
        profileCapabilities: selected,
      });
      setSettings(value);
      setAgent(draftFrom(value.agent));
      setImage(draftFrom(value.image));
      setVideo(draftFrom(value.video));
      setAudio(audioDraftFrom(value.audio));
      const savedKind: Kind = capabilities.agent ? 'agent' : capabilities.image ? 'image' : capabilities.video ? 'video' : 'audio';
      const savedProfile = Object.values(value.connections[savedKind]).find(channel => profileId ? channel.profileId === profileId : !settings?.connections[savedKind][channel.profileId])!;
      setProfileId(savedProfile.profileId);
      setProfileName(savedProfile.profileName);
      setProfileEnabled(savedProfile.enabled);
      setConnection({ providerId: savedProfile.providerId, baseUrl: savedProfile.baseUrl, apiKey: '', showApiKey: false });
      onChanged();
      const savedKinds = [capabilities.agent ? "Dono" : "", capabilities.image ? "图片" : "", capabilities.video ? "视频" : "", capabilities.audio ? "音频" : ""].filter(Boolean).join("、");
      setFeedback({ tone: "success", message: `${savedKinds}配置已保存` });
      setEditing(null);
    } catch (error) {
      setFeedback({ tone: "error", message: errorMessage(error, "模型配置保存失败") });
    } finally { setSaving(false); }
  };

  const toggleProfile = async (channel?: ProviderChannelSettings) => {
    if (!channel?.profileId || togglingProfile) return;
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setTogglingProfile(channel.profileId);
    setFeedback(null);
    try {
      const value = await bridge.setProviderProfileEnabled(channel.profileId, !channel.enabled);
      setSettings(value);
      onChanged();
      setFeedback({ tone: "success", message: `${channel.profileName || channel.providerName}已${channel.enabled ? "停用" : "启用"}` });
    } catch (error) {
      setFeedback({ tone: "error", message: errorMessage(error, "模型配置状态更新失败") });
    } finally { setTogglingProfile(null); }
  };

  const handleRemoveKey = async (kind: Kind, providerId?: VideoProviderId, selectedProfileId?: string) => {
    const channel = selectedProfileId ? settings?.connections[kind][selectedProfileId] : settings?.[kind];
    const label = channel?.profileName || '模型';
    if (!channel?.hasApiKey || !window.confirm(t("移除「{{value0}}」配置的共享 API Key？关联能力都将失去密钥，此操作无法撤销。", { value0: label }))) return;
    const bridge = getDesktopBridge();
    if (!bridge) return;
    setRemoving(kind);
    setFeedback(null);
    try {
      const value = await bridge.removeProviderApiKey(kind, kind === 'video' ? channel.providerId as VideoProviderId : undefined, channel.profileId);
      setSettings(value);
      onChanged();
      (kind === "agent" ? setAgent : kind === "image" ? setImage : kind === "audio" ? setAudio : setVideo)(draftFrom(value[kind]));
      setFeedback({ tone: "success", message: `已移除${label}服务密钥` });
    } catch (error) {
      setFeedback({ tone: "error", message: errorMessage(error, "API Key 移除失败") });
    } finally { setRemoving(null); }
  };

  const updatedAt = settings?.updatedAt
    ? new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(new Date(settings.updatedAt))
    : "尚未保存";

  const keyField = () => {
    const channel = savedConnection;
    return <div className="model-settings-field model-key-field">
      <div className="model-field-label-row">
        <label htmlFor="connection-api-key">API Key</label>
        <span>{channel?.hasApiKey ? t("已保存 {{value0}}", { value0: channel.apiKeyHint }) : t("未保存")}</span>
      </div>
      <div className="model-key-input">
        <KeyRound size={16} aria-hidden="true" />
        <input id="connection-api-key" type={connection.showApiKey ? "text" : "password"} value={connection.apiKey}
          onChange={(event) => { setConnection((current) => ({ ...current, apiKey: event.target.value })); clearError('connectionApiKey'); }}
          autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          disabled={connection.providerId === "local-demo" || saving || removing !== null}
          placeholder={channel?.hasApiKey ? t("{{value0}} · 留空保留", { value0: channel.apiKeyHint }) : t("粘贴 API Key")}
          aria-invalid={Boolean(fieldErrors.connectionApiKey)} aria-describedby="connection-key-message" />
        <button type="button" onClick={() => setConnection((current) => ({ ...current, showApiKey: !current.showApiKey }))}
          disabled={connection.providerId === "local-demo" || saving || removing !== null}
          aria-label={connection.showApiKey ? t("隐藏正在输入的 API Key") : t("显示正在输入的 API Key")}
          title={connection.showApiKey ? t("隐藏 API Key") : t("显示 API Key")}>{connection.showApiKey ? <EyeOff size={17} /> : <Eye size={17} />}</button>
      </div>
      <small id="connection-key-message" className={`model-field-message ${fieldErrors.connectionApiKey ? "is-error" : ""}`}>
        {t(fieldErrors.connectionApiKey) || t("保存在本机配置中，已保存的完整 Key 不会回显。不需要系统密码。")}
      </small>
    </div>;
  };

  const modelFields = (kind: Kind) => {
    const draft = { agent, image, video, audio }[kind];
    const setter = kind === 'agent' ? setAgent : kind === 'image' ? setImage : kind === 'audio' ? setAudio : setVideo;
    if (connection.providerId === 'local-demo') return null;
    const suggestions = kind === 'agent' ? AGENT_PROVIDERS[draft.providerId as AgentProviderId]?.models || []
      : kind === 'image' ? imageServices[draft.providerId]?.suggestions || []
      : kind === 'audio' ? AUDIO_PROVIDERS[draft.providerId as keyof typeof AUDIO_PROVIDERS]?.models || []
      : videoServices[draft.providerId]?.suggestions || [];
    return <><CuratedModelFields key={`${kind}-${profileId}-${connection.providerId}`} kind={kind} providerId={connection.providerId}
      baseUrl={connection.baseUrl} apiKey={connection.apiKey} profileId={profileId} canRead={canReadCatalog} model={draft.model}
      models={modelLists[kind]} protocol={draft.protocol} suggestions={connection.providerId === 'custom' ? [] : suggestions}
      disabled={saving || removing !== null} onChange={value => {
        if (kind === 'video' && value.model !== draft.model) {
          const resolution = video.providerId === 'custom' && video.protocol === 'videos' ? '720p' : videoResolutions(video.providerId, value.model)[0];
          setVideoBilling(current => ({ ...current, resolution: resolution as VideoBillingSettings['resolution'], model: value.model,
            durationSeconds: videoDurations(video.providerId, value.model, resolution)[0] }));
          setUnitPrice('');
        }
        if (kind === 'video' && video.providerId === 'custom' && value.protocol === 'videos' && value.protocol !== draft.protocol) {
          setVideoBilling(current => ({ ...current, resolution: '720p', unit: 'second' }));
        }
        setter(current => ({ ...current, model: value.model, protocol: value.protocol }));
        setModelLists(current => ({ ...current, [kind]: value.models })); clearError(`${kind}Model`); }} />
      {fieldErrors[`${kind}Model`] && <p className="model-field-message is-error" role="alert">{t(fieldErrors[`${kind}Model`])}</p>}</>;
  };

  return <div className="model-settings-panel">
    <div className={`model-settings-content ${editing !== null ? "is-editor" : ""}`}>
      {editing === null ? <>
        <section className="model-settings-intro model-provider-list-head">
          <div><h3>{t("模型服务")}</h3><p>{t("连接你的 AI 服务，让 Dono 协助规划、生成与配音。")}</p></div>
          <button className="model-add-provider" type="button" onClick={() => openEditor("new")} disabled={!desktopAvailable || loading || removing !== null}>
            <Plus size={17} />{t("添加供应商")}</button>
        </section>

        <div className="model-setup-guide">
          <span><b>01</b><strong>{t("连接服务")}</strong><small>{t("选择服务商并填写 API Key")}</small></span>
          <span><b>02</b><strong>{t("选择用途")}</strong><small>{t("按需启用 Dono、图片、视频或配音")}</small></span>
          <span><b>03</b><strong>{t("设置默认模型")}</strong><small>{t("从列表选择，或填写模型 ID")}</small></span>
        </div>
        {feedback && <div className={`model-list-feedback is-${feedback.tone}`} role={feedback.tone === "error" ? "alert" : "status"}>
          {feedback.tone === "success" ? <Check size={16} /> : <span aria-hidden="true">!</span>}<span>{t(feedback.message)}</span>
        </div>}

        {settings?.requiresKeyReentry && <div className="model-list-feedback" role="status">{t("密钥保存方式已更新，请重新添加模型服务并填写 API Key。项目和素材不受影响。")}</div>}

        {loading ? <div className="model-settings-loading" role="status"><LoaderCircle size={20} />{t("正在读取配置")}</div>
          : desktopAvailable === false ? <section className="model-settings-unavailable"><MonitorX size={30} /><div><h2>{t("请在 DonoCraft 桌面应用中配置")}</h2><p>{t("浏览器预览不会接收或保存 API Key，请使用桌面应用。")}</p></div></section>
          : <section className="model-provider-list" aria-label={t("模型供应商列表")}>
            {profiles.map(entries => {
              const { kind, channel } = entries[0];
              const Icon = kind === "agent" ? DonoIcon : kind === "image" ? ImageIcon : kind === "audio" ? Mic : Film;
              const displayName = channel.profileName && channel.profileName !== channel.providerName ? channel.profileName : t(channel.providerName);
              const status = { ...channel, configured: entries.every(entry => entry.channel.configured), enabled: entries.every(entry => entry.channel.enabled) };
              return <article data-profile-id={channel.profileId} className={`model-provider-card ${status.configured && status.enabled && !(kind === 'audio' && channel.providerId === 'local-demo') ? "is-ready" : ""} ${!status.enabled ? "is-disabled" : ""}`} key={channel.profileId}>
                <span className={`model-provider-avatar ${kind === "video" ? "is-video" : ""}`}><Icon size={20} /></span>
                <div className="model-provider-copy">
                  <div><h2>{displayName}</h2></div>
                  <p>{channel?.baseUrl || (kind === 'audio' ? t("尚未配置配音服务") : t("本地演示服务"))}</p>
                  {entries.map(({ kind, channel }) => <span key={`${kind}-${channel.providerId}`}><b>{kind === "agent" ? "Dono" : kind === "image" ? t("图片生成") : kind === "audio" ? t("音频生成") : channel.profileId === settings?.video.profileId ? t("视频生成 · 默认") : t("视频生成")}</b><em>{t(channel.providerName)} · {channel.models?.join(" · ") || channel.model || t("尚未选择模型")}</em></span>)}
                </div>
                <div className="model-provider-actions">
                  <button className={`model-provider-toggle ${channel.enabled ? "is-enabled" : ""}`} aria-pressed={channel.enabled} type="button" onClick={() => void toggleProfile(channel)} disabled={removing !== null || togglingProfile !== null} aria-label={`${channel?.enabled === false ? t("启用") : t("停用")}${displayName}`} title={channel?.enabled === false ? t("启用配置") : t("停用配置")}>{togglingProfile === channel?.profileId ? <LoaderCircle className="model-settings-spinner" size={17} /> : channel.enabled ? <><i aria-hidden="true" /><span>{t(status.configured ? "使用中" : "待配置")}</span></> : <Play size={17} aria-hidden="true" />}</button>
                  <button className="model-provider-icon-button" type="button" onClick={() => openEditor(kind, channel)} disabled={removing !== null || togglingProfile !== null} aria-label={t("编辑{{value0}}", { value0: displayName })} title={t("编辑配置")}><Pencil size={17} /></button>
                  <button className="model-provider-icon-button is-danger" type="button" onClick={() => void handleRemoveKey(kind, kind === 'video' ? channel?.providerId as VideoProviderId : undefined, channel.profileId)} disabled={!entries.some(entry => entry.channel.hasApiKey) || removing !== null || togglingProfile !== null} aria-label={t("移除{{value0}}配置密钥", { value0: channel.profileName })} title={t("移除 API Key")}>
                    {removing === kind ? <LoaderCircle className="model-settings-spinner" size={16} /> : <Trash2 size={17} />}
                  </button>
                </div>
              </article>;
            })}
          </section>}
      </> : <>
        <section className="model-editor-heading">
          <button type="button" onClick={closeEditor} disabled={saving || removing !== null} aria-label={t("返回供应商列表")} title={t("返回供应商列表")}><ArrowLeft size={18} /></button>
          <div><h3>{editing === "new" ? t("添加供应商") : t("编辑供应商")}</h3></div>
        </section>

        <form className="model-settings-form model-provider-editor" onSubmit={handleSubmit} noValidate>
          <section className="model-shared-connection" aria-label={t("模型连接")}>
            <div className="model-section-heading"><b>01</b><div><h4>{t("连接服务")}</h4><p>{t("选择服务商并填写 Key；默认地址已填好。")}</p></div></div>
            <div className="model-primary-fields">
              <div className="model-settings-field">
                <label id="connection-provider-label" htmlFor="connection-provider">{t("服务商")}</label>
                <ProviderSelect value={connection.providerId} disabled={saving || removing !== null} onChange={changeConnectionProvider} />
              </div>
            </div>
            {connection.providerId !== 'local-demo' && <ProviderResources key={connection.providerId} providerId={connection.providerId} />}


            {connection.providerId !== 'local-demo' && <div className="model-connection-fields">
              {keyField()}
              <details className="model-optional-fields model-address-fields" key={`${profileId}:${connection.providerId}`} open={customAddress || Boolean(fieldErrors.connectionBaseUrl) || undefined}><summary id="connection-address-label">{t("API 地址")}</summary>
              <div className="model-settings-field">
                <div className="model-input-with-icon"><Globe2 size={16} aria-hidden="true" /><input id="connection-base-url" value={connection.baseUrl}
                  placeholder={connection.providerId === 'aliyun-wan' ? 'llm-xxx.cn-beijing.maas.aliyuncs.com' : undefined}
                  onBlur={() => { if (connection.providerId === 'aliyun-wan') setConnection(current => ({ ...current, baseUrl: normalizeWanBaseUrl(current.baseUrl) })); }}
                  disabled={saving || removing !== null} onChange={event => { setConnection(current => ({ ...current, baseUrl: event.target.value })); clearError('connectionBaseUrl'); }}
                  inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  aria-labelledby="connection-address-label" aria-invalid={Boolean(fieldErrors.connectionBaseUrl)} aria-describedby="connection-url-message" /></div>
                <small id="connection-url-message" className={`model-field-message ${fieldErrors.connectionBaseUrl ? 'is-error' : ''}`}>{t(fieldErrors.connectionBaseUrl) || t(connection.providerId === 'aliyun-wan' ? '推荐粘贴百炼业务空间的 API Host，自动补齐 HTTPS 和 /api/v1；地址、模型和 Key 须属于同一地域。' : '填写 API 基础地址，不是官网或聊天页面链接。')}</small>
              {connection.providerId === 'aliyun-wan' && <small className="model-field-message">{t('通用 DashScope 域名已进入维护阶段，建议迁移至业务空间专属地址。')}</small>}
              </div>
              </details>
            </div>}
            <details className="model-optional-fields" open={Boolean(fieldErrors.profileName) || undefined}><summary>{t("名称与启用状态")} · {profileName}</summary><div className="model-profile-fields">
              <label htmlFor="provider-profile-name">{t("配置名称")} <span aria-hidden="true">*</span></label>
              <input id="provider-profile-name" value={profileName} required disabled={saving || removing !== null} maxLength={80} onChange={event => { setProfileName(event.target.value); setFieldErrors(current => ({ ...current, profileName: event.target.value.trim() ? undefined : "配置名称必填" })); }} aria-invalid={Boolean(fieldErrors.profileName)} aria-describedby="provider-profile-name-message" placeholder={t("例如：工作室主力模型")} />
              <label className="model-profile-enabled"><input type="checkbox" checked={profileEnabled} onChange={event => setProfileEnabled(event.target.checked)} />{t("启用这份配置")}</label>
              <small id="provider-profile-name-message" className={`model-field-message ${fieldErrors.profileName ? "is-error" : ""}`}>{t(fieldErrors.profileName) || t("必填，可修改默认名称；名称会显示在配置列表和任务选择中。")}</small>
            </div></details>
          </section>

          <fieldset className="model-capability-scope" disabled={saving || removing !== null}>
            <legend>02 · {t("这套 API Key 用于")}</legend>
            <label className={capabilities.agent ? "is-selected" : ""}>
              <input type="checkbox" checked={capabilities.agent} disabled={!supported.includes('agent')} onChange={() => toggleCapability("agent")} />
              <span className="model-scope-icon"><DonoIcon size={16} /></span>
              <span><strong>Dono</strong><small>{t("镜头规划、工具调用与修改回执")}</small></span>
            </label>
            <label className={capabilities.image ? "is-selected" : ""}>
              <input type="checkbox" checked={capabilities.image} disabled={!supported.includes('image')} onChange={() => toggleCapability("image")} />
              <span className="model-scope-icon"><ImageIcon size={16} /></span>
              <span><strong>{t("图片生成")}</strong><small>{t(connection.providerId === 'minimax' ? "文生图与人物主体参考" : "首帧、参考图与图片编辑")}</small></span>
            </label>
            <label className={capabilities.video ? "is-selected" : ""}>
              <input type="checkbox" checked={capabilities.video} disabled={!supported.includes('video')} onChange={() => toggleCapability("video")} />
              <span className="model-scope-icon is-video"><Film size={16} /></span>
              <span><strong>{t("视频生成")}</strong><small>{t("镜头动画与最终视频")}</small></span>
            </label>
            <label className={capabilities.audio ? "is-selected" : ""}>
              <input type="checkbox" checked={capabilities.audio} disabled={!supported.includes('audio')} onChange={() => toggleCapability("audio")} />
              <span className="model-scope-icon"><Mic size={16} aria-hidden="true" /></span>
              <span><strong>{t("音频生成")}</strong><small>{t("固定音色、台词与旁白配音")}</small></span>
            </label>
            <p>{t("可单选或多选；未勾选的能力不会参与校验，也不会覆盖已有配置。")}</p>
          </fieldset>

          <div className="model-section-heading"><b>03</b><div><h4>{t("设置默认模型")}</h4><p>{t("只配置已选用途；项目已指定的模型保持不变。")}</p></div></div>
          {capabilities.agent && <section className="model-capability" aria-labelledby="agent-model-title">
            <header className="model-capability-head">
              <span className="model-capability-icon"><DonoIcon size={19} /></span>
              <div><h2 id="agent-model-title">Dono</h2><p>{t("读取项目、生成镜头提案并执行已确认的制作操作")}</p></div>
              <StatusBadge channel={settings?.agentConnections[profileId]} />
            </header>
            {modelFields("agent")}
          </section>}

          {capabilities.image && <section className="model-capability" aria-labelledby="image-model-title">
            <header className="model-capability-head">
              <span className="model-capability-icon"><ImageIcon size={19} /></span>
              <div><h2 id="image-model-title">{t("图片生成")}</h2><p>{t("首帧、视觉参考与图片修改")}</p></div>
              <StatusBadge channel={settings?.connections.image[profileId]} />
            </header>
            {modelFields("image")}
          </section>}

          {capabilities.video && <section className="model-capability" aria-labelledby="video-model-title">
            <header className="model-capability-head">
              <span className="model-capability-icon is-video"><Film size={19} /></span>
              <div><h2 id="video-model-title">{t("视频生成")}</h2><p>{t("镜头动画与最终视频版本")}</p></div>
              <StatusBadge channel={settings?.connections.video[profileId]} />
            </header>
            {modelFields("video")}
            {video.providerId !== "local-demo" && <div className="model-connection-fields">
              <label className="model-video-default"><input type="checkbox" checked={makeDefault} onChange={event => setMakeDefault(event.target.checked)} />{t("设为默认视频服务")}</label>
              <details className="model-optional-fields" key={`billing:${profileId}:${connection.providerId}`} open={Boolean(billingError) || undefined}>
                <summary>{t("视频计价与预算")} · {videoBilling.mode === 'manual' ? t("自定义单价") : ['volcengine-ark', 'minimax', 'aliyun-wan'].includes(video.providerId) ? t("官方刊例价") : t("费用未知")}{maxAmount.trim() && ` · ${t("单次预算")}${maxAmount} ${videoBilling.currency}`}</summary>
              <fieldset className="model-billing-fields">
                <legend>{t("视频计价与预算")}</legend>
                <div className="model-primary-fields">
                  <div className="model-settings-field"><label htmlFor="video-resolution">{t("输出分辨率")}</label>
                    <SelectShell><select id="video-resolution" value={videoBilling.resolution} onChange={event => { setVideoBilling(current => ({ ...current, resolution: event.target.value as VideoBillingSettings['resolution'], durationSeconds: videoDurations(video.providerId, video.model, event.target.value)[0] })); setUnitPrice(''); }}>{(video.providerId === 'custom' && video.protocol === 'videos' ? ['720p'] : videoResolutions(video.providerId, video.model)).map(resolution => <option key={resolution} value={resolution}>{resolution.toUpperCase()}</option>)}</select></SelectShell>
                  </div>
                  <div className="model-settings-field"><label htmlFor="video-pricing-mode">{t("计价方式")}</label>
                    <SelectShell><select id="video-pricing-mode" value={videoBilling.mode} onChange={event => { setVideoBilling(current => ({ ...current, mode: event.target.value as VideoBillingSettings['mode'], currency: 'CNY' })); setBillingError(''); }}><option value="automatic">{['volcengine-ark', 'minimax', 'aliyun-wan'].includes(video.providerId) ? t("官方刊例价") : t("费用未知")}</option><option value="manual">{t("自定义单价")}</option></select></SelectShell>
                  </div>
                </div>
                {videoBilling.mode === 'manual' && <div className="model-primary-fields">
                  {(video.providerId==='kling' || video.providerId==='volcengine-ark' || video.providerId==='custom'&&video.protocol==='ark') && <label><input type="checkbox" checked={videoBilling.generateAudio!==false} onChange={event=>{setVideoBilling(current=>({...current,generateAudio:event.target.checked}));setUnitPrice('');}} />{t('单价包含原生声音')}</label>}
                  <div className="model-settings-field"><label htmlFor="video-price-unit">{t("计价单位")}</label><SelectShell><select id="video-price-unit" value={videoBilling.unit} onChange={event => { setVideoBilling(current => ({ ...current, unit: event.target.value as VideoBillingSettings['unit'], durationSeconds: videoDurations(video.providerId, video.model, videoBilling.resolution)[0] })); setUnitPrice(''); }}>{video.providerId === 'volcengine-ark' || (video.providerId === 'custom' && video.protocol === 'ark') ? <option value="million_tokens">{t("每百万 Token")}</option> : video.providerId !== 'custom' && <option value="task">{t("每次视频")}</option>}<option value="second">{t("每秒视频")}</option></select></SelectShell></div>
                  {videoBilling.unit === 'task' && <div className="model-settings-field"><label htmlFor="video-price-duration">{t("单价对应时长")}</label><SelectShell><select id="video-price-duration" value={videoBilling.durationSeconds || 6} onChange={event => { setVideoBilling(current => ({ ...current, durationSeconds: Number(event.target.value) })); setUnitPrice(''); }}>{videoDurations(video.providerId, video.model, videoBilling.resolution).map(duration => <option key={duration} value={duration}>{duration} {t("秒")}</option>)}</select></SelectShell></div>}
                  <div className="model-settings-field"><label htmlFor="video-currency">{t("币种")}</label><SelectShell><select id="video-currency" value={videoBilling.currency} onChange={event => setVideoBilling(current => ({ ...current, currency: event.target.value as VideoBillingSettings['currency'] }))}><option value="CNY">{t("人民币 CNY")}</option><option value="USD">{t("美元 USD")}</option></select></SelectShell></div>
                  <div className="model-settings-field"><label htmlFor="video-unit-price">{t("单价（")}{videoBilling.currency}）</label><input id="video-unit-price" type="number" min="0.000001" max="1000000" step="any" inputMode="decimal" value={unitPrice} onChange={event => { setUnitPrice(event.target.value); setBillingError(''); }} /></div>
                </div>}
                <div className="model-settings-field"><label htmlFor="video-budget">{t("单次预算（")}{videoBilling.currency}）</label><input id="video-budget" type="number" min="0.000001" max="1000000" step="any" inputMode="decimal" value={maxAmount} onChange={event => { setMaxAmount(event.target.value); setBillingError(''); }} placeholder={t("不限")} aria-invalid={Boolean(billingError)} aria-describedby="video-billing-message" /></div>
                <small id="video-billing-message" className={`model-field-message ${billingError ? 'is-error' : ''}`}>{billingError || t("预算按提交前估算校验，超出预算或无法估价时不提交；实际扣费以账单为准。")}</small>
              </fieldset>
              </details>
            </div>}
          </section>}

          {capabilities.audio && <section className="model-capability" aria-labelledby="audio-model-title">
            <header className="model-capability-head">
              <span className="model-capability-icon"><Mic size={19} aria-hidden="true" /></span>
              <div><h2 id="audio-model-title">{t("音频生成")}</h2><p>{t("固定音色、台词与旁白配音")}</p></div>
              <StatusBadge channel={settings?.connections.audio[profileId]} audio />
            </header>
            {modelFields("audio")}
          </section>}

          <footer className="model-settings-footer">
            <div className="model-security-note"><HardDrive size={17} /><span><strong>{t("密钥存储")}</strong><small>{t("明文保存在本机配置，仅由桌面主进程读取。")}</small></span></div>
            <div className={`model-settings-feedback ${feedback?.tone ? `is-${feedback.tone}` : ""}`} role={feedback?.tone === "error" ? "alert" : "status"} aria-live="polite">
              {feedback && <>{feedback.tone === "success" ? <Check size={15} /> : <span aria-hidden="true">!</span>}<span>{t(feedback.message)}</span></>}
            </div>
            <button className="model-save-button" type="submit" disabled={saving || removing !== null}>{saving ? <LoaderCircle className="model-settings-spinner" size={16} /> : <Save size={16} />}{saving ? t("正在保存") : t("保存已选能力")}</button>
          </footer>
        </form>

        <aside className="model-settings-meta" aria-label={t("配置说明")}>
          <span><HardDrive size={15} /><b>{t("本地保存")}</b><em>{t("无需系统密码，完整 Key 不回显")}</em></span>
          <span><Globe2 size={15} /><b>{t("最近保存")}</b><em>{updatedAt}</em></span>
          <span><ShieldCheck size={15} /><b>{t("未配置时")}</b><em>{t("请先添加并启用模型服务，再开始生成")}</em></span>
        </aside>
      </>}
    </div>
  </div>;
}

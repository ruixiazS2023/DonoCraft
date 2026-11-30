"use client";

import { useUiTranslation } from "./ui-language-provider";
import { agentVideoCapability } from '../../shared/agent-video-capabilities.cjs';
import { Check, ChevronDown, LoaderCircle, Pencil, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AgentConversationState } from './use-agent-conversation';
import { useWorkspace } from './workspace-provider';

export function AgentModelPicker({ task }: { task: AgentConversationState }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const channel = task.settings?.agent;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLElement>(null);
  const locked = Boolean(task.sending || task.changingModel);
  const close = () => { setOpen(false); trigger.current?.focus(); };

  useEffect(() => {
    if (!open) return;
    panel.current?.showPopover();
    search.current?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [open]);

  const select = async (model: string, profileId: string) => {
    if (locked) return;
    setError('');
    try { if (await task.changeModel(model, profileId)) close(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '模型切换失败'); }
  };
  const connections = Object.values(task.settings?.agentConnections || {}).filter(item => item.configured && item.enabled);
  const filtered = connections.map(connection => ({ ...connection, models: (connection.models || []).filter(model =>
    `${connection.profileName} ${connection.providerName} ${model}`.toLowerCase().includes(query.trim().toLowerCase())) })).filter(item => item.models.length);

  return <div className="agent-model-picker" ref={root} onBlur={event => {
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node)) setOpen(false);
  }}>
    <button type="button" ref={trigger} className="agent-model-trigger" aria-label={t("选择 Dono 模型")} aria-expanded={open} aria-controls="agent-model-panel" disabled={!task.settings}
      title={channel?.profileName ? `${channel.profileName} · ${channel.model}` : channel?.model} onClick={() => { setQuery(''); setOpen(value => !value); }}>
      <span>{channel?.configured ? `${channel.profileName} / ${channel.model}` : t("配置模型")}</span>{task.changingModel ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
    </button>
    {open && <section ref={panel} popover="manual" className="agent-model-panel" id="agent-model-panel" aria-label={t("Dono 模型选择")}>
      <header><strong>{t("选择模型")}</strong></header>
      {connections.length ? <>
        <div>
          <label className="agent-model-search"><Search size={14} aria-hidden="true" /><input ref={search} aria-label={t("搜索配置或模型")} placeholder={t("搜索配置或模型")} value={query} maxLength={200} onChange={event => setQuery(event.target.value)} /></label>
          <div className="agent-model-list" aria-label={t("可选模型")}>
            {filtered.map(connection => <section key={connection.profileId} aria-label={connection.profileName}>
              <h4>{connection.profileName}<small>{t(connection.providerName)}</small></h4>
              {connection.models.map(model => {
                const selected = channel?.profileId === connection.profileId && channel.model === model;
                return <button type="button" key={model} aria-label={model} aria-pressed={selected} disabled={locked} onClick={() => void select(model, connection.profileId)}>
                  <span>{model}{(connection.videoCapabilities?.[model] ?? agentVideoCapability({ ...connection, model })).status === 'supported' && <small>{t("支持视频理解")}</small>}</span>{selected && <Check size={14} aria-hidden="true" />}
                </button>;
              })}
            </section>)}
            {!filtered.length && <p>{t("没有匹配的已添加模型")}</p>}
          </div>
        </div>
        {error && <p className="agent-model-error" role="alert">{t(error)}</p>}
        <footer><span role="status">{task.changingModel ? t("正在切换…") : locked ? t("正在发送，请稍后") : task.runningTurn || task.elsewhereRunning ? t("下一条消息使用新模型；当前轮保持原模型") : t("切换模型时同时切换对应配置的 API Key")}</span></footer>
      </> : <p>{channel?.enabled === false ? t("这份模型配置已停用") : t("尚未配置模型服务")}</p>}
      <div className="agent-model-configure">
        <button type="button" disabled={locked} onClick={() => { close(); ws.openSettings('models'); }}><Pencil size={15} aria-hidden="true" /><span>{t("配置自定义模型")}</span></button>
      </div>
    </section>}
  </div>;
}

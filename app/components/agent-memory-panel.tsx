"use client";

import { playCompletionSound } from '../lib/completion-sound';
import { useUiTranslation } from "./ui-language-provider";
import { BookMarked, Eraser, RotateCcw, Undo2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AgentRemembered } from '../lib/desktop-bridge';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { useSettingsState } from './workspace-provider';
import { useAgentLayoutPreferences } from './use-agent-layout';
import type { AgentFeedbackTone } from '../lib/agent-feedback';

export const memoryTime = (value: string, language = 'zh-CN') => new Date(value).toLocaleString(language, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

// What the Agent wrote to long-term memory in this turn. It already took effect; the only control is undo,
// which also brings back whatever the item replaced.
export function RememberedBar({ remembered, busy, onUndo }: { remembered: AgentRemembered[]; busy: boolean; onUndo: (item: AgentRemembered) => void }) {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  if (!remembered.length) return null;
  return <ul className="agent-remembered" aria-label={t("Dono 记下的内容")}>{remembered.map(item => {
    const list = item.scope === 'user' ? ws.userMemories : ws.memories;
    const gone = list && !list.some(entry => entry.id === item.id && entry.status === 'active');
    return <li key={item.id}>
      <BookMarked size={13} aria-hidden="true" />
      <span>{item.existing ? t("之前已记住") : item.via === 'learned' ? t("从你的要求中记下") : t("记下了")}{item.scope === 'user' ? t("（你的偏好）") : ''}：{item.text}</span>
      {gone ? <small>{t("已撤销或已删除")}</small>
        : !item.existing && <button type="button" onClick={() => onUndo(item)} disabled={busy} aria-label={t("撤销：{{value0}}", { value0: item.text })}><Undo2 size={13} />{t("撤销")}</button>}
    </li>;
  })}</ul>;
}

export function UserPreferencesPanel({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const { t } = useUiTranslation();
  const ws = useSettingsState();
  const layout = useAgentLayoutPreferences();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { onBusyChange(busy); }, [busy, onBusyChange]);
  const [confirmClear, setConfirmClear] = useState(false);
  const [cleared, setCleared] = useState(false);
  const clear = async () => {
    if (busy) return;
    setBusy(true); setError(''); setCleared(false);
    try {
      await getDesktopBridge()!.clearDonoMemory(ws.project?.sessionId ?? null);
      await ws.refreshGlobalSettings();
      if (ws.project) await ws.refresh();
      setConfirmClear(false); setCleared(true);
    } catch (cause) { setError(cause instanceof Error && cause.message.includes('请等待 Dono 处理完成') ? '请等待 Dono 处理完成后再清除记忆' : '记忆清除未完成，请稍后重试'); }
    finally { setBusy(false); }
  };
  return <div className="agent-memory-work">
    <div className="agent-proposal-heading"><h2>{t("个人偏好")}</h2></div>
    {error && <p className="agent-inline-error" role="alert">{t(error)}</p>}
    <section className="global-preference-group" aria-labelledby="feedback-preference-title">
      <h3 id="feedback-preference-title">{t("Dono 反馈")}</h3>
      <label className="global-preference-toggle"><span>{t("显示陪伴文案")}</span><input type="checkbox" checked={ws.feedbackPreferences.enabled}
        onChange={event => ws.saveFeedbackPreferences({ enabled: event.target.checked })} /></label>
      <label className="global-preference-field"><span>{t("语气")}</span><select aria-label={t("陪伴文案语气")} value={ws.feedbackPreferences.tone} disabled={!ws.feedbackPreferences.enabled}
        onChange={event => ws.saveFeedbackPreferences({ tone: event.target.value as AgentFeedbackTone })}>
        <option value="creative">{t("创作")}</option><option value="light">{t("轻松")}</option><option value="professional">{t("专业")}</option><option value="minimal">{t("极简")}</option>
      </select></label>
      <label className="global-preference-toggle"><span>{t("任务完成提示音")}</span><input type="checkbox" checked={ws.feedbackPreferences.completionSound}
        onChange={event => ws.saveFeedbackPreferences({ completionSound: event.target.checked })} /></label>
      <p>{t("Dono 完成一轮处理时播放短提示音。")}</p>
      <button type="button" onClick={async () => { setError(await playCompletionSound() ? '' : '提示音无法播放，请检查系统声音设置后重试'); }}>{t("试听提示音")}</button>
      {ws.feedbackSettingsError && <p className="agent-inline-error" role="status">{ws.feedbackSettingsError}</p>}
    </section>
    <section className="global-preference-group" aria-labelledby="layout-preference-title">
      <h3 id="layout-preference-title">{t("Dono 布局")}</h3>
      <label className="global-preference-range"><span>{t("侧栏宽度")}<output>{layout.preferences.sidebar} px</output></span>
        <input aria-label={t("默认侧栏宽度")} type="range" min={180} max={360} step={1} value={layout.preferences.sidebar}
          onChange={event => layout.save({ ...layout.preferences, sidebar: Number(event.target.value) })} /></label>
      <label className="global-preference-range"><span>{t("对话栏比例")}<output>{Math.round(layout.preferences.conversationRatio * 100)}%</output></span>
        <input aria-label={t("默认对话栏比例")} type="range" min={0} max={100} step={1} value={Math.round(layout.preferences.conversationRatio * 100)}
          onChange={event => layout.save({ ...layout.preferences, conversationRatio: Number(event.target.value) / 100 })} /></label>
      <button type="button" onClick={layout.reset}><RotateCcw size={14} aria-hidden="true" />{t("恢复默认分栏")}</button>
      {layout.error && <p className="agent-inline-error" role="status">{t(layout.error)}</p>}
    </section>
    <section className="global-preference-group" aria-labelledby="clear-memory-title">
      <h3 id="clear-memory-title">{t("Dono 记忆")}</h3>
      <p>{t(ws.project ? "清除已记住的个人偏好、当前项目的记忆和对话上下文。历史对话、剧本和素材会保留。" : "清除已记住的个人偏好，不影响项目文件。")}</p>
      {confirmClear ? <div role="group" aria-label={t("确认清除 Dono 记忆")}>
        <p>{t("清除后无法撤销，Dono 会从之后的对话重新记忆。")}</p>
        <button type="button" disabled={busy} onClick={() => void clear()}><Eraser size={14} />{t(busy ? "正在清除…" : "确认清除")}</button>
        <button type="button" disabled={busy} onClick={() => setConfirmClear(false)}>{t("取消")}</button>
      </div> : <button type="button" disabled={busy} onClick={() => { setConfirmClear(true); setCleared(false); }}><Eraser size={14} />{t("清除 Dono 记忆")}</button>}
      {cleared && <p role="status">{t("Dono 记忆已清除")}</p>}
    </section>
  </div>;
}

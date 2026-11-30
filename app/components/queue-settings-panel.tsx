"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useState } from 'react';
import { Save } from 'lucide-react';
import { getDesktopBridge, type QueueSettings, type QueueSettingsState } from '../lib/desktop-bridge';
import { useSettingsState, useQueueSnapshot } from './workspace-provider';

export function QueueSettingsPanel({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
  const { t, language } = useUiTranslation();
  const { project } = useSettingsState();
  const sessionId = project?.sessionId;
  const snapshot = useQueueSnapshot();
  useEffect(() => { if (snapshot) setState(snapshot); }, [snapshot]);
  const [state, setState] = useState<QueueSettingsState | null>(null);
  const [concurrency, setConcurrency] = useState('2');
  const [limited, setLimited] = useState(false);
  const [budget, setBudget] = useState('100');
  const [cumulativeLimited, setCumulativeLimited] = useState(false);
  const [cumulativeBudget, setCumulativeBudget] = useState('100');
  const [currency, setCurrency] = useState<QueueSettings['currency']>('CNY');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    let cancelled = false;
    setState(null); setError(''); setMessage('');
    if (!sessionId) return;
    const bridge = getDesktopBridge();
    if (!bridge) return;
    void bridge.getQueueSettings(sessionId).then(value => {
      if (cancelled) return;
      setState(value); setConcurrency(String(value.concurrency)); setLimited(value.outstandingBudget !== null);
      setBudget(String(value.outstandingBudget ?? 100)); setCurrency(value.currency);
      setCumulativeLimited(value.cumulativeBudget !== null); setCumulativeBudget(String(value.cumulativeBudget ?? 100));
    }).catch(() => { if (!cancelled) setError('生成队列设置读取失败'); });
    return () => { cancelled = true; };
  }, [sessionId]);
  if (!project) return <p className="global-settings-unavailable" role="status">{t("未打开项目")}</p>;
  return <form className="queue-settings-panel" onSubmit={async event => {
    event.preventDefault();
    if (busy || !sessionId) return;
    setBusy(true); onBusyChange(true); setError(''); setMessage('');
    try {
      const value = await getDesktopBridge()!.saveQueueSettings(sessionId, {
        concurrency: Number(concurrency), outstandingBudget: limited ? Number(budget) : null, currency,
        cumulativeBudget: cumulativeLimited ? Number(cumulativeBudget) : null,
      });
      setState(value); setMessage('已保存');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '生成队列设置保存失败'); }
    finally { setBusy(false); onBusyChange(false); }
  }}>
    <h3>{t("当前项目 ·")}{project.name}</h3>
    {error && <p className="agent-inline-error" role="alert">{t(error)}</p>}
    {state?.cumulative.exceeded && cumulativeLimited && <p className="agent-inline-error" role="alert">{t("已回传费用超过累计额度，后续未提交任务已暂停。请核对费用后调整额度或取消待提交任务。")}</p>}
    {!state && !t(error) && <p role="status">{t("读取中")}</p>}
    <fieldset disabled={busy || !state}>
      <label htmlFor="queue-concurrency">{t("项目并发上限")}</label>
      <select id="queue-concurrency" value={concurrency} onChange={event => { setConcurrency(event.target.value); setMessage(''); }}>
        <option value="1">1</option><option value="2">2</option><option value="3">3</option>
      </select>
      <label className="queue-budget-toggle"><input type="checkbox" checked={limited} onChange={event => { setLimited(event.target.checked); setMessage(''); }} />{t("待完成任务预算上限")}</label>
      <div className="queue-budget-fields">
        <label htmlFor="queue-budget">{t("金额")}<input id="queue-budget" type="number" min="0.01" max="1000000" step="0.01" required={limited} disabled={!limited}
          value={budget} onChange={event => { setBudget(event.target.value); setMessage(''); }} /></label>
        <label htmlFor="queue-currency">{t("币种")}<select id="queue-currency" value={currency} disabled={!limited && !cumulativeLimited} onChange={event => { setCurrency(event.target.value as QueueSettings['currency']); setMessage(''); }}>
          <option value="CNY">CNY</option><option value="USD">USD</option>
        </select></label>
      </div>
      <label className="queue-budget-toggle"><input type="checkbox" checked={cumulativeLimited} onChange={event => { setCumulativeLimited(event.target.checked); setMessage(''); }} />{t("累计生成预算硬上限")}</label>
      <label htmlFor="queue-cumulative-budget">{t("累计预算金额")}</label>
      <input id="queue-cumulative-budget" type="number" min="0" max="1000000" step="0.01" required={cumulativeLimited} disabled={!cumulativeLimited}
        value={cumulativeBudget} aria-describedby="queue-cumulative-help" onChange={event => { setCumulativeBudget(event.target.value); setMessage(''); }} />
      <p id="queue-cumulative-help">{t("图片、视频、配音共用额度；首次开启后开始累计并计入当前在途任务。已提交费用不因完成或失败归还，停用再开启不清零。按报价及已回传费用保守记账，不包含 Dono 聊天费用。")}</p>
    </fieldset>
    {state && <dl className="queue-reservations" aria-label={t("累计生成预算")}>
      <div><dt>{t("已计入预算")}</dt><dd>{state.currency} {state.cumulative.charged.toFixed(2)}</dd></div>
      <div><dt>{t("待提交预留")}</dt><dd>{state.currency} {state.cumulative.reserved.toFixed(2)}</dd></div>
      <div><dt>{t("可用额度")}</dt><dd>{state.cumulativeBudget === null ? t("未启用") : state.cumulative.remaining === null ? t("费用待核对，已阻止新提交") : `${state.currency} ${state.cumulative.remaining.toFixed(2)}`}</dd></div>
      {!!(state.cumulative.unknownCount || state.cumulative.mismatchedCount) && <div><dt>{t("需要核对")}</dt><dd>{state.cumulative.unknownCount} {t("个未知费用 ·")}{state.cumulative.mismatchedCount} {t("个币种不一致")}</dd></div>}
    </dl>}
    {state && <dl className="queue-reservations" aria-label={t("项目费用预留")}>
      <div><dt>{t("待完成任务")}</dt><dd>{state.reserved.jobs}</dd></div>
      <div><dt>{t("费用预留")}</dt><dd>{state.reserved.amounts.map(item => `${item.currency} ${item.amount.toFixed(2)}`).join(' / ') || '0.00'}</dd></div>
      <div><dt>{t("费用未知")}</dt><dd>{state.reserved.unknownCount}</dd></div>
    </dl>}
    {state && <table className="queue-provider-limits"><caption>{t("服务并发上限")}</caption>
      <thead><tr><th scope="col">{t("服务")}</th><th scope="col">{t("上限")}</th><th scope="col">{t("状态")}</th></tr></thead>
      <tbody>{state.providers.map(provider => <tr key={provider.id}><th scope="row">{t(provider.name)}</th><td>{provider.concurrency}</td>
        <td>{provider.pausedUntil ? t("暂停至 {{value0}}", { value0: new Date(provider.pausedUntil).toLocaleTimeString(language) }) : t("可用")}</td></tr>)}</tbody>
    </table>}
    <div className="queue-settings-actions"><button type="submit" disabled={busy || !state}><Save size={15} aria-hidden="true" />{busy ? t("保存中") : t("保存队列设置")}</button>
      <span role="status">{t(message)}</span></div>
  </form>;
}

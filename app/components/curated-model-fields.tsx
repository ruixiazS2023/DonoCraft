"use client";
import { useEffect, useRef, useState } from 'react';
import { ChevronDown, LoaderCircle, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { SuggestionInput } from './suggestion-input';
import { getDesktopBridge } from '../lib/desktop-bridge';
import { customProtocols } from '../../shared/connection-protocols.cjs';
import { useUiTranslation } from './ui-language-provider';

type Kind = 'agent' | 'image' | 'video' | 'audio';
export function CuratedModelFields({ kind, providerId, baseUrl, apiKey, profileId, canRead, models, model, protocol, suggestions, disabled,
  onChange }: { kind: Kind; providerId: string; baseUrl: string; apiKey: string; profileId: string; canRead: boolean; models: string[]; model: string; protocol?: string;
  suggestions: readonly string[]; disabled: boolean; onChange: (value: { model: string; models: string[]; protocol?: string }) => void }) {
  const { t } = useUiTranslation();
  const builtinCatalog = providerId === 'minimax' && kind !== 'agent';
  const builtinMessage = '以下为本产品支持的官方模型建议，不是账户授权列表；可用权限与额度以实际调用为准。';
  const [candidate, setCandidate] = useState(''), [catalog, setCatalog] = useState<string[]>([]), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [managing, setManaging] = useState(() => !models.length);
  const requestId = useRef(0);
  const candidateInput = useRef<HTMLInputElement>(null);
  const fetchModels = async () => {
    if (builtinCatalog) { setCatalog([...suggestions]); setMessage('官方模型建议已更新，请选择要添加的模型。'); candidateInput.current?.focus(); return; }
    if (!canRead) return;
    const request = ++requestId.current; setBusy(true); setMessage('');
    try {
      const result = await getDesktopBridge()!.listAgentModels({ kind, providerId, baseUrl, apiKey: apiKey.trim(), profileId: profileId || undefined, protocol });
      if (request !== requestId.current) return;
      setCatalog(result); setMessage(result.length ? '列表已更新，请挑选要添加的模型；也可以手动输入。' : '接口未返回可用模型，请手动添加。');
    } catch { if (request === requestId.current) { setCatalog([]); setMessage('无法获取模型列表，请检查连接或手动添加。'); } }
    finally { if (request === requestId.current) setBusy(false); }
  };
  useEffect(() => { requestId.current++; setCatalog(builtinCatalog ? [...suggestions] : []); setMessage(''); setBusy(false);
    const timer = !builtinCatalog && !models.length && canRead ? window.setTimeout(() => void fetchModels(), 700) : undefined;
    return () => { window.clearTimeout(timer); requestId.current++; };
    // Connection changes invalidate in-flight catalogs; model choices do not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, providerId, baseUrl, apiKey, profileId, protocol, canRead]);
  const add = () => {
    const next = candidate.trim();
    if (!next || next.length > (kind === 'agent' ? 200 : 120) || /[\u0000-\u001f\u007f]/.test(next)) { setMessage('请输入有效的模型 ID'); return; }
    if (models.length >= 100 && !models.includes(next)) { setMessage('每类能力最多添加 100 个模型'); return; }
    onChange({ models: [...new Set([...models, next])], model: model || next, protocol }); setCandidate('');
  };
  return <div className="model-primary-fields model-curated-fields">
    <div className="model-settings-field">
      {providerId === 'custom' && <><label htmlFor={`${kind}-protocol`}>{t('接口协议')}</label>
        <select id={`${kind}-protocol`} value={protocol || customProtocols[kind][0].id} disabled={disabled} onChange={event => onChange({ model, models, protocol: event.target.value })}>
          {customProtocols[kind].map(item => <option key={item.id} value={item.id}>{t(item.name)}</option>)}
        </select><small className="model-field-message">{t('仅支持所选协议的接口格式；模型列表可见不代表模型支持该能力。')}</small></>}
      {models.length > 0 && <span className="model-field-label">{t("默认模型")}</span>}
      <div className="model-selected-list" aria-label={t('已添加的模型')}>{models.map(item => <div key={item}><span>{item}</span>
        <button type="button" disabled={disabled} aria-pressed={model === item} onClick={() => onChange({ models, model: item, protocol })}>{t(model === item ? '默认' : '设为默认')}</button>
        <button type="button" disabled={disabled} aria-label={t('移除模型 {{value0}}', { value0: item })} onClick={() => {
          const next = models.filter(value => value !== item); onChange({ models: next, model: model === item ? next[0] || '' : model, protocol });
        }}><Trash2 size={14} /></button></div>)}</div>
      <details className="model-optional-fields" open={managing} onToggle={event => setManaging(event.currentTarget.open)}><summary>{t("添加或管理模型")}</summary>
      <div className="model-field-label-row"><label htmlFor={`${kind}-model`}>{t('添加模型')}</label>
        <button type="button" className="model-fetch-button" disabled={(!builtinCatalog && !canRead) || busy || disabled} onClick={() => void fetchModels()}>{busy ? <LoaderCircle size={14} className="model-settings-spinner" /> : builtinCatalog ? <ChevronDown size={14} /> : <RefreshCw size={14} />}{t(builtinCatalog ? '查看官方模型' : busy ? '正在获取' : '获取模型列表')}</button></div>
      <div className="model-input-with-icon"><SuggestionInput inputRef={candidateInput} id={`${kind}-model`} value={candidate} onValueChange={setCandidate} options={catalog.length ? catalog : suggestions} showAllOnFocus disabled={disabled}
        maxLength={kind === 'agent' ? 200 : 120} placeholder={t('选择或输入模型 ID')} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); add(); } }} />
        <button type="button" className="model-fetch-button" disabled={!candidate.trim() || disabled} onClick={add}><Plus size={14} />{t('添加')}</button></div>
      <small className="model-field-message">{t('选择或输入后点击添加；保存列表中的默认模型。')}</small>
      </details>
      <small className="model-field-message" role="status">{t(message)}</small>
      {builtinCatalog && <small className="model-field-message">{t(builtinMessage)}</small>}
    </div>
  </div>;
}

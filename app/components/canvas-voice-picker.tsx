"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useState } from 'react';
import { Mic, Pencil, Plus, Save, X } from 'lucide-react';
import { getDesktopBridge, type CreationOptions, type VoiceProfile } from '../lib/desktop-bridge';
import { useWorkspace } from './workspace-provider';

export function CanvasVoicePicker({ values, update }: { values: CreationOptions; update: (fields: CreationOptions) => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  const [voices, setVoices] = useState<VoiceProfile[]>([]);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [voiceId, setVoiceId] = useState('');
  const [characterId, setCharacterId] = useState('');
  const [provider, setProvider] = useState<VoiceProfile['provider']>('elevenlabs');
  const [activeProvider, setActiveProvider] = useState<VoiceProfile['provider']>('elevenlabs');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = voices.find(voice => voice.id === values.voiceProfileId);
  useEffect(() => {
    let active = true;
    void getDesktopBridge()?.getProviderSettings().then(settings => {
      const channel = values.connectionId ? settings.connections.audio[values.connectionId] : settings.audio;
      if (active) setActiveProvider(channel?.providerId === 'custom' && channel.protocol === 'speech' ? 'custom' : channel?.providerId === 'minimax' ? 'minimax' : 'elevenlabs');
    }).catch(() => {});
    if (ws.project) void getDesktopBridge()!.listVoices(ws.project.sessionId).then(value => { if (active) setVoices(value); })
      .catch(() => { if (active) setError('音色读取失败'); });
    return () => { active = false; };
  }, [ws.project?.sessionId, ws.modelSettingsRevision, values.connectionId]);
  const open = (voice?: VoiceProfile) => {
    setName(voice?.name || ''); setVoiceId(voice?.voiceId || ''); setCharacterId(voice?.characterId || ''); setProvider(voice?.provider || activeProvider); setEditing(true); setError('');
  };
  return <div className="canvas-voice-picker">
    <div className="canvas-voice-toolbar">
      <Mic size={15} /><select aria-label={t("固定音色")} value={values.voiceProfileId || ''} onChange={event => update({ voiceProfileId: event.target.value || null })}>
        <option value="">{t("选择音色")}</option>{voices.map(voice => <option key={voice.id} value={voice.id} disabled={voice.provider !== activeProvider}>{voice.name} · {voice.provider === 'custom' ? t('自定义') : voice.provider === 'minimax' ? 'MiniMax' : 'ElevenLabs'}</option>)}
      </select>
      {selected && <button type="button" title={t("编辑固定音色")} onClick={() => open(selected)}><Pencil size={14} /></button>}
      <button type="button" title={t("添加固定音色")} aria-label={t("添加固定音色")} onClick={() => { update({ voiceProfileId: null }); open(); }}><Plus size={16} /></button>
      <label>{t("起点")}<input aria-label={t("配音起点秒数")} type="number" min={0} max={20} step={0.1} value={values.audioOffsetSeconds || 0}
        onChange={event => { const value = Number(event.target.value); if (Number.isFinite(value) && value >= 0 && value <= 20) update({ audioOffsetSeconds: value }); }} />s</label>
    </div>
    {editing && <div className="canvas-voice-form">
      <label>{t("音色名称")}<input aria-label={t("音色名称")} maxLength={80} value={name} onChange={event => setName(event.target.value)} /></label>
      <label>{t("服务商")}<select aria-label={t("音色服务商")} value={provider} onChange={event => { setProvider(event.target.value as VoiceProfile['provider']); setVoiceId(''); }}><option value="elevenlabs">ElevenLabs</option><option value="minimax">MiniMax</option><option value="custom">{t("自定义")}</option></select></label>
      <label>{provider === 'custom' ? t('自定义') : provider === 'minimax' ? 'MiniMax' : 'ElevenLabs'} Voice ID<input aria-label="Voice ID" maxLength={120} value={voiceId} onChange={event => setVoiceId(event.target.value)} /></label>
      <label>{t("绑定角色")}<select aria-label={t("音色绑定角色")} value={characterId} onChange={event => setCharacterId(event.target.value)}>
        <option value="">{t("旁白 / 未绑定")}</option>{Object.values(ws.state.scriptEntities).filter(entity => entity.type === 'character').map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}
      </select></label>
      <div><button type="button" title={t("取消编辑音色")} onClick={() => setEditing(false)}><X size={15} /></button>
        <button type="button" disabled={busy || !name.trim() || !voiceId.trim()} onClick={async () => {
          if (!ws.project) return;
          setBusy(true); setError('');
          try {
            const voice = await getDesktopBridge()!.saveVoice(ws.project.sessionId, { ...(selected ? { id: selected.id, revision: selected.revision } : {}),
              name: name.trim(), provider, voiceId: voiceId.trim(), characterId: characterId || null });
            setVoices(await getDesktopBridge()!.listVoices(ws.project.sessionId)); update({ voiceProfileId: voice.id }); setEditing(false);
          } catch (error) { setError(error instanceof Error ? error.message : '保存音色失败'); }
          finally { setBusy(false); }
        }}><Save size={14} />{t("保存音色")}</button></div>
    </div>}
    {error && <p className="field-error" role="alert">{t(error)}</p>}
  </div>;
}

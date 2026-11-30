"use client";

import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { getDesktopBridge, type LocalShot } from '../lib/desktop-bridge';
import { emptyStoryboardNotes, storyboardFields } from '../lib/storyboard';
import { useWorkspace } from './workspace-provider';

export function StoryboardNotesEditor({ shot, children, onClose }: { shot: LocalShot; children: React.ReactNode; onClose: () => void }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace(), dialog = useRef<HTMLDialogElement>(null);
  const initial = useRef(ws.state.storyboardNotes[shot.id] || null);
  const [notes, setNotes] = useState({ ...emptyStoryboardNotes, ...initial.current }), [error, setError] = useState('');
  const linkedDescription = ws.state.descriptions[shot.id] || '';
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="storyboard-notes-dialog clip-trim-dialog" aria-label={t("{{value0}} 故事板标注", { value0: shot.shotNumber })} onCancel={onClose} onClose={onClose}>
    <header><div><strong>{shot.shotNumber} · {shot.title}</strong><small>{t("故事板镜头设计 · 手工保存，不触发生成")}</small></div><button aria-label={t("关闭故事板标注")} onClick={() => dialog.current?.close()}><X size={18} /></button></header>
    <div className="storyboard-notes-picture">{children}</div>
    {linkedDescription && <p className="storyboard-linked-description"><small>{t("现有镜头描述")}</small>{linkedDescription}</p>}
    <p>{t("动作或台词留空时，故事板显示现有描述或已采用配音文本；手工标注不会改写它们。")}</p>
    <div className="storyboard-notes-fields">{storyboardFields.map(([field, label, max]) => <label key={field}>{t(label)}<textarea aria-label={t(label)} maxLength={max} rows={field === 'framing' || field === 'camera' ? 1 : 2} value={notes[field]} onChange={event => { setNotes({ ...notes, [field]: event.target.value }); setError(''); }} /></label>)}</div>
    {error && <p role="alert">{t(error)}</p>}
    <footer><button onClick={() => { setNotes({ ...emptyStoryboardNotes }); setError(''); }}>{t("清空手工标注")}</button><button onClick={() => dialog.current?.close()}>{t("取消")}</button><button className="primary" onClick={() => {
      if (!ws.project || !ws.flush()) { setError('项目尚未保存'); return; }
      try {
        const saved = getDesktopBridge()!.readWorkspace(ws.project.sessionId);
        if (JSON.stringify(saved.storyboardNotes[shot.id] || null) !== JSON.stringify(initial.current)) throw new Error('标注已在其他窗口修改，请关闭并重新打开');
        const storyboardNotes = { ...saved.storyboardNotes }, value = Object.fromEntries(Object.entries(notes).map(([key, text]) => [key, text.trim()])) as typeof notes;
        if (Object.values(value).some(Boolean)) storyboardNotes[shot.id] = value; else delete storyboardNotes[shot.id];
        ws.patch({ storyboardNotes }); if (ws.flush()) { dialog.current?.close(); } else setError('保存失败，请检查项目状态');
      } catch (cause) { setError(cause instanceof Error ? cause.message : '保存失败'); }
    }}>{t("保存故事板标注")}</button></footer>
  </dialog>;
}

"use client";
import { useUiTranslation } from "./ui-language-provider";
import { useEffect, useState } from 'react';
import type { ProjectObjectReference } from '../lib/agent-references';
import { useAgentObjectReferences } from './use-agent-object-references';
import { ArrowUpRight, Film, ImageIcon, PanelsTopLeft, X } from 'lucide-react';
import { objectReferenceKey, type AgentObjectReference } from '../../shared/agent-object-references.cjs';

function ObjectCard({ reference: ref, onRemove }: { reference: AgentObjectReference; onRemove?: (key: string) => void }) {
  const { t } = useUiTranslation();
  const { resolve, reveal } = useAgentObjectReferences([ref]);
  const value = resolve(ref);
  const { title, detail, exists, preview } = value;
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [preview]);
  const image = value.kind === 'image';
  const Icon = ref.kind === 'node' ? PanelsTopLeft : ref.kind === 'shot' || ref.kind === 'media' ? Film : ImageIcon;
  return <article className="agent-object-card" data-object-reference={objectReferenceKey(ref)}>
    <button type="button" className="agent-object-open" disabled={!exists} onClick={() => reveal(ref)} aria-label={t("定位引用：{{value0}}", { value0: title })}>
      <span className="agent-object-thumbnail">{preview && image && !broken ? <img src={preview} alt="" draggable={false} onError={() => setBroken(true)} /> : <Icon size={18} aria-hidden="true" />}</span>
      <span className="agent-object-copy"><small>{t(value.label)}</small><strong title={title}>{title}</strong><span>{t(detail)}</span></span><ArrowUpRight size={12} aria-hidden="true" />
    </button>
    {onRemove && <button type="button" className="agent-object-remove" onClick={() => onRemove(objectReferenceKey(ref))} aria-label={t("移除引用：{{value0}}", { value0: title })}><X size={12} /></button>}
  </article>;
}
export function AgentObjectCards({ references, onRemove }: { references: AgentObjectReference[]; onRemove?: (key: string) => void }) {
  const { t } = useUiTranslation();
  return references.length ? <div className="agent-object-cards" role="group" aria-label={t("引用的项目对象")}>{references.map(ref => <ObjectCard key={objectReferenceKey(ref)} reference={ref} onRemove={onRemove} />)}</div> : null;
}

// Compact counterpart of the reference card, sharing identity, availability and navigation.
export function AgentObjectLink({ reference, label, showDetail = false }: { reference: ProjectObjectReference; label?: string; showDetail?: boolean }) {
  const { t } = useUiTranslation();
  const { resolve, reveal } = useAgentObjectReferences([reference]);
  const value = resolve(reference);
  const name = value.exists ? value.title : label || value.title;
  const copy = `${name} · ${t(value.detail)}`;
  return <button type="button" className="agent-object-link" disabled={!value.exists} title={copy}
    aria-label={t("定位引用：{{value0}}", { value0: copy })} onClick={() => reveal(reference)}>
    <span>{showDetail ? copy : name}</span><ArrowUpRight size={12} aria-hidden="true" />
  </button>;
}

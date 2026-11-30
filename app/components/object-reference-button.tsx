"use client";
import { useUiTranslation } from "./ui-language-provider";
import { MessageSquarePlus } from 'lucide-react';
import type { AgentObjectReference } from '../../shared/agent-object-references.cjs';
import { OBJECT_REFERENCE_EVENT, startObjectReferenceDrag } from '../lib/agent-object-drag';
import { useWorkspace } from './workspace-provider';
export function ObjectReferenceButton({ reference, title }: { reference: { kind: 'node' | 'shot' | 'media'; id: string } | { kind: 'asset'; id: string; versionId: string }; title: string }) {
  const { t } = useUiTranslation();
  const ws = useWorkspace();
  if (!ws.project) return null;
  const refs = [{ ...reference, projectId: ws.project.id } as AgentObjectReference];
  return <button type="button" className="object-reference-button nodrag nopan" draggable title={t("拖入 Dono，或点击引用：{{value0}}", { value0: title })} aria-label={t("交给 Dono：{{value0}}", { value0: title })}
    onPointerDown={event => event.stopPropagation()} onDragStart={event => { event.stopPropagation(); startObjectReferenceDrag(event.dataTransfer, ws.project!.sessionId, refs); }}
    onClick={event => { event.stopPropagation(); if (!ws.flush()) return; window.dispatchEvent(new CustomEvent(OBJECT_REFERENCE_EVENT, { detail: JSON.stringify({ sessionId: ws.project!.sessionId, references: refs }) })); ws.setResourceRequest({ kind: 'agent', id: '' }); }}><MessageSquarePlus size={14} aria-hidden="true" /></button>;
}

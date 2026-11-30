import { objectReferencesSchema, type AgentObjectReference } from '../../shared/agent-object-references.cjs';
export const OBJECT_REFERENCE_DRAG_TYPE = 'application/x-donocraft-object-references';
export const OBJECT_REFERENCE_EVENT = 'donocraft:reference-object';
export function startObjectReferenceDrag(transfer: DataTransfer, sessionId: string, references: AgentObjectReference[]) {
  transfer.effectAllowed = 'copyMove';
  transfer.setData(OBJECT_REFERENCE_DRAG_TYPE, JSON.stringify({ sessionId, references }));
}
export function parseObjectReferenceDrop(raw: string, sessionId: string, projectId: string) {
  if (raw.length > 12000) throw new Error('引用拖拽信息过大');
  let payload;
  try { payload = JSON.parse(raw); } catch { throw new Error('引用拖拽信息无效，请重新拖入'); }
  const parsed = objectReferencesSchema.safeParse(payload?.references);
  if (payload?.sessionId !== sessionId || !parsed.success || !parsed.data.length || parsed.data.some(ref => ref.projectId !== projectId)) throw new Error('只能引用当前项目的画布节点、分镜和素材');
  return parsed.data;
}

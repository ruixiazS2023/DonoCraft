"use client";

import { useEffect, useState } from 'react';
import { resolveProjectObject, type ProjectObjectReference } from '../lib/agent-references';
import { getDesktopBridge, type LocalAssetDetail } from '../lib/desktop-bridge';
import { useUiTranslation } from './ui-language-provider';
import { useWorkspace, versionLabel } from './workspace-provider';

export function useAgentObjectReferences(refs: ProjectObjectReference[]) {
  const ws = useWorkspace();
  const { t } = useUiTranslation();
  const { id: projectId, sessionId } = ws.project!;
  const assetIds = [...new Set(refs.filter(ref => ref.kind === 'asset' && (!ref.projectId || ref.projectId === projectId)).map(ref => ref.id))].sort().join(',');
  const key = `${projectId}:${assetIds}`;
  const [loaded, setLoaded] = useState<{ key: string; assets: Record<string, LocalAssetDetail> }>({ key: '', assets: {} });
  useEffect(() => {
    if (!assetIds) return;
    let active = true;
    void Promise.all(assetIds.split(',').filter(Boolean).map(async id => {
      try { return [id, await getDesktopBridge()!.getAssetDetail(sessionId, id)] as const; } catch { return null; }
    })).then(items => { if (active) setLoaded({ key, assets: Object.fromEntries(items.filter(item => item !== null)) }); });
    return () => { active = false; };
  }, [key, assetIds, sessionId, ws.state.revision]);
  const resolve = (ref: ProjectObjectReference) => resolveProjectObject(ref, {
    projectId, sessionId, nodes: ws.workflow.nodes, shots: ws.shots, jobs: ws.jobs, media: ws.media,
    translate: t, versionLabel: job => versionLabel(job, ws.jobs),
  }, loaded.key === key ? loaded.assets[ref.id] : undefined, ref.kind === 'asset' && loaded.key !== key);
  const reveal = (ref: ProjectObjectReference, before?: () => void) => {
    const value = resolve(ref);
    if (!value.exists || !ws.flush()) return;
    before?.();
    if (value.target.kind === 'canvas') { ws.patch({ selectedNodeId: value.target.id }); ws.setLocateNodeId(value.target.id); }
    ws.setResourceRequest(value.target);
  };
  return { resolve, reveal };
}

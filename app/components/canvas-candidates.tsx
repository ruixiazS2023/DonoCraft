"use client";

import { memo, useMemo } from 'react';
import { useGenerationResultsState } from './workspace-provider';
import { GenerationResults } from './generation-results';
import { useUiTranslation } from './ui-language-provider';

export const CanvasCandidates = memo(function CanvasCandidates({ nodeId, editing, onOpen }: { nodeId: string; editing: boolean; onOpen: () => void }) {
  const { t } = useUiTranslation();
  const ws = useGenerationResultsState();
  const { jobs, workflow } = useMemo(() => {
    const latest = ws.jobs.find(job => job.nodeId === nodeId);
    return {
      jobs: ws.jobs.filter(job => job.nodeId === nodeId && job.workflowRunId === latest?.workflowRunId && (job.candidateIndex !== undefined || job.id === latest?.id))
        .sort((a, b) => (a.candidateIndex || 0) - (b.candidateIndex || 0)),
      workflow: latest?.workflowRunId ? { runId: latest.workflowRunId, nodeId } : undefined,
    };
  }, [ws.jobs, nodeId]);
  const hasNewVersion = jobs.some(job => job.status === 'succeeded' && job.artifactId && !job.selected);
  if (!jobs.length || (!editing && !hasNewVersion)) return null;
  return <div className="nodrag nopan nowheel" onClick={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
    {editing ? <section className="canvas-node-versions" aria-label={t("版本")}>
      <h4>{t("版本")} · {jobs.length}</h4>
      <GenerationResults jobs={jobs} compact workflow={workflow} />
    </section> : <button type="button" className="canvas-version-trigger" onClick={onOpen}>{t("有新版本 · 查看")}</button>}
  </div>;
});

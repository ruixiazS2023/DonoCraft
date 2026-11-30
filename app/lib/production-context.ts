import type { AssetVersionReference, GenerationConfig, GenerationProviderInfo, LocalJob, LocalMedia, LocalProject, LocalShot, LocalWorkflow, WorkspaceState } from './desktop-bridge';

export function captureProductionContext({ project, state, shots, workflow, jobs, media, references, provider, shotId, configId, nodeId }: {
  project: LocalProject; state: WorkspaceState; shots: LocalShot[]; workflow: LocalWorkflow; jobs: LocalJob[]; media: LocalMedia[];
  references: AssetVersionReference[]; provider?: GenerationProviderInfo; shotId?: string; configId?: string; nodeId?: string;
}) {
  const shot = shots.find((item) => item.id === shotId);
  const config = configId ? state.configs[configId] : undefined;
  const node = nodeId ? workflow.nodes.find((item) => item.id === nodeId) : undefined;
  if ((shotId && !shot) || (configId && (!config || config.shotId !== shotId)) || (nodeId && (!node || node.shotId !== (shotId || null) || (configId && node.data.configId !== configId)))) throw new Error('上下文对象已失效或归属不一致');
  const configuration = (value: GenerationConfig) => ({ id: value.id, name: value.name, shotId: value.shotId, revision: value.revision,
    kind: value.kind, prompt: value.prompt, model: value.model, aspectRatio: value.aspectRatio, durationSeconds: value.durationSeconds,
    seed: value.seed, parentJobId: value.parentJobId, changeNote: value.changeNote });
  const preview = state.previews[shotId || ''];
  const comparison = state.comparisons[shotId || ''];
  const shotMedia = shotId ? media.filter((item) => item.artifact_shot_id === shotId) : [];
  const shotJobs = jobs.filter((job) => job.shotId ? job.shotId === shotId : shot && job.shot === shot.shotNumber);
  const versionIds = new Set([preview, comparison, ...shotMedia.filter((item) => item.artifact_selected_at).map((item) => item.artifact_job_id || item.artifact_id)].filter(Boolean));
  return {
    schemaVersion: 1 as const,
    createdAt: new Date().toISOString(),
    project: { id: project.id, name: project.name, workspaceRevision: state.revision },
    generationModel: provider ? { providerId: provider.id, name: provider.displayName, model: provider.model, executionLocation: provider.executionLocation } : null,
    shot: shot ? { id: shot.id, number: shot.shotNumber, title: shot.title, description: state.descriptions[shot.id] || '', reviewNote: state.reviewNotes[shot.id] || '' } : null,
    config: config ? configuration(config) : null,
    node: node ? { id: node.id, label: node.data.label, kind: node.data.kind, shotId: node.shotId, configId: node.data.configId || null,
      note: node.data.meta, incomingNodeIds: workflow.edges.filter((edge) => edge.target === node.id).map((edge) => edge.source) } : null,
    versions: [...versionIds].flatMap((id) => {
      const job = shotJobs.find((item) => item.id === id);
      const artifact = shotMedia.find((item) => item.artifact_job_id === id || item.artifact_id === id);
      if (!job && !artifact) return [];
      return [{ id: id!, label: artifact?.name || (job?.kind === 'video' ? '视频生成记录' : '首帧生成记录'), jobId: job?.id || null,
        artifactId: artifact?.artifact_id || null, source: artifact?.artifact_source_type || job?.sourceType || 'unknown',
        adopted: Boolean(artifact?.artifact_selected_at), preview: id === preview, comparison: id === comparison,
        width: artifact?.width || null, height: artifact?.height || null, duration: artifact?.duration || null,
        input: job ? { prompt: job.prompt, aspectRatio: job.aspectRatio, durationSeconds: job.durationSeconds, seed: job.seed, model: job.model, configRevision: job.configRevision } : null }];
    }),
    references: references.map((reference) => ({ assetId: reference.assetId, versionId: reference.versionId, name: reference.name, type: reference.type,
      version: reference.version, continuityNote: reference.continuityNote, locked: reference.locked,
      image: reference.image ? { width: reference.image.width, height: reference.image.height, format: reference.image.format, sha256: reference.image.sha256 } : null })),
  };
}

export type ProductionContextSnapshot = ReturnType<typeof captureProductionContext>;

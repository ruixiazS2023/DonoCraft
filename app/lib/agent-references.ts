export type AgentReference = { kind: 'node' | 'shot' | 'job' | 'media' | 'asset'; id: string; versionId?: string; key: string };
export function parseAgentReference(url: string): AgentReference | null {
  const asset = /^dono:\/\/asset\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(url);
  if (asset) return { kind: 'asset', id: asset[1], versionId: asset[2], key: `asset/${asset[1]}/${asset[2]}` };
  const match = /^dono:\/\/(node|shot|job|media)\/([a-zA-Z0-9_:-]{1,128})$/.exec(url);
  return match ? { kind: match[1] as AgentReference['kind'], id: match[2], key: `${match[1]}/${match[2]}` } : null;
}
export function replyReferences(text: string): AgentReference[] {
  const refs = new Map<string, AgentReference>();
  // Fenced code and inline code are examples, not interactive project references.
  const prose = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`]*`/g, '');
  for (const match of prose.matchAll(/!?\[[^\]]*\]\((dono:\/\/[^\s)]+)\)/g)) {
    const ref = parseAgentReference(match[1]);
    if (ref) refs.set(ref.key, ref);
    if (refs.size >= 12) break;
  }
  return [...refs.values()];
}

// Both message attachments and reply links resolve from local records, never model labels/URLs.
export type ProjectObjectReference = Pick<AgentReference, 'kind' | 'id' | 'versionId'> & { projectId?: string };
type Records = {
  projectId: string; sessionId: string;
  nodes: import('./desktop-bridge').LocalWorkflowNode[];
  shots: import('./desktop-bridge').LocalShot[];
  jobs: import('./desktop-bridge').LocalJob[];
  media: import('./desktop-bridge').LocalMedia[];
  translate?: (value: string) => string;
  versionLabel: (job: import('./desktop-bridge').LocalJob) => string;
};
export function resolveProjectObject(ref: ProjectObjectReference, records: Records,
  asset?: import('./desktop-bridge').LocalAssetDetail, loading = false) {
  const t = records.translate || ((value: string) => value);
  const current = !ref.projectId || ref.projectId === records.projectId;
  asset = current ? asset : undefined;
  const node = current && ref.kind === 'node' ? records.nodes.find(item => item.id === ref.id) : undefined;
  const directJob = current && ref.kind === 'job' ? records.jobs.find(item => item.id === ref.id) : undefined;
  const shot = current ? records.shots.find(item => ref.kind === 'shot' ? item.id === ref.id || item.shotNumber === ref.id
    : item.id === (node?.shotId || directJob?.shotId)) : undefined;
  const media = current ? records.media.find(item => ref.kind === 'media' ? item.id === ref.id
    : Boolean(node?.data.mediaArtifactId && item.artifact_id === node.data.mediaArtifactId)) : undefined;
  const outputJobs = node && !node.data.referenceVersionId && !node.data.mediaArtifactId ? records.jobs.filter(item => item.nodeId === node.id && item.status === 'succeeded')
    : shot && ref.kind === 'shot' ? records.jobs.filter(item => item.shotId === shot.id && item.status === 'succeeded' && item.selected && item.kind !== 'audio') : [];
  const job = directJob || outputJobs.find(item => item.selected && item.kind === 'video') || outputJobs.find(item => item.selected) || outputJobs[0];
  const version = current && ref.kind === 'asset' ? asset?.versions.find(item => item.id === ref.versionId) : undefined;
  const exists = ref.kind === 'asset' ? Boolean(version) : ref.kind === 'job' ? Boolean(directJob) : ref.kind === 'node' ? Boolean(node) : ref.kind === 'shot' ? Boolean(shot) : Boolean(media);
  const shotName = shot ? `${shot.shotNumber} · ${shot.title}` : '';
  const kind = version?.image || node?.data.referenceVersionId ? 'image' : job?.kind || (media ? 'video' : undefined);
  const kindLabel = kind === 'image' ? '图片' : kind === 'video' ? '视频' : kind === 'audio' ? '配音' : '';
  const jobNode = directJob?.nodeId ? records.nodes.find(item => item.id === directJob.nodeId) : undefined;
  const title = ref.kind === 'asset' ? asset?.asset.name : node?.data.label || (ref.kind === 'job' ? jobNode?.data.label || [shotName || job?.name, kindLabel].filter(Boolean).join(' · ') : shotName || media?.name);
  const label = { node: '画布节点', shot: '分镜', asset: '素材', media: '视频素材', job: '生成结果' }[ref.kind];
  const status = job?.status === 'succeeded' ? job.selected ? '已采用' : '未采用' : '生成记录';
  const detail = !current ? t('不属于当前项目') : !exists ? loading ? t('正在读取素材…') : t('原始引用不可用')
    : version ? `V${version.version} · ${t('固定版本')}` : ref.kind === 'job' && job ? `${t(kindLabel)} · ${records.versionLabel(job)} · ${t(status)}`
      : ref.kind === 'media' || node?.data.mediaArtifactId ? t('原始媒体') : job ? `${t('当前结果')} · ${t(kindLabel)} · ${records.versionLabel(job)} · ${t(status)}`
        : node?.data.referenceVersionId ? t('固定参考图') : t('当前对象');
  const preview = !exists ? undefined : version?.image ? `donocraft-asset://app/${records.sessionId}/${version.id}`
    : node?.data.referenceVersionId ? `donocraft-asset://app/${records.sessionId}/${node.data.referenceVersionId}` : job?.artifactPreviewUrl || media?.previewUrl || undefined;
  // A job reference always carries its exact version; never fall back to another adopted take.
  const target: { kind: 'canvas' | 'shot' | 'asset' | 'media' | 'tasks'; id: string; jobId?: string; versionId?: string } = ref.kind === 'job' && job
    ? job.shotId && shot ? { kind: 'shot', id: shot.id, jobId: job.id } : { kind: 'tasks', id: job.id }
    : node ? { kind: 'canvas', id: node.id } : shot ? { kind: 'shot', id: shot.id }
      : version ? { kind: 'asset', id: ref.id, versionId: version.id } : { kind: 'media', id: ref.id };
  return { exists, title: title || t(loading && current ? '正在读取素材…' : '引用内容已移除'), detail: exists && shot && ['node', 'job'].includes(ref.kind) ? `${shot.shotNumber} · ${detail}` : detail, label, preview, kind, node, shot, job, target };
}

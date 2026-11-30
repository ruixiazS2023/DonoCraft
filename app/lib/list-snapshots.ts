export function reuseRecords<T extends { id: string }>(previous: T[], incoming: T[]): T[] {
  const byId = new Map(previous.map(item => [item.id, item]));
  const next = incoming.map(item => {
    const old = byId.get(item.id);
    return old && JSON.stringify(old) === JSON.stringify(item) ? old : item;
  });
  return next.length === previous.length && next.every((item, i) => item === previous[i]) ? previous : next;
}

type VersionedJob = { id: string; shot: string; kind: string };
const versionCache = new WeakMap<VersionedJob[], Map<string, string>>();
export function jobVersionLabel(job: VersionedJob, jobs: VersionedJob[]) {
  let labels = versionCache.get(jobs);
  if (!labels) {
    labels = new Map();
    const counts = new Map<string, number>();
    for (let i = jobs.length - 1; i >= 0; i--) {
      const item = jobs[i], key = JSON.stringify([item.shot, item.kind]);
      const version = (counts.get(key) || 0) + 1;
      counts.set(key, version);
      if (!labels.has(item.id)) labels.set(item.id, `V${version}`);
    }
    versionCache.set(jobs, labels);
  }
  return labels.get(job.id) || 'V0';
}

export function pageStart<T extends { id: string }>(items: T[], anchor: string | null, size: number) {
  const index = anchor ? items.findIndex(item => item.id === anchor) : 0;
  return Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
}

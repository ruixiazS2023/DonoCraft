export function visibleConnectionIds(nodes: { id: string; shotId?: string | null }[], edges: { id: string; source: string; target: string }[],
  options?: { all?: boolean; selected?: string[]; proposed?: string[] }): Set<string>;
export function visibleNodeIds(nodes: { id: string; shotId?: string | null }[], edges: { source: string; target: string }[],
  options?: { shotId?: string | null }): Set<string>;

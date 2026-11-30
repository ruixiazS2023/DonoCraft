import type { LocalWorkflow, LocalWorkflowNode, WorkspaceState } from './desktop-bridge';

// IPC returns JSON snapshots. Reuse equal fields without mutating either input
// or losing additions, deletions and merged changes in the authoritative result.
function shareFields<T extends object>(previous: T, next: T): T {
  if (previous === next) return previous;
  const result = { ...next };
  const keys = Object.keys(next) as (keyof T)[];
  let same = Object.keys(previous).length === keys.length;
  for (const key of keys) {
    const before = previous[key], after = next[key];
    if (before === after || (before !== null && after !== null && typeof before === 'object' && typeof after === 'object'
      && JSON.stringify(before) === JSON.stringify(after))) result[key] = before;
    if (result[key] !== before || !Object.hasOwn(previous, key)) same = false;
  }
  return same ? previous : result;
}

export function reuseWorkspaceSnapshot(previous: WorkspaceState, next: WorkspaceState): WorkspaceState {
  return shareFields(previous, next);
}

export function reuseWorkflowSnapshot(previous: LocalWorkflow, next: LocalWorkflow): LocalWorkflow {
  if (previous === next) return previous;
  const nodesById = new Map(previous.nodes.map(node => [node.id, node]));
  const edgesById = new Map(previous.edges.map(edge => [edge.id, edge]));
  const nodes = next.nodes.map(node => {
    const before = nodesById.get(node.id);
    return before ? shareFields(before, node) : node;
  });
  const edges = next.edges.map(edge => {
    const before = edgesById.get(edge.id);
    return before ? shareFields(before, edge) : edge;
  });
  const sameNodes = nodes.length === previous.nodes.length && nodes.every((node, index) => node === previous.nodes[index]);
  const sameEdges = edges.length === previous.edges.length && edges.every((edge, index) => edge === previous.edges[index]);
  return sameNodes && sameEdges ? previous : { ...next,
    nodes: sameNodes ? previous.nodes : nodes, edges: sameEdges ? previous.edges : edges };
}

export type CanvasTopology = Pick<LocalWorkflowNode, 'id' | 'shotId'>[];
export function reuseCanvasTopology(previous: CanvasTopology, nodes: LocalWorkflowNode[]): CanvasTopology {
  return previous.length === nodes.length && previous.every((node, index) => node.id === nodes[index].id && node.shotId === nodes[index].shotId)
    ? previous : nodes.map(({ id, shotId }) => ({ id, shotId }));
}

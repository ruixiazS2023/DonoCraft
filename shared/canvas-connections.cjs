// Presentation only: never remove edges from the saved graph or execution plan.
function visibleConnectionIds(nodes, edges, { all = false, selected = [], proposed = [] } = {}) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const focused = new Set(selected), proposals = new Set(proposed);
  return new Set(edges.filter(edge => {
    const source = byId.get(edge.source), target = byId.get(edge.target);
    if (!source || !target) return false;
    return all || proposals.has(edge.id) || focused.has(edge.source) || focused.has(edge.target)
      || Boolean(source.shotId && source.shotId === target.shotId);
  }).map(edge => edge.id));
}
function visibleNodeIds(nodes, edges, { shotId } = {}) {
  if (shotId === undefined) return new Set(nodes.map(node => node.id));
  const result = new Set(nodes.filter(node => node.shotId === shotId).map(node => node.id));
  const upstream = new Map();
  for (const edge of edges) {
    const sources = upstream.get(edge.target) || [];
    sources.push(edge.source); upstream.set(edge.target, sources);
  }
  const pending = [...result];
  while (pending.length) {
    for (const source of upstream.get(pending.pop()) || []) if (!result.has(source)) {
      result.add(source); pending.push(source);
    }
  }
  return result;
}
module.exports = { visibleConnectionIds, visibleNodeIds };

const ELK = require('elkjs/lib/elk.bundled.js');
const { arrangeCanvas, canvasSizes, defaultSize, findCanvasSlot } = require('./canvas-layout.cjs');
let elk;

// ELK owns geometry inside a shot. DonoCraft still owns story order and regions.
async function arrangeCanvasElk(nodes, options = {}) {
  if (nodes.length > 100) throw new Error('整理最多支持 100 个节点');
  const sizes = canvasSizes(nodes, options.sizes || {});
  const base = arrangeCanvas(nodes, { ...options, sizes });
  const selected = new Set(base.positions.map(point => point.id));
  const size = node => sizes[node.id] || defaultSize;
  const stage = node => node.data.kind === 'script' || node.data.referenceVersionId || node.data.mediaArtifactId ? 0
    : ({ image: 1, video: 2, audio: 3, review: 4 }[node.data.kind] ?? 0);
  const placements = new Map();
  const assets = base.nodes.filter(node => selected.has(node.id) && !node.shotId && node.data.kind !== 'review');
  // Keep the existing asset-type contact sheets; arbitrary disconnected nodes
  // are not a production DAG and should not become a tall graph column.
  const offset = { x: Math.min(0, ...base.positions.map(point => point.x)), y: Math.min(0, ...base.positions.map(point => point.y)) };
  if (assets.length) {
    offset.x = Math.min(...assets.map(node => node.position.x));
    offset.y = Math.min(...assets.map(node => node.position.y));
  }
  for (const node of assets) placements.set(node.id, { x: node.position.x - offset.x, y: node.position.y - offset.y });
  const shotTop = assets.length ? Math.max(...assets.map(node => placements.get(node.id).y + size(node).height)) + 120 : 0;
  elk ||= new ELK({ algorithms: ['layered'] });
  const shotLayouts = new Map();
  // Independent shots can be queued together: ELK still computes them serially
  // inside this thread, while its promise/message timers no longer add per-shot waits.
  await Promise.all(base.shotOrder.map(async shotId => {
    const group = nodes.filter(node => selected.has(node.id) && node.shotId === shotId).sort((a, b) => stage(a) - stage(b) || a.id.localeCompare(b.id));
    const ids = new Set(group.map(node => node.id));
    const edges = (options.edges || []).filter(edge => ids.has(edge.source) && ids.has(edge.target)).map((edge, i) => ({
      id: `actual-${i}`, sources: [edge.source], targets: [edge.target],
    }));
    const stages = [...new Set(group.map(stage))];
    // These constraints are layout-only: never written as workflow edges.
    for (let i = 1; i < stages.length; i++) for (const source of group.filter(node => stage(node) === stages[i - 1])) {
      for (const target of group.filter(node => stage(node) === stages[i])) edges.push({ id: `order-${edges.length}`, sources: [source.id], targets: [target.id] });
    }
    const result = await elk.layout({ id: 'shot', layoutOptions: {
      'elk.algorithm': 'layered', 'elk.direction': 'RIGHT', 'elk.padding': '[top=0,left=0,bottom=0,right=0]',
      'elk.spacing.nodeNode': '60', 'elk.layered.spacing.nodeNodeBetweenLayers': '100',
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES', 'elk.randomSeed': '1',
    }, children: group.map(node => ({ id: node.id, ...size(node) })), edges });
    if (result.children?.length !== group.length || result.children.some(node => !Number.isFinite(node.x) || !Number.isFinite(node.y))) {
      throw new Error('整理计算未返回完整节点位置');
    }
    shotLayouts.set(shotId, result);
  }));
  const placeRegion = (key, x) => {
    const region = base.regions.find(region => region.key === key);
    const regionIds = new Set(region?.nodeIds || []);
    let cursorX = x;
    for (const shotId of base.shotOrder.filter(id => nodes.some(node => node.shotId === id && regionIds.has(node.id)))) {
      const layout = shotLayouts.get(shotId);
      // Keep ELK's RIGHT geometry, including same-kind refinement chains.
      // Each shot is a horizontal block; branches retain their vertical spacing.
      for (const node of layout.children) placements.set(node.id, { x: cursorX + node.x, y: shotTop + node.y });
      const width = Math.max(...layout.children.map(node => node.x + node.width));
      cursorX += width + 160;
    }
    return Math.max(0, cursorX - x - 160);
  };
  const currentWidth = placeRegion('current', 0);
  const oldWidth = placeRegion('historical', currentWidth + 360);
  const reviewX = currentWidth + (oldWidth ? 360 + oldWidth : 0) + 360;
  let reviewY = shotTop;
  for (const node of nodes.filter(node => selected.has(node.id) && !node.shotId && node.data.kind === 'review')) {
    placements.set(node.id, { x: reviewX, y: reviewY }); reviewY += size(node).height + 80;
  }
  const chosen = nodes.filter(node => selected.has(node.id)), unselected = nodes.filter(node => !selected.has(node.id));
  let anchor = { x: 0, y: 0 };
  if (chosen.length && unselected.length) {
    const block = { width: Math.max(...chosen.map(node => placements.get(node.id).x + size(node).width)),
      height: Math.max(...chosen.map(node => placements.get(node.id).y + size(node).height)) };
    anchor = findCanvasSlot(unselected, { x: Math.min(...chosen.map(node => node.position.x)), y: Math.min(...chosen.map(node => node.position.y)) }, sizes, block);
  }
  const positions = chosen.map(node => ({ id: node.id, x: placements.get(node.id).x + anchor.x, y: placements.get(node.id).y + anchor.y }));
  if (positions.some(point => !Number.isFinite(point.x) || !Number.isFinite(point.y) || Math.abs(point.x) > 1000000 || Math.abs(point.y) > 1000000)) throw new Error('整理结果超出画布范围');
  return { ...base, engine: 'elk', positions, nodes: nodes.map(node => {
    const point = positions.find(point => point.id === node.id);
    return point ? { ...node, position: { x: point.x, y: point.y } } : node;
  }) };
}

module.exports = { arrangeCanvasElk };

const defaultSize = Object.freeze({ width: 300, height: 520 });
const gap = 40;
const limit = 1000000;

function findCanvasSlot(nodes, preferred, sizes = {}, size = defaultSize) {
  const boxes = nodes.map(node => ({ ...node.position,
    width: sizes[node.id]?.width || defaultSize.width,
    height: sizes[node.id]?.height || defaultSize.height,
  }));
  const available = point => !boxes.some(box => point.x < box.x + box.width + gap && point.x + size.width + gap > box.x
    && point.y < box.y + box.height + gap && point.y + size.height + gap > box.y);
  if (available(preferred)) return { ...preferred };
  const xs = [...new Set([preferred.x, -limit, limit, ...boxes.flatMap(box => [box.x + box.width + gap, box.x - size.width - gap])])]
    .filter(value => value >= -limit && value <= limit);
  const ys = [...new Set([preferred.y, -limit, limit, ...boxes.flatMap(box => [box.y + box.height + gap, box.y - size.height - gap])])]
    .filter(value => value >= -limit && value <= limit);
  // Prefer right/down placement, then try every boundary if the requested point is near the canvas limit.
  for (const forward of [true, false]) {
    let best = null, distance = Infinity;
    for (const x of xs) for (const y of ys) {
      if (forward && (x < preferred.x || y < preferred.y)) continue;
      const score = (x - preferred.x) ** 2 + (y - preferred.y) ** 2;
      if (score >= distance || !available({ x, y })) continue;
      best = { x, y }; distance = score;
    }
    if (best) return best;
  }
  throw new Error('画布没有可用位置，请先整理节点');
}

function canvasSizes(nodes, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 100) throw new Error('节点尺寸无效');
  const ids = new Set(nodes.map(node => node.id));
  const sizes = {};
  for (const [id, size] of Object.entries(input)) {
    if (!size || ![size.width, size.height].every(value => Number.isFinite(value) && value > 0 && value <= 10000)) throw new Error('节点尺寸无效');
    if (ids.has(id)) sizes[id] = { width: size.width, height: size.height };
  }
  return sizes;
}

// Shot blocks follow story order horizontally; layout must not reorder execution or exports.
function arrangeCanvas(nodes, { shotOrder = [], currentShotIds = null, nodeIds = null, sizes = {}, entities = {}, assetTypes = {} } = {}) {
  const ids = new Set(nodes.map(node => node.id));
  if (nodeIds && (new Set(nodeIds).size !== nodeIds.length || nodeIds.some(id => !ids.has(id)))) throw new Error('整理范围包含重复或不存在的节点');
  if (new Set(shotOrder).size !== shotOrder.length) throw new Error('镜头顺序不能重复');
  const selected = nodes.filter(node => !nodeIds || nodeIds.includes(node.id));
  if (currentShotIds && (!currentShotIds.length || new Set(currentShotIds).size !== currentShotIds.length
    || currentShotIds.some(id => !selected.some(node => node.shotId === id)))) throw new Error('当前方案镜头重复、不存在或超出整理范围');
  const sizeFor = node => sizes[node.id] || defaultSize;
  const stage = node => node.data.kind === 'script' || node.data.referenceVersionId || node.data.mediaArtifactId ? 0
    : ({ image: 1, video: 2, audio: 3, review: 4 }[node.data.kind] ?? 0);
  const widths = Array.from({ length: 5 }, (_, column) => Math.max(defaultSize.width,
    ...selected.filter(node => stage(node) === column).map(node => sizeFor(node).width)));
  const xs = [0];
  for (let index = 1; index < widths.length; index++) xs.push(xs[index - 1] + widths[index - 1] + 100);
  const placements = new Map();
  let y = 0;
  const assets = selected.filter(node => !node.shotId && node.data.kind !== 'review');
  const assetType = node => entities[node.data.generationDraft?.assetTarget?.entityId]?.type || assetTypes[node.id] || 'other';
  for (const type of ['character', 'scene', 'prop', 'other']) {
    const group = assets.filter(node => assetType(node) === type || type === 'other' && !['character', 'scene', 'prop'].includes(assetType(node)));
    if (!group.length) continue;
    // Use measured card proportions for a wide contact sheet rather than a
    // fixed four-column strip that grows vertically as assets accumulate.
    const columns = Math.min(group.length, Math.ceil(Math.sqrt(group.length
      * group.reduce((sum, node) => sum + sizeFor(node).height, 0)
      / group.reduce((sum, node) => sum + sizeFor(node).width, 0) * 2)));
    for (let start = 0; start < group.length; start += columns) {
      const row = group.slice(start, start + columns);
      let x = 0;
      for (const node of row) { placements.set(node.id, { x, y }); x += sizeFor(node).width + 100; }
      y += Math.max(...row.map(node => sizeFor(node).height)) + 80;
    }
    if (group.length) y += 40;
  }
  const shots = [...new Set([...(currentShotIds || []), ...shotOrder, ...selected.map(node => node.shotId).filter(Boolean)])]
    .filter(id => selected.some(node => node.shotId === id));
  const shotTop = y;
  const placeShots = (group, x) => {
    let cursorX = x;
    for (const shotId of group) {
      const originX = xs[Math.min(...selected.filter(node => node.shotId === shotId).map(stage))];
      let width = 0;
      for (let column = 0; column < 5; column++) {
        let offset = 0;
        for (const node of selected.filter(node => node.shotId === shotId && stage(node) === column)) {
          placements.set(node.id, { x: cursorX + xs[column] - originX, y: shotTop + offset });
          width = Math.max(width, xs[column] - originX + sizeFor(node).width);
          offset += sizeFor(node).height + 60;
        }
      }
      cursorX += width + 160;
    }
  };
  const current = currentShotIds || shots;
  const historical = currentShotIds ? shots.filter(id => !currentShotIds.includes(id)) : [];
  placeShots(current, 0);
  const rightOfShots = () => Math.max(0, ...selected.filter(node => node.shotId && placements.has(node.id))
    .map(node => placements.get(node.id).x + sizeFor(node).width));
  if (historical.length) placeShots(historical, rightOfShots() + 360);
  const reviewX = Math.max(xs[4] + widths[4], rightOfShots()) + 360;
  const regions = [
    { key: 'assets', label: '公共素材', nodeIds: assets.map(node => node.id) },
    { key: 'current', label: currentShotIds ? '当前方案' : '镜头制作', nodeIds: selected.filter(node => current.includes(node.shotId)).map(node => node.id) },
    { key: 'historical', label: '旧镜头保留', nodeIds: selected.filter(node => historical.includes(node.shotId)).map(node => node.id) },
    { key: 'review', label: '项目审核', nodeIds: selected.filter(node => !node.shotId && node.data.kind === 'review').map(node => node.id) },
  ].filter(region => region.nodeIds.length);
  // A shared review gate sits beyond every shot column, including shot-specific reviews.
  let reviewY = shotTop;
  for (const node of selected.filter(node => !node.shotId && node.data.kind === 'review')) {
    placements.set(node.id, { x: reviewX, y: reviewY });
    reviewY += sizeFor(node).height + 80;
  }
  const unselected = nodes.filter(node => !placements.has(node.id));
  let anchor = { x: 0, y: 0 };
  if (selected.length && unselected.length) {
    const minX = Math.min(...selected.map(node => placements.get(node.id).x));
    const minY = Math.min(...selected.map(node => placements.get(node.id).y));
    for (const point of placements.values()) { point.x -= minX; point.y -= minY; }
    const block = { width: Math.max(...selected.map(node => placements.get(node.id).x + sizeFor(node).width)),
      height: Math.max(...selected.map(node => placements.get(node.id).y + sizeFor(node).height)) };
    anchor = findCanvasSlot(unselected, { x: Math.min(...selected.map(node => node.position.x)),
      y: Math.min(...selected.map(node => node.position.y)) }, sizes, block);
  }
  const positions = selected.map(node => ({ id: node.id, x: placements.get(node.id).x + anchor.x, y: placements.get(node.id).y + anchor.y }));
  if (positions.some(point => Math.abs(point.x) > limit || Math.abs(point.y) > limit)) throw new Error('整理结果超出画布范围');
  return { positions, regions, shotOrder: shots, assetCount: assets.length, measuredCount: selected.filter(node => sizes[node.id]).length,
    nodes: nodes.map(node => { const point = positions.find(point => point.id === node.id);
      return point ? { ...node, position: { x: point.x, y: point.y } } : node; }) };
}

module.exports = { findCanvasSlot, defaultSize, canvasSizes, arrangeCanvas };

const fs = require('node:fs'), path = require('node:path'), { performance } = require('node:perf_hooks');
const { arrangeCanvas, defaultSize } = require('../shared/canvas-layout.cjs');
const { arrangeCanvasElk } = require('../shared/canvas-layout-elk.cjs');

function metrics(nodes, edges, sizes = {}) {
  const boxes = nodes.map(node => ({ id: node.id, ...node.position, ...(sizes[node.id] || defaultSize) }));
  let overlaps = 0;
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const a = boxes[i], b = boxes[j];
    if (a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height) overlaps++;
  }
  const byId = new Map(boxes.map(box => [box.id, box]));
  const lines = edges.filter(e => byId.has(e.source) && byId.has(e.target)).map(e => {
    const a = byId.get(e.source), b = byId.get(e.target);
    return { ...e, a: { x: a.x + a.width, y: a.y + a.height / 2 }, b: { x: b.x, y: b.y + b.height / 2 } };
  });
  const side = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  let straightLineCrossings = 0;
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i], b = lines[j];
    if ([a.source, a.target].some(id => id === b.source || id === b.target)) continue;
    if (side(a.a, a.b, b.a) * side(a.a, a.b, b.b) < 0 && side(b.a, b.b, a.a) * side(b.a, b.b, a.b) < 0) straightLineCrossings++;
  }
  const width = boxes.length ? Math.max(...boxes.map(b => b.x + b.width)) - Math.min(...boxes.map(b => b.x)) : 0;
  const height = boxes.length ? Math.max(...boxes.map(b => b.y + b.height)) - Math.min(...boxes.map(b => b.y)) : 0;
  return { overlaps, width, height, area: width * height, straightLineCrossings };
}

async function main() {
  const baselinePath = process.argv[2];
  if (!baselinePath) throw new Error('提供隔离副本的 baseline.json，不读取或修改用户项目');
  const source = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
  const out = path.dirname(path.resolve(baselinePath));
  const options = { ...source.options, edges: source.graph.edges, sizes: source.options.sizes || {} };
  const results = { baselineCommit: source.baselineCommit, nodes: source.graph.nodes.length, edges: source.graph.edges.length,
    measurement: Object.keys(options.sizes).length ? 'measured' : 'conservative-default',
    crossingMetric: 'straight center-to-center proxy, not rendered Bezier intersections',
    saved: metrics(source.graph.nodes, source.graph.edges, options.sizes) };
  for (const [name, engine] of [['grid', arrangeCanvas], ['elk', arrangeCanvasElk]]) {
    const durations = [], samples = [];
    for (let i = 0; i < 5; i++) { const start = performance.now(); samples.push(await engine(source.graph.nodes, options)); durations.push(performance.now() - start); }
    const result = samples[0];
    results[name] = { ...metrics(result.nodes, source.graph.edges, options.sizes), durationMs: durations,
      deterministic: samples.every(sample => JSON.stringify(sample.positions) === JSON.stringify(result.positions)),
      stable: JSON.stringify((await engine(result.nodes, options)).positions) === JSON.stringify(result.positions),
      metadataPreserved: JSON.stringify(result.nodes.map(n => ({ ...n, position: null }))) === JSON.stringify(source.graph.nodes.map(n => ({ ...n, position: null }))) };
    fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify(result, null, 2));
  }
  fs.writeFileSync(path.join(out, 'layout-metrics.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { metrics };

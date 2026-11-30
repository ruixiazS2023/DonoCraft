const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findCanvasSlot, defaultSize } = require('../shared/canvas-layout.cjs');

const free = (a, b, sizeA = defaultSize, sizeB = defaultSize) => a.x + sizeA.width + 40 <= b.x
  || b.x + sizeB.width + 40 <= a.x || a.y + sizeA.height + 40 <= b.y || b.y + sizeB.height + 40 <= a.y;

test('automatic placement preserves empty coordinates and leaves existing nodes untouched', () => {
  const nodes = [{ id: 'original', position: { x: 0, y: 0 } }];
  const original = structuredClone(nodes);
  assert.deepEqual(findCanvasSlot(nodes, { x: 1000, y: -200 }), { x: 1000, y: -200 });
  const position = findCanvasSlot(nodes, { x: 10, y: 10 });
  assert.ok(free(position, nodes[0].position));
  assert.deepEqual(findCanvasSlot(nodes, { x: 10, y: 10 }), position, 'placement is deterministic');
  assert.deepEqual(nodes, original);
});

test('one hundred repeated batch placements keep space for media and candidates', () => {
  const nodes = [];
  for (let index = 0; index < 100; index++) nodes.push({ id: String(index), position: findCanvasSlot(nodes, { x: 0, y: 0 }) });
  for (let index = 0; index < nodes.length; index++) for (const other of nodes.slice(index + 1)) assert.ok(free(nodes[index].position, other.position));
});

test('placement accounts for measured expanded cards and stays within coordinate limits', () => {
  const nodes = [{ id: 'wide', position: { x: -400, y: -300 } }];
  const sizes = { wide: { width: 640, height: 800 } };
  const position = findCanvasSlot(nodes, { x: 0, y: 0 }, sizes);
  assert.ok(free(position, nodes[0].position, defaultSize, sizes.wide));
  const limitNode = { id: 'limit', position: { x: 1000000, y: 1000000 } };
  const bounded = findCanvasSlot([limitNode], limitNode.position);
  assert.ok(free(bounded, limitNode.position));
  assert.ok(bounded.x <= 1000000 && bounded.y <= 1000000 && bounded.x >= -1000000 && bounded.y >= -1000000);
});

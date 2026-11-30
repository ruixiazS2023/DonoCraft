const { test } = require('node:test');
const assert = require('node:assert/strict');
const { arrangeCanvas, canvasSizes, defaultSize } = require('../shared/canvas-layout.cjs');
const node = (id, kind, shotId = null, data = {}) => ({ id, shotId, position: { x: 20, y: 20 }, data: { kind, prompt: '保留提示词', ...data } });
function noOverlap(nodes, sizes = {}) {
  for (const a of nodes) for (const b of nodes) {
    if (a.id === b.id) continue;
    const sa = sizes[a.id] || defaultSize, sb = sizes[b.id] || defaultSize;
    assert.ok(a.position.x + sa.width <= b.position.x || b.position.x + sb.width <= a.position.x
      || a.position.y + sa.height <= b.position.y || b.position.y + sb.height <= a.position.y, `${a.id} overlaps ${b.id}`);
  }
}
test('制作排布分区、故事顺序、候选堆叠和实测尺寸保持确定，数据不变', () => {
  const nodes = [node('scene', 'image', null, { generationDraft: { assetTarget: { entityId: 'scene' } } }),
    node('character', 'image', null, { generationDraft: { assetTarget: { entityId: 'hero' } } }),
    node('v1', 'video', 's1'), node('v2', 'video', 's2'), node('alt', 'video', 's2'), node('audio', 'audio', 's2'),
    node('first', 'image', 's2', { referenceVersionId: 'first' }), node('last', 'image', 's2', { referenceVersionId: 'last' }),
    node('image', 'image', 's2'), node('review', 'review')];
  const before = structuredClone(nodes);
  const options = { shotOrder: ['s2', 's1'], sizes: { character: { width: 440, height: 1400 }, first: { width: 700, height: 300 } },
    entities: { scene: { type: 'scene' }, hero: { type: 'character' } } };
  const layout = arrangeCanvas(nodes, options), byId = Object.fromEntries(layout.nodes.map(node => [node.id, node]));
  assert.ok(byId.character.position.y < byId.scene.position.y);
  assert.ok(byId.scene.position.y < byId.v2.position.y && byId.v2.position.x < byId.v1.position.x);
  assert.ok(byId.first.position.x < byId.image.position.x && byId.image.position.x < byId.v2.position.x && byId.v2.position.x < byId.audio.position.x);
  assert.equal(byId.v2.position.x, byId.alt.position.x);
  assert.equal(byId.v2.position.y, byId.audio.position.y);
  assert.ok(byId.review.position.x > byId.audio.position.x);
  noOverlap(layout.nodes, options.sizes);
  assert.deepEqual(nodes, before);
  assert.deepEqual(layout.nodes.map(node => node.data), before.map(node => node.data));
  assert.deepEqual(arrangeCanvas(layout.nodes, options).nodes, layout.nodes);
  assert.equal(layout.measuredCount, 2);
});
test('局部整理整体避开未选节点，未选节点原样保留且重复整理不漂移', () => {
  const nodes = [node('obstacle', 'image'), node('a', 'video', 's'), node('b', 'audio', 's')];
  const layout = arrangeCanvas(nodes, { nodeIds: ['a', 'b'] });
  assert.strictEqual(layout.nodes[0], nodes[0]);
  noOverlap(layout.nodes);
  assert.equal(layout.nodes[1].position.y, layout.nodes[2].position.y);
  assert.deepEqual(arrangeCanvas(layout.nodes, { nodeIds: ['a', 'b'] }).nodes, layout.nodes);
  assert.throws(() => arrangeCanvas(nodes, { nodeIds: ['missing'] }), /不存在/);
  assert.throws(() => arrangeCanvas(nodes, { nodeIds: ['a', 'a'] }), /重复/);
  assert.throws(() => arrangeCanvas(nodes, { shotOrder: ['s', 's'] }), /重复/);
  assert.deepEqual(arrangeCanvas([], {}).positions, []);
});
test('尺寸报告只保留当前图节点，拒绝非法数值和过量输入', () => {
  const nodes = [node('a', 'image')];
  assert.deepEqual(canvasSizes(nodes, { a: { width: 400, height: 800 }, deleted: { width: 200, height: 200 } }), { a: { width: 400, height: 800 } });
  for (const input of [null, [], { a: { width: Infinity, height: 20 } }, { a: { width: 0, height: 20 } }, { a: { width: 20, height: 10001 } }]) assert.throws(() => canvasSizes(nodes, input), /无效/);
  assert.throws(() => canvasSizes(nodes, Object.fromEntries(Array.from({ length: 101 }, (_, i) => [i, { width: 20, height: 20 }]))), /无效/);
});

test('当前方案与旧镜头一次左右分区，公共素材上置、审核右置且可重复不漂移', () => {
  const nodes = [node('old-i', 'image', 'old'), node('old-v', 'video', 'old'), node('old-a', 'audio', 'old'),
    node('i2', 'image', 's2'), node('v2', 'video', 's2'), node('a2', 'audio', 's2'),
    node('i1', 'image', 's1'), node('v1', 'video', 's1'),
    node('character', 'image', null, { referenceVersionId: 'character-version' }),
    node('scene', 'image', null, { referenceVersionId: 'scene-version' }), node('review', 'review')];
  const before = structuredClone(nodes), options = { currentShotIds: ['s2', 's1'], shotOrder: ['old', 's1', 's2'],
    sizes: { character: { width: 440, height: 1100 }, 'old-i': { width: 700, height: 800 } },
    assetTypes: { character: 'character', scene: 'scene' } };
  const result = arrangeCanvas(nodes, options), get = id => result.nodes.find(node => node.id === id);
  assert.ok(get('character').position.y < get('scene').position.y);
  assert.ok(get('scene').position.y + defaultSize.height < get('v2').position.y);
  assert.ok(get('v2').position.x < get('v1').position.x);
  assert.ok(get('old-i').position.x > get('a2').position.x + defaultSize.width);
  assert.equal(get('old-v').position.y, get('v2').position.y);
  assert.ok(get('review').position.x > get('old-a').position.x + defaultSize.width);
  assert.deepEqual(result.regions.map(region => [region.key, region.nodeIds.length]), [['assets', 2], ['current', 5], ['historical', 3], ['review', 1]]);
  noOverlap(result.nodes, options.sizes);
  assert.deepEqual(arrangeCanvas(result.nodes, options).nodes, result.nodes);
  assert.deepEqual(nodes, before);
  assert.deepEqual(result.nodes.map(node => node.data), before.map(node => node.data));
  for (const currentShotIds of [[], ['missing'], ['s2', 's2']]) assert.throws(() => arrangeCanvas(nodes, { currentShotIds }), /当前方案/);
  assert.throws(() => arrangeCanvas(nodes, { currentShotIds: ['old'], nodeIds: ['i2', 'v2'] }), /超出/);
});


test('大量未绑定素材形成横向网格，保持无重叠及重复整理稳定', () => {
  const nodes = Array.from({ length: 50 }, (_, i) => node(`asset-${i}`, 'image'));
  const result = arrangeCanvas(nodes);
  const width = Math.max(...result.nodes.map(node => node.position.x + defaultSize.width));
  const height = Math.max(...result.nodes.map(node => node.position.y + defaultSize.height));
  assert.ok(width > height * 1.5);
  noOverlap(result.nodes);
  assert.deepEqual(arrangeCanvas(result.nodes).positions, result.positions);
});

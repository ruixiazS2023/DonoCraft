const { test } = require('node:test');
const assert = require('node:assert/strict');
const { visibleConnectionIds, visibleNodeIds } = require('../shared/canvas-connections.cjs');
test('关键连线保留镜头内制作，节点选择/提案/全显展开共享连接而不改图', () => {
  const nodes = [{id:'ref'}, {id:'image',shotId:'s'}, {id:'video',shotId:'s'}, {id:'old',shotId:'old'}, {id:'review'}];
  const edges = [['r','ref','image'], ['i','image','video'], ['v','video','review'], ['o','old','review']].map(([id,source,target])=>({id,source,target}));
  const before = structuredClone({nodes,edges});
  assert.deepEqual([...visibleConnectionIds(nodes,edges)],['i']);
  assert.deepEqual([...visibleConnectionIds(nodes,edges,{selected:['image']})],['r','i']);
  assert.deepEqual([...visibleConnectionIds(nodes,edges,{selected:['review']})],['i','v','o']);
  assert.deepEqual([...visibleConnectionIds(nodes,edges,{proposed:['o']})],['i','o']);
  assert.deepEqual([...visibleConnectionIds(nodes,edges,{all:true})],['r','i','v','o']);
  assert.deepEqual({nodes,edges},before);
});
test('镜头范围遍历全部上游，处理逆序长链、共享来源和环，且不改变原图', () => {
  const nodes = [{ id: 'root' }, { id: 'ref' }, { id: 'image', shotId: 's' }, { id: 'video', shotId: 's' }, { id: 'other', shotId: 'other' }];
  const edges = [{ source: 'root', target: 'ref' }, { source: 'ref', target: 'image' }, { source: 'image', target: 'video' },
    { source: 'ref', target: 'video' }, { source: 'video', target: 'image' }];
  const before = structuredClone({ nodes, edges });
  assert.deepEqual([...visibleNodeIds(nodes, edges)].sort(), nodes.map(node => node.id).sort());
  assert.deepEqual([...visibleNodeIds(nodes, edges, { shotId: 's' })].sort(), ['image', 'ref', 'root', 'video']);
  assert.deepEqual([...visibleNodeIds(nodes, edges, { shotId: 'other' })], ['other']);
  assert.equal(visibleNodeIds(nodes, edges, { shotId: 'missing' }).size, 0);
  assert.deepEqual({ nodes, edges }, before);
  const chain = Array.from({ length: 1000 }, (_, i) => ({ id: String(i), shotId: i === 999 ? 's' : null }));
  assert.equal(visibleNodeIds(chain, chain.slice(1).map((node, i) => ({ source: String(i), target: node.id })), { shotId: 's' }).size, 1000);
});

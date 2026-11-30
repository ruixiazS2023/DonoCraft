const { test } = require('node:test');
const assert = require('node:assert/strict');
const { reuseWorkspaceSnapshot, reuseWorkflowSnapshot, reuseCanvasTopology } = require('../app/lib/workspace-snapshots.ts');

const node = (id, shotId = 's') => ({ id, type: 'media', shotId, position: { x: 10, y: 20 },
  data: { kind: 'video', kindLabel: '视频', label: id, meta: '', status: '', tone: 'blue', generationDraft: { prompt: '原提示词' } } });
const graph = () => ({ nodes: [node('a'), node('b')], edges: [{ id: 'e', source: 'a', target: 'b', sourceHandle: 'out', targetHandle: 'in' }] });

test('保存确认快照复用未变工作区字段，保留新的revision和远端配置，不修改输入', () => {
  const previous = { revision: 1, script: '剧本', configs: { c: { prompt: '原提示词' } }, shotOrder: ['s'], viewports: { all: { x: 0, y: 0, zoom: 1 } } };
  const next = { ...structuredClone(previous), revision: 2 };
  const copy = structuredClone({ previous, next });
  const shared = reuseWorkspaceSnapshot(previous, next);
  assert.equal(shared.revision, 2);
  for (const field of ['configs', 'shotOrder', 'viewports']) assert.equal(shared[field], previous[field]);
  assert.notEqual(shared, previous);
  assert.deepEqual(shared, next);
  assert.equal(reuseWorkspaceSnapshot(shared, structuredClone(shared)), shared);
  const changed = { ...structuredClone(next), revision: 3, configs: { c: { prompt: '远端修改' }, added: { prompt: '新增配置' } } };
  const remote = reuseWorkspaceSnapshot(shared, changed);
  assert.deepEqual(remote, changed);
  assert.notEqual(remote.configs, shared.configs);
  assert.equal(remote.shotOrder, shared.shotOrder);
  const deleted = { ...structuredClone(changed), configs: {} };
  assert.deepEqual(reuseWorkspaceSnapshot(remote, deleted).configs, {});
  assert.deepEqual({ previous, next }, copy);
});

test('移动节点的回读只替换位置，复用内容、其余节点和连线；整图未变时复用原图', () => {
  const previous = graph();
  assert.equal(reuseWorkflowSnapshot(previous, structuredClone(previous)), previous);
  const next = structuredClone(previous); next.nodes[0].position.x = 100;
  const copy = structuredClone({ previous, next });
  const shared = reuseWorkflowSnapshot(previous, next);
  assert.deepEqual(shared, next);
  assert.notEqual(shared.nodes[0], previous.nodes[0]);
  assert.equal(shared.nodes[0].data, previous.nodes[0].data);
  assert.equal(shared.nodes[1], previous.nodes[1]);
  assert.equal(shared.edges, previous.edges);
  assert.deepEqual({ previous, next }, copy);
});

test('远端改内容/归属/增删/重排和连线会更新，删除字段不被旧引用恢复', () => {
  const previous = graph();
  previous.nodes[0].data.obsolete = '旧字段';
  const next = structuredClone(previous);
  delete next.nodes[0].data.obsolete;
  next.nodes[0].shotId = 'other'; next.nodes[0].data.generationDraft.prompt = '远端改动';
  next.nodes.push(node('c')); next.nodes.reverse(); next.edges[0].source = 'c';
  const shared = reuseWorkflowSnapshot(previous, next);
  assert.deepEqual(shared, next);
  assert.equal(shared.nodes[1], previous.nodes[1]);
  assert.notEqual(shared.nodes[2].data, previous.nodes[0].data);
  assert.equal(Object.hasOwn(shared.nodes[2].data, 'obsolete'), false);
  assert.notEqual(shared.edges[0], previous.edges[0]);
  const removed = { nodes: [structuredClone(shared.nodes[1])], edges: [] };
  assert.deepEqual(reuseWorkflowSnapshot(shared, removed), removed);
});

test('相同字段但顺序不同仍共享显示对象，保存基线须保留原始后端快照', () => {
  const previous = graph();
  const authoritative = { edges: structuredClone(previous.edges), nodes: previous.nodes.map(item =>
    ({ data: structuredClone(item.data), position: { ...item.position }, shotId: item.shotId, type: item.type, id: item.id })) };
  assert.deepEqual(previous, authoritative);
  assert.notEqual(JSON.stringify(previous), JSON.stringify(authoritative));
  assert.equal(reuseWorkflowSnapshot(previous, authoritative), previous);
});

test('拓扑忽略位置/内容，识别ID、镜头归属、顺序及节点增删', () => {
  const nodes = graph().nodes;
  const topology = reuseCanvasTopology([], nodes);
  const edited = structuredClone(nodes); edited[0].position.x++; edited[0].data.label = '新名称';
  assert.equal(reuseCanvasTopology(topology, edited), topology);
  edited[0].shotId = 'other'; assert.notEqual(reuseCanvasTopology(topology, edited), topology);
  assert.notEqual(reuseCanvasTopology(topology, [...nodes].reverse()), topology);
  assert.notEqual(reuseCanvasTopology(topology, [nodes[0]]), topology);
  assert.notEqual(reuseCanvasTopology(topology, [...nodes, node('c')]), topology);
  const renamed = structuredClone(nodes); renamed[0].id = 'new';
  assert.notEqual(reuseCanvasTopology(topology, renamed), topology);
});

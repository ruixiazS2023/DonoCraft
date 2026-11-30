const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseAgentReference, replyReferences } = require('../app/lib/agent-references.ts');
test('项目引用只允许项目对象真实编号形式，拒绝路径、远程资源和额外参数', () => {
  assert.deepEqual(parseAgentReference('dono://node/canvas-1'), { kind: 'node', id: 'canvas-1', key: 'node/canvas-1' });
  for (const value of ['dono://node/../../secret', 'dono://job/a?x=1', 'https://example.com/a', 'file:///secret', 'dono://other/a', 'dono://node/' + 'a'.repeat(129)]) assert.equal(parseAgentReference(value), null);
});
test('回复引用去重且有界，代码示例不变成项目卡片', () => {
  assert.deepEqual(replyReferences('[节点](dono://node/a) [重复](dono://node/a) ![图片](dono://job/b) `[示例](dono://node/c)`\n```\n[示例](dono://shot/d)\n```').map(ref => ref.key), ['node/a', 'job/b']);
  assert.equal(replyReferences(Array.from({ length: 30 }, (_, index) => `[节点](dono://node/a${index})`).join(' ')).length, 12);
});

test('素材回复引用固定到版本，拒绝额外路径与参数', () => {
  const asset = '11111111-1111-4111-8111-111111111111', version = '22222222-2222-4222-8222-222222222222';
  assert.equal(parseAgentReference(`dono://asset/${asset}/${version}`).versionId, version);
  assert.equal(parseAgentReference(`dono://asset/${asset}/${version}?path=private`), null);
  assert.equal(replyReferences(`[素材](dono://asset/${asset}/${version})`).length, 1);
});

const { resolveProjectObject } = require('../app/lib/agent-references.ts');
const { jobVersionLabel } = require('../app/lib/list-snapshots.ts');
const shot = { id: 'shot', shotNumber: 'S02', title: '发现案卷' };
const node = { id: 'video-node', shotId: shot.id, data: { label: '案卷视频', kind: 'video' } };
const oldJob = { id: 'old', kind: 'video', shot: 'S02', shotId: shot.id, nodeId: node.id, status: 'succeeded', selected: false, artifactPreviewUrl: 'local:old' };
const newJob = { ...oldJob, id: 'new', selected: true, artifactPreviewUrl: 'local:new' };
const records = (extra = {}) => {
  const value = { projectId: 'project', sessionId: 'session', shots: [shot], nodes: [node], jobs: [newJob, oldJob], media: [], ...extra };
  return { ...value, versionLabel: job => jobVersionLabel(job, value.jobs) };
};
test('固定任务引用使用原版本/预览/定位，节点引用明确展示当前结果', () => {
  const fixed = resolveProjectObject({ kind: 'job', id: 'old' }, records());
  assert.equal(fixed.title, node.data.label);
  assert.equal(fixed.detail, 'S02 · 视频 · V1 · 未采用');
  assert.equal(fixed.preview, 'local:old');
  assert.deepEqual(fixed.target, { kind: 'shot', id: shot.id, jobId: 'old' });
  const current = resolveProjectObject({ kind: 'node', id: node.id }, records());
  assert.equal(current.title, fixed.title);
  assert.equal(current.detail, 'S02 · 当前结果 · 视频 · V2 · 已采用');
  assert.equal(current.preview, 'local:new');
  assert.deepEqual(current.target, { kind: 'canvas', id: node.id });
});
test('指定版本缺失不回退到其他版本，跨项目同名ID也不可打开', () => {
  for (const reference of [{ kind: 'job', id: 'missing' }, { kind: 'job', id: 'old', projectId: 'other' }, { kind: 'node', id: node.id, projectId: 'other' }]) {
    const value = resolveProjectObject(reference, records());
    assert.equal(value.exists, false);
    assert.equal(value.preview, undefined);
  }
  assert.equal(resolveProjectObject({ kind: 'job', id: 'missing' }, records()).detail, '原始引用不可用');
});
test('素材显示并定位指定版本，版本缺失时不显示其他图片', () => {
  const asset = { asset: { name: '角色造型' }, versions: [{ id: 'v2', version: 2, image: {} }, { id: 'v1', version: 1, image: {} }] };
  const value = resolveProjectObject({ kind: 'asset', id: 'asset', versionId: 'v1' }, records(), asset);
  assert.equal(value.detail, 'V1 · 固定版本');
  assert.equal(value.preview, 'donocraft-asset://app/session/v1');
  assert.deepEqual(value.target, { kind: 'asset', id: 'asset', versionId: 'v1' });
  const missing = resolveProjectObject({ kind: 'asset', id: 'asset', versionId: 'gone' }, records(), asset);
  assert.equal(missing.exists, false);
  assert.equal(missing.preview, undefined);
});
test('镜头引用不拿配音冒充视频，未绑定任务走现有任务详情', () => {
  const value = resolveProjectObject({ kind: 'shot', id: shot.id }, records({ jobs: [{ ...newJob, id: 'audio', kind: 'audio' }, newJob] }));
  assert.equal(value.title, 'S02 · 发现案卷');
  assert.equal(value.kind, 'video');
  assert.equal(value.preview, 'local:new');
  const detached = resolveProjectObject({ kind: 'job', id: 'old' }, records({ shots: [], nodes: [] }));
  assert.equal(detached.exists, true);
  assert.deepEqual(detached.target, { kind: 'tasks', id: 'old' });
});
test('素材加载与失效有明确区别，节点输出严格按nodeId而非同镜头猜测', () => {
  assert.equal(resolveProjectObject({ kind: 'asset', id: 'a', versionId: 'v' }, records(), undefined, true).detail, '正在读取素材…');
  const value = resolveProjectObject({ kind: 'node', id: node.id }, records({ jobs: [{ ...newJob, nodeId: 'other-node' }] }));
  assert.equal(value.exists, true);
  assert.equal(value.job, undefined);
  assert.equal(value.preview, undefined);
  assert.equal(value.detail, 'S02 · 当前对象');
});
test('固定图片或媒体节点不混入节点过去的生成版本', () => {
  const fixed = resolveProjectObject({ kind: 'node', id: node.id }, records({ nodes: [{ ...node, data: { ...node.data, referenceVersionId: 'fixed' } }] }));
  assert.equal(fixed.job, undefined);
  assert.equal(fixed.detail, 'S02 · 固定参考图');
  assert.equal(fixed.preview, 'donocraft-asset://app/session/fixed');
});

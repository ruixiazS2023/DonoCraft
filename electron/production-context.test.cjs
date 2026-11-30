const { test } = require('node:test');
const assert = require('node:assert/strict');
const { emptyWorkspace } = require('./workspace-store.cjs');
const { captureProductionContext } = require('../app/lib/production-context.ts');

test('production context fixes exact targets and copies only allowed metadata', () => {
  const config = { id: 'config', shotId: 'shot', revision: 7, prompt: '固定提示词', apiKey: 'must-not-leak' };
  const reference = { assetId: 'asset', versionId: 'asset-v2', version: 2, continuityNote: '旧说明', image: { width: 640, height: 360, sha256: 'digest', previewUrl: 'secret-session-url', path: '/private/media' } };
  const objects = { project: { id: 'project', name: '项目', rootPath: '/private/project', sessionId: 'secret-session' },
    state: { ...emptyWorkspace(), configs: { config }, descriptions: { shot: '镜头描述' }, previews: { shot: 'artifact' } },
    shots: [{ id: 'shot', shotNumber: 'S01', title: '首镜' }, { id: 'other', shotNumber: 'S02', title: '次镜' }],
    workflow: { nodes: [{ id: 'node', shotId: 'shot', data: { configId: 'config', label: '视频', kind: 'video', meta: '' } }], edges: [] }, jobs: [],
    media: [{ id: 'media', artifact_id: 'artifact', artifact_shot_id: 'shot', artifact_selected_at: 'now', name: 'result.mp4', previewUrl: 'private-preview' }],
    references: [reference], shotId: 'shot', configId: 'config', nodeId: 'node' };
  const snapshot = captureProductionContext(objects);
  config.prompt = '后续修改';
  reference.continuityNote = '后续说明';
  objects.shotId = 'other';
  assert.equal(snapshot.shot.id, 'shot');
  assert.equal(snapshot.config.revision, 7);
  assert.equal(snapshot.config.prompt, '固定提示词');
  assert.equal(snapshot.references[0].continuityNote, '旧说明');
  assert.equal(snapshot.versions[0].artifactId, 'artifact');
  assert.equal(snapshot.versions[0].adopted, true);
  const serialized = JSON.stringify(snapshot);
  for (const forbidden of ['must-not-leak', 'secret-session', '/private', 'private-preview', 'apiKey', 'previewUrl']) assert.equal(serialized.includes(forbidden), false);
  assert.throws(() => captureProductionContext(objects), /归属不一致/);
});

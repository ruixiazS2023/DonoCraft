const { test } = require('node:test');
const assert = require('node:assert/strict');
const { adjacentPairs } = require('../app/lib/adjacent-checks.ts');
const { emptyWorkspace } = require('./workspace-store.cjs');
const { repairWorkspace, workspaceIssues } = require('../app/lib/workspace-recovery.ts');

function fixture() {
  return { state: { ...emptyWorkspace(), currentCut: ['b', 'a', 'missing'] }, shots: [{ id: 'a', shotNumber: 'S01', title: '前景', status: 'approved' }, { id: 'b', shotNumber: 'S02', title: '远景', status: 'review' }],
    media: ['a', 'b'].map(id => ({ artifact_shot_id: id, artifact_id: `${id}-video`, artifact_sha256: id, artifact_selected_at: 'selected', artifact_source_type: 'imported', status: 'ready', previewUrl: `${id}.mp4`, width: 640, height: 360, duration: 4 })),
    jobs: [], production: { assets: [], nodes: [], waiting: [] }, workflow: { nodes: [], edges: [] } };
}

test('相邻对严格遵循当前成片顺序，不跳过失效镜头或纳入历史，不自动更改状态', () => {
  const data = fixture(), original = JSON.stringify(data);
  const pairs = adjacentPairs(data);
  assert.deepEqual(pairs.map(pair => pair.id), ['b:a', 'a:missing']);
  assert.equal(pairs[0].left.shot.shotNumber, 'S02');
  assert.match(pairs[1].right.blocked, /失效/);
  data.state.currentCut = ['a', 'missing', 'b'];
  assert.deepEqual(adjacentPairs(data).map(pair => pair.id), ['a:missing', 'missing:b']);
  data.state.currentCut = ['b', 'a', 'missing'];
  assert.equal(JSON.stringify(data), original);
  for (const cut of [null, [], ['a']]) assert.deepEqual(adjacentPairs({ ...data, state: { ...data.state, currentCut: cut } }), []);
});

test('复用生成设定与版本裁切，规格/审核/资料差异只作提示，候选与冲突不是采用', () => {
  const data = fixture(); data.media[0].artifact_source_type = 'generated'; data.media[0].artifact_job_id = 'job';
  data.jobs.push({ id: 'job', shotId: 'a', status: 'succeeded', durationSeconds: 2, demo: false });
  assert.equal(adjacentPairs(data)[0].right.range.endSeconds, 2);
  data.state.cutTrims['a-video'] = { shotId: 'a', startSeconds: 1, endSeconds: 3 };
  const pair = adjacentPairs(data)[0]; assert.equal(pair.right.range.startSeconds, 1); assert.equal(pair.right.range.endSeconds, 3);
  data.media[0].width = 360; data.media[0].height = 640;
  data.shots[0].status = 'changes_requested';
  data.production.assets.push({ shots: ['a'], name: '人物', needsReference: true });
  assert.equal(adjacentPairs(data)[0].notices.length, 4);
  data.media[0].artifact_selected_at = null;
  assert.match(adjacentPairs(data)[0].right.blocked, /尚未采用/);
  data.media[0].artifact_selected_at = 'selected'; data.media.push({ ...data.media[0], artifact_id: 'another' });
  assert.match(adjacentPairs(data)[0].right.blocked, /多个采用/);
});

test('采用、裁切、简报和过期变化使记录快照失效，布局与无关镜头不影响接缝', () => {
  const data = fixture(), original = adjacentPairs(data)[0].snapshot;
  data.state.viewports.all = { x: 20, y: 40, zoom: .5 }; data.state.reviewNotes.missing = '历史备注';
  assert.equal(adjacentPairs(data)[0].snapshot, original);
  data.state.cutTrims['a-video'] = { shotId: 'a', startSeconds: .5, endSeconds: 4 };
  assert.notEqual(adjacentPairs(data)[0].snapshot, original);
  data.state.cutTrims = {}; data.state.descriptions.a = '新动作';
  assert.notEqual(adjacentPairs(data)[0].snapshot, original);
  data.state.descriptions = {}; data.media[0].artifact_id = 'alternate';
  assert.notEqual(adjacentPairs(data)[0].snapshot, original);
  data.media[0].artifact_job_id = 'job'; data.jobs.push({ id: 'job', status: 'succeeded', demo: false });
  data.production.nodes.push({ jobId: 'job', needsUpdate: true });
  assert.match(adjacentPairs(data)[0].right.blocked, /依赖已变化/);
  data.production.nodes = []; data.state.cutTrims.alternate = { shotId: 'a', startSeconds: 0, endSeconds: 9 };
  assert.match(adjacentPairs(data)[0].right.blocked, /区间已失效/);
});

test('恢复失效检查引用，仅清理失效镜头的检查，不删除媒体或范围外有效记录', () => {
  const data = fixture(); data.state.cutChecks = { 'a:b': { leftShotId: 'a', rightShotId: 'b', note: '有效历史' }, 'a:gone': { leftShotId: 'a', rightShotId: 'gone', note: '孤立' } };
  assert.ok(workspaceIssues(data).some(issue => issue.id === 'cut-checks'));
  assert.deepEqual(Object.keys(repairWorkspace(data, 'a').state.cutChecks), ['a:b']);
  assert.equal(Object.keys(data.state.cutChecks).length, 2); assert.equal(data.media.length, 2);
});

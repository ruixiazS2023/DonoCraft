const { test } = require('node:test');
const assert = require('node:assert/strict');
const { storyboardPreview, reorderStoryboard } = require('../app/lib/storyboard.ts');
const shot = { id: 'shot-1' };
const image = { id: 'image-1', shotId: shot.id, kind: 'image', status: 'succeeded', demo: false, sourceType: 'generated', artifactPreviewUrl: 'first.png', createdAt: '2026-10-11T00:00:00Z', selected: true };
const video = { artifact_shot_id: shot.id, artifact_selected_at: '2026-10-11', status: 'ready', previewUrl: 'adopted.mp4', duration: 3.5 };

test('已采用视频优先于较新首帧和候选，不改写任何采用记录', () => {
  const media = [{ ...video, artifact_selected_at: null, previewUrl: 'new.mp4' }, video];
  const before = JSON.stringify({ image, media });
  const preview = storyboardPreview(shot, [image], media);
  assert.equal(preview.url, 'adopted.mp4');
  assert.equal(preview.label, '已采用视频');
  assert.equal(preview.duration, 3.5);
  assert.equal(JSON.stringify({ image, media }), before);
});

test('已采用首帧优先于未采用视频，无采用首帧时明确标注候选', () => {
  assert.equal(storyboardPreview(shot, [image], [{ ...video, artifact_selected_at: null }]).label, '已采用首帧');
  const preview = storyboardPreview(shot, [{ ...image, selected: false }], []);
  assert.equal(preview.label, '首帧候选 · 未采用');
  assert.equal(preview.duration, null);
  assert.equal(storyboardPreview(shot, [], [{ ...video, artifact_selected_at: null }]).label, '视频候选 · 未采用');
});

test('候选按时间选择，预览限定当前镜头及真实成功图片', () => {
  const jobs = [image, { ...image, id: 'new', artifactPreviewUrl: 'new.png', createdAt: '2026-10-12', selected: false }];
  assert.equal(storyboardPreview(shot, jobs.map(job => ({ ...job, selected: false })), []).url, 'new.png');
  assert.equal(storyboardPreview(shot, [{ ...image, shotId: 'other' }, { ...image, status: 'failed' }, { ...image, demo: true }], []).url, null);
});

test('媒体处理中、失败、演示已选和空镜头有明确占位', () => {
  assert.equal(storyboardPreview(shot, [], [{ ...video, status: 'processing', previewUrl: null }]).empty, '视频预览准备中');
  assert.equal(storyboardPreview(shot, [], [{ ...video, status: 'failed' }]).empty, '视频预览处理失败');
  assert.equal(storyboardPreview(shot, [{ ...image, kind: 'video', sourceType: 'demo', demo: true }], []).empty, '演示记录无媒体产物');
  assert.equal(storyboardPreview(shot, [], []).empty, '尚无可预览画面');
});

test('上下移动及筛选内排序保留隐藏镜头的位置，不重编号或修改输入', () => {
  const all = ['a', 'hidden', 'b', 'c'];
  const visible = ['a', 'b', 'c'];
  assert.deepEqual(reorderStoryboard(all, visible, 'a', 'c'), ['b', 'hidden', 'c', 'a']);
  assert.deepEqual(reorderStoryboard(all, visible, 'c', 'a'), ['c', 'hidden', 'a', 'b']);
  assert.deepEqual(all, ['a', 'hidden', 'b', 'c']);
  assert.equal(reorderStoryboard(all, visible, 'hidden', 'a'), all);
  assert.equal(reorderStoryboard(all, visible, 'a', 'a'), all);
});

test('故事板手工标注覆盖展示但不改源，动作复用描述且台词只读唯一真实采用配音', () => {
  const { storyboardText } = require('../app/lib/storyboard.ts');
  const audio = { ...image, kind: 'audio', prompt: '已有台词' }, before = JSON.stringify(audio);
  assert.equal(storyboardText(undefined, '现有动作', [audio], shot.id).actionSource, '镜头描述');
  assert.equal(storyboardText(undefined, '现有动作', [audio], shot.id).dialogue, '已有台词');
  const planned = storyboardText({ action: '手工动作', dialogue: '拟定台词' }, '现有动作', [audio], shot.id);
  assert.equal(planned.action, '手工动作'); assert.equal(planned.dialogueSource, '手工标注');
  for (const jobs of [[{ ...audio, selected: false }], [{ ...audio, status: 'running' }], [{ ...audio, sourceType: 'demo' }], [audio, { ...audio, id: 'other' }]]) assert.equal(storyboardText(undefined, '', jobs, shot.id).dialogue, '');
  assert.equal(JSON.stringify(audio), before);
});

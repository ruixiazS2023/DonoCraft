const { test } = require('node:test');
const assert = require('node:assert/strict');
const { videoCapabilities, validateArkVideoInput } = require('../shared/video-services.cjs');
const { normalizeInput } = require('./job-queue.cjs');
const { normalizeCreationOptions } = require('../shared/creation-options.cjs');
const { videoReferenceSchema } = require('./video-reference.cjs');

test('2.5编辑节点标明保留原片时长，参考任务继续显示设定秒数', () => {
  const { shotNodeLabel } = require('../shared/shot-node-label.cjs');
  const node = {data:{kind:'video',label:'原名称'}}, shot = {title:'镜头'}, config = {model:'doubao-seedance-2-5-260628',videoInputMode:'video',durationSeconds:5};
  assert.equal(shotNodeLabel(node,shot,config),'镜头｜视频 · 保留输入视频时长');
  assert.equal(shotNodeLabel(node,shot,{...config,videoTaskType:'reference'}),'镜头｜视频 · 5秒');
});

test('模型能力区分Fast分辨率、Seedance时长与旧Fast尾帧，并由统一校验拒绝非法规格', () => {
  const fast = 'doubao-seedance-2-0-fast-260128', edit = 'doubao-seedance-2-5-260628';
  assert.deepEqual(videoCapabilities('volcengine-ark', fast).resolutions, ['720p','480p']);
  assert.equal(videoCapabilities('volcengine-ark', fast).durations[0], 4);
  assert.equal(videoCapabilities('volcengine-ark', edit).durations.at(-1), 30);
  assert.equal(videoCapabilities('volcengine-ark', edit).preservesVideoDuration, true);
  assert.equal(videoCapabilities('volcengine-ark', 'doubao-seedance-1-0-pro-fast-250528').lastFrame, false);
  assert.throws(() => validateArkVideoInput({aspectRatio:'16:9',durationSeconds: 4}, fast, '1080p'), /分辨率/);
  assert.throws(() => validateArkVideoInput({aspectRatio:'16:9',durationSeconds: 3}, fast, '720p'), /时长/);
  assert.throws(() => validateArkVideoInput({aspectRatio:'16:9',durationSeconds: 4,videoReference:{duration:16}}, fast, '720p'), /视频/);
});

test('30秒配置与输入快照可保存，供应商仍独立限制时长且不把编辑-1持久化为秒数', () => {
  assert.deepEqual(normalizeCreationOptions({resolution:'1080p'}), {resolution:'1080p'});
  const input = { kind:'video', shot:'S01', script:'视频编辑', prompt:'修改', durationSeconds:30, assetRefs:[], aspectRatio:'16:9' };
  assert.equal(normalizeInput(input).durationSeconds,30);
  assert.throws(() => normalizeInput({...input,durationSeconds:31}), /配置/);
  assert.throws(() => normalizeInput({...input,durationSeconds:-1}), /配置/);
  assert.equal(videoReferenceSchema.safeParse({artifactId:'22222222-2222-4222-8222-222222222222',mimeType:'video/mp4',width:1280,height:720,duration:30,sizeBytes:100,sha256:'a'.repeat(64)}).success,true);
  assert.deepEqual(videoCapabilities('minimax','MiniMax-H3-Max','768p').durations,[5,6,7,8,9,10,11,12,13,14,15]);
  assert.deepEqual(videoCapabilities('custom','sora-compatible').durations,[4,8,12]);
});

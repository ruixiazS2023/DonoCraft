const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { initializeProject, createShot, openDatabase } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { MediaLibrary, runTool, hashFile } = require('./media-library.cjs');
const { mediaContext, observeMedia, visualFeedback } = require('./agent-media-context.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { JobQueue } = require('./job-queue.cjs');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-visual-context-test-'));
  const project = await initializeProject(path.join(root, 'project'));
  const library = new MediaLibrary(project);
  t.after(async () => { library.stop(); await fs.rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'changing.mp4');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=0.8',
    '-f', 'lavfi', '-i', 'color=c=green:s=320x180:r=24:d=0.8', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=0.8',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[out]', '-map', '[out]', '-threads', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
  const add = async title => {
    const shot = createShot(project, { title });
    const artifact = await library.registerArtifact(source, { shotId: shot.id });
    for (let i = 0; i < 300; i++) {
      const item = library.list().find(item => item.id === artifact.id);
      if (item.status === 'failed') assert.fail(item.error);
      if (item.status === 'ready') { library.selectArtifact(artifact.id); return { shot, artifact }; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('proxy timeout');
  };
  return { project, source, add, library };
}

test('普通视觉反馈取得采用视频真实起中尾画面，按项目顺序且明确省略范围，不改媒体', async t => {
  const { project, source, add, library } = await fixture(t);
  const items = [];
  for (let i = 0; i < 4; i++) items.push(await add(`镜头${i}`));
  const workspace = readWorkspace(project);
  workspace.shotOrder = items.map(item => item.shot.id).reverse();
  writeWorkspace(project, workspace);
  const before = library.list(), hash = await hashFile(source);
  const review = await mediaContext(project, { message: '动作太慢，切镜会跳，帮我改得连贯些，旧版保留。', imageOffset: 2 });
  const data = JSON.parse(review.text.match(/<media-review>\n([\s\S]*)\n<\/media-review>/)[1]);
  assert.deepEqual(data.clips.map(item => item.shotId), workspace.shotOrder.slice(0, 3));
  assert.equal(data.imageIndex, 2);
  assert.equal(data.omitted.length, 1);
  assert.match(data.limitation, /没有连续播放或听音/);
  assert.match(data.scope, /不是已导出成片/);
  const bytes = Buffer.from(review.images[0].split(',')[1], 'base64');
  const info = await sharp(bytes).metadata();
  assert.equal(info.width, 1440); assert.equal(info.height, 810);
  for (let column = 0; column < 3; column++) {
    const cell = await sharp(bytes).extract({ left: column * 480 + 120, top: 70, width: 100, height: 100 }).toBuffer();
    const stats = await sharp(cell).stats();
    const dominant = stats.channels.map(item => item.mean).indexOf(Math.max(...stats.channels.map(item => item.mean)));
    assert.equal(dominant, column, '实际采样包含红/绿/蓝不同时间状态，不能重复首帧代替动作');
  }
  assert.deepEqual(library.list(), before);
  assert.equal(await hashFile(source), hash);
  assert.equal(await mediaContext(project, { message: '帮我写一段剧本' }), null);
});

test('局部范围只读该采用镜头；篡改、路径越界拒绝且错误不泄露本地路径', async t => {
  const { project, add } = await fixture(t);
  const first = await add('first'), second = await add('second');
  const review = await mediaContext(project, { message: '检查视频画面', target: { type: 'shot', id: second.shot.id } });
  assert.deepEqual(review.snapshot.clips.map(item => item.shotId), [second.shot.id]);
  const named = await mediaContext(project, { message: '第二镜的动作太慢', namedShotIds: [second.shot.id] });
  assert.deepEqual(named.snapshot.clips.map(item => item.shotId), [second.shot.id]);
  assert.equal(await mediaContext(project, { message: '节奏不好', target: { type: 'script', start: 0, end: 1 } }), null);
  const db = openDatabase(project.rootPath);
  try {
    db.prepare('UPDATE generation_artifacts SET sha256 = ? WHERE id = ?').run('0'.repeat(64), first.artifact.id);
    db.prepare('UPDATE generation_artifacts SET relative_path = ? WHERE id = ?').run('../outside.mp4', second.artifact.id);
  } finally { db.close(); }
  const unavailable = await mediaContext(project, { message: '看看成片画面' });
  assert.deepEqual(unavailable.images, []);
  assert.equal(unavailable.snapshot.unavailable.length, 2);
  assert.doesNotMatch(unavailable.text, /outside\.mp4|\/Users\/|\.\.\//);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(mediaContext(project, { message: '动作太慢', signal: controller.signal }), { name: 'AbortError' });
});

test('创作反馈会看已有画面，普通创作请求不额外发起观察', () => {
  for (const text of ['就是一张图片稍微动了一下', '镜头像图片微动', '信息量不足', '转场很突兀', '搜索太久', '找来找去拖得很长', '一直寻找感觉很空']) assert.equal(visualFeedback(text), true, text);
  for (const text of ['写一个搜索人物的故事', '设计一个转场', '读这份报告，先给新分镜']) assert.equal(visualFeedback(text), false, text);
});

test('Dono 普通创作反馈直接收到真实画面与来源，并统计观察用量', async t => {
  const { project, add } = await fixture(t);
  const item = await add('旧文案声称物件在盒子内部');
  const queue = new JobQueue(project);
  let calls = 0, observed = false;
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, prepareJobInput: input => input, modelFactory: () => ({ model: 'fixture',
    async specialize({ input, images, schema, onUsage }) {
      assert.equal(calls, 0, '先观察，后用项目工具规划');
      assert.equal(images.length, 1);
      assert.doesNotMatch(input, /盒子内部|generatedPrompt|configs|description/, '观察环节不获得旧计划，以免把计划当画面事实');
      observed = true;
      onUsage({ requests: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15, cachedInputTokens: 2 });
      return schema.parse({ shots: [{ shotId: item.shot.id, states: { start: '红色画面', middle: '绿色画面', end: '蓝色画面' }, uncertainty: '' }], joins: [] });
    },
    async converse({ input, images, onUsage }) {
      calls++;
      assert.equal(observed, true);
      assert.match(input, /<media-review>/);
      assert.match(input, /<visual-observations>/);
      assert.match(input, /红色画面/);
      assert.match(input, new RegExp(item.artifact.id));
      assert.equal(images.length, 1);
      assert.match(images[0], /^data:image\/jpeg;base64,/);
      onUsage({ requests: 1, inputTokens: 20, outputTokens: 5, totalTokens: 25 });
      return { reply: '采样显示状态变化，连续速度需要播放核对。' };
    },
  }) });
  t.after(async () => { await runtime.stopAll(); queue.stop(); });
  const sent = await runtime.send({ text: '信息量不足、转场突兀，帮我优化建议，不生成。', mode: 'plan' });
  await runtime.turn.promise;
  const run = runtime.get(sent.run.id);
  assert.equal(calls, 1); assert.equal(run.status, 'completed');
  assert.deepEqual(run.output.modelUsage, { requests: 2, inputTokens: 30, outputTokens: 10, totalTokens: 40, cachedInputTokens: 2 });
  assert.match(run.output.activity[0].label, /画面样本/);
  const db = openDatabase(project.rootPath);
  try {
    const events = db.prepare('SELECT * FROM agent_events WHERE run_id = ?').all(sent.run.id);
    assert.match(JSON.stringify(events), /media_review_assembled/);
    assert.match(JSON.stringify(events), /visual_observations_assembled/);
    assert.doesNotMatch(JSON.stringify(events), /data:image|base64|source-0|changing\.mp4/);
    assert.doesNotMatch(JSON.stringify(events), /红色画面/);
  } finally { db.close(); }
});

test('独立观察拒绝错误来源并支持停止，缺少能力时保留原采样', async t => {
  const { project, add } = await fixture(t);
  const first = await add('first'), second = await add('second');
  const review = await mediaContext(project, { message: '切镜不连贯' });
  const observation = id => ({ shotId: id, states: { start: '起点', middle: '中段', end: '终点' }, uncertainty: '视角不同' });
  await assert.rejects(observeMedia({ specialize: async () => ({ shots: [observation(first.shot.id), observation(first.shot.id)],
    joins: [{ from: first.shot.id, to: second.shot.id, difference: '未确认', confidence: 'uncertain' }] }) }, review), /来源与采样不匹配/);
  assert.equal(await observeMedia({}, review), null);
  const controller = new AbortController();
  await assert.rejects(observeMedia({ specialize: async () => {
    controller.abort();
    return { shots: [observation(first.shot.id), observation(second.shot.id)],
      joins: [{ from: first.shot.id, to: second.shot.id, difference: '未确认', confidence: 'uncertain' }] };
  } }, review, controller.signal), { name: 'AbortError' });
});

test('观察服务失败时主轮仍可核对原图，错误日志不暴露服务内容', async t => {
  const { project, add } = await fixture(t);
  await add('original');
  const queue = new JobQueue(project);
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, prepareJobInput: input => input, modelFactory: () => ({ model: 'fixture',
    specialize: async () => { throw new TypeError('https://private.example/path?api_key=fixture-secret'); },
    converse: async ({ input, images }) => {
      assert.equal(images.length, 1);
      assert.match(input, /独立观察请求未成功/);
      assert.doesNotMatch(input, /fixture-secret|<visual-observations>/);
      return { reply: '根据原采样核对，不声称观察请求成功。' };
    },
  }) });
  t.after(async () => { await runtime.stopAll(); queue.stop(); });
  const sent = await runtime.send({ text: '帮我看看视频画面' });
  await runtime.turn.promise;
  assert.equal(runtime.get(sent.run.id).status, 'completed');
  const db = openDatabase(project.rootPath);
  try {
    const events = db.prepare('SELECT * FROM agent_events WHERE run_id = ?').all(sent.run.id);
    assert.match(JSON.stringify(events), /visual_observations_unavailable/);
    assert.doesNotMatch(JSON.stringify(events), /private\.example|fixture-secret/);
  } finally { db.close(); }
});

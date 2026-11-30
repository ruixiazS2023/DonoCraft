const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { turnContext, SCRIPT_INLINE_LIMIT } = require('./agent-context.cjs');
const { initializeProject, openDatabase } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace, createAgentShots } = require('./workspace-store.cjs');
const memory = require('./memory-store.cjs');
const conversation = require('./agent-conversation.cjs');

async function setup(t, count = 3) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const { changes } = createAgentShots(project, Array.from({ length: count }, (_, index) => ({
    title: `镜头${index + 1}`, description: `第 ${index + 1} 镜描述`, prompt: `第 ${index + 1} 镜提示词`, aspectRatio: '16:9', durationSeconds: 6,
  })));
  return { project, shots: changes };
}

const section = (prompt, tag) => prompt.match(new RegExp(`<${tag}>\\n([\\s\\S]*?)\\n</${tag}>`))?.[1] || '';
const remember = (project, items) => {
  const db = openDatabase(project.rootPath);
  try { for (const item of items) memory.writeMemory(db, project.id, { sourceType: 'agent_run', data: { via: 'remember' }, ...item }); } finally { db.close(); }
};

test('the shots a message names come first, with their passage when the script is too long to inline', async (t) => {
  const { project, shots } = await setup(t);
  const script = `${'开场。'.repeat(SCRIPT_INLINE_LIMIT / 3)}雨夜重逢的段落。${'结尾。'.repeat(100)}`;
  const start = script.indexOf('雨夜重逢');
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, script, scriptRanges: { [shots[1].shotId]: { start, end: start + 8 } } });

  const { prompt, snapshot } = turnContext(project, { threadId: 't', message: '把第二个镜头改慢一点，S03 也看看', turnId: null });
  const focus = section(prompt, 'focus-shots');
  assert.match(focus, /^这一轮最相关的镜头/);
  assert.ok(focus.indexOf('S02 镜头2（用户这句话提到）') < focus.indexOf('S03 镜头3（用户这句话提到）'));
  assert.match(focus, /描述：第 2 镜描述\n视频方案：16:9 · 6 秒 · 提示词：第 2 镜提示词\n对应剧本（第 \d+—\d+ 字）：雨夜重逢的段落/);
  assert.ok(!focus.includes('S01'));
  assert.deepEqual(snapshot.focusShots, [
    { ref: 'S02', id: shots[1].shotId, reason: 'message', scriptRange: { start, end: start + 8 } },
    { ref: 'S03', id: shots[2].shotId, reason: 'message' },
  ]);
  // The long script stays out; the budget says so and counts every section, the message last and whole.
  assert.match(section(prompt, 'project-script'), /<focus-shots> 里有相关镜头对应的段落/);
  assert.equal(snapshot.budget.dropped.script, script.length);
  assert.equal(snapshot.budget.total, prompt.length);
  assert.ok(prompt.endsWith('<user-message>\n把第二个镜头改慢一点，S03 也看看\n</user-message>'));
  assert.ok(!JSON.stringify(snapshot).includes('雨夜重逢'));
});

test('without a named shot the open one is the focus; an inlined script is not repeated', async (t) => {
  const { project, shots } = await setup(t);
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, script: '短剧本', scriptRanges: { [shots[0].shotId]: { start: 0, end: 3 } }, activeShotId: shots[2].shotId, activeConfigId: shots[2].configId });
  const { prompt, snapshot } = turnContext(project, { threadId: 't', message: '这个镜头节奏再慢一点', turnId: null });
  assert.deepEqual(snapshot.focusShots, [{ ref: 'S03', id: shots[2].shotId, reason: 'active' }]);
  assert.match(section(prompt, 'focus-shots'), /S03 镜头3（用户正在看的镜头）/);
  assert.equal(snapshot.budget.dropped.script, 0);

  // A shot number that does not exist is no focus of its own.
  assert.deepEqual(turnContext(project, { threadId: 't', message: 'S09 呢', turnId: null }).snapshot.focusShots.map((shot) => shot.reason), ['active']);
});

test('project-wide storytelling does not turn the open shot into a creative constraint', async (t) => {
  const { project, shots } = await setup(t);
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, activeShotId: shots[2].shotId, activeConfigId: shots[2].configId });
  for (const message of ['按项目序章做30秒悬疑短片', '六个镜头太生硬，帮我重新设计', '按剧本重新拆分镜', '检查所有镜头的转折',
    '这六镜转折生硬', '30秒只拍发现报告这件事。每个镜头要有真正的动作，帮我准备到画布上',
    '这30秒里的动作太慢，桌面和文件夹切镜会跳。帮我改得自然、连贯，旧版保留。', '跨镜桌面不连贯', '切镜时会跳变',
    '好，按这版改好，再生成新版，旧版保留。']) {
    const context = turnContext(project, { threadId: 't', message, turnId: null });
    assert.deepEqual(context.snapshot.focusShots, [], message);
    assert.equal(section(context.prompt, 'focus-shots'), '', message);
    assert.equal(context.snapshot.budget.total, context.prompt.length);
  }
  for (const message of ['按序章优化这个镜头', '当前分镜的动作太少', '这个镜头的转折怎么改', '这个镜头改成6秒', '这个镜头的新版本再试一次']) {
    assert.equal(turnContext(project, { threadId: 't', message, turnId: null }).snapshot.focusShots[0].id, shots[2].shotId, message);
  }
  assert.equal(turnContext(project, { threadId: 't', message: '按序章优化S02', turnId: null }).snapshot.focusShots[0].id, shots[1].shotId);
});

test('memory about the focus shots or sharing words with the message comes first; what does not fit is counted', async (t) => {
  const { project, shots } = await setup(t);
  const filler = Array.from({ length: 30 }, (_, index) => ({ type: 'fact', key: `fact:${index}`, text: `无关约定 ${index} ${'甲乙'.repeat(90)}` }));
  remember(project, [
    ...filler,
    { type: 'fact', key: 'fact:night', text: '本项目夜景保持冷色' },
    { type: 'decision', key: 'adopted:s2', text: 'S02 视频采用第 2 版', sourceType: 'adoption', links: [{ entityType: 'shot', entityId: shots[1].shotId, relation: 'about' }] },
  ]);
  const { prompt, snapshot } = turnContext(project, { threadId: 't', message: 'S02 的夜景再调一下', turnId: null });
  const lines = section(prompt, 'project-memory').split('\n').slice(1);
  assert.match(lines[0], /^M1 \[已采用决策\] S02 视频采用第 2 版/);
  assert.match(lines[1], /^M2 \[项目事实\] 本项目夜景保持冷色/);
  assert.deepEqual(snapshot.memoryRefs.slice(0, 2).map((ref) => ref.relevant), [true, true]);
  assert.equal(snapshot.memoryRefs[2].relevant, undefined);
  assert.ok(section(prompt, 'project-memory').length <= 4000);
  assert.equal(snapshot.budget.dropped.memory, 32 - snapshot.memoryCount);
  assert.ok(snapshot.budget.dropped.memory > 0);
});

test('history assembly preserves complete messages instead of dropping the oldest requirements', async (t) => {
  const { project } = await setup(t, 1);
  for (let index = 0; index < 20; index += 1) conversation.recordMessage(project, { threadId: 't', role: index % 2 ? 'agent' : 'user', text: `${index} ${'长'.repeat(600)}` });
  const { prompt, snapshot } = turnContext(project, { threadId: 't', message: '继续', turnId: null });
  const recent = section(prompt, 'recent-conversation');
  assert.ok(recent.length > 8000);
  assert.ok(recent.includes('用户：0 长') && recent.includes('Agent：19 长'));
  assert.ok(recent.includes('长'.repeat(600)));
  assert.equal(snapshot.conversationCount + snapshot.budget.dropped.conversation, 20);
  assert.equal(snapshot.budget.dropped.conversation, 0);
});

test('局部序号不冒充全局镜号或当前选中镜头，显式标题仍优先于界面焦点', async t => {
  const { project, shots } = await setup(t);
  const ws = readWorkspace(project);
  writeWorkspace(project, { ...ws, activeShotId: shots[2].shotId, activeConfigId: shots[2].configId });
  for (const message of ['这段的第一个镜头改名', '这个场景里第二个镜头改名', '这组第一个镜头加个标题']) {
    assert.deepEqual(turnContext(project, { threadId: 't', message }).snapshot.focusShots, [], message);
  }
  assert.equal(turnContext(project, { threadId: 't', message: '第一个镜头改名' }).snapshot.focusShots[0].id, shots[0].shotId);
  assert.equal(turnContext(project, { threadId: 't', message: '把镜头2改名' }).snapshot.focusShots[0].id, shots[1].shotId);
  assert.equal(turnContext(project, { threadId: 't', message: '当前镜头改名' }).snapshot.focusShots[0].id, shots[2].shotId);
});

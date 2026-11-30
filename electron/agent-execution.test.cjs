const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agentOperations } = require('../app/lib/agent-execution.ts');
const event = (id, type, payload = {}) => ({ id, type, payload, createdAt: '2026-10-03T10:20:30Z' });
const turn = (events, activity = [], extra = {}) => ({ kind: 'turn', id: 'turn', status: 'completed', events, output: { activity }, ...extra });

test('已有操作记录以镜头标题展示，插件名称和新记录的当时标题不被重写', () => {
  const rows = agentOperations(turn([
    event(1, 'tool_started', { tool: 'canvas_read', callId: 'read', context: { shots: ['S02'] } }),
  ], [
    { callId: 'read', tool: 'canvas_read', status: 'completed', label: '查看了 S02 的画布' },
    { tool: 'shot_update', status: 'completed', label: '修改了「当时的镜头标题」的时长' },
    { tool: 'plugin_check', status: 'completed', label: '插件 S02 完成' },
  ]), [{ shotNumber: 'S02', title: '走近桌面并握住文件夹' }]);
  assert.equal(rows[0].label, '查看了「走近桌面并握住文件夹」的画布');
  assert.equal(rows[0].detail, '镜头 「走近桌面并握住文件夹」');
  assert.equal(rows[1].label, '修改了「当时的镜头标题」的时长');
  assert.equal(rows[2].label, '插件 S02 完成');
});

test('ordinary chat has no operations even when it invoked a model with available tools', () => {
  assert.deepEqual(agentOperations(turn([event(1, 'run_created'), event(2, 'context_assembled'),
    event(3, 'model_started', { model: 'test-model', tools: 21 }), event(4, 'turn_completed', { tools: 0 })])), []);
});

test('existing activities display one result per tool, with no repeated start or finish record', () => {
  const rows = agentOperations(turn([event(1, 'model_started'), event(2, 'tool_started', { tool: 'script_edit' }),
    event(3, 'tool_completed', { tool: 'script_edit', effect: 'write' }), event(4, 'turn_completed')],
    [{ tool: 'script_edit', status: 'completed', label: '改了剧本 2 处' }]));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].tool, 'script_edit');
  assert.equal(rows[0].label, '改了剧本 2 处');
  assert.equal(rows[0].detail, '编辑');
});

test('concurrent same-name tools retain their own objects, results and failures', () => {
  const rows = agentOperations(turn([
    event(1, 'tool_started', { tool: 'shot_read', callId: 'a', context: { shots: ['S01'] } }),
    event(2, 'tool_started', { tool: 'shot_read', callId: 'b', context: { shots: ['S02'] } }),
    event(3, 'tool_completed', { tool: 'shot_read', callId: 'b', elapsedMs: 220 }),
    event(4, 'tool_failed', { tool: 'shot_read', callId: 'a', elapsedMs: 1050, code: 'NOT_FOUND' }),
  ], [
    { callId: 'a', tool: 'shot_read', status: 'failed', label: '镜头不存在' },
    { callId: 'b', tool: 'shot_read', status: 'completed', label: '查看了 S02' },
  ]));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].label, '镜头不存在');
  assert.equal(rows[0].status, 'failed');
  assert.equal(rows[0].detail, '镜头 S01 · 1.1 秒 · NOT_FOUND');
  assert.equal(rows[1].detail, '镜头 S02 · 0.2 秒');
});

test('plugin details identify the extension without showing model or arbitrary output', () => {
  const rows = agentOperations(turn([
    event(1, 'model_started', { model: 'selected-model', tools: 20 }),
    event(2, 'tool_started', { tool: 'plugin_dialogue_check', callId: 'plugin', plugin: { id: 'local.dialogue', version: '0.1.0' }, context: {} }),
    event(3, 'tool_completed', { tool: 'plugin_dialogue_check', callId: 'plugin', elapsedMs: 100, effect: 'read', output: 'private output' }),
  ], [{ callId: 'plugin', tool: 'plugin_dialogue_check', status: 'completed', label: '检查对白完成' }]));
  assert.equal(rows[0].detail, '读取 · 插件 local.dialogue v0.1.0 · 0.1 秒');
  assert.ok(!JSON.stringify(rows).includes('private output'));
  assert.ok(!JSON.stringify(rows).includes('selected-model'));
});

test('a running row uses live activity and changes into the result rather than adding a row', () => {
  const start = event(1, 'tool_started', { tool: 'generation_prepare', callId: 'prepare', context: { shots: ['S01'], kind: 'video' } });
  const current = turn([start], [], { status: 'running', progress: { activity: [{ callId: 'prepare', tool: 'generation_prepare', status: 'running', label: '正在准备生成' }] } });
  assert.equal(agentOperations(current)[0].label, '正在准备生成');
  assert.equal(agentOperations(current)[0].detail, '镜头 S01 · 视频');
  current.progress.activity[0] = { callId: 'prepare', tool: 'generation_prepare', status: 'waiting', label: '准备生成 S01，等你确认' };
  current.events.push(event(2, 'tool_completed', { tool: 'generation_prepare', callId: 'prepare', replayed: true, elapsedMs: 0, truncated: true, characters: 13000 }));
  const rows = agentOperations(current);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'waiting');
  assert.match(rows[0].detail, /0.0 秒.*未重复执行.*13000/);
});

test('a live activity without a persisted event is visible immediately and old details are not invented', () => {
  const rows = agentOperations(turn([], [], { status: 'running', progress: { activity: [{ tool: 'canvas_read', status: 'running', label: '正在查看画布' }] } }));
  assert.equal(rows[0].label, '正在查看画布');
  assert.equal(rows[0].detail, '');
});

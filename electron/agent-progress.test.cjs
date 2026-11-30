const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { AgentProgressPublisher } = require('./agent-progress.cjs');

test('progress is pushed at each stage, streamed text is throttled, and ending clears it', async () => {
  const pushed = [];
  const activity = [];
  const publisher = new AgentProgressPublisher((id, progress) => pushed.push([id, progress && { ...progress }]));
  const progress = publisher.track('run-1', () => activity);
  progress.model('agent-v1');
  progress.handle({ type: 'output', delta: '先看' });
  activity.push({ tool: 'script_read', label: '正在读取剧本', status: 'running' });
  progress.tool('script_read');
  assert.equal(publisher.snapshot('run-1').reply, '', 'text before a tool call is not the reply');
  progress.done();
  progress.handle({ type: 'output', delta: '好的' });
  const before = pushed.length;
  progress.handle({ type: 'output', delta: '，拆成两镜' });
  progress.handle({ type: 'reasoning', delta: '不显示' });
  assert.equal(pushed.length, before, 'more text waits for the throttle');
  await delay(300);
  assert.equal(pushed.at(-1)[1].reply, '好的，拆成两镜');
  assert.deepEqual(pushed.map(([, item]) => item.stage), ['thinking', 'thinking', 'replying', 'tool', 'thinking', 'replying', 'replying']);
  assert.equal(pushed.at(-1)[1].activity[0].tool, 'script_read');

  progress.restart();
  assert.equal(publisher.snapshot('run-1').reply, '');
  progress.end();
  progress.end();
  assert.deepEqual(pushed.at(-1), ['run-1', null]);
  assert.equal(pushed.filter(([, item]) => item === null).length, 1);
  assert.equal(publisher.snapshot('run-1'), null);
});

test('a failing listener never fails the turn', () => {
  const publisher = new AgentProgressPublisher(() => { throw new Error('窗口已关闭'); });
  const progress = publisher.track('run-2', () => []);
  progress.model('agent-v1');
  progress.end();
  assert.equal(publisher.snapshot('run-2'), null);
});

test('retry progress clears broken text and only returns to normal on real model activity', () => {
  const publisher = new AgentProgressPublisher();
  const progress = publisher.track('retry', () => []);
  progress.handle({ type: 'output', delta: 'incomplete' });
  progress.restart({ attempt: 1, limit: 2, kind: 'broken_stream' });
  assert.equal(publisher.snapshot('retry').stage, 'retrying');
  assert.equal(publisher.snapshot('retry').reply, '');
  assert.deepEqual(publisher.snapshot('retry').retry, { attempt: 1, limit: 2, kind: 'broken_stream' });
  progress.handle({ type: 'responding' });
  assert.equal(publisher.snapshot('retry').stage, 'thinking');
  assert.equal(publisher.snapshot('retry').retry, null);
  progress.restart({ attempt: 2, limit: 2, kind: 'network' });
  progress.handle({ type: 'output', delta: 'recovered' });
  assert.equal(publisher.snapshot('retry').stage, 'replying');
  assert.equal(publisher.snapshot('retry').retry, null);
  progress.end();
  assert.equal(publisher.snapshot('retry'), null);
});

test('terminal status is sent once, only at end; tool completion is not a task completion', () => {
  const updates = [];
  const publisher = new AgentProgressPublisher((id, progress, status) => updates.push({ id, progress, status }));
  const turn = publisher.track('turn', () => []);
  turn.tool('script_read'); turn.done();
  assert.ok(updates.every(update => update.status === null));
  turn.end('completed'); turn.end('completed');
  assert.deepEqual(updates.filter(update => update.status), [{ id: 'turn', progress: null, status: 'completed' }]);
});

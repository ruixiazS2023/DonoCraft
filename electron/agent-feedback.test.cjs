const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  agentFeedback, agentFeedbackStorageKey, parseAgentFeedbackPreferences, turnProgressLabel, turnCompanionCopy,
  isActiveJob, jobStatusLabel, jobStatusLabels, jobProgressLabel, cardStatusLabels, turnStatusLabels, donoPresence, canvasDonoFeedback,
} = require('../app/lib/agent-feedback.ts');

test('the running turn label says what the stream really shows', () => {
  const progress = (stage, activity = []) => ({ stage, tool: null, reply: '', model: 'm', startedAt: 't', activity });
  assert.equal(turnProgressLabel(null), '正在思考');
  assert.equal(turnProgressLabel(progress('thinking')), '正在思考');
  assert.equal(turnProgressLabel(progress('replying')), '正在回复');
  assert.equal(turnProgressLabel(progress('tool', [{ tool: 'project_overview', label: '查看了项目现状', status: 'completed' },
    { tool: 'storyboard_create', label: '正在新建镜头', status: 'running' }])), '正在新建镜头');
  assert.equal(turnProgressLabel(progress('tool')), '正在操作项目');
  for (const [kind, reason] of [['broken_stream', '模型回复中断'], ['service', '模型服务暂时出错'], ['network', '模型连接失败']]) {
    const retry = { ...progress('retrying'), retry: { attempt: 1, limit: 2, kind } };
    assert.equal(turnProgressLabel(retry), `${reason}，正在重试（1/2）`);
    assert.equal(turnCompanionCopy({ id: 'retry', status: 'running', createdAt: '2026-10-09T00:00:00Z', progress: retry },
      { enabled: true, tone: 'creative' }, Date.parse('2026-10-09T00:01:00Z')), null);
  }
});

const waitingCard = { id: 'run-1', kind: 'generate', status: 'waiting', linkedJobId: 'job-1' };
const linkedJob = (status, extra = {}) => ({
  id: 'job-1', kind: 'video', status, provider: 'ark', model: 'seedance', error: null,
  createdAt: '2026-09-29T00:00:00.000Z', submittedAt: '2026-09-29T00:00:05.000Z', ...extra,
});
const creative = { enabled: true, tone: 'creative' };

test('画布反馈只跟随正在执行的工具与当前有效确认卡', () => {
  const graph = { nodes: [
    { id: 'image', shotId: 'shot', data: { kind: 'image', configId: 'image-config' } },
    { id: 'video', shotId: 'shot', data: { kind: 'video', configId: 'video-config' } },
  ], edges: [] };
  const card = { kind: 'workflow', status: 'awaiting_confirmation', input: { workflow: { jobs: [{ nodeId: 'video' }, { nodeId: 'removed' }] } } };
  const turn = { status: 'running', input: { target: { type: 'shot', id: 'shot' } }, progress: { activity: [
    { tool: 'canvas_prepare', status: 'running', nodeIds: ['image', 'removed'] },
    { tool: 'canvas_prepare', status: 'failed', nodeIds: ['video'] },
  ] } };
  assert.deepEqual(canvasDonoFeedback(turn, [card], graph), { image: 'preparing', video: 'confirmation' });
  for (const status of ['stopped', 'failed', 'completed']) assert.deepEqual(canvasDonoFeedback({ ...turn, status }, [], graph), {});
  for (const status of ['cancelled', 'failed', 'submitted']) assert.deepEqual(canvasDonoFeedback(undefined, [{ ...card, status }], graph), {});
  assert.deepEqual(canvasDonoFeedback({ ...turn, progress: { activity: [{ tool: 'project_overview', status: 'running' }] } }, [], graph), {}, 'no inference from the user target');
  assert.deepEqual(canvasDonoFeedback(undefined, [{ kind: 'generate', status: 'awaiting_confirmation', input: {
    shot: { id: 'shot' }, jobInput: { kind: 'image', configId: 'image-config' },
  } }], graph), { image: 'confirmation' });
});

test('Dono presence follows this conversation and distinguishes queued, running, review and unknown jobs', () => {
  const presence = extra => donoPresence({ cards: [], jobs: [], runs: [], pending: false, error: false, ...extra });
  assert.equal(presence({ jobs: [linkedJob('running')] }).state, 'idle', 'unrelated jobs cannot animate this conversation');
  assert.equal(presence({ cards: [waitingCard], jobs: [linkedJob('queued')] }).state, 'waiting');
  assert.equal(presence({ cards: [waitingCard], jobs: [linkedJob('running')] }).state, 'working');
  assert.deepEqual(presence({ cards: [waitingCard], jobs: [linkedJob('reconciling')] }), { state: 'waiting', label: '等待核对' });
  assert.equal(presence({ cards: [waitingCard] }).state, 'waiting', 'a card without job details cannot claim generation is running');
  assert.equal(presence({ cards: [{ ...waitingCard, status: 'awaiting_confirmation' }] }).label, '等待确认');
  assert.equal(presence({ cards: [{ ...waitingCard, kind: 'workflow' }], runs: [{ id: 'job-1', status: 'waiting_review' }] }).label, '等待审核');
  assert.equal(presence({ turn: { status: 'running', progress: { stage: 'tool', activity: [] } } }).state, 'working');
  assert.equal(presence({ turn: { status: 'running', progress: { stage: 'thinking' } } }).state, 'thinking');
  assert.equal(presence({ turn: { status: 'failed' } }).state, 'error');
  assert.equal(presence({ turn: { id: 'new-turn', status: 'completed' }, cards: [{ ...waitingCard, parentRunId: 'new-turn', status: 'failed' }] }).state, 'error');
  assert.equal(presence({ turn: { id: 'new-turn', status: 'completed' }, cards: [{ ...waitingCard, parentRunId: 'old-turn', status: 'failed' }] }).state, 'idle');
  assert.equal(presence({ pending: true, turn: { status: 'failed' } }).state, 'thinking', 'a new request replaces the failed turn state');
});

test('feedback keeps factual state separate from deterministic companion copy', () => {
  const first = agentFeedback(waitingCard, linkedJob('running'), creative);
  const second = agentFeedback(waitingCard, linkedJob('running'), creative);
  assert.equal(first.phase, 'running');
  assert.equal(first.factualLabel, '正在等待视频模型返回');
  assert.ok(first.flavorLabel);
  assert.equal(first.flavorLabel, second.flavorLabel);
  assert.deepEqual(first.detail, {
    runId: 'run-1', jobId: 'job-1', jobStatus: 'running', provider: 'ark', model: 'seedance',
    startedAt: '2026-09-29T00:00:05.000Z', jobLabel: '生成中', cancellable: true,
  });
  assert.equal(agentFeedback(waitingCard, linkedJob('running'), { enabled: false, tone: 'creative' }).flavorLabel, null);
  assert.equal(agentFeedback(waitingCard, linkedJob('running'), { enabled: true, tone: 'minimal' }).flavorLabel, null);
  assert.equal(agentFeedback(waitingCard, linkedJob('running', { kind: 'image' }), creative).factualLabel, '正在等待图片模型返回');
  assert.equal(agentFeedback({ ...waitingCard, status: 'awaiting_confirmation', linkedJobId: null }, null, creative).factualLabel, '等待你确认这次生成');
});

test('a waiting card never claims the model is working while the job is queued or in an unknown remote state', () => {
  const queued = agentFeedback(waitingCard, linkedJob('queued'), creative);
  assert.equal(queued.phase, 'queued');
  assert.equal(queued.factualLabel, '已排队，尚未提交给模型');
  assert.equal(queued.flavorLabel, null);

  const reason = '远端任务状态待核对，当前不会自动重复提交';
  const reconciling = agentFeedback(waitingCard, linkedJob('reconciling', { error: reason }), creative);
  assert.equal(reconciling.phase, 'reconciling');
  assert.equal(reconciling.factualLabel, reason);
  assert.equal(reconciling.flavorLabel, null, 'unknown remote state must not carry companion copy');
  assert.equal(agentFeedback(waitingCard, linkedJob('reconciling'), creative).factualLabel, '远端状态未知，正在核对，不会自动重复提交');
});

test('feedback without a matching job does not invent provider details', () => {
  const syncing = agentFeedback(waitingCard, null, creative);
  assert.equal(syncing.phase, 'syncing');
  assert.equal(syncing.detail, null);
  assert.equal(syncing.flavorLabel, null);
  assert.equal(agentFeedback(waitingCard, { ...linkedJob('running'), id: 'other-job' }, creative).detail, null);
  assert.equal(agentFeedback(waitingCard, linkedJob('succeeded'), creative).phase, 'syncing');
  assert.equal(agentFeedback({ id: 'run-2', kind: 'generate', status: 'submitted', linkedJobId: null }, null, creative).phase, 'submitted');
  for (const status of ['failed', 'cancelled', 'stopped']) {
    assert.equal(agentFeedback({ id: 'run-3', kind: 'generate', status, linkedJobId: null }, null, creative).flavorLabel, null, status);
  }
  assert.equal(agentFeedback({ id: 'run-4', kind: 'generate', status: 'cancelled', linkedJobId: null }, null, creative).factualLabel, '这张确认卡已作废');
  assert.equal(agentFeedback({ id: 'run-4', kind: 'generate', status: 'cancelled', linkedJobId: 'job-1' }, null, creative).factualLabel, '生成任务已取消');
  assert.equal(agentFeedback(null, null, creative), null);
});

test('feedback preferences are user-level and fall back safely', () => {
  assert.equal(typeof agentFeedbackStorageKey, 'string');
  assert.deepEqual(parseAgentFeedbackPreferences(JSON.stringify({ enabled: false, tone: 'professional', completionSound: false })), { enabled: false, tone: 'professional', completionSound: false });
  assert.ok(!agentFeedbackStorageKey.includes('project'));
  assert.deepEqual(parseAgentFeedbackPreferences(null), { enabled: true, tone: 'creative', completionSound: true });
  assert.deepEqual(parseAgentFeedbackPreferences('{'), { enabled: true, tone: 'creative', completionSound: true });
  assert.deepEqual(parseAgentFeedbackPreferences(JSON.stringify({ enabled: false, tone: 'loud' })), { enabled: true, tone: 'creative', completionSound: true });
  assert.deepEqual(parseAgentFeedbackPreferences(JSON.stringify({ enabled: false, tone: 'minimal' })), { enabled: false, tone: 'minimal', completionSound: true });
});

test('job states have one label set and one definition of still going', () => {
  const statuses = ['queued', 'running', 'reconciling', 'succeeded', 'failed', 'cancelled'];
  assert.deepEqual(statuses.filter((status) => isActiveJob({ status })), ['queued', 'running', 'reconciling']);
  assert.deepEqual(Object.keys(jobStatusLabels).sort(), [...statuses].sort());
  assert.equal(jobStatusLabels.reconciling, '远端状态待核对');
  assert.equal(jobStatusLabel({ status: 'succeeded', demo: true }), '演示完成');
  assert.equal(jobStatusLabel({ status: 'succeeded', demo: false }), '已完成');
  assert.equal(jobStatusLabel({ status: 'running', demo: true }), '生成中');
  const stopped = linkedJob('reconciling', { providerStatus: 'stopped_unknown' });
  assert.equal(isActiveJob(stopped), false);
  assert.equal(jobStatusLabel(stopped), '本地已停止 · 远端待核对');
  const feedback = agentFeedback(waitingCard, stopped, creative);
  assert.equal(feedback.phase, 'stopped');
  assert.equal(feedback.detail.cancellable, false);
  assert.equal(donoPresence({ cards: [waitingCard], jobs: [stopped], runs: [], pending: false, error: false }).state, 'idle');
  assert.equal(Object.keys(turnStatusLabels).length, 5);
  assert.equal(Object.keys(cardStatusLabels).length, 7);
});

test('the progress line of an active job says where it really is, and keeps the queue reason for unknown remote state', () => {
  const job = (status, extra = {}) => ({ status, kind: 'video', providerStatus: null, error: null, ...extra });
  assert.equal(jobProgressLabel(job('queued')), '正在等待生成资源');
  assert.equal(jobProgressLabel(job('reconciling', { error: '远端任务状态待核对，当前不会自动重复提交' })), '远端任务状态待核对，当前不会自动重复提交');
  assert.equal(jobProgressLabel(job('reconciling')), '远端状态未知，正在核对，不会自动重复提交');
  assert.equal(jobProgressLabel(job('running', { providerStatus: 'submitting' })), '正在连接模型服务');
  assert.equal(jobProgressLabel(job('running', { providerStatus: 'saving' })), '正在保存生成结果');
  assert.equal(jobProgressLabel(job('running'), { status: 'processing' }), '正在准备可预览文件');
  assert.equal(jobProgressLabel(job('running')), '模型正在生成镜头');
  assert.equal(jobProgressLabel(job('running', { kind: 'image' })), '模型正在构建画面');
});


test('conversation companion copy appears after a brief wait, rotates slowly and follows preferences', () => {
  const started = Date.parse('2026-10-03T12:00:00Z');
  const turn = { id: 'waiting-turn', status: 'running', createdAt: new Date(started).toISOString(), progress: null };
  assert.equal(turnCompanionCopy(turn, creative, started + 649), null);
  const first = turnCompanionCopy(turn, creative, started + 650);
  assert.match(first, /Dono/);
  assert.equal(turnCompanionCopy(turn, creative, started + 8649), first);
  assert.notEqual(turnCompanionCopy(turn, creative, started + 8650), first);
  assert.equal(turnCompanionCopy(turn, { ...creative, enabled: false }, started + 1000), null);
  assert.equal(turnCompanionCopy(turn, { ...creative, tone: 'minimal' }, started + 1000), null);
  const tool = { ...turn, progress: { stage: 'tool', reply: '', startedAt: turn.createdAt } };
  assert.ok(turnCompanionCopy(tool, creative, started + 1000));
  assert.equal(turnCompanionCopy({ ...tool, progress: { ...tool.progress, stage: 'replying' } }, creative, started + 1000), null);
  assert.equal(turnCompanionCopy({ ...tool, progress: { ...tool.progress, reply: '正文' } }, creative, started + 1000), null);
  for (const status of ['completed', 'failed', 'stopped', 'interrupted']) assert.equal(turnCompanionCopy({ ...turn, status }, creative, started + 1000), null);
});

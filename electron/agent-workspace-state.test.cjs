const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  agentStorageKey, emptyAgentWorkspace, parseAgentWorkspace, elapsedLabel, threadTimeline, changeLines, changeSummary, scriptEdits, canvasProposal, NEW_THREAD,
} = require('../app/lib/agent-workspace-state.ts');

test('conversation UI state restores the open thread and per-thread drafts for each project', () => {
  assert.notEqual(agentStorageKey('project-a'), agentStorageKey('project-b'));
  const state = { ...emptyAgentWorkspace(), threadId: 'thread-a', drafts: { 'thread-a': '把第二镜改慢一点', [NEW_THREAD]: '新想法' } };
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(state)), state);
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(emptyAgentWorkspace())), { version: 4, threadId: null, drafts: {}, attachments: {}, references: {}, targets: {} });
  assert.equal('feedback' in emptyAgentWorkspace(), false, 'feedback tone is user-level, not per project');
});

test('an older or invalid stored state becomes an empty one; oversized input and broken JSON are rejected', () => {
  const old = { selectedTaskId: 'task-a', goal: '三镜', drafts: { 'task-a': { changeNote: '保留人物' } } };
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(old)), emptyAgentWorkspace());
  assert.deepEqual(parseAgentWorkspace(JSON.stringify({ ...emptyAgentWorkspace(), drafts: { a: 'x'.repeat(4001) } })), emptyAgentWorkspace());
  assert.throws(() => parseAgentWorkspace('{'));
  assert.throws(() => parseAgentWorkspace(' '.repeat(1_000_001)));
  const value = '<script>alert(1)</script>';
  assert.equal(parseAgentWorkspace(JSON.stringify({ ...emptyAgentWorkspace(), drafts: { new: value } })).drafts.new, value);
});

test('version edit targets restore with their draft and remain scoped to their thread', () => {
  const target = { type: 'shot', id: '12345678-1234-4234-8234-123456789abc', jobId: '12345678-1234-4234-8234-123456789abd' };
  const state = { ...emptyAgentWorkspace(), drafts: { a: '慢一点' }, targets: { a: target } };
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(state)), state);
  assert.equal(parseAgentWorkspace(JSON.stringify(state)).targets.b, undefined);
  assert.deepEqual(parseAgentWorkspace(JSON.stringify({ ...state, targets: { a: { ...target, jobId: '../other-project' } } })), emptyAgentWorkspace());
});

test('attachment drafts restore per thread, and reject paths outside attachment storage', () => {
  const file = { relativePath: 'attachments/12345678-1234-4234-8234-123456789abc/剧本.txt', name: '剧本.txt', kind: 'text', mimeType: 'text/plain', size: 42 };
  const state = { ...emptyAgentWorkspace(), attachments: { new: [file], 'thread-a': [] } };
  assert.deepEqual(parseAgentWorkspace(JSON.stringify(state)), state);
  assert.deepEqual(parseAgentWorkspace(JSON.stringify({ ...state, attachments: { new: [{ ...file, relativePath: '../secret.txt' }] } })), emptyAgentWorkspace());
});

const run = (id, kind, createdAt, extra = {}) => ({ id, kind, createdAt, status: kind === 'turn' ? 'completed' : 'awaiting_confirmation', parentRunId: null, ...extra });

test('a thread timeline lists turns oldest first, each with the cards it prepared', () => {
  const timeline = threadTimeline([
    run('card-2', 'revise', '2026-09-29T00:00:05Z', { parentRunId: 'turn-2' }),
    run('turn-2', 'turn', '2026-09-29T00:00:04Z'),
    run('card-1', 'generate', '2026-09-29T00:00:02Z', { parentRunId: 'turn-1' }),
    run('turn-1', 'turn', '2026-09-29T00:00:01Z'),
    run('card-3', 'generate', '2026-09-29T00:00:03Z', { parentRunId: 'turn-1' }),
  ]);
  assert.deepEqual(timeline.map((entry) => [entry.turn.id, entry.cards.map((card) => card.id)]), [['turn-1', ['card-1', 'card-3']], ['turn-2', ['card-2']]]);
  assert.deepEqual(threadTimeline([]), []);
});

test('change lines name each shot once: created shots by title, updated shots by the fields that changed', () => {
  const changes = [
    { type: 'created', shotId: 'a', shotNumber: 'S01', after: { title: '站台远景' } },
    { type: 'created', shotId: 'b', shotNumber: 'S02', after: { title: '人物中景' } },
    { type: 'updated', shotId: 'c', shotNumber: 'S03', after: { durationSeconds: 8 } },
    { type: 'updated', shotId: 'c', shotNumber: 'S03', after: { prompt: '慢推', durationSeconds: 9 } },
    { type: 'updated', shotId: 'a', shotNumber: 'S01', after: { title: '新标题' } },
  ];
  assert.deepEqual(changeLines(changes), [
    { shotId: 'a', shotNumber: 'S01', created: true, label: '新建 · 站台远景' },
    { shotId: 'b', shotNumber: 'S02', created: true, label: '新建 · 人物中景' },
    { shotId: 'c', shotNumber: 'S03', created: false, label: '修改 · 时长、提示词' },
  ]);
  assert.equal(changeSummary(changes), '新建了 2 个镜头，修改了 1 个镜头');
  assert.equal(changeSummary([changes[2]]), '修改了 1 个镜头');
  assert.equal(changeSummary([]), '');
  const script = { type: 'script', edits: [{ start: 3, before: '车站', after: '站台', lead: '雨夜，', trail: '。' }, { start: 9, before: '', after: '末班', lead: '', trail: '' }], ranges: {}, lengthBefore: 12, lengthAfter: 14, scriptHash: 'x' };
  assert.deepEqual(changeLines([...changes, script]), changeLines(changes), 'script edits are not shot lines');
  assert.deepEqual(scriptEdits([changes[0], script]).map(edit => edit.after), ['站台', '末班']);
  assert.equal(changeSummary([changes[2], script]), '修改了 1 个镜头，改了剧本 2 处');
});

test('elapsed wait time is readable and never negative', () => {
  const start = '2026-09-29T00:00:00.000Z';
  assert.equal(elapsedLabel(start, Date.parse(start) + 42_000), '42 秒');
  assert.equal(elapsedLabel(start, Date.parse(start) + 125_000), '2 分 5 秒');
  assert.equal(elapsedLabel(start, Date.parse(start) + 3_725_000), '1 小时 2 分');
  assert.equal(elapsedLabel(start, Date.parse(start) - 5_000), '0 秒');
  assert.equal(elapsedLabel('not-a-date', Date.now()), '');
});

function arrangementTurn() {
  const before = { nodes: [{ id: 'a', position: { x: 90, y: 30 }, data: { kind: 'image', label: '首帧' } },
    { id: 'b', position: { x: 10, y: 20 }, data: { kind: 'video', label: '视频' } }], edges: [{ id: 'ab', source: 'a', target: 'b' }] };
  const after = structuredClone(before);
  after.nodes[1].position = { x: 600, y: 30 };
  return { id: 'layout', status: 'completed', input: { mode: 'ask' }, output: {
    activity: [{ tool: 'canvas_arrange', status: 'completed' }],
    pending: [{ tool: 'canvas_edit', changes: [{ type: 'canvas', before, after }] }],
  } };
}

test('Dono arrangement preview uses the frozen graphs and identifies only moved nodes', () => {
  const turn = arrangementTurn();
  const preview = canvasProposal(turn);
  assert.deepEqual(preview.nodes, { b: 'changed' });
  assert.equal(preview.before, turn.output.pending[0].changes[0].before);
  assert.deepEqual(preview.after, turn.output.pending[0].changes[0].after);
  assert.equal(canvasProposal(undefined), null);
});

test('已结束的失败、停止和中断轮次仍可预览待应用画布，连续提案展示最终状态', () => {
  for (const status of ['failed', 'stopped', 'interrupted']) {
    const turn = arrangementTurn();
    turn.status = status;
    const before = turn.output.pending[0].changes[0].after;
    const after = structuredClone(before);
    after.nodes[0].data.label = '本版首帧';
    turn.output.pending.push({ tool: 'canvas_edit', changes: [{ type: 'canvas', before, after }] });
    const preview = canvasProposal(turn);
    assert.deepEqual(preview.after, after);
    assert.deepEqual(preview.nodes, { a: 'changed', b: 'changed' });
  }
});

test('Dono preview rejects consumed, automatic, incomplete and empty proposals', () => {
  for (const mutate of [
    turn => { turn.status = 'running'; }, turn => { turn.input.mode = 'auto'; },
    ...['applied', 'discarded', 'undone'].map(key => turn => { turn.output[key] = true; }),
    turn => { turn.output.pending = []; },
    turn => { turn.output.pending[0].changes[0].after = structuredClone(turn.output.pending[0].changes[0].before); },
  ]) {
    const turn = arrangementTurn(); mutate(turn);
    assert.equal(canvasProposal(turn), null);
  }
});

test('canvas proposals retain deleted nodes and edges only in the visual overlay', () => {
  const turn = arrangementTurn();
  const change = turn.output.pending[0].changes[0];
  change.after.nodes = [change.after.nodes[1], { id: 'c', position: { x: 900, y: 30 }, data: { kind: 'review', label: '新审核' } }];
  change.after.edges = [{ id: 'bc', source: 'b', target: 'c' }];
  const frozen = JSON.stringify(turn);
  const preview = canvasProposal(turn);
  assert.deepEqual(preview.nodes, { a: 'removed', b: 'changed', c: 'added' });
  assert.deepEqual(preview.edges, { ab: 'removed', bc: 'added' });
  assert.deepEqual(preview.overlay.nodes.map(node => node.id), ['b', 'c', 'a']);
  assert.deepEqual(preview.overlay.edges.map(edge => edge.id), ['bc', 'ab']);
  assert.deepEqual(preview.after.nodes.map(node => node.id), ['b', 'c']);
  assert.match(preview.summary, /删除 1 个节点/);
  assert.equal(JSON.stringify(turn), frozen, 'preview never mutates a frozen proposal');
});

test('connection-only and disconnection-only proposals are visualized', () => {
  const turn = arrangementTurn(), change = turn.output.pending[0].changes[0];
  change.after = structuredClone(change.before); change.after.edges = [];
  assert.deepEqual(canvasProposal(turn).edges, { ab: 'removed' });
  [change.before, change.after] = [change.after, change.before];
  assert.deepEqual(canvasProposal(turn).edges, { ab: 'added' });
  assert.deepEqual(canvasProposal(turn).nodes, {});
});

test('mixed proposals merge independent graph edits, project configurations, and disclose other edits', () => {
  const turn = arrangementTurn(), change = turn.output.pending[0].changes[0];
  const configGraph = structuredClone(change.before); configGraph.nodes[1].data.configId = 'cfg';
  turn.output.pending.push({ tool: 'production_edit', changes: [
    { type: 'production', entries: [{ field: 'configs', key: 'cfg', before: null, after: { prompt: '新提示词' } }] },
    { type: 'canvas', before: change.before, after: configGraph },
    { type: 'script', edits: [] },
  ] });
  const preview = canvasProposal(turn);
  assert.equal(preview.after.nodes[1].position.x, 600);
  assert.equal(preview.after.nodes[1].data.configId, 'cfg');
  assert.equal(preview.configs.cfg.prompt, '新提示词');
  assert.equal(preview.otherChanges, 2);
  const conflict = structuredClone(change.after); conflict.nodes[1].position.x = 999;
  turn.output.pending.push({ tool: 'canvas_edit', changes: [{ type: 'canvas', before: change.before, after: conflict }] });
  assert.equal(canvasProposal(turn), null, 'conflicting proposals are never shown as a misleading final graph');
});

test('dangling edges are not previewed and node ordering alone is not a visible change', () => {
  const turn = arrangementTurn(), change = turn.output.pending[0].changes[0];
  change.after = structuredClone(change.before); change.after.nodes.reverse();
  assert.equal(canvasProposal(turn), null);
  change.after.edges[0].target = 'missing';
  assert.equal(canvasProposal(turn), null);
});

test('timeline keeps historical entries while a live turn or one confirmation changes', () => {
  const first = run('first', 'turn', '2026-10-13T00:00:00Z');
  const second = run('second', 'turn', '2026-10-13T00:00:01Z', { status: 'running' });
  const card = run('card', 'revise', '2026-10-13T00:00:02Z', { parentRunId: 'first' });
  const previous = threadTimeline([first, second, card]);
  const live = threadTimeline([first, { ...second, progress: { reply: 'next' } }, card], previous);
  assert.equal(live[0], previous[0]); assert.notEqual(live[1], previous[1]);
  const changed = threadTimeline([first, second, { ...card, status: 'completed' }], previous);
  assert.notEqual(changed[0], previous[0]); assert.equal(changed[1], previous[1]);
});

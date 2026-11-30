const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { initializeProject, openProject, createShot, writeDraft, saveWorkflow, workflowState } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace, saveWorkspace, renameShot, shotVideoConfig, createAgentShots, updateAgentShot, editAgentScript, undoAgentChanges } = require('./workspace-store.cjs');
const { listShots } = require('./project-store.cjs');

test('相邻人工检查保存重开与三方合并，范围外保留，拒绝跨项目、伪键与无效输入，撤销清理引用', async t => {
  const { project, shot } = await fixture(t), second = createShot(project, { title: '第二镜' }), third = createShot(project, { title: '第三镜' });
  const key = `${shot.id}:${second.id}`, otherKey = `${second.id}:${third.id}`;
  const check = { leftShotId: shot.id, rightShotId: second.id, fingerprint: 'a'.repeat(64), status: 'checked', note: '人物运动方向衔接已看' };
  const base = writeWorkspace(project, { ...readWorkspace(project), currentCut: [shot.id, second.id], cutChecks: { [key]: check } });
  assert.deepEqual(readWorkspace(await openProject(project.rootPath)).cutChecks[key], check);
  const remote = writeWorkspace(project, { ...base, script: '另一窗口剧本', cutChecks: { ...base.cutChecks, [otherKey]: { ...check, leftShotId: second.id, rightShotId: third.id } } });
  const merged = saveWorkspace(project, { ...base, cutChecks: { [key]: { ...check, note: '服装需要调整', status: 'needs_changes' } } }, base).workspace;
  assert.equal(merged.script, remote.script); assert.equal(merged.cutChecks[otherKey].status, 'checked'); assert.equal(merged.cutChecks[key].note, '服装需要调整');
  const outside = writeWorkspace(project, { ...merged, currentCut: [third.id] }); assert.equal(Object.keys(outside.cutChecks).length, 2);
  for (const checks of [[], { bogus: check }, { [key]: { ...check, fingerprint: 'bad' } }, { [key]: { ...check, status: 'auto_pass' } }, { [key]: { ...check, note: 'x'.repeat(2001) } }, { [`${shot.id}:foreign`]: { ...check, rightShotId: 'foreign' } }]) assert.throws(() => writeWorkspace(project, { ...outside, cutChecks: checks }));
  const created = createAgentShots(project, [{ title: '临时镜头', description: '', prompt: '雨', aspectRatio: '16:9', durationSeconds: 3 }]);
  const createdId = created.changes[0].shotId, createdKey = `${createdId}:${shot.id}`;
  writeWorkspace(project, { ...created.workspace, cutChecks: { ...created.workspace.cutChecks, [createdKey]: { ...check, leftShotId: createdId, rightShotId: shot.id } } });
  undoAgentChanges(project, created.changes);
  assert.equal(readWorkspace(project).cutChecks[createdKey], undefined); assert.equal(readWorkspace(project).cutChecks[key].note, '服装需要调整');
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-workspace-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(path.join(root, 'project'));
  return { root, project, shot: createShot(project, { title: '第一镜' }) };
}
test('workspace persists distinct shot configs and navigation across relocation', async (t) => {
  const { project, root, shot } = await fixture(t);
  const other = createShot(project, { title: '第二镜' });
  const state = readWorkspace(project);
  const config = { id: `${shot.id}:video`, shotId: shot.id, name: '竖屏配置', kind: 'video', prompt: '推进', model: 'seedance-custom', aspectRatio: '9:16', durationSeconds: 6, seed: '42', parentJobId: null, changeNote: '', revision: 1 };
  const saved = writeWorkspace(project, { ...state, script: '项目剧本', activeShotId: shot.id, activeConfigId: config.id, configs: { [config.id]: config }, descriptions: { [shot.id]: '第一镜描述', [other.id]: '第二镜描述' }, previews: { [shot.id]: 'job-1' }, playheads: { 'job-1': 2.5 }, view: 'canvas', selectedNodeId: 'video-1', viewports: { all: { x: 30, y: 90, zoom: .6 } } });
  const moved = path.join(root, 'moved'); await fs.rename(project.rootPath, moved);
  const reopened = await openProject(moved);
  assert.deepEqual(readWorkspace(reopened), saved);
  const renamed = renameShot(reopened, shot.id, '重命名镜头');
  assert.equal(renamed.id, shot.id); assert.equal(renamed.title, '重命名镜头');
  assert.equal(readWorkspace(reopened).configs[config.id].prompt, '推进');
  assert.equal(readWorkspace(reopened).configs[config.id].model, 'seedance-custom');
  const selected = writeWorkspace(reopened, { ...saved, configSelections: { [shot.id]: config.id } });
  assert.equal(readWorkspace(reopened).configSelections[shot.id], config.id);
  assert.throws(() => writeWorkspace(reopened, { ...selected, configSelections: { [other.id]: config.id } }), /配置选择/);
});
test('retired overview state resumes in production', async (t) => {
  const { project } = await fixture(t);
  const saved = writeWorkspace(project, { ...readWorkspace(project), module: 'overview' });
  assert.equal(saved.module, 'production');
  assert.equal(readWorkspace(project).module, 'production');
});
test('stale revisions and cross-project references cannot overwrite the saved workspace', async (t) => {
  const { project, root, shot } = await fixture(t);
  const initial = readWorkspace(project);
  const saved = writeWorkspace(project, { ...initial, script: '当前文本' });
  assert.throws(() => writeWorkspace(project, { ...initial, script: '迟到响应' }), /其他窗口/);
  const other = await initializeProject(path.join(root, 'other'));
  const foreign = createShot(other, { title: '外部镜头' });
  assert.throws(() => writeWorkspace(project, { ...saved, activeShotId: foreign.id }), /不属于/);
  assert.throws(() => renameShot(other, shot.id, '不允许'), /不属于/);
  assert.throws(() => writeWorkspace(project, { ...saved, script: 'x'.repeat(200001) }), /格式/);
  assert.equal(readWorkspace(project).script, '当前文本');
  const clean = writeWorkspace(project, { ...saved, apiKey: 'must-not-persist' });
  assert.equal(clean.apiKey, undefined);
});
test('panel dimensions persist and reject values outside usable limits', async (t) => {
  const { project } = await fixture(t);
  const panelSizes = { resources: 288, inspector: 416, versions: 184 };
  const saved = writeWorkspace(project, { ...readWorkspace(project), panelSizes });
  assert.deepEqual(readWorkspace(project).panelSizes, panelSizes);
  for (const [key, value] of [['resources', -1], ['inspector', 521], ['versions', 261]]) {
    assert.throws(() => writeWorkspace(project, { ...saved, panelSizes: { ...panelSizes, [key]: value } }), /数值/);
  }
  assert.deepEqual(readWorkspace(project).panelSizes, panelSizes);
});
test('display order persists separately from stable shot numbers and rejects duplicate or foreign entries', async (t) => {
  const { project, shot } = await fixture(t);
  const second = createShot(project, { title: '次镜' });
  const saved = writeWorkspace(project, { ...readWorkspace(project), shotOrder: [second.id, shot.id] });
  assert.deepEqual(readWorkspace(project).shotOrder, [second.id, shot.id]);
  assert.equal(renameShot(project, shot.id, '稳定编号').shotNumber, 'S01');
  assert.throws(() => writeWorkspace(project, { ...saved, shotOrder: [shot.id, shot.id] }), /顺序/);
  assert.throws(() => writeWorkspace(project, { ...saved, shotOrder: ['foreign'] }), /不属于/);
});
test('saved script is retained and node configuration references survive layout changes', async (t) => {
  const { project, shot } = await fixture(t);
  writeDraft(project, { version: 1, script: '已有项目剧本', fileName: 'story.md', showSample: false, step: 'video', selectedShot: shot.shotNumber, generation: 'idle', brief: null });
  assert.equal(readWorkspace(project).script, '已有项目剧本');
  const workflow = workflowState(project);
  const video = workflow.nodes.find(node => node.data.kind === 'video');
  video.shotId = shot.id; video.data.configId = `${shot.id}:video`;
  saveWorkflow(project, workflow);
  const loaded = workflowState(project);
  loaded.nodes.find(node => node.id === video.id).position.x = 123;
  saveWorkflow(project, loaded);
  assert.equal(workflowState(project).nodes.find(node => node.id === video.id).data.configId, `${shot.id}:video`);
});

test('workspace and canvas edits save atomically before derived node labels update', async (t) => {
  const { project, shot } = await fixture(t);
  const base = readWorkspace(project), graphBase = workflowState(project);
  const graph = structuredClone(graphBase), node = graph.nodes.find(item => item.data.kind === 'video');
  const config = { id: `${shot.id}:video`, shotId: shot.id, name: '视频配置', kind: 'video', prompt: '推进', model: '',
    aspectRatio: '16:9', durationSeconds: 6, seed: '', parentJobId: null, changeNote: '', revision: 0 };
  node.shotId = shot.id; node.data.configId = config.id; node.position.x = 321;
  const saved = saveWorkspace(project, { ...base, configs: { [config.id]: config } }, base, { workflow: graph, base: graphBase });
  assert.deepEqual(saved.workflow, workflowState(project));
  assert.equal(saved.workflow.nodes.find(item => item.id === node.id).position.x, 321);
  assert.match(saved.workflow.nodes.find(item => item.id === node.id).data.label, /第一镜.*6秒/);

  const local = structuredClone(saved.workflow), remote = structuredClone(saved.workflow);
  local.nodes[0].position.x += 10;
  remote.nodes[0].position.x += 20;
  saveWorkflow(project, remote, saved.workflow);
  assert.throws(() => saveWorkspace(project, { ...saved.workspace, script: '不能部分保存' }, saved.workspace,
    { workflow: local, base: saved.workflow }), /画布已在其他地方修改/);
  assert.deepEqual(readWorkspace(project), saved.workspace, 'a real canvas conflict rolls back the workspace too');
  assert.deepEqual(workflowState(project), remote);
  assert.throws(() => saveWorkspace(project, { ...saved.workspace, script: '不能省略基线' }, saved.workspace,
    { workflow: local, base: null }), /缺少基线/);
  assert.deepEqual(readWorkspace(project), saved.workspace);
});

test('script selections persist as bounded ranges and reject invalid ranges', async (t) => {
  const { project, shot } = await fixture(t);
  const workspace = readWorkspace(project);
  const saved = writeWorkspace(project, { ...workspace, script: '第一镜：夜雨中的街道', scriptRanges: { [shot.id]: { start: 0, end: 3 } } });
  assert.deepEqual(saved.scriptRanges[shot.id], { start: 0, end: 3 });
  assert.throws(() => writeWorkspace(project, { ...saved, scriptRanges: { [shot.id]: { start: 5, end: 5 } } }), /范围/);
  assert.throws(() => writeWorkspace(project, { ...saved, scriptRanges: { foreign: { start: 0, end: 1 } } }), /不属于/);
});

test('jobs retain exact node and configuration origin without deduplicating independent branches', async (t) => {
  const { project, shot } = await fixture(t);
  const { JobQueue } = require('./job-queue.cjs');
  const workflow = workflowState(project);
  const node = workflow.nodes.find((item) => item.data.kind === 'video');
  node.shotId = shot.id;
  node.data.configId = 'config-a';
  workflow.nodes.push({ ...node, id: 'independent-video', data: { ...node.data, configId: 'config-b' } });
  saveWorkflow(project, workflow);
  const queue = new JobQueue(project, { provider: async () => ({ demo: true }) });
  t.after(() => queue.stop());
  const input = { kind: 'video', shot: shot.shotNumber, shotId: shot.id, script: 'origin', prompt: 'same prompt', nodeId: node.id, configId: 'config-a', configRevision: 7 };
  const first = queue.enqueue(input);
  const second = queue.enqueue({ ...input, nodeId: 'independent-video', configId: 'config-b' });
  assert.notEqual(first, second);
  assert.equal(queue.list().find((job) => job.id === first).nodeId, node.id);
  assert.equal(queue.list().find((job) => job.id === first).configRevision, 7);
  assert.throws(() => queue.enqueue({ ...input, nodeId: 'missing-node' }), /节点/);
  assert.throws(() => queue.enqueue({ ...input, kind: 'image' }), /节点/);
});

const agentShot = (title) => ({ title, description: `${title}描述`, prompt: `${title}提示词`, aspectRatio: '16:9', durationSeconds: 6 });

test('Agent writes are recorded in the same transaction and a failed record rolls the write back', async (t) => {
  const { project, shot } = await fixture(t);
  const recorded = [];
  const { changes } = createAgentShots(project, [agentShot('站台'), agentShot('人物')], (db, list) => recorded.push(list.length));
  assert.deepEqual(changes.map((change) => [change.type, change.shotNumber]), [['created', 'S02'], ['created', 'S03']]);
  assert.deepEqual(recorded, [2]);
  const workspace = readWorkspace(project);
  assert.equal(workspace.activeShotId, changes[0].shotId);
  assert.equal(shotVideoConfig(workspace, changes[1].shotId).prompt, '人物提示词');

  assert.throws(() => createAgentShots(project, [agentShot('失败')], () => { throw new Error('record failed'); }), /record failed/);
  assert.equal(listShots(project).length, 3);
  assert.throws(() => updateAgentShot(project, shot.id, { title: '改名' }, () => { throw new Error('record failed'); }), /record failed/);
  assert.equal(listShots(project)[0].title, '第一镜');
  assert.throws(() => createAgentShots(project, []), /1—12/);
  assert.throws(() => createAgentShots(project, [{ ...agentShot('坏'), durationSeconds: 2.5 }]), /整数秒/);
});

test('an Agent update records before and after, gives a shot without a config one, and is null when nothing changed', async (t) => {
  const { project, shot } = await fixture(t);
  assert.equal(shotVideoConfig(readWorkspace(project), shot.id), null);
  const { change } = updateAgentShot(project, shot.id, { durationSeconds: 8, description: '新描述' });
  assert.equal(change.createdConfig, true);
  assert.deepEqual(change.before, { description: '', durationSeconds: null });
  assert.deepEqual(change.after, { description: '新描述', durationSeconds: 8 });
  assert.equal(shotVideoConfig(readWorkspace(project), shot.id).durationSeconds, 8);
  assert.equal(updateAgentShot(project, shot.id, { durationSeconds: 8 }), null);
  const second = updateAgentShot(project, shot.id, { durationSeconds: 10 }).change;
  assert.equal(second.createdConfig, false);
  assert.deepEqual(second.before, { durationSeconds: 8 });
  assert.throws(() => updateAgentShot(project, 'missing', { title: 'x' }), /不存在/);

  // Undo newest first restores the shot as it was, config removed.
  undoAgentChanges(project, [second]);
  undoAgentChanges(project, [change]);
  const restored = readWorkspace(project);
  assert.equal(shotVideoConfig(restored, shot.id), null);
  assert.equal(restored.descriptions[shot.id] || '', '');
});

test('undo refuses anything edited since, a created shot with versions or later shots, and changes nothing when it refuses', async (t) => {
  const { project } = await fixture(t);
  const first = createAgentShots(project, [agentShot('站台')]).changes;
  const later = createAgentShots(project, [agentShot('人物')]).changes;
  assert.throws(() => undoAgentChanges(project, first), /没有撤销：S02 之后又新建了镜头/);

  const edited = updateAgentShot(project, later[0].shotId, { title: '人物近景' }).change;
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, descriptions: { ...workspace.descriptions, [later[0].shotId]: '用户改过' } });
  assert.throws(() => undoAgentChanges(project, [...later, edited]), /没有撤销：S03的描述之后又被修改过/);
  assert.equal(listShots(project).length, 3, 'a refused undo reverts nothing');
  assert.equal(listShots(project)[2].title, '人物近景');

  undoAgentChanges(project, [edited]);
  assert.equal(listShots(project)[2].title, '人物');
  const recorded = [];
  undoAgentChanges(project, later.map((change) => ({ ...change, after: { ...change.after, description: '用户改过' } })), () => recorded.push('undone'));
  assert.deepEqual(recorded, ['undone']);
  assert.equal(listShots(project).length, 2);
  undoAgentChanges(project, first);
  assert.equal(listShots(project).length, 1);
  assert.throws(() => undoAgentChanges(project, []), /没有可撤销的修改/);
});

test('a window with unsaved edits merges them onto an Agent write instead of reporting a conflict', async (t) => {
  const { project, shot } = await fixture(t);
  const base = readWorkspace(project);
  const local = { ...base, script: '雨夜，站台。', descriptions: { [shot.id]: '我写的描述' } };
  const { changes } = createAgentShots(project, [agentShot('站台')]);
  assert.throws(() => saveWorkspace(project, local), /其他窗口/, 'without a base a stale save is still refused');

  const saved = saveWorkspace(project, local, base);
  assert.deepEqual([saved.merged, saved.conflicts], [true, 0]);
  assert.equal(saved.workspace.script, '雨夜，站台。');
  assert.equal(saved.workspace.descriptions[shot.id], '我写的描述');
  assert.equal(saved.workspace.descriptions[changes[0].shotId], '站台描述', 'the Agent shot survives the save');
  assert.equal(saved.workspace.activeShotId, changes[0].shotId);
  assert.deepEqual(saved.workspace.shotOrder, [changes[0].shotId]);
  assert.deepEqual(readWorkspace(project), saved.workspace);
});

test('when both sides changed the same thing the window keeps its edit and the conflict is counted', async (t) => {
  const { project, shot } = await fixture(t);
  const base = readWorkspace(project);
  const local = { ...base, descriptions: { [shot.id]: '我的版本' } };
  writeWorkspace(project, { ...base, descriptions: { [shot.id]: 'Agent 的版本' } });
  const saved = saveWorkspace(project, local, base);
  assert.equal(saved.conflicts, 1);
  assert.equal(saved.workspace.descriptions[shot.id], '我的版本');
});

test('a merge drops references to shots that were removed meanwhile', async (t) => {
  const { project, shot } = await fixture(t);
  const { changes } = createAgentShots(project, [agentShot('站台')]);
  const created = changes[0].shotId;
  const base = readWorkspace(project);
  const local = { ...base, activeShotId: created, descriptions: { ...base.descriptions, [created]: '改过的站台' } };
  undoAgentChanges(project, changes);
  const saved = saveWorkspace(project, local, base);
  assert.equal(created in saved.workspace.descriptions, false);
  assert.deepEqual(saved.workspace.shotOrder, []);
  assert.notEqual(saved.workspace.activeShotId, created);
  assert.equal(Object.values(saved.workspace.configs).some((config) => config.shotId === created), false);
});

test('an Agent script edit finds each original text once, moves shot passages with it, and undo puts both back', async (t) => {
  const { project, shot } = await fixture(t);
  const other = createShot(project, { title: '第二镜' });
  const script = '第一镜：夜雨中的街道。第二镜：站台上她在等车。';
  writeWorkspace(project, { ...readWorkspace(project), script, scriptRanges: { [shot.id]: { start: 0, end: 11 }, [other.id]: { start: 11, end: 23 } } });
  const recorded = [];
  const { workspace, change } = editAgentScript(project, [{ find: '站台上她在等车', replace: '站台上她在等一列末班车' }, { find: '夜雨中的街道', replace: '雨夜街道' }], (db, list) => recorded.push(list[0].type), script);
  assert.deepEqual(recorded, ['script']);
  assert.equal(workspace.script, '第一镜：雨夜街道。第二镜：站台上她在等一列末班车。');
  assert.deepEqual(change.edits.map(({ start, before, after }) => [start, before, after]), [[4, '夜雨中的', '雨夜'], [21, '', '一列末班']]);
  assert.equal(change.edits[1].lead, '道。第二镜：站台上她在等');
  assert.deepEqual(workspace.scriptRanges, { [shot.id]: { start: 0, end: 9 }, [other.id]: { start: 9, end: 25 } });
  assert.equal(workspace.script.slice(9, 25), '第二镜：站台上她在等一列末班车。');
  assert.equal(editAgentScript(project, [{ find: '雨夜', replace: '雨夜' }]), null, 'nothing to change writes nothing');

  undoAgentChanges(project, [change]);
  const restored = readWorkspace(project);
  assert.equal(restored.script, script);
  assert.deepEqual(restored.scriptRanges, { [shot.id]: { start: 0, end: 11 }, [other.id]: { start: 11, end: 23 } });
});

test('an Agent script edit refuses a missing, repeated or overlapping original and a script the user changed', async (t) => {
  const { project, shot } = await fixture(t);
  const script = '第一镜：夜雨中的街道。第二镜：站台。';
  writeWorkspace(project, { ...readWorkspace(project), script, scriptRanges: { [shot.id]: { start: 0, end: 11 } } });
  assert.throws(() => editAgentScript(project, [{ find: '清晨', replace: '黄昏' }]), /没有找到/);
  assert.throws(() => editAgentScript(project, [{ find: '镜：', replace: '镜 ' }]), /不止一次/);
  assert.throws(() => editAgentScript(project, [{ find: '夜雨中', replace: 'a' }, { find: '雨中的', replace: 'b' }]), /重叠/);
  assert.throws(() => editAgentScript(project, [{ find: '', replace: '初稿' }]), /没有给出原文/);
  assert.throws(() => editAgentScript(project, [{ find: '站台', replace: '月台' }], undefined, '这一轮看到的旧剧本'), /这一轮开始后被改过/);
  assert.throws(() => editAgentScript(project, []), /1—20/);
  assert.equal(readWorkspace(project).script, script, 'a refused edit writes nothing');

  // Deleting a shot's whole passage unlinks it; undo links it again.
  const removed = editAgentScript(project, [{ find: '第一镜：夜雨中的街道。', replace: '' }]).change;
  assert.equal(shot.id in readWorkspace(project).scriptRanges, false);
  undoAgentChanges(project, [removed]);
  assert.deepEqual(readWorkspace(project).scriptRanges[shot.id], { start: 0, end: 11 });

  const edited = editAgentScript(project, [{ find: '站台', replace: '月台' }]).change;
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, script: `${workspace.script}用户补了一句。` });
  assert.throws(() => undoAgentChanges(project, [edited]), /剧本之后又被修改过/);
  assert.equal(readWorkspace(project).script, '第一镜：夜雨中的街道。第二镜：月台。用户补了一句。');
});

test('an empty script takes one first draft, and undo empties it again', async (t) => {
  const { project } = await fixture(t);
  assert.throws(() => editAgentScript(project, [{ find: '', replace: '初稿' }, { find: '', replace: '另一稿' }]), /只能写一份初稿/);
  const { workspace, change } = editAgentScript(project, [{ find: '', replace: '雨夜，车站。' }], undefined, '');
  assert.equal(workspace.script, '雨夜，车站。');
  assert.deepEqual([change.lengthBefore, change.lengthAfter], [0, 6]);
  undoAgentChanges(project, [change]);
  assert.equal(readWorkspace(project).script, '');
});

test('an Agent shot quoting its passage is linked to it, and undo takes the link back with the shot or the update', async (t) => {
  const { project, shot } = await fixture(t);
  const script = '第一镜：夜雨中的街道。第二镜：站台上她在等车。';
  writeWorkspace(project, { ...readWorkspace(project), script });
  const { workspace, changes } = createAgentShots(project, [{ ...agentShot('站台'), scriptQuote: ' 第二镜：站台上她在等车。\n' }, { ...agentShot('空镜'), scriptQuote: null }]);
  const [linked, unlinked] = changes;
  assert.deepEqual(workspace.scriptRanges[linked.shotId], { start: 11, end: 23 }, 'the quote is found without the blank space around it');
  assert.deepEqual(linked.after.scriptRange, { start: 11, end: 23 });
  assert.equal(unlinked.shotId in workspace.scriptRanges, false);
  assert.throws(() => createAgentShots(project, [{ ...agentShot('坏'), scriptQuote: '清晨' }]), /第 1 个镜头的对应原文在剧本里没有找到/);
  assert.throws(() => createAgentShots(project, [{ ...agentShot('坏'), scriptQuote: '镜：' }]), /出现了不止一次/);
  assert.throws(() => createAgentShots(project, [{ ...agentShot('坏'), scriptQuote: '  ' }]), /对应原文是空的/);

  // An update can link only the passage; linking it again the same way changes nothing.
  const relinked = updateAgentShot(project, shot.id, { scriptQuote: '第一镜：夜雨中的街道。' }).change;
  assert.deepEqual([relinked.before, relinked.after], [{ scriptRange: null }, { scriptRange: { start: 0, end: 11 } }]);
  assert.equal(updateAgentShot(project, shot.id, { scriptQuote: '第一镜：夜雨中的街道。' }), null);
  const moved = updateAgentShot(project, shot.id, { title: '街道', scriptQuote: '夜雨中的街道' }).change;
  assert.deepEqual(moved.before.scriptRange, { start: 0, end: 11 });
  undoAgentChanges(project, [moved]);
  assert.deepEqual(readWorkspace(project).scriptRanges[shot.id], { start: 0, end: 11 });
  undoAgentChanges(project, [relinked]);
  assert.equal(shot.id in readWorkspace(project).scriptRanges, false);

  // The user relinked the passage since: undo refuses rather than overwrite it.
  const again = updateAgentShot(project, shot.id, { scriptQuote: '第一镜：夜雨中的街道。' }).change;
  writeWorkspace(project, { ...readWorkspace(project), scriptRanges: { ...readWorkspace(project).scriptRanges, [shot.id]: { start: 0, end: 3 } } });
  assert.throws(() => undoAgentChanges(project, [again]), /对应剧本段落之后又被修改过/);
  undoAgentChanges(project, changes);
  assert.equal(linked.shotId in readWorkspace(project).scriptRanges, false);
});

test('当前成片独立保存范围与顺序，新镜头不自动加入，合并与撤销保留用户选择', async t => {
  const { project, shot } = await fixture(t);
  const second = createShot(project, { title: '旧版本' });
  assert.equal(readWorkspace(project).currentCut, null);
  const base = writeWorkspace(project, { ...readWorkspace(project), currentCut: [second.id, shot.id] });
  createShot(project, { title: '新镜头' });
  assert.deepEqual(readWorkspace(project).currentCut, [second.id, shot.id]);
  const remote = writeWorkspace(project, { ...base, script: '新剧本', shotOrder: [shot.id, second.id] });
  const saved = saveWorkspace(project, { ...base, currentCut: [shot.id] }, base).workspace;
  assert.deepEqual(saved.currentCut, [shot.id]);
  assert.equal(saved.script, remote.script);
  assert.equal(listShots(project).length, 3);
  for (const ids of [[shot.id, shot.id], ['foreign']]) assert.throws(() => writeWorkspace(project, { ...saved, currentCut: ids }), /成片镜头/);
  const cleared = writeWorkspace(project, { ...saved, currentCut: [] });
  assert.deepEqual(readWorkspace(project).currentCut, []);
  const created = createAgentShots(project, [{ title: '智能体新镜头', description: '', prompt: '雨', aspectRatio: '16:9', durationSeconds: 3 }]);
  assert.deepEqual(created.workspace.currentCut, []);
  writeWorkspace(project, { ...created.workspace, currentCut: [created.changes[0].shotId] });
  undoAgentChanges(project, created.changes);
  assert.deepEqual(readWorkspace(project).currentCut, []);
});

test('故事板标注持久保存、按镜头三方合并、保留范围外历史，严格归属并清理撤销引用', async t => {
  const { project, shot } = await fixture(t), other = createShot(project, { title: '另一个镜头' });
  const notes = { framing: '中近景', camera: '缓慢推近', action: '抬手', dialogue: '等一下', connection: '切至手部特写' };
  const base = writeWorkspace(project, { ...readWorkspace(project), storyboardNotes: { [shot.id]: notes } });
  assert.deepEqual(readWorkspace(await openProject(project.rootPath)).storyboardNotes[shot.id], notes);
  writeWorkspace(project, { ...base, storyboardNotes: { ...base.storyboardNotes, [other.id]: { ...notes, framing: '远景' } } });
  const merged = saveWorkspace(project, { ...base, storyboardNotes: { [shot.id]: { ...notes, camera: '固定' } } }, base).workspace;
  assert.equal(merged.storyboardNotes[other.id].framing, '远景'); assert.equal(merged.storyboardNotes[shot.id].camera, '固定');
  writeWorkspace(project, { ...merged, currentCut: [other.id] }); assert.equal(Object.keys(readWorkspace(project).storyboardNotes).length, 2);
  for (const storyboardNotes of [[], { foreign: notes }, { [shot.id]: [] }, { [shot.id]: { ...notes, camera: 'x'.repeat(201) } }, { [shot.id]: { ...notes, dialogue: '\u0000' } }]) assert.throws(() => writeWorkspace(project, { ...readWorkspace(project), storyboardNotes }));
  const created = createAgentShots(project, [{ title: '临时分镜', description: '', prompt: '雨', aspectRatio: '16:9', durationSeconds: 3 }]), id = created.changes[0].shotId;
  writeWorkspace(project, { ...created.workspace, storyboardNotes: { ...created.workspace.storyboardNotes, [id]: notes } });
  undoAgentChanges(project, created.changes); assert.equal(readWorkspace(project).storyboardNotes[id], undefined); assert.equal(readWorkspace(project).storyboardNotes[shot.id].camera, '固定');
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { initializeProject, createShot, openDatabase } = require('./project-store.cjs');
const { emptyWorkspace, readWorkspace, writeWorkspace, clearShotAdoption } = require('./workspace-store.cjs');
const { workspaceIssues, repairWorkspace, adoptionConflicts } = require('../app/lib/workspace-recovery.ts');

test('missing locations require explicit repair and never rebind orphaned configs or history', () => {
  const state = { ...emptyWorkspace(), script: '保留剧本', activeShotId: 'removed', activeConfigId: 'gone-config', selectedNodeId: 'removed-node',
    storyboardNotes: { shot: { framing: '特写' }, removed: { framing: '远景' } },
    descriptions: { shot: '有效简报', removed: '失效简报' }, reviewNotes: { shot: '保留意见' },
    configs: { valid: { id: 'valid', shotId: 'shot', prompt: '保留草稿' }, orphan: { id: 'orphan', shotId: 'removed' } },
    configSelections: { shot: 'valid', removed: 'orphan' }, previews: { shot: 'missing' }, comparisons: { shot: 'valid-take' } };
  const objects = { state, shots: [{ id: 'shot', shotNumber: 'S01' }], jobs: [{ id: 'valid-take', shotId: 'shot' }], media: [],
    workflow: { nodes: [{ id: 'node', shotId: 'removed', position: { x: 20, y: 30 }, data: { configId: 'orphan', label: '保留节点' } }], edges: [] } };
  const before = JSON.stringify(objects);
  const issues = workspaceIssues(objects);
  assert.ok(['active-shot', 'active-config', 'active-node', 'orphaned-configs', 'orphaned-notes', 'node:node'].every((id) => issues.some((item) => item.id === id)));
  const repaired = repairWorkspace(objects, 'shot');
  assert.equal(JSON.stringify(objects), before, 'inspection and repair do not mutate source drafts or history');
  assert.equal(repaired.state.configs.valid.prompt, '保留草稿');
  assert.equal(repaired.state.configs.orphan, undefined);
  assert.equal(repaired.state.activeConfigId, 'valid');
  assert.equal(repaired.state.script, '保留剧本');
  assert.deepEqual(repaired.state.storyboardNotes, { shot: { framing: '特写' } });
  assert.equal(repaired.state.reviewNotes.shot, '保留意见');
  assert.equal(repaired.state.comparisons.shot, 'valid-take');
  assert.equal(repaired.state.previews.shot, undefined);
  assert.equal(repaired.workflow.nodes[0].shotId, null);
  assert.deepEqual(repaired.workflow.nodes[0].position, { x: 20, y: 30 });
  assert.deepEqual(workspaceIssues({ ...objects, ...repaired }), []);
  assert.throws(() => repairWorkspace(objects, 'foreign'), /不存在/);
});

test('adoption conflicts compare real video records without treating demo selection as delivery', () => {
  const shots = [{ id: 'shot', shotNumber: 'S01' }];
  const media = [{ id: 'media', artifact_id: 'artifact', artifact_shot_id: 'shot', artifact_job_id: 'generated', artifact_selected_at: 'now' }];
  const jobs = [{ id: 'generated', shotId: 'shot', kind: 'video', sourceType: 'generated', selected: true },
    { id: 'demo', shotId: 'shot', kind: 'video', sourceType: 'demo', selected: true }];
  assert.deepEqual(adoptionConflicts({ shots, jobs, media }), []);
  assert.equal(adoptionConflicts({ shots, jobs: [], media }).length, 1);
  assert.equal(adoptionConflicts({ shots, jobs, media: [] }).length, 1);
  assert.equal(adoptionConflicts({ shots, jobs, media: [...media, { ...media[0], artifact_id: 'second' }] }).length, 1);
});

test('reading missing references is non-destructive while writes still enforce project ownership', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const shot = createShot(project, { title: '真实镜头' });
  const saved = writeWorkspace(project, { ...emptyWorkspace(), script: '保留内容' });
  const db = openDatabase(root);
  const damaged = { ...saved, activeShotId: 'removed-shot' };
  db.prepare('UPDATE workspace_state SET payload_json = ? WHERE project_id = ?').run(JSON.stringify(damaged), project.id);
  assert.equal(readWorkspace(project).activeShotId, 'removed-shot');
  assert.equal(JSON.parse(db.prepare('SELECT payload_json FROM workspace_state').get().payload_json).activeShotId, 'removed-shot');
  assert.throws(() => writeWorkspace(project, damaged), /不属于/);
  const objects = { state: readWorkspace(project), shots: [shot], workflow: { nodes: [], edges: [] }, jobs: [], media: [] };
  writeWorkspace(project, repairWorkspace(objects, shot.id).state);
  assert.equal(readWorkspace(project).script, '保留内容');
  assert.throws(() => clearShotAdoption(project, 'foreign'), /不属于/);
  clearShotAdoption(project, shot.id);
  assert.equal(db.prepare('SELECT status FROM shots WHERE id = ?').get(shot.id).status, 'review');
  db.close();
});

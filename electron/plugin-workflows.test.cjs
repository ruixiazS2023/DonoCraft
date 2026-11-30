const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { initializeProject, saveWorkflow, openDatabase } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginAgents } = require('./plugin-agents.cjs');
const { PluginNodes } = require('./plugin-nodes.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { studioSource } = require('./plugin-studio.cjs');
async function until(check) {
  for (let i = 0; i < 200; i++) {
    const v = check();
    if (v) return v;
    await delay(10);
  }
  assert.fail('extension workflow did not settle');
}
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-workflow-')),
    project = { ...(await initializeProject(path.join(root, 'project'))), sessionId: 'a' };
  const sandbox = {
    async run(entry, input) {
      return { text: input.input.map((i) => i.text).join('\n'), report: '场景检查报告' };
    },
  };
  const host = new PluginHost({ store: new PluginStore(path.join(root, 'packages')), sandbox });
  host.open(project);
  const src = studioSource();
  await host.draft(src.manifest, src.files);
  host.manage('install', 'a', src.manifest.id, src.manifest.version);
  let modelCalls = 0;
  const agents = new PluginAgents({
      host,
      modelFactory: () => ({
        model: 'fixture',
        async converse() {
          modelCalls++;
          return { reply: '林夏有清晰的目标。' };
        },
      }),
    }),
    nodes = new PluginNodes({ host, agents });
  const queue = {
    list: () => [],
    batch: (fn) => {
      const db = openDatabase(project.rootPath);
      try {
        return db.transaction(() => fn(db))();
      } finally {
        db.close();
      }
    },
    stop() {},
  };
  let runner = new WorkflowRunner(project, queue, { intervalMs: 10000 });
  runner.extensions = nodes.scoped(project);
  t.after(async () => {
    runner.stop();
    host.close();
    await Promise.allSettled([...runner.extensionActive.values()].map((a) => a.promise));
    fs.rmSync(root, { recursive: true, force: true });
  });
  writeWorkspace(project, { ...readWorkspace(project), script: '林夏：我要离开。' });
  const catalog = nodes.catalog('a');
  const graph = {
    nodes: [
      { id: 'script', type: 'media', position: { x: 0, y: 0 }, data: { kind: 'script' } },
      ...catalog.map((n, i) => ({
        id: n.extension.name,
        type: 'media',
        position: { x: 300 * (i + 1), y: 0 },
        data: { kind: 'extension', extension: n.extension, extensionConfig: n.extension.defaults },
      })),
    ],
    edges: [
      { id: 'a', source: 'script', target: 'scene_check' },
      { id: 'b', source: 'scene_check', target: 'review_agent' },
      { id: 'c', source: 'review_agent', target: 'human_review' },
    ],
  };
  saveWorkflow(project, graph);
  return {
    project,
    host,
    nodes,
    agents,
    queue,
    runner,
    graph,
    modelCalls: () => modelCalls,
    setRunner: (value) => (runner = value),
  };
}
test('native workflow executes local report → Agent → persistent human review, resumes without duplicate calls', async (t) => {
  const f = await setup(t);
  const run = f.runner.create({ scope: 'all', confirmedGenerations: 0 });
  let waiting = await until(() => {
    f.runner.tick();
    const r = f.runner.get(run.id);
    if (r.status === 'failed') assert.fail(r.error);
    return r.status === 'waiting_review' && r;
  });
  assert.equal(f.modelCalls(), 1);
  assert.equal(waiting.nodes.find((n) => n.nodeId === 'human_review').output.text, '林夏有清晰的目标。');
  assert.equal(require('./plugin-content.cjs').listContent(f.project).length, 2);
  f.runner.stop();
  const runner = new WorkflowRunner(f.project, f.queue, { intervalMs: 10000 });
  f.setRunner(runner);
  runner.extensions = f.nodes.scoped(f.project);
  runner.tick();
  assert.equal(runner.get(run.id).status, 'waiting_review');
  runner.review(run.id, 'human_review', { decision: 'approved', note: '' });
  assert.equal(runner.get(run.id).status, 'succeeded');
  assert.equal(f.modelCalls(), 1);
});
test('stopped interrupted Agent step is never automatically replayed, and task identity is durable', async (t) => {
  const f = await setup(t);
  let released;
  f.agents.modelFactory = () => ({
    model: 'fixture',
    async converse({ signal }) {
      await new Promise((r) => {
        released = r;
        signal.addEventListener('abort', r, { once: true });
      });
      return { reply: 'late' };
    },
  });
  const run = f.runner.create({ scope: 'all', confirmedGenerations: 0 });
  await until(() => {
    f.runner.tick();
    return released;
  });
  const db = openDatabase(f.project.rootPath);
  const input = JSON.parse(
    db
      .prepare('SELECT input_snapshot_json FROM workflow_run_nodes WHERE run_id=? AND node_id=?')
      .get(run.id, 'review_agent').input_snapshot_json,
  );
  db.close();
  assert.match(input.operationId, /^[a-f0-9-]+$/);
  f.runner.cancel(run.id);
  await until(() => !f.runner.extensionActive.size);
  assert.equal(f.runner.get(run.id).status, 'stopped');
  assert.throws(() => f.runner.retry(run.id), /核对|重放|重复/);
});
test('completion hooks are opt-in, bounded and deduplicated across repeated delivery and restart', async (t) => {
  const f = await setup(t);
  const { PluginEvents } = require('./plugin-events.cjs');
  const events = new PluginEvents({ host: f.host, nodes: f.nodes });
  clearInterval(events.timer);
  t.after(() => events.stop());
  const db = openDatabase(f.project.rootPath);
  const timestamp = new Date(Date.now() + 100).toISOString();
  db.prepare(
    "INSERT INTO generation_jobs(id,project_id,idempotency_key,status,input_json,created_at,updated_at,completed_at) VALUES(?,?,?,'succeeded',?,?,?,?)",
  ).run(
    'completion-event',
    f.project.id,
    'completion-event',
    JSON.stringify({ kind: 'video' }),
    timestamp,
    timestamp,
    timestamp,
  );
  db.close();
  assert.equal(events.catalog('a')[0].enabled, false);
  await events.tick();
  assert.equal(require('./plugin-content.cjs').listContent(f.project).length, 0);
  const trigger = events.catalog('a')[0];
  events.enable('a', trigger.id, true);
  await events.tick();
  await events.tick();
  assert.equal(events.catalog('a')[0].receipts.length, 1);
  assert.equal(events.catalog('a')[0].receipts[0].status, 'completed');
  assert.equal(require('./plugin-content.cjs').listContent(f.project).length, 1);
  const restarted = new PluginEvents({ host: f.host, nodes: f.nodes });
  clearInterval(restarted.timer);
  t.after(() => restarted.stop());
  await restarted.tick();
  assert.equal(restarted.catalog('a')[0].receipts.length, 1);
  assert.equal(f.modelCalls(), 0);
});
test('approved plugin text feeds an existing media JobQueue step without replacing the media scheduler', async (t) => {
  const f = await setup(t);
  const { createShot } = require('./project-store.cjs'),
    { JobQueue } = require('./job-queue.cjs'),
    { defineProvider } = require('./generation-provider.cjs'),
    { randomUUID, createHash } = require('node:crypto');
  const shot = createShot(f.project, { title: '已审稿镜头' }),
    workspace = readWorkspace(f.project);
  writeWorkspace(f.project, {
    ...workspace,
    configs: {
      ...workspace.configs,
      video: {
        id: 'video',
        shotId: shot.id,
        kind: 'video',
        name: '视频',
        prompt: '把已审文字拍成镜头',
        model: '',
        aspectRatio: '16:9',
        durationSeconds: 8,
        seed: '',
        parentJobId: null,
        changeNote: '',
        revision: 0,
      },
    },
  });
  const graph = {
    nodes: [
      ...f.graph.nodes,
      {
        id: 'video',
        type: 'media',
        shotId: shot.id,
        position: { x: 1600, y: 0 },
        data: { kind: 'video', configId: 'video' },
      },
    ],
    edges: [...f.graph.edges, { id: 'd', source: 'human_review', target: 'video' }],
  };
  saveWorkflow(f.project, graph);
  const inputs = [];
  const provider = defineProvider({
    id: 'fixture-video',
    displayName: '本地测试',
    model: 'fixture',
    sourceType: 'generated',
    executionLocation: 'local',
    realGeneration: true,
    sendsAssets: false,
    kinds: ['video'],
    cost: { mode: 'none' },
    async run(input, context) {
      inputs.push(input);
      const id = randomUUID(),
        bytes = Buffer.from('fixture media');
      fs.mkdirSync(path.join(f.project.rootPath, 'exports'), { recursive: true });
      fs.writeFileSync(path.join(f.project.rootPath, `exports/${id}.mp4`), bytes);
      const db = openDatabase(f.project.rootPath);
      try {
        db.prepare(
          "INSERT INTO generation_artifacts(id,project_id,shot_id,job_id,kind,source_type,relative_path,mime_type,width,height,duration,size_bytes,sha256,metadata_json,created_at) VALUES(?,?,?,?,'video','generated',?,'video/mp4',1280,720,8,?,?,'{}',?)",
        ).run(
          id,
          f.project.id,
          shot.id,
          context.job.id,
          `exports/${id}.mp4`,
          bytes.length,
          createHash('sha256').update(bytes).digest('hex'),
          new Date().toISOString(),
        );
      } finally {
        db.close();
      }
      return { state: 'succeeded', artifactId: id };
    },
  });
  const queue = new JobQueue(f.project, { providers: [provider] });
  t.after(() => queue.stop());
  f.runner.setQueue(queue);
  const run = f.runner.create({ scope: 'all', confirmedGenerations: 1 });
  await until(() => {
    f.runner.tick();
    const r = f.runner.get(run.id);
    if (r.status === 'failed') assert.fail(r.error);
    return r.status === 'waiting_review';
  });
  f.runner.review(run.id, 'human_review', { decision: 'approved', note: '' });
  await until(() => {
    f.runner.tick();
    const r = f.runner.get(run.id);
    if (r.status === 'failed') assert.fail(r.error);
    return r.status === 'succeeded';
  });
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].script, '林夏有清晰的目标。');
  assert.ok(f.runner.get(run.id).nodes.find((n) => n.nodeId === 'video').output.artifactId);
});

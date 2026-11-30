const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { initializeProject } = require('./project-store.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { PluginAgents } = require('./plugin-agents.cjs');
const { studioSource } = require('./plugin-studio.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
async function setup(
  t,
  modelFactory,
  sandbox = {
    run: async (entry, input) =>
      entry.tool ? { text: input.input.map((i) => i.text).join('\n'), report: 'fixture' } : { summary: '', runs: [] },
  },
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-agents-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = { ...(await initializeProject(path.join(root, 'project'))), sessionId: 'session' };
  const store = new PluginStore(path.join(root, 'plugins'));
  const source = studioSource();
  const host = new PluginHost({ store, sandbox });
  host.open(project);
  const draft = await host.draft(source.manifest, source.files);
  assert.equal(draft.plugin.test.passed, draft.plugin.test.total);
  host.manage('install', 'session', source.manifest.id, source.manifest.version);
  const service = new PluginAgents({ host, modelFactory });
  t.after(() => host.close());
  return { host, service, project };
}
test('plugin writer uses native transactional tools and undo; reviewer has no write tool', async (t) => {
  const seen = [];
  const { host, service, project } = await setup(t, () => ({
    model: 'fixture',
    async converse({ tools }) {
      seen.push(tools.map((t) => t.name));
      if (tools.some((t) => t.name === 'script_edit')) {
        const script = readWorkspace(project).script;
        await tools
          .find((t) => t.name === 'script_edit')
          .execute({ edits: [{ find: script, replace: '场景：夜。角色决定出发。' }] });
      }
      return { reply: '完成' };
    },
  }));
  const before = readWorkspace(project).script;
  const writer = service.catalog('session').find((e) => e.id.endsWith('/agent/writer'));
  const started = service.start('session', writer.handle, { task: '改写剧本' });
  const run = await service.wait(started.id);
  assert.equal(run.status, 'completed', run.error);
  assert.equal(readWorkspace(project).script, '场景：夜。角色决定出发。');
  assert.equal(run.output.changes.length, 1);
  service.undo('session', run.id);
  assert.equal(readWorkspace(project).script, before);
  const reviewer = service.catalog('session').find((e) => e.id.endsWith('/agent/reviewer'));
  await service.wait(service.start('session', reviewer.handle, { task: '审查' }).id);
  assert.ok(!seen[1].includes('script_edit'));
});
test('stopping or unloading aborts a model and refuses a late tool write', async (t) => {
  let late, startedResolve;
  const ready = new Promise((r) => (startedResolve = r));
  const { host, service, project } = await setup(t, () => ({
    model: 'fixture',
    async converse({ tools, signal }) {
      late = () =>
        tools
          .find((t) => t.name === 'script_edit')
          .execute({ edits: [{ find: readWorkspace(project).script, replace: '不能写入' }] });
      startedResolve();
      await new Promise((r) => signal.addEventListener('abort', r, { once: true }));
      return { reply: 'late' };
    },
  }));
  const entry = service.catalog('session')[0];
  const initial = readWorkspace(project).script;
  const started = service.start('session', entry.handle, { task: '等待' });
  await ready;
  host.manage('disable', 'session', 'local.screenwriter-studio');
  const run = await service.wait(started.id);
  assert.equal(run.status, 'stopped');
  await assert.rejects(late, /停止|失效/);
  assert.equal(readWorkspace(project).script, initial);
});
test('driver shares one thread with bounded sequential children and captures results', async (t) => {
  const { service, project } = await setup(
    t,
    () => ({
      model: 'fixture',
      async converse() {
        return { reply: '审稿建议' };
      },
    }),
    {
      async run(entry, input, project, canvas, { request }) {
        if (entry.tool) return { text: input.input.map((i) => i.text).join('\n'), report: 'fixture' };
        const a = await request('agent.run', { name: 'reviewer', task: '审稿' });
        await assert.rejects(request('agent.run', { name: 'unknown', task: '越权' }), /声明/);
        return { summary: a.result, runs: [a.runId] };
      },
    },
  );
  const driver = service.catalog('session').find((e) => e.kind === 'driver');
  const root = service.start('session', driver.handle, { task: '合作' });
  const run = await service.wait(root.id);
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.output.children.length, 1);
  const children = service.runs('session').filter((r) => r.parentRunId === root.id);
  assert.equal(children.length, 1);
  assert.equal(children[0].threadId, run.threadId);
});
test('reported usage is summed across model calls and tool-call budget prevents late edits', async (t) => {
  const f = await setup(t, () => ({
    model: 'fixture',
    async converse({ tools, onUsage, maxSteps }) {
      assert.equal(maxSteps, 6);
      onUsage({ requests: 1, inputTokens: 7, outputTokens: 3, totalTokens: 10 });
      onUsage({ requests: 1, inputTokens: 5, outputTokens: 2, totalTokens: 7 });
      const read = tools.find((tool) => tool.name === 'script_read');
      for (let i = 0; i < 6; i++) await read.execute({ start: 0, length: 100 });
      await assert.rejects(read.execute({ start: 0, length: 100 }), /预算/);
      return { reply: '预算内完成' };
    },
  }));
  const reviewer = f.service.catalog('session').find((e) => e.id.endsWith('/agent/reviewer'));
  const run = await f.service.wait(f.service.start('session', reviewer.handle, { task: '检查预算' }).id);
  assert.equal(run.status, 'completed', run.error);
  assert.equal(run.output.modelUsage.totalTokens, 17);
  assert.equal(run.output.modelUsage.requests, 2);
});

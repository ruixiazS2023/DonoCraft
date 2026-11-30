const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { initializeProject } = require('./project-store.cjs'),
  { PluginStore } = require('./plugin-store.cjs'),
  { PluginHost } = require('./plugin-host.cjs'),
  { PluginSharing, exportBundle, hash, verifyBundle } = require('./plugin-sharing.cjs'),
  { studioSource, compositionSource, installStudioComposition } = require('./plugin-studio.cjs'),
  { PluginViews } = require('./plugin-views.cjs');
async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-sharing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sandbox = {
    async run(entry, input) {
      return { text: input.input.map((i) => i.text).join('\n'), report: 'fixture' };
    },
  };
  const create = async (name) => {
    const project = { ...(await initializeProject(path.join(root, name))), sessionId: name };
    const host = new PluginHost({ store: new PluginStore(path.join(root, name + '-packages')), sandbox });
    host.open(project);
    t.after(() => host.close());
    return { project, host };
  };
  return { root, create, ...(await create('original')) };
}
test('explicit dependency activation and updates revoke dependent handles; project documents survive disable', async (t) => {
  const f = await setup(t);
  await installStudioComposition(f.host, 'original');
  const workspace = f.host.registry.list('workspace').find((e) => e.pluginId === 'local.studio-layouts'),
    controller = f.host.instances.get('local.studio-layouts').controller;
  const views = new PluginViews({ host: f.host, root: path.join(f.root, 'profile'), confirmClose: async () => 'keep' }),
    entry = f.host.registry.list('view').find((e) => e.view.name === 'notebook');
  const doc = views.open('original', entry.handle);
  views.request('original', doc.id, 'view.stage', { text: '保留原作品' });
  f.host.manage('disable', 'original', 'local.screenwriter-studio');
  assert.equal(controller.signal.aborted, true);
  assert.throws(() => f.host.current(workspace.handle, 'original'), /停用/);
  assert.match(f.host.list('original').find((p) => p.id === 'local.studio-layouts').activationError, /依赖/);
  f.host.manage('enable', 'original', 'local.screenwriter-studio', studioSource().manifest.version);
  assert.notEqual(
    f.host.registry.list('workspace').find((e) => e.pluginId === 'local.studio-layouts').handle,
    workspace.handle,
  );
  const recovered = views.open('original', f.host.registry.list('view').find((e) => e.view.name === 'notebook').handle);
  assert.equal(recovered.state.text, '保留原作品');
  const before = f.host.instances.get('local.studio-layouts').controller,
    src = studioSource();
  src.manifest.version = '0.6.1';
  await f.host.draft(src.manifest, src.files);
  f.host.manage('install', 'original', src.manifest.id, '0.6.1');
  assert.equal(before.signal.aborted, true);
});
test('portable bundle tests/imports complete workspace in a clean profile; forks preserve original and local grants stay absent', async (t) => {
  const f = await setup(t);
  await installStudioComposition(f.host, 'original');
  const sharing = new PluginSharing({ host: f.host }),
    bundle = exportBundle(f.host, 'local.studio-layouts', '0.1.0');
  assert.equal(bundle.packages.length, 2);
  assert.ok(!JSON.stringify(bundle).includes(f.project.rootPath));
  for (const pkg of bundle.packages) assert.deepEqual(Object.keys(pkg).sort(), ['files', 'manifest', 'sha256']);
  const fresh = await f.create('clean');
  await new PluginSharing({ host: fresh.host }).import(bundle, 'clean');
  assert.equal(fresh.host.registry.list('agent').length, 2);
  assert.equal(fresh.host.registry.list('driver').length, 1);
  assert.equal(fresh.host.registry.list('node').length, 3);
  assert.ok(fresh.host.registry.list('workspace').some((e) => e.pluginId === 'local.studio-layouts'));
  const { PluginLocal } = require('./plugin-local.cjs'),
    local = new PluginLocal({ host: fresh.host, root: path.join(f.root, 'fresh-bindings') });
  assert.ok(local.catalog('clean').every((task) => task.binding === null));
  const { PluginAgents } = require('./plugin-agents.cjs'),
    agents = new PluginAgents({
      host: fresh.host,
      modelFactory: () => ({
        model: 'fixture',
        async converse() {
          return { reply: '干净配置中的审稿' };
        },
      }),
    });
  const agent = fresh.host.registry.list('agent').find((e) => e.agent.name === 'reviewer');
  const run = await agents.wait(agents.start('clean', agent.handle, { task: '审稿' }).id);
  assert.equal(run.status, 'completed');
  const source = studioSource();
  const fork = await sharing.fork(source.manifest.id, source.manifest.version, 'local.personal-studio', '个人工作室');
  assert.equal(fork.plugin.status, 'tested');
  assert.equal(f.host.store.source(source.manifest.id, source.manifest.version).manifest.id, source.manifest.id);
  assert.deepEqual(f.host.store.source('local.personal-studio', '0.1.0').manifest.forkOf, {
    id: source.manifest.id,
    version: source.manifest.version,
  });
  await assert.rejects(
    sharing.fork(source.manifest.id, source.manifest.version, 'local.personal-studio', '覆盖'),
    /已存在/,
  );
});
test('tampered/missing/cyclic bundles and immutable collisions never activate a partial project', async (t) => {
  const f = await setup(t);
  await installStudioComposition(f.host, 'original');
  const bundle = exportBundle(f.host, 'local.studio-layouts', '0.1.0'),
    fresh = await f.create('empty'),
    sharing = new PluginSharing({ host: fresh.host });
  const tampered = structuredClone(bundle);
  tampered.packages[0].files['index.js'] += '\n// tamper';
  await assert.rejects(sharing.import(tampered, 'empty'), /哈希/);
  assert.equal(fresh.host.instances.size, 0);
  const missing = structuredClone(bundle);
  missing.packages = missing.packages.filter((p) => p.manifest.id === 'local.studio-layouts');
  assert.throws(() => verifyBundle(missing), /依赖/);
  const cyclic = structuredClone(bundle),
    studio = cyclic.packages.find((p) => p.manifest.id === 'local.screenwriter-studio');
  studio.manifest.dependencies = { 'local.studio-layouts': '^0.1.0' };
  studio.sha256 = hash({ manifest: studio.manifest, files: studio.files });
  assert.throws(() => verifyBundle(cyclic), /循环/);
  await sharing.import(bundle, 'empty');
  const before = fresh.host.registry.list('view')[0].handle,
    conflict = structuredClone(bundle),
    pkg = conflict.packages.find((p) => p.manifest.id === 'local.screenwriter-studio');
  pkg.files['studio.css'] += '\nbody{color:red}';
  pkg.sha256 = hash({ manifest: pkg.manifest, files: pkg.files });
  await assert.rejects(sharing.import(conflict, 'empty'), /同版本/);
  assert.equal(fresh.host.registry.list('view')[0].handle, before);
});

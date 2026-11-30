const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost, projectKey } = require('./plugin-host.cjs');
const { PluginRegistry } = require('./plugin-registry.cjs');
const { draftPlugin } = require('./plugin-draft.cjs');
const { initializeProject, workflowState } = require('./project-store.cjs');
const { editAgentCanvas } = require('./canvas-store.cjs');
const { dialoguePlugin, canvasLayoutPlugin } = require('./plugin-smoke-fixtures.cjs');
const { parseManifest } = require('./plugin-manifest.cjs');
const sandbox = { async run(entry, input, project, canvas, options) {
  const handlers = new Map();
  vm.runInNewContext(entry.code, { donocraft: {
    tool: (name, handler) => handlers.set(name, handler), command: (name, handler) => handlers.set(name, handler),
    request: async (method, args = {}) => options.request(method, args),
  } });
  const item = entry.tool || entry.command;
  return JSON.parse(JSON.stringify(await handlers.get(item.name)(input, entry.command ? { project, canvas } : project)));
} };
async function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-plugin-host-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const a = { ...await initializeProject(path.join(root, 'a')), sessionId: 'session-a' };
  const b = { ...await initializeProject(path.join(root, 'b')), sessionId: 'session-b' };
  const store = new PluginStore(path.join(root, 'plugins'));
  const host = new PluginHost({ store, sandbox });
  host.open(a);
  t.after(() => host.close());
  return { root, a, b, store, host };
}
async function install(host, plugin, sessionId = 'session-a') {
  await host.draft(plugin.manifest, { [plugin.manifest.entry]: plugin.code, ...(plugin.files || {}) });
  return host.manage('install', sessionId, plugin.manifest.id, plugin.manifest.version);
}

test('global packages, per-project enablement and namespaced contributions survive reopening', async t => {
  const { a, b, store, host } = await fixture(t);
  await install(host, dialoguePlugin());
  const other = dialoguePlugin(); other.manifest.id = 'local.other-check';
  await install(host, other);
  const tools = host.tools(a);
  assert.equal(tools.length, 2);
  assert.equal(new Set(tools.map(entry => entry.modelName)).size, 2);
  for (const entry of tools) assert.equal(host.registry.resolve(entry.handle).id, entry.id);
  host.open(b);
  assert.equal(host.list(b.sessionId).length, 2);
  assert.equal(host.tools(b).length, 0);
  host.manage('enable', b.sessionId, other.manifest.id, '0.1.0');
  assert.equal(host.tools(b).length, 1);
  await assert.rejects(host.run(tools[0], { maxCharacters: 10 }, a), /项目范围/);
  assert.throws(() => host.commands(a.sessionId), /会话已失效/);
  host.open({ ...a, sessionId: 'reopened-a' });
  assert.equal(host.tools(a).length, 2);
  await assert.rejects(host.run(tools[0], { maxCharacters: 10 }, a), /会话已失效/);
  const reopened = new PluginStore(store.root);
  assert.equal(reopened.enabledTools(projectKey(a)).length, 2);
  assert.equal(reopened.enabledTools(projectKey(b)).length, 1);
  host.close();
  assert.throws(() => host.manage('enable', null, other.manifest.id, '0.1.0'), /先打开项目/);
  host.manage('remove', null, other.manifest.id);
  assert.equal(host.list().some(plugin => plugin.id === other.manifest.id), false);
});

test('package resources are tested, immutable and available only through declared capabilities', async t => {
  const { a, store, host } = await fixture(t);
  const plugin = dialoguePlugin();
  plugin.manifest.resources = ['data/limit.json'];
  plugin.files = { 'data/limit.json': '{"limit":10}' };
  plugin.code = `donocraft.tool('dialogue_length_check', async () => {
    const data = JSON.parse(await donocraft.request('package.read', {path:'data/limit.json'}));
    const project = await donocraft.request('project.read', {});
    return { checked: project.shots.length, limit: data.limit, long: [] };
  });`;
  await install(host, plugin);
  const [entry] = host.tools(a);
  assert.equal((await host.run(entry, { maxCharacters: 10 }, a)).limit, 10);
  assert.throws(() => host.request(entry, 'canvas.read', {}, {}, {}, new AbortController().signal), /没有这项/);
  assert.throws(() => host.request(entry, 'package.read', { path: '../state.json' }, {}, {}, new AbortController().signal), /未声明/);
  assert.throws(() => host.request(entry, 'project.read', { sessionId: 'session-b' }, {}, {}, new AbortController().signal));
  fs.writeFileSync(path.join(store.dir(plugin.manifest.id, '0.1.0'), 'data/limit.json'), '{"limit":999}');
  assert.equal(host.tools(a).length, 0, 'any changed resource unloads the package');
  await assert.rejects(host.run(entry, { maxCharacters: 10 }, a), /已停用/);
});

test('command previews use the same registry, record actual effects and remain atomic/undoable', async t => {
  const { a, host } = await fixture(t);
  await install(host, canvasLayoutPlugin());
  const [command] = host.commands(a.sessionId);
  assert.equal(command.effect, 'write');
  const before = workflowState(a);
  const proposal = await host.preview(a.sessionId, command.id, {});
  assert.deepEqual(workflowState(a), before);
  host.apply(a.sessionId, proposal.proposalId);
  assert.deepEqual(workflowState(a), proposal.after);
  host.undo(a.sessionId, proposal.proposalId);
  assert.deepEqual(workflowState(a), before);
  const stale = await host.preview(a.sessionId, command.id, {});
  host.manage('disable', a.sessionId, command.pluginId);
  assert.throws(() => host.apply(a.sessionId, stale.proposalId), /预览已失效/);
});

test('disable and project switching cancel in-flight calls even if a backend returns a late result', async t => {
  const { a, b, host } = await fixture(t);
  await install(host, dialoguePlugin());
  for (const action of ['disable', 'switch', 'remove-cleanup-failure']) {
    host.open(a);
    host.manage('enable', a.sessionId, 'local.dialogue-check', '0.1.0');
    const [entry] = host.tools(a);
    let release, callSignal;
    host.sandbox = { run: async (_entry, _input, _snapshot, _canvas, options) => {
      callSignal = options.signal;
      return new Promise(resolve => { release = resolve; });
    } };
    const pending = host.run(entry, { maxCharacters: 10 }, a);
    if (action === 'disable') host.manage('disable', a.sessionId, entry.pluginId);
    else if (action === 'switch') host.open(b);
    else {
      const remove = host.store.remove.bind(host.store);
      host.store.remove = id => { remove(id); throw new Error('文件清理失败'); };
      assert.throws(() => host.manage('remove', a.sessionId, entry.pluginId), /文件清理失败/);
    }
    assert.equal(callSignal.aborted, true);
    release({ checked: 0, limit: 10, long: [] });
    await assert.rejects(pending, /已停止/);
    assert.equal(host.registry.list('tool').length, 0);
  }
});

test('a canvas changed while a plugin was running cannot acquire a misleading fresh preview', async t => {
  const { a, host } = await fixture(t);
  await install(host, canvasLayoutPlugin());
  const [command] = host.commands(a.sessionId);
  host.sandbox = { run: async () => {
    editAgentCanvas(a, { operations: [{ action: 'update_node', id: 'image-1', shot: null, referenceVersionId: null,
      unbindShot: false, label: null, meta: null, x: 900, y: 800 }], note: null });
    return { operations: [{ action: 'move_node', id: 'image-1', x: 0, y: 0 }] };
  } };
  await assert.rejects(host.preview(a.sessionId, command.id, {}), /画布在命令运行前后发生了变化/);
  assert.equal(host.proposals.size, 0);
  assert.equal(workflowState(a).nodes[0].position.x, 900);
});

test('registration is atomic and disposal does not remove a newer instance', () => {
  const registry = new PluginRegistry();
  const fixture = dialoguePlugin();
  const manifest = parseManifest(fixture.manifest);
  const instance = { pluginId: manifest.id, version: manifest.version, instanceId: 'one', sessionId: 'a' };
  const dispose = registry.register(instance, { manifest });
  const bad = { ...manifest, tools: [{ ...manifest.tools[0], name: 'new_tool' }, manifest.tools[0]] };
  assert.throws(() => registry.register(instance, { manifest: bad }), /重复注册/);
  assert.equal(registry.entries.size, 1);
  dispose();
  registry.register({ ...instance, instanceId: 'two' }, { manifest });
  dispose();
  assert.equal(registry.list('tool')[0].instanceId, 'two');
});

test('package path lists reject escapes, reserved files, old format and unsupported host APIs', async t => {
  const { host } = await fixture(t);
  const { manifest, code } = dialoguePlugin();
  for (const changes of [{ format: 1 }, { api: '^9.0.0' }, { resources: ['manifest.json'] }, { resources: ['../x'] }, { resources: ['index.js'] }]) {
    await assert.rejects(host.draft({ ...manifest, ...changes }, { 'index.js': code }));
  }
  await assert.rejects(host.draft(manifest, { 'index.js': code, 'extra.txt': 'undeclared' }), /清单一致/);
  await assert.rejects(draftPlugin({ store: host.store, sandbox }, manifest, code), /files 必须/);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PluginStore, PluginStoreError } = require('./plugin-store.cjs');
const { dialoguePlugin } = require('./plugin-smoke-fixtures.cjs');

const ID = 'local.dialogue-check';
const passed = [{ tool: 'dialogue_length_check', passed: true }];
const record = (plugins, id, version, results) => plugins.recordTest(id, version, results, plugins.load(id, version).hashes);
function store(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-plugins-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, plugins: new PluginStore(path.join(root, 'plugins')) };
}
function installed(plugins, version) {
  const { manifest, code } = dialoguePlugin(version);
  plugins.saveDraft(manifest, { 'index.js': code });
  record(plugins, ID, version, passed);
  return plugins.install(ID, version, 'project-a');
}

test('a draft is tested, installed on request and then gives the Agent its tools', (t) => {
  const { root, plugins } = store(t);
  const { manifest, code } = dialoguePlugin();
  const draft = plugins.saveDraft(manifest, { 'index.js': code });
  assert.deepEqual([draft.status, draft.enabled, draft.tools], ['draft', false, [{ name: 'plugin_3757cb4eabd20fd5_dialogue_length_check', title: '检查对白长度', permissions: ['project.read'] }]]);
  assert.deepEqual(plugins.enabledTools('project-a'), []);
  assert.throws(() => plugins.install(ID, '0.1.0', 'project-a'), /还没有测试/);

  const tested = record(plugins, ID, '0.1.0', [{ tool: 'dialogue_length_check', passed: true, output: { secret: 'x' } }]);
  assert.deepEqual([tested.status, tested.test.passed, tested.test.total], ['tested', 1, 1]);
  assert.ok(!JSON.stringify(tested.test).includes('secret'), 'plugin output is not stored');
  assert.throws(() => plugins.recordTest(ID, '0.1.0', passed), /已经测试过了/);

  const done = plugins.install(ID, '0.1.0', 'project-a');
  assert.deepEqual([done.status, done.enabled], ['installed', true]);
  const [tool] = plugins.enabledTools('project-a');
  assert.deepEqual([tool.pluginId, tool.version, tool.tool.name, tool.code], [ID, '0.1.0', 'dialogue_length_check', code]);
  assert.ok(!JSON.stringify(plugins.list('project-a')).includes('donocraft.tool'), 'the list carries no code');

  const reopened = new PluginStore(path.join(root, 'plugins'));
  assert.equal(reopened.list('project-a')[0].enabledVersion, '0.1.0');
  assert.equal(fs.statSync(path.join(root, 'plugins', 'state.json')).mode & 0o777, 0o600);
});

test('a failed test cannot be installed; a rejected draft cannot either', (t) => {
  const { plugins } = store(t);
  const { manifest, code } = dialoguePlugin();
  plugins.saveDraft(manifest, { 'index.js': code });
  const failed = record(plugins, ID, '0.1.0', [{ tool: 'dialogue_length_check', passed: false, error: `  超出\n上限${'x'.repeat(300)}` }]);
  assert.equal(failed.status, 'test_failed');
  assert.equal(failed.test.results[0].error.length, 200);
  assert.throws(() => plugins.install(ID, '0.1.0', 'project-a'), /没有通过测试/);
  assert.equal(plugins.reject(ID, '0.1.0').status, 'rejected');
  assert.throws(() => plugins.install(ID, '0.1.0', 'project-a'), /已经放弃/);
  assert.throws(() => plugins.reject(ID, '0.1.0'), /已经放弃/);
});

test('files changed after the test are refused on install, on enable and when tools are loaded', (t) => {
  const { root, plugins } = store(t);
  const { manifest, code } = dialoguePlugin();
  plugins.saveDraft(manifest, { 'index.js': code });
  record(plugins, ID, '0.1.0', passed);
  const file = path.join(root, 'plugins', ID, '0.1.0', 'index.js');
  fs.writeFileSync(file, `${code}\n// changed`);
  assert.throws(() => plugins.install(ID, '0.1.0', 'project-a'), /测试之后被改过/);

  fs.writeFileSync(file, code);
  plugins.install(ID, '0.1.0', 'project-a');
  fs.writeFileSync(file, `${code}\n// changed`);
  assert.deepEqual(plugins.enabledTools('project-a'), [], 'a changed plugin is left out');
  plugins.disable(ID, 'project-a');
  assert.throws(() => plugins.enable(ID, '0.1.0', 'project-a'), /测试之后被改过/);
});

test('versions only go up; disable, enable and rollback move the enabled version', (t) => {
  const { plugins } = store(t);
  installed(plugins, '0.1.0');
  const { manifest, code } = dialoguePlugin('0.1.0');
  assert.throws(() => plugins.saveDraft(manifest, { 'index.js': code }), /新版本号要比它高/);
  const upgrade = installed(plugins, '0.2.0');
  assert.equal(upgrade.previous, '0.1.0');
  assert.equal(plugins.enabledTools('project-a')[0].version, '0.2.0');

  assert.equal(plugins.rollback(ID, 'project-a').version, '0.1.0');
  assert.equal(plugins.enabledTools('project-a')[0].version, '0.1.0');
  assert.throws(() => plugins.rollback(ID, 'project-a'), /没有更早的已安装版本/);
  assert.deepEqual(plugins.summary(ID, 'project-a').versions.map((entry) => [entry.version, entry.status, entry.enabled]), [['0.2.0', 'installed', false], ['0.1.0', 'installed', true]]);

  assert.equal(plugins.disable(ID, 'project-a').enabledVersion, null);
  assert.deepEqual(plugins.enabledTools('project-a'), []);
  assert.throws(() => plugins.disable(ID, 'project-a'), /没有启用/);
  assert.throws(() => plugins.rollback(ID, 'project-a'), /没有启用/);
  plugins.enable(ID, '0.2.0', 'project-a');
  assert.equal(plugins.enabledTools('project-a')[0].version, '0.2.0');
  assert.throws(() => plugins.reject(ID, '0.2.0'), /已安装的版本不能放弃/);
});

test('two enabled plugins may use the same local tool name; aliases differ and removing deletes only that package', (t) => {
  const { root, plugins } = store(t);
  installed(plugins, '0.1.0');
  const other = dialoguePlugin();
  other.manifest.id = 'local.other-check';
  plugins.saveDraft(other.manifest, { 'index.js': other.code });
  record(plugins, other.manifest.id, '0.1.0', passed);
  plugins.install(other.manifest.id, '0.1.0', 'project-a');
  const tools = plugins.list('project-a').map(plugin => plugin.versions[0].tools[0].name);
  assert.equal(new Set(tools).size, 2);
  assert.equal(plugins.enabledTools('project-a').length, 2);
  assert.equal(plugins.enabledTools('project-b').length, 0);
  plugins.enable(ID, '0.1.0', 'project-b');
  plugins.disable(ID, 'project-a');
  assert.equal(plugins.enabledTools('project-b').length, 1);
  plugins.remove(ID);
  assert.ok(!fs.existsSync(path.join(root, 'plugins', ID)));
  assert.deepEqual(plugins.list().map(plugin => plugin.id), ['local.other-check']);
  assert.equal(plugins.enabledTools('project-b').length, 0);
});

test('bad ids, versions and manifests are refused before anything is written', (t) => {
  const { root, plugins } = store(t);
  for (const [id, version] of [['../escape', '0.1.0'], [ID, '../../x'], [ID, '1']]) assert.throws(() => plugins.install(id, version), PluginStoreError);
  const { manifest, code } = dialoguePlugin();
  assert.throws(() => plugins.saveDraft({ ...manifest, id: '../x' }, { 'index.js': code }), /反向域名/);
  assert.throws(() => plugins.saveDraft(manifest, { 'index.js': 'require("fs")' }), /没有 require/);
  assert.ok(!fs.existsSync(path.join(root, 'plugins')));
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { draftPlugin, FIXTURE_PROJECT } = require('./plugin-draft.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginRunError } = require('./plugin-sandbox.cjs');
const { dialoguePlugin, canvasLayoutPlugin } = require('./plugin-smoke-fixtures.cjs');

function store(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-plugin-draft-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new PluginStore(path.join(root, 'plugins'));
}
// Stands in for the sandbox window: runs the code in a fresh context with only donocraft.tool, and records what it
// was given.
function vmSandbox(given = []) {
  return {
    run: async (entry, input, project, canvas) => {
      const contribution = entry.tool || entry.command;
      given.push({ tool: contribution.name, project, canvas });
      const handlers = new Map();
      vm.runInNewContext(entry.code, { donocraft: {
        tool: (name, handler) => handlers.set(name, handler), command: (name, handler) => handlers.set(name, handler),
      } });
      const handler = handlers.get(contribution.name);
      return entry.command
        ? handler(input, { project: entry.command.permissions.includes('project.read') ? project : null, canvas })
        : handler(input, entry.tool.permissions.includes('project.read') ? project : null);
    },
  };
}

test('a draft is tested on the sample project and marked tested; nothing is installed', async (t) => {
  const plugins = store(t);
  const given = [];
  const { manifest, code } = dialoguePlugin();
  const { plugin, examples } = await draftPlugin({ store: plugins, sandbox: vmSandbox(given) }, manifest, { 'index.js': code });
  assert.deepEqual([plugin.status, plugin.enabled, plugin.test.passed, plugin.test.total], ['tested', false, 1, 1]);
  assert.deepEqual(examples, [{ example: 0, tool: 'dialogue_length_check', passed: true, error: null }]);
  assert.equal(given[0].project, FIXTURE_PROJECT, 'the sample project, never the user\'s');
  assert.deepEqual(plugins.enabledTools(), []);
});

test('a command-only draft is tested with the fixture canvas', async (t) => {
  const plugins = store(t);
  const given = [];
  const { manifest, code } = canvasLayoutPlugin();
  const { plugin, examples } = await draftPlugin({ store: plugins, sandbox: vmSandbox(given) }, manifest, { 'index.js': code });
  assert.deepEqual([plugin.status, plugin.enabled, plugin.test.passed, plugin.test.total], ['tested', false, 1, 1]);
  assert.deepEqual(examples[0], { example: 0, tool: 'organize_canvas', passed: true, error: null });
  assert.equal(given[0].canvas.nodes.length, 2);
});

test('the sample project is frozen and has dialogue a check can find', async () => {
  assert.ok(Object.isFrozen(FIXTURE_PROJECT) && Object.isFrozen(FIXTURE_PROJECT.shots[0]) && Object.isFrozen(FIXTURE_PROJECT.shots[0].scriptRange));
  const { code } = dialoguePlugin();
  const handlers = new Map();
  vm.runInNewContext(code, { donocraft: { tool: (name, handler) => handlers.set(name, handler) } });
  const output = handlers.get('dialogue_length_check')({ maxCharacters: 15 }, FIXTURE_PROJECT);
  assert.deepEqual([output.checked, output.long.length], [5, 3], 'some lines are long, some are not');
  for (const shot of FIXTURE_PROJECT.shots.filter((item) => item.scriptRange)) {
    assert.ok(FIXTURE_PROJECT.script.slice(shot.scriptRange.start, shot.scriptRange.end).includes('：'));
  }
});

test('a mismatch or a failed run marks the draft test_failed; the model sees a preview that is not stored', async (t) => {
  const plugins = store(t);
  const { manifest, code } = dialoguePlugin();
  const mismatch = { ...manifest, examples: [{ tool: 'dialogue_length_check', input: { maxCharacters: 10 }, expect: { limit: 11 } }, { tool: 'dialogue_length_check', input: { maxCharacters: 12 } }] };
  const first = await draftPlugin({ store: plugins, sandbox: vmSandbox() }, mismatch, { 'index.js': code });
  assert.deepEqual([first.plugin.status, first.plugin.test.passed, first.plugin.test.total], ['test_failed', 1, 2]);
  assert.equal(first.examples[0].error, '结果和 expect 不一致');
  assert.match(first.examples[0].actual, /"limit":10/);
  assert.ok(!JSON.stringify(plugins.list()).includes('"limit"'), 'the preview stays out of the store');

  const failing = { run: async () => { throw new PluginRunError('插件运行超过 10 秒，已停止'); } };
  const second = await draftPlugin({ store: plugins, sandbox: failing }, { ...manifest, version: '0.2.0' }, { 'index.js': code });
  assert.deepEqual([second.plugin.status, second.plugin.previous, second.examples[0].error], ['test_failed', '0.1.0', '插件运行超过 10 秒，已停止']);
  assert.equal(second.plugin.test.results[0].error, '插件运行超过 10 秒，已停止');
  await assert.rejects(draftPlugin({ store: plugins, sandbox: vmSandbox() }, { ...manifest, version: '0.2.0' }, { 'index.js': code }), /版本/);
});

test('a draft cannot record a passing test for files changed while the sandbox was running', async (t) => {
  const plugins = store(t);
  const { manifest, code } = dialoguePlugin();
  const sandbox = vmSandbox();
  await assert.rejects(draftPlugin({ store: plugins, sandbox: {
    run: async (entry, input, project) => {
      const output = await sandbox.run(entry, input, project);
      fs.writeFileSync(path.join(plugins.dir(manifest.id, manifest.version), 'index.js'), code.replace('input.maxCharacters || 20', '777'));
      return output;
    },
  } }, manifest, { 'index.js': code }), /测试期间被改过/);
  assert.equal(plugins.summary(manifest.id).versions[0].status, 'draft');
  assert.throws(() => plugins.install(manifest.id, manifest.version), /还没有测试/);
});

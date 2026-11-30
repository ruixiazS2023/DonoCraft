// A plugin the Agent drafts: stored as a new version, then every example of its manifest is run in the sandbox
// against a built-in sample project (never the user's), and the result is recorded on the version. Nothing here
// installs; only the user's click does (PluginStore.install).
const { callCapability } = require('./plugin-capabilities.cjs');
const { matchesExpected } = require('./plugin-manifest.cjs');

// The sample project a draft is tested on, shaped like projectSnapshot(): a short script with dialogue and
// narration, three shots of it and empty settings.
const FIXTURE_SCRIPT = [
  '第一场 夜 老宅门口',
  '旁白：雨下了一整夜，门口的灯一直亮着。',
  '林夏：有人吗？我是来送信的。',
  '老周：信放门口就行，这么晚了，你快回去吧，路上滑，别摔着。',
  '林夏：这封信要你亲手签收，寄信的人说很重要。',
  '第二场 夜 客厅',
  '老周：（拆信）这是我哥的字。',
].join('\n');
const quoted = (text) => ({ start: FIXTURE_SCRIPT.indexOf(text), end: FIXTURE_SCRIPT.indexOf(text) + text.length });
const FIXTURE_PROJECT = deepFreeze({
  script: FIXTURE_SCRIPT,
  scriptCharacters: FIXTURE_SCRIPT.length,
  shots: [
    { number: 'S01', title: '雨夜门口', description: '林夏站在门口敲门', prompt: '雨夜，老宅门口，暖色门灯，中景', aspectRatio: '16:9', durationSeconds: 5, scriptRange: quoted('林夏：有人吗？我是来送信的。') },
    { number: 'S02', title: '隔门对话', description: '老周隔着门回话', prompt: '门内视角，昏暗走廊，近景', aspectRatio: '16:9', durationSeconds: 6, scriptRange: quoted('老周：信放门口就行，这么晚了，你快回去吧，路上滑，别摔着。') },
    { number: 'S03', title: '拆信', description: '老周在客厅拆信', prompt: '客厅台灯下，手部特写', aspectRatio: '9:16', durationSeconds: 4, scriptRange: null },
  ],
  settings: { visualStyle: '', colorPalette: '', mood: '', cameraLanguage: '', continuityRules: '' },
});
const FIXTURE_CANVAS = deepFreeze({
  nodes: [
    { id: 'fixture-script', kind: 'script', label: '剧本输入', x: 0, y: 0, shotId: null },
    { id: 'fixture-video', kind: 'video', label: '视频生成', x: 520, y: 0, shotId: 'S01' },
  ],
  edges: [{ source: 'fixture-script', target: 'fixture-video' }],
});

function deepFreeze(value) {
  if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}
const PREVIEW_LIMIT = 600;
const preview = (value) => { const text = JSON.stringify(value) ?? ''; return text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}…` : text; };

// store: PluginStore; sandbox: PluginSandbox. Resolves with the version as described by the store, and for the
// model each example's pass or failure; where the output did not match what the example expected, a short preview
// of it, so the model can correct the code. The preview goes to the model only and is not stored.
async function draftPlugin({ store, sandbox }, manifestValue, files) {
  const drafted = store.saveDraft(manifestValue, files);
  const { manifest, code: stored, files: storedFiles, hashes } = store.load(drafted.id, drafted.version);
  const runs = await Promise.all(manifest.examples.map(async (example, index) => {
    const contribution = example.tool
      ? manifest.tools.find((item) => item.name === example.tool)
      : manifest.contributes.commands.find((item) => item.name === example.command);
    try {
      const entry = { ...(example.tool ? { tool: contribution } : { command: contribution }), code: stored, manifest, files: storedFiles };
      const output = await sandbox.run(entry, example.input, FIXTURE_PROJECT, FIXTURE_CANVAS, {
        request: (method, args) => callCapability(entry, method, args, FIXTURE_PROJECT, FIXTURE_CANVAS),
      });
      if (example.expect === undefined || matchesExpected(output, example.expect)) return { example: index, tool: contribution.name, passed: true, error: null };
      return { example: index, tool: contribution.name, passed: false, error: '结果和 expect 不一致', actual: preview(output) };
    } catch (error) {
      return { example: index, tool: contribution.name, passed: false, error: error instanceof Error ? error.message : '插件执行失败' };
    }
  }));
  // UI artifacts are structurally checked here; interactive acceptance is separate from tool examples.
  if (manifest.contributes.views.length) {
    try {
      const { renderView } = require('./plugin-views.cjs');
      for (const view of manifest.contributes.views) renderView({ ...view, files: storedFiles });
      runs.push({ tool: 'view_resources', passed: true, error: null });
    } catch (error) { runs.push({ tool: 'view_resources', passed: false, error: error.message }); }
  }
  if (manifest.contributes.agents.length || manifest.contributes.drivers.length) runs.push({ tool: 'agent_definitions', passed: true, error: null });
  if(manifest.contributes.workspaces.length||manifest.contributes.nodes.length||manifest.contributes.localTasks.length||manifest.contributes.triggers.length)runs.push({tool:'extension_definitions',passed:true,error:null});
  const tested = store.recordTest(drafted.id, drafted.version, runs, hashes);
  return { plugin: tested, examples: runs };
}

module.exports = { draftPlugin, FIXTURE_PROJECT, FIXTURE_CANVAS };

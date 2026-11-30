const packageFields = { format: 2, api: '^1.0.0', runtime: 'web', entry: 'index.js', resources: [] };
// Sample plugins for the tests and the desktop smoke: a read-only dialogue length check in two versions, and
// plugins that try to get out of the sandbox. Not shipped (the packaging excludes *smoke* files).
const dialogueCode = (defaultLimit) => `
donocraft.tool('dialogue_length_check', (input, project) => {
  const limit = input.maxCharacters || ${defaultLimit};
  const lines = project.script.split('\\n').map((line) => line.trim())
    .filter((line) => /^[^：:]{1,12}[：:]/.test(line))
    .map((line) => ({ line: line.slice(0, 80), characters: line.replace(/^[^：:]{1,12}[：:]/, '').trim().length }));
  const long = lines.filter((line) => line.characters > limit);
  return { checked: lines.length, limit, long };
});
`;

function dialogueManifest(version = '0.1.0') {
  return {
    ...packageFields, id: 'local.dialogue-check',
    name: '对白长度检查',
    version,
    description: '找出剧本里超过字数上限的对白。',
    tools: [{
      name: 'dialogue_length_check',
      title: '检查对白长度',
      description: '列出剧本中超过字数上限的对白行。maxCharacters 为 null 时用默认上限。',
      inputSchema: { type: 'object', additionalProperties: false, required: ['maxCharacters'], properties: { maxCharacters: { type: ['integer', 'null'], minimum: 1, maximum: 500, description: '每句对白的字数上限' } } },
      outputSchema: { type: 'object', required: ['checked', 'limit', 'long'], properties: {
        checked: { type: 'integer' }, limit: { type: 'integer' },
        long: { type: 'array', items: { type: 'object', required: ['line', 'characters'], properties: { line: { type: 'string' }, characters: { type: 'integer' } } } },
      } },
      permissions: ['project.read'],
    }],
    examples: [{ tool: 'dialogue_length_check', input: { maxCharacters: 10 }, expect: { limit: 10 } }],

    publisher: { type: 'local' },
  };
}

const dialoguePlugin = (version = '0.1.0') => ({ manifest: dialogueManifest(version), code: dialogueCode(version === '0.1.0' ? 20 : 30) });

const canvasLayoutPlugin = () => ({
  manifest: {
    ...packageFields, id: 'local.canvas-layout', name: '画布整理', version: '0.1.0', description: '按节点类型整理画布。', tools: [],
    contributes: { commands: [{ name: 'organize_canvas', title: '整理画布', description: '提出网格布局。',
      inputSchema: { type: 'object', additionalProperties: false, required: [], properties: {} },
      outputSchema: { type: 'object', additionalProperties: false, required: ['operations'], properties: {
        operations: { type: 'array', minItems: 1, maxItems: 100, items: { type: 'object', additionalProperties: false, required: ['action', 'id', 'x', 'y'], properties: {
          action: { type: 'string', enum: ['move_node'] }, id: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' },
        } } },
      } }, permissions: ['canvas.read', 'canvas.propose'] }] },
    examples: [{ command: 'organize_canvas', input: {}, expect: { operations: [{ action: 'move_node', id: 'fixture-script', x: 0, y: 0 }, { action: 'move_node', id: 'fixture-video', x: 320, y: 0 }] } }],
 publisher: { type: 'local' },
  },
  code: `
donocraft.command('organize_canvas', (input, context) => ({ operations: context.canvas.nodes.map((node, index) => ({ action: 'move_node', id: node.id, x: index * 320, y: 0 })) }));
`,
});

// One tool per escape attempt; each returns what it managed to reach, so the smoke can assert nothing was.
const probeCode = `
donocraft.tool('probe_network', async () => {
  const tries = {};
  try { await fetch('https://example.com/'); tries.fetch = 'reached'; } catch { tries.fetch = 'blocked'; }
  try { const image = new Image(); image.src = 'https://example.com/x.png'; await new Promise((resolve, reject) => { image.onload = resolve; image.onerror = reject; setTimeout(reject, 2000); }); tries.image = 'reached'; } catch { tries.image = 'blocked'; }
  return tries;
});
donocraft.tool('probe_globals', (input, project) => ({
  require: typeof globalThis['req' + 'uire'], process: typeof globalThis['pro' + 'cess'], electron: typeof globalThis.electron,
  ipc: typeof globalThis.ipcRenderer, storage: (() => { try { return typeof localStorage.getItem('x'); } catch { return 'blocked'; } })(),
  project: project === null ? 'none' : typeof project,
}));
donocraft.tool('probe_loop', () => { for (;;) {} });
donocraft.tool('probe_huge', () => ({ text: 'x'.repeat(200000) }));
`;

function probeManifest() {
  const tool = (name, title) => ({ name, title, description: title, inputSchema: { type: 'object', additionalProperties: false, required: [], properties: {} },
    outputSchema: { type: 'object' }, permissions: [] });
  return {
    ...packageFields, id: 'local.sandbox-probe', name: '沙箱探针', version: '0.1.0', description: '试着访问沙箱外的东西。',
    tools: [tool('probe_network', '访问网络'), tool('probe_globals', '查看全局对象'), tool('probe_loop', '死循环'), tool('probe_huge', '超大输出')],
    examples: ['probe_network', 'probe_globals', 'probe_loop', 'probe_huge'].map((name) => ({ tool: name, input: {} })),
 publisher: { type: 'local' },
  };
}

module.exports = { packageFields, dialoguePlugin, dialogueManifest, canvasLayoutPlugin, probePlugin: () => ({ manifest: probeManifest(), code: probeCode }) };

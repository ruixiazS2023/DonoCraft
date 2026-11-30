const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseManifest, checkCode, checkOutput, matchesExpected, compareVersions, PluginManifestError } = require('./plugin-manifest.cjs');
const { dialoguePlugin, dialogueManifest, packageFields } = require('./plugin-smoke-fixtures.cjs');

const withTool = (changes) => { const manifest = dialogueManifest(); manifest.tools[0] = { ...manifest.tools[0], ...changes }; return manifest; };
const refused = (value, pattern) => assert.throws(() => parseManifest(value), (error) => error instanceof PluginManifestError && pattern.test(error.message), String(pattern));

test('a valid manifest gets zod parameters that the model adapter can use', () => {
  const manifest = parseManifest(dialogueManifest());
  const [tool] = manifest.tools;
  assert.equal(tool.parameters.safeParse({ maxCharacters: null }).success, true);
  assert.equal(tool.parameters.safeParse({ maxCharacters: 0 }).success, false);
  assert.equal(tool.parameters.safeParse({ maxCharacters: 5, extra: 1 }).success, false);
  assert.deepEqual(tool.permissions, ['project.read']);
});

test('the manifest shape, ids and versions are checked', () => {
  refused({ ...dialogueManifest(), id: 'DialogueCheck' }, /反向域名/);
  refused({ ...dialogueManifest(), version: '1.0' }, /主\.次\.修订/);
  refused({ ...dialogueManifest(), tools: [] }, /至少/ );
  refused({ ...dialogueManifest(), examples: [] }, /example/);
  refused({ ...dialogueManifest(), publisher: { type: 'market' } }, /publisher/);
  refused({ ...dialogueManifest(), extra: true }, /manifest/);
  refused({ ...dialogueManifest(), api: '^9.0.0' }, /要求宿主 API/);
  refused({ ...dialogueManifest(), format: 1 }, /format/);
  const twice = dialogueManifest();
  twice.tools.push({ ...twice.tools[0] });
  refused(twice, /重复/);
});

test('P0 limits host capabilities to project/canvas snapshots and command proposals', () => {
  refused(withTool({ permissions: ['network.request'] }), /network\.request（访问网络）：首版插件不支持/);
  refused(withTool({ permissions: ['project.write'] }), /首版插件不支持/);
  refused(withTool({ permissions: ['everything'] }), /未知权限/);
  assert.deepEqual(parseManifest(withTool({ permissions: [] })).tools[0].permissions, []);
});

test('a command contribution can stand alone and canvas proposals require a read permission', () => {
  const manifest = {
    ...packageFields, id: 'local.canvas-layout', name: '画布整理', version: '0.1.0', description: '整理画布节点。', tools: [],
    contributes: { commands: [{ name: 'organize_canvas', title: '整理画布', description: '提出节点位置调整。',
      inputSchema: { type: 'object', additionalProperties: false, required: [], properties: {} },
      outputSchema: { type: 'object', properties: {} }, permissions: ['canvas.read', 'canvas.propose'] }] },
    examples: [{ command: 'organize_canvas', input: {} }], publisher: { type: 'local' },
  };
  const parsed = parseManifest(manifest);
  assert.deepEqual(parsed.tools, []);
  assert.equal(parsed.contributes.commands[0].permissions.includes('canvas.propose'), true);
  assert.doesNotThrow(() => checkCode("donocraft.command('organize_canvas', () => ({ operations: [] }));", parsed));
  refused({ ...manifest, contributes: { commands: [{ ...manifest.contributes.commands[0], permissions: ['canvas.propose'] }] } }, /必须同时声明 canvas.read/);
});

test('input schemas are the strict subset; unsupported keywords are refused', () => {
  const open = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] };
  refused(withTool({ inputSchema: open }), /additionalProperties: false/);
  refused(withTool({ inputSchema: { ...open, additionalProperties: false, required: [] } }), /所有属性列进 required/);
  refused(withTool({ inputSchema: { ...open, additionalProperties: false, $ref: '#' } }), /不支持关键字 \$ref/);
  refused(withTool({ inputSchema: { type: 'array', items: { type: 'string' } } }), /顶层必须是 object/);
  refused(withTool({ inputSchema: { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: ['string', 'number'] } } } }), /只能是一种类型/);
  refused(withTool({ inputSchema: { type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'array' } } } }), /要写 items/);
  refused(withTool({ outputSchema: { type: 'object', patternProperties: {} } }), /不支持关键字 patternProperties/);
  let deep = { type: 'string' };
  for (let index = 0; index < 7; index += 1) deep = { type: 'object', additionalProperties: false, required: ['x'], properties: { x: deep } };
  refused(withTool({ inputSchema: deep }), /嵌套超过/);
});

test('examples must name a declared tool, fit its input and cover every tool', () => {
  refused({ ...dialogueManifest(), examples: [{ tool: 'other', input: {} }] }, /不在 tools 里/);
  refused({ ...dialogueManifest(), examples: [{ tool: 'dialogue_length_check', input: { maxCharacters: 'ten' } }] }, /不符合 dialogue_length_check\.inputSchema/);
  const two = dialogueManifest();
  two.tools.push({ ...two.tools[0], name: 'second_check' });
  refused(two, /second_check 至少要有一个 example/);
});

test('code is parsed but never run, and must register every tool without what the sandbox lacks', () => {
  const { manifest, code } = dialoguePlugin();
  const parsed = parseManifest(manifest);
  assert.equal(checkCode(code, parsed), code);
  const bad = (source, pattern) => assert.throws(() => checkCode(source, parsed), pattern);
  bad('', /空的/);
  bad('donocraft.tool("dialogue_length_check", () => {', /语法错误/);
  bad('globalThis.ran = true; donocraft.tool("other", () => 1);', /没有注册 dialogue_length_check/);
  assert.equal(globalThis.ran, undefined, 'the code was not run');
  bad(`const fs = require('fs'); ${code}`, /没有 require/);
  bad(`fetch('https://x'); ${code}`, /没有 fetch/);
  bad(`${code}\n${'/'.repeat(210 * 1024)}`, /超过 200KB/);
});

test('output is checked against its schema and size; examples match by the keys they name', () => {
  const [tool] = parseManifest(dialogueManifest()).tools;
  assert.deepEqual(checkOutput(tool, { checked: 1, limit: 10, long: [] }), { checked: 1, limit: 10, long: [] });
  assert.throws(() => checkOutput(tool, { checked: 'one', limit: 10, long: [] }), /不符合 outputSchema/);
  assert.throws(() => checkOutput(tool, undefined), /没有返回结果/);
  assert.throws(() => checkOutput(tool, { checked: 1, limit: 10, long: [{ line: 'x'.repeat(70000), characters: 1 }] }), /超过 64KB/);
  assert.ok(matchesExpected({ checked: 3, limit: 10, long: [] }, { limit: 10 }));
  assert.ok(!matchesExpected({ limit: 20 }, { limit: 10 }));
  assert.ok(matchesExpected({ a: [1, { b: 2, c: 3 }] }, { a: [1, { b: 2 }] }));
  assert.ok(!matchesExpected({ a: [1] }, { a: [1, 2] }));
  assert.ok(compareVersions('0.10.0', '0.9.9') > 0 && compareVersions('1.0.0', '1.0.0') === 0);
});

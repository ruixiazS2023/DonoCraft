const { test } = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { assertToolDefinition, EFFECTS } = require('./agent-tool-contract.cjs');
const { createAgentTools } = require('./agent-tools.cjs');

const tool = (overrides = {}) => ({
  name: 'dialogue_check', title: '检查对白', version: 1, effect: 'read', undo: null, cost: 'none', description: '检查对白长度',
  parameters: z.object({}), label: () => '检查了对白', execute: () => ({ status: 'completed', data: {} }), ...overrides,
});

test('every core tool follows the tool protocol', () => {
  const tools = createAgentTools({});
  assert.ok(tools.length >= 13);
  for (const item of tools) assert.equal(assertToolDefinition(item), item);
  for (const item of tools) assert.ok(EFFECTS[item.effect], item.name);
});

test('a tool that misstates its effect, undo or cost is refused with every reason', () => {
  assert.doesNotThrow(() => assertToolDefinition(tool()));
  assert.throws(() => assertToolDefinition(tool({ undo: 'turn' })), /dialogue_check 不符合工具协议：undo read 工具的撤销方式只能是 null/);
  assert.throws(() => assertToolDefinition(tool({ effect: 'paid', undo: 'card' })), /cost paid 工具的费用声明必须是 confirm/);
  assert.throws(() => assertToolDefinition(tool({ effect: 'write', undo: null })), /write 工具的撤销方式只能是 turn、memory、plugin/);
  assert.throws(() => assertToolDefinition(tool({ effect: 'network' })), /effect/);
  const both = () => assertToolDefinition(tool({ undo: 'card', cost: 'confirm' }));
  assert.throws(both, (error) => /undo/.test(error.message) && /cost/.test(error.message));
});

test('names, parameters and functions are checked', () => {
  for (const name of ['Bad', 'a', '9lives', 'plugin-check', 'x'.repeat(65)]) assert.throws(() => assertToolDefinition(tool({ name })), /工具名只能是/, name);
  assert.throws(() => assertToolDefinition(tool({ parameters: { type: 'object' } })), /参数必须是 zod 对象/);
  assert.throws(() => assertToolDefinition(tool({ execute: 'run' })), /execute/);
  assert.throws(() => assertToolDefinition(tool({ version: 0 })), /version/);
  assert.throws(() => assertToolDefinition(tool({ title: '' })), /title/);
  assert.throws(() => assertToolDefinition(null), /工具 不符合工具协议/);
});

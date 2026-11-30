// The tool protocol: what every tool the Agent is given must declare, core tools and plugin tools alike. A tool is
// written as if an untrusted caller will call it: it states what it may touch, checks its own input, and returns
// plain data. The protocol itself is described in docs/AGENT_FIRST_IMPLEMENTATION_PLAN.md ("工具协议").
const { z } = require('zod');

// effect → how a call is taken back, and whether spending waits for the user.
//   read  — reads the project only; nothing to undo.
//   write — writes shots, the script or memory, recorded on the turn; undone with the turn or the memory item;
//           or saves a plugin draft, which the user installs or rejects.
//   paid  — prepares a confirmation card; only the user's click spends. The card is voided instead.
//   prepare — prepares a local operation card; confirmation has no API charge.
//   stop  — stops a generation already submitted; it spends nothing and cannot be taken back.
//   note  — counts something on this machine only (never the project); nothing to undo.
const EFFECTS = {
  read: { undo: [null], cost: 'none' },
  write: { undo: ['turn', 'memory', 'plugin'], cost: 'none' },
  paid: { undo: ['card'], cost: 'confirm' },
  prepare: { undo: ['card'], cost: 'none' },
  stop: { undo: [null], cost: 'none' },
  note: { undo: [null], cost: 'none' },
};
const TOOL_NAME = /^[a-z][a-z0-9_]{2,63}$/;

const definition = z.object({
  name: z.string().regex(TOOL_NAME, '工具名只能是小写字母、数字和下划线，以字母开头，3—64 个字符'),
  title: z.string().min(1).max(20),
  version: z.number().int().min(1),
  effect: z.enum(Object.keys(EFFECTS)),
  undo: z.string().nullable(),
  cost: z.enum(['none', 'confirm']),
  description: z.string().min(1).max(4000),
  parameters: z.custom((value) => value instanceof z.ZodObject, '参数必须是 zod 对象'),
  label: z.function(),
  execute: z.function(),
  unavailable: z.function().optional(),
}).superRefine((tool, context) => {
  const rule = EFFECTS[tool.effect];
  if (!rule) return;
  if (!rule.undo.includes(tool.undo)) context.addIssue({ code: 'custom', path: ['undo'], message: `${tool.effect} 工具的撤销方式只能是 ${rule.undo.map(String).join('、')}` });
  if (tool.cost !== rule.cost) context.addIssue({ code: 'custom', path: ['cost'], message: `${tool.effect} 工具的费用声明必须是 ${rule.cost}` });
});

// Throws with every problem when the tool does not follow the protocol; returns the tool unchanged otherwise.
function assertToolDefinition(tool) {
  const result = definition.safeParse(tool);
  if (!result.success) {
    const name = typeof tool?.name === 'string' ? tool.name : '工具';
    throw new Error(`${name} 不符合工具协议：${result.error.issues.map((issue) => `${issue.path.join('.') || '定义'} ${issue.message}`).join('；')}`);
  }
  return tool;
}

module.exports = { assertToolDefinition, EFFECTS, TOOL_NAME };

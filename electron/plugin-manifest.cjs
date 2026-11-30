// A plugin's manifest and code, checked before anything is stored or run. The Agent writes both and the user does
// not read the code, so none of this is what keeps a plugin contained; the sandbox and the permissions do that.
// These checks only fail early and say why, in words the model can act on. The format is described in
// docs/AGENT_FIRST_IMPLEMENTATION_PLAN.md §11.
const vm = require('node:vm');
const { z } = require('zod');
const semver = require('semver');
const { API_VERSION, PACKAGE_FORMAT, FILE_PATH, exposedName } = require('../shared/plugin-contract.cjs');

const PLUGIN_ID = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
const SEMVER = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const PLUGIN_TOOL_NAME = /^[a-z][a-z0-9_]{2,39}$/;
const PLUGIN_COMMAND_NAME = /^[a-z][a-z0-9_]{2,39}$/;
const TOOL_PREFIX = 'plugin_';
const CODE_LIMIT = 200 * 1024;
const OUTPUT_LIMIT = 64 * 1024;
const SCHEMA_LIMIT = 16 * 1024;
const SCHEMA_DEPTH = 5;
// Every permission a plugin may one day ask for, and the ones this version grants.
const PERMISSIONS = {
  'project.read': '读取当前项目的剧本、镜头方案和项目设定',
  'canvas.read': '读取当前项目的画布节点和连线',
  'canvas.propose': '提出可预览、可撤销的画布修改',
  'project.write': '修改当前项目',
  'filesystem.read': '读取电脑上的文件',
  'filesystem.write': '写入电脑上的文件',
  'network.request': '访问网络',
  'provider.invoke': '调用生成服务',
  'process.execute': '运行系统命令',
};
const SUPPORTED_PERMISSIONS = new Set(['project.read', 'canvas.read', 'canvas.propose']);
// What the sandbox page offers a plugin is the handler registration only; these would fail there anyway.
const UNAVAILABLE_IN_SANDBOX = [
  [/\brequire\s*\(/, 'require'], [/\bimport\s*\(/, 'import()'], [/^\s*import\s/m, 'import'], [/\bprocess\s*\./, 'process'],
  [/\bfetch\s*\(/, 'fetch'], [/\bXMLHttpRequest\b/, 'XMLHttpRequest'], [/\bWebSocket\b/, 'WebSocket'], [/\bEventSource\b/, 'EventSource'],
];

class PluginManifestError extends Error {}
const fail = (message) => { throw new PluginManifestError(message); };

const TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object', 'null']);
const KEYWORDS = new Set(['type', 'description', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']);
const BOUNDS = ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems'];

// The JSON Schema subset a plugin may use: plain types, enums, objects and arrays, bounds. strict (input) is what
// the model adapter needs: every object closed and every property required, optional ones written as nullable.
function checkSchema(node, where, { strict, depth = 0 }) {
  if (depth > SCHEMA_DEPTH) fail(`${where} 嵌套超过 ${SCHEMA_DEPTH} 层`);
  if (!node || typeof node !== 'object' || Array.isArray(node)) fail(`${where} 必须是对象`);
  for (const key of Object.keys(node)) if (!KEYWORDS.has(key)) fail(`${where} 不支持关键字 ${key}（只支持 ${[...KEYWORDS].join('、')}）`);
  const types = Array.isArray(node.type) ? node.type : [node.type];
  if (!types.length || types.some((type) => !TYPES.has(type)) || new Set(types).size !== types.length) fail(`${where}.type 无效`);
  if (types.filter((type) => type !== 'null').length !== 1) fail(`${where}.type 只能是一种类型，或一种类型加 null`);
  const [type] = types.filter((item) => item !== 'null');
  if (node.description !== undefined && (typeof node.description !== 'string' || node.description.length > 500)) fail(`${where}.description 要是 500 字以内的文字`);
  for (const bound of BOUNDS) if (node[bound] !== undefined && (typeof node[bound] !== 'number' || !Number.isFinite(node[bound]))) fail(`${where}.${bound} 要是数字`);
  if (node.enum !== undefined && (!Array.isArray(node.enum) || !node.enum.length || node.enum.length > 50 || node.enum.some((item) => item !== null && typeof item === 'object'))) fail(`${where}.enum 要是 1—50 个简单值`);
  if (type === 'array') {
    if (!node.items) fail(`${where} 是数组，要写 items`);
    checkSchema(node.items, `${where}.items`, { strict, depth: depth + 1 });
  } else if (node.items !== undefined) fail(`${where} 不是数组，不能写 items`);
  if (type === 'object') {
    const properties = node.properties || {};
    if (typeof properties !== 'object' || Array.isArray(properties)) fail(`${where}.properties 必须是对象`);
    const names = Object.keys(properties);
    if (names.length > 30) fail(`${where} 的属性超过 30 个`);
    const required = node.required || [];
    if (!Array.isArray(required) || required.some((name) => !names.includes(name))) fail(`${where}.required 只能列出已有的属性`);
    if (strict && (node.additionalProperties !== false || names.some((name) => !required.includes(name)))) {
      fail(`${where} 要写 additionalProperties: false，并把所有属性列进 required；可选的属性写成 ["类型", "null"]`);
    }
    if (node.additionalProperties !== undefined && node.additionalProperties !== false) fail(`${where}.additionalProperties 只能是 false`);
    for (const name of names) checkSchema(properties[name], `${where}.${name}`, { strict, depth: depth + 1 });
  } else if (node.properties !== undefined || node.required !== undefined || node.additionalProperties !== undefined) fail(`${where} 不是对象，不能写 properties`);
}

function toZod(schema, where) {
  try { return z.fromJSONSchema(schema); } catch (error) { return fail(`${where} 无法转换：${error.message}`); }
}

const text = (max) => z.string().trim().min(1).max(max);
const contributionShape = z.object({
  name: z.string().regex(PLUGIN_COMMAND_NAME, '命令名只能是小写字母、数字和下划线，以字母开头，3—40 个字符'),
  title: text(20),
  description: text(1000),
  inputSchema: z.record(z.string(), z.unknown()),
  outputSchema: z.record(z.string(), z.unknown()),
  permissions: z.array(z.string()).max(7),
}).strict();

const viewShape = z.object({
  name: z.string().regex(PLUGIN_COMMAND_NAME), title: text(40),
  entry: z.string().max(120).regex(FILE_PATH),
  permissions: z.array(z.enum(['project.read', 'canvas.read'])).max(2),
}).strict();
const providerShape = z.union([
  z.object({ builtin: z.enum(['script', 'storyboard', 'assets', 'media', 'delivery']) }).strict(),
  z.object({ view: z.string().regex(PLUGIN_COMMAND_NAME), plugin: z.string().regex(PLUGIN_ID).optional() }).strict(),
]);
const workspaceShape = z.object({ name: z.string().regex(PLUGIN_COMMAND_NAME), title: text(40),
  primary: providerShape, secondary: z.object({ view: z.string().regex(PLUGIN_COMMAND_NAME), plugin: z.string().regex(PLUGIN_ID).optional(), width: z.number().int().min(220).max(480) }).strict(),
}).strict();
const AGENT_TOOLS = { project_overview: 'project.read', script_read: 'project.read', shot_read: 'project.read', continuity_check: 'project.read', canvas_read: 'canvas.read', script_edit: 'project.write', storyboard_create: 'project.write', shot_update: 'project.write', canvas_edit: 'project.write' };
const agentPermissions = z.array(z.enum(['project.read', 'canvas.read', 'project.write'])).max(3);
const agentBudget = z.object({ modelSteps: z.number().int().min(1).max(20), toolCalls: z.number().int().min(0).max(40), timeoutSeconds: z.number().int().min(10).max(300) }).strict();
const agentShape = z.object({ name: z.string().regex(PLUGIN_COMMAND_NAME), title: text(40), instructions: text(8000),
  model: z.literal('current'), memory: z.enum(['none', 'project']), permissions: agentPermissions,
  tools: z.array(z.enum(Object.keys(AGENT_TOOLS))).max(9), outputSchema: z.record(z.string(), z.unknown()).nullable(), budget: agentBudget,
}).strict();
const driverShape = contributionShape.extend({ agents: z.array(z.string().regex(PLUGIN_COMMAND_NAME)).min(1).max(8),
  budget: z.object({ agentCalls: z.number().int().min(1).max(8), timeoutSeconds: z.number().int().min(10).max(600) }).strict(),
}).strict();
const dataType = z.enum(['text','json','image','video','audio','reference-image']);
const nodeShape=z.object({name:z.string().regex(PLUGIN_COMMAND_NAME),title:text(40),typeVersion:z.number().int().min(1).max(10000),
  input:z.object({id:text(80),accepts:z.array(dataType).min(1).max(6),label:text(40)}).strict().nullable(),
  output:z.object({id:text(80),type:dataType,label:text(40)}).strict().nullable(),
  configSchema:z.record(z.string(),z.unknown()),defaults:z.record(z.string(),z.unknown()),
  execution:z.object({kind:z.enum(['tool','agent','driver','review']),name:z.string().regex(PLUGIN_COMMAND_NAME).nullable()}).strict(),
}).strict();
const manifestShape = z.object({
  format: z.literal(PACKAGE_FORMAT),
  api: z.string().refine(value => Boolean(semver.validRange(value)), '宿主 API 版本范围无效'),
  runtime: z.literal('web'),
  entry: z.string().max(120).regex(FILE_PATH),
  resources: z.array(z.string().max(120).regex(FILE_PATH)).max(30),
  id: z.string().max(64).regex(PLUGIN_ID, 'id 要是反向域名形式，例如 local.dialogue-check'),
  name: text(40),
  version: z.string().regex(SEMVER, 'version 要是 主.次.修订 形式，例如 0.1.0'),
  description: text(500),
  tools: z.array(z.object({
    name: z.string().regex(PLUGIN_TOOL_NAME, '工具名只能是小写字母、数字和下划线，以字母开头，3—40 个字符'),
    title: text(20),
    description: text(1000),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    permissions: z.array(z.string()).max(7),
  }).strict()).max(5),
  contributes: z.object({ commands: z.array(contributionShape).max(5).default([]), views: z.array(viewShape).max(8).default([]), workspaces: z.array(workspaceShape).max(5).default([]), localTasks: z.array(z.object({name:z.string().regex(PLUGIN_COMMAND_NAME),title:text(40),purpose:z.enum(['run','build']),interpreter:z.enum(['python3','sh','node']),entry:z.string().max(120).regex(FILE_PATH),args:z.array(z.string().max(240)).max(20),outputs:z.array(z.string().max(120).regex(FILE_PATH)).max(16),timeoutSeconds:z.number().int().min(1).max(600)}).strict()).max(8).default([]), triggers: z.array(z.object({name:z.string().regex(PLUGIN_COMMAND_NAME),title:text(40),event:z.literal('job.completed'),node:z.string().regex(PLUGIN_COMMAND_NAME),limit:z.number().int().min(1).max(50)}).strict()).max(5).default([]), nodes: z.array(nodeShape).max(12).default([]), agents: z.array(agentShape).max(8).default([]), drivers: z.array(driverShape).max(5).default([]) }).strict().default({ commands: [], views: [], workspaces: [], localTasks: [], triggers: [], nodes: [], agents: [], drivers: [] }),
  examples: z.array(z.object({ tool: z.string().optional(), command: z.string().optional(), input: z.unknown(), expect: z.unknown().optional() }).strict()).max(20),
  forkOf:z.object({id:z.string().regex(PLUGIN_ID),version:z.string().regex(SEMVER)}).strict().optional(),
  dependencies: z.record(z.string().regex(PLUGIN_ID),z.string().refine(value=>Boolean(semver.validRange(value)))).refine(value=>Object.keys(value).length<=8).default({}),
  publisher: z.object({ type: z.literal('local') }).strict(),
}).strict();

const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((value) => value.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

// Checks a manifest and returns it with each tool's zod parameters and output check attached (not serialisable;
// the stored manifest is the plain value). Throws PluginManifestError with the first problem found.
function parseManifest(value) {
  const parsed = manifestShape.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    fail(`manifest 的 ${issue.path.join('.') || '内容'} 不符合要求：${issue.message}`);
  }
  const manifest = parsed.data;
  if(Object.hasOwn(manifest.dependencies,manifest.id))fail('插件不能依赖自身');
  if (!manifest.tools.length && !manifest.contributes.commands.length && !manifest.contributes.views.length && !manifest.contributes.agents.length && !manifest.contributes.drivers.length && !manifest.contributes.nodes.length && !manifest.contributes.localTasks.length && !manifest.contributes.workspaces.length) fail('manifest 至少要声明一种可执行或视图贡献');
  if (!semver.satisfies(API_VERSION, manifest.api)) fail(`这个插件要求宿主 API ${manifest.api}，当前是 ${API_VERSION}`);
  if ([manifest.entry, ...manifest.resources].includes('manifest.json')) fail('manifest.json 是保留文件名');
  if (!manifest.entry.endsWith('.js')) fail('entry 必须是 JavaScript 文件');
  if (new Set([manifest.entry, ...manifest.resources]).size !== manifest.resources.length + 1) fail('插件文件路径重复');
  const viewNames = new Set();
  for (const view of manifest.contributes.views) {
    if (viewNames.has(view.name)) fail(`视图 ${view.name} 重复`);
    viewNames.add(view.name);
    if (!view.entry.endsWith('.html') || !manifest.resources.includes(view.entry)) fail(`视图 ${view.name} 必须引用 resources 中的 HTML`);
  }
  const workspaceNames = new Set();
  for (const workspace of manifest.contributes.workspaces) {
    if (workspaceNames.has(workspace.name)) fail(`工作区 ${workspace.name} 重复`);
    workspaceNames.add(workspace.name);
    for (const provider of [workspace.primary, workspace.secondary]) if (provider.view) {
      if(provider.plugin&&provider.plugin!==manifest.id){if(!Object.hasOwn(manifest.dependencies,provider.plugin))fail(`工作区必须声明依赖 ${provider.plugin}`);}
      else if(!viewNames.has(provider.view))fail(`工作区引用了未声明视图 ${provider.view}`);
    }
  }
  const names = new Set();
  const tools = manifest.tools.map((tool) => {
    if (tool.permissions.includes('canvas.propose')) fail('canvas.propose 请声明为 command，宿主负责预览和应用');
    if (names.has(tool.name)) fail(`工具名 ${tool.name} 重复`);
    names.add(tool.name);
    for (const permission of tool.permissions) {
      if (!PERMISSIONS[permission]) fail(`${tool.name} 声明了未知权限 ${permission}`);
      if (!SUPPORTED_PERMISSIONS.has(permission)) fail(`${tool.name} 声明了 ${permission}（${PERMISSIONS[permission]}）：首版插件不支持这项权限，请使用 P0 已开放的快照和画布提案能力`);
    }
    for (const [key, where] of [['inputSchema', `${tool.name}.inputSchema`], ['outputSchema', `${tool.name}.outputSchema`]]) {
      if (JSON.stringify(tool[key]).length > SCHEMA_LIMIT) fail(`${where} 太长了`);
      checkSchema(tool[key], where, { strict: key === 'inputSchema' });
    }
    if (tool.inputSchema.type !== 'object') fail(`${tool.name}.inputSchema 顶层必须是 object`);
    return { ...tool, permissions: [...new Set(tool.permissions)], parameters: toZod(tool.inputSchema, `${tool.name}.inputSchema`), output: toZod(tool.outputSchema, `${tool.name}.outputSchema`) };
  });
  const commandNames = new Set();
  const commands = manifest.contributes.commands.map((command) => {
    if (commandNames.has(command.name)) fail(`命令 ${command.name} 重复`);
    commandNames.add(command.name);
    for (const permission of command.permissions) {
      if (!PERMISSIONS[permission]) fail(`${command.name} 声明了未知权限 ${permission}`);
      if (!SUPPORTED_PERMISSIONS.has(permission)) fail(`${command.name} 声明了 ${permission}（${PERMISSIONS[permission]}）：首版插件不支持这项权限`);
    }
    if (command.permissions.includes('canvas.propose') && !command.permissions.includes('canvas.read')) {
      fail(`${command.name} 要提出画布修改，必须同时声明 canvas.read`);
    }
    for (const [key, where] of [['inputSchema', `${command.name}.inputSchema`], ['outputSchema', `${command.name}.outputSchema`]]) {
      if (JSON.stringify(command[key]).length > SCHEMA_LIMIT) fail(`${where} 太长了`);
      checkSchema(command[key], where, { strict: key === 'inputSchema' });
    }
    if (command.inputSchema.type !== 'object') fail(`${command.name}.inputSchema 顶层必须是 object`);
    return { ...command, permissions: [...new Set(command.permissions)], parameters: toZod(command.inputSchema, `${command.name}.inputSchema`), output: toZod(command.outputSchema, `${command.name}.outputSchema`) };
  });
  const agentNames = new Set();
  const agents = manifest.contributes.agents.map(agent => {
    if (agentNames.has(agent.name)) fail(`Agent ${agent.name} 重复`); agentNames.add(agent.name);
    for (const tool of agent.tools) if (!agent.permissions.includes(AGENT_TOOLS[tool])) fail(`Agent ${agent.name} 的 ${tool} 缺少 ${AGENT_TOOLS[tool]}`);
    if (agent.memory === 'project' && !agent.permissions.includes('project.read')) fail('读取项目记忆需要 project.read');
    if (agent.outputSchema) { checkSchema(agent.outputSchema, `${agent.name}.outputSchema`, { strict: false }); if (JSON.stringify(agent.outputSchema).length > SCHEMA_LIMIT) fail('Agent 输出 Schema 过长'); }
    return { ...agent, output: agent.outputSchema ? toZod(agent.outputSchema, agent.name) : null };
  });
  const driverNames = new Set();
  const drivers = manifest.contributes.drivers.map(driver => {
    if (driverNames.has(driver.name)) fail(`Driver ${driver.name} 重复`); driverNames.add(driver.name);
    for (const name of driver.agents) if (!agentNames.has(name)) fail(`Driver 引用了未声明的 Agent ${name}`);
    for (const permission of driver.permissions) if (!['project.read','canvas.read','project.write'].includes(permission)) fail('Driver 权限未开放');
    if (JSON.stringify(driver.inputSchema).length > SCHEMA_LIMIT || JSON.stringify(driver.outputSchema).length > SCHEMA_LIMIT) fail('Driver Schema 过长');
    checkSchema(driver.inputSchema, `${driver.name}.inputSchema`, { strict: true });
    checkSchema(driver.outputSchema, `${driver.name}.outputSchema`, { strict: false });
    if (driver.inputSchema.type !== 'object') fail('Driver 输入必须是对象');
    return { ...driver, parameters: toZod(driver.inputSchema, driver.name), output: toZod(driver.outputSchema, driver.name) };
  });
  const nodeNames=new Set();
  const nodes=manifest.contributes.nodes.map(node=>{
    if(nodeNames.has(node.name))fail('节点名称重复');nodeNames.add(node.name);
    if(JSON.stringify(node.configSchema).length>SCHEMA_LIMIT)fail('节点配置 Schema 过长');
    checkSchema(node.configSchema,`${node.name}.configSchema`,{strict:true});
    if(node.configSchema.type!=='object')fail('节点配置必须是对象');
    const parameters=toZod(node.configSchema,node.name);if(!parameters.safeParse(node.defaults).success)fail('节点默认配置不符合 Schema');
    const kind=node.execution.kind, name=node.execution.name;
    if(kind==='review' ? name!==null : !(kind==='tool'?tools:kind==='agent'?agents:drivers).some(item=>item.name===name))fail('节点执行器引用无效');
    return {...node,parameters};
  });
  if(manifest.contributes.localTasks.length&&manifest.resources.some(file=>['input.json','run.json','stdout.log','stderr.log'].includes(file)))fail('本机任务保留 input.json/run.json/stdout.log/stderr.log 文件名');
  const taskNames=new Set();for(const task of manifest.contributes.localTasks){if(taskNames.has(task.name))fail('本机任务名称重复');taskNames.add(task.name);if(!manifest.resources.includes(task.entry))fail('本机脚本必须在 resources 声明');if(!task.entry.endsWith({python3:'.py',sh:'.sh',node:'.js'}[task.interpreter]))fail('本机脚本后缀与解释器不符');if(task.outputs.some(file=>[manifest.entry,...manifest.resources,'input.json','run.json','stdout.log','stderr.log'].includes(file)))fail('产物不能覆盖声明源码或任务记录');}
  const triggerNames=new Set();for(const trigger of manifest.contributes.triggers){if(triggerNames.has(trigger.name))fail('触发器名称重复');triggerNames.add(trigger.name);if(!nodes.some(node=>node.name===trigger.node&&node.execution.kind==='tool'))fail('完成事件当前只能触发本包的纯工具节点，不能自动写入或付费生成');}
  manifest.examples.forEach((example, index) => {
    const refs = [example.tool ? ['tool', example.tool] : null, example.command ? ['command', example.command] : null].filter(Boolean);
    if (refs.length !== 1) fail(`examples[${index}] 要写且只能写 tool 或 command`);
    const [kind, name] = refs[0];
    const contribution = kind === 'tool' ? tools.find((item) => item.name === name) : commands.find((item) => item.name === name);
    if (!contribution) fail(kind === 'tool' ? `examples[${index}] 用的工具 ${name} 不在 tools 里` : `examples[${index}] 用的命令 ${name} 不在 contributes.commands 里`);
    const input = contribution.parameters.safeParse(example.input);
    if (!input.success) fail(`examples[${index}] 的 input 不符合 ${name}.inputSchema：${input.error.issues[0].path.join('.') || '参数'} ${input.error.issues[0].message}`);
  });
  for (const tool of tools) if (!manifest.examples.some((example) => example.tool === tool.name)) fail(`${tool.name} 至少要有一个 example`);
  for (const command of commands) if (!manifest.examples.some((example) => example.command === command.name)) fail(`${command.name} 至少要有一个 example`);
  return { ...manifest, tools, contributes: { ...manifest.contributes, commands, agents, drivers, nodes } };
}

// Early checks on the code: size, syntax (parsed only, never run), a handler for every declared tool, and none
// of what the sandbox does not have.
function checkCode(code, manifest) {
  if (typeof code !== 'string' || !code.trim()) fail('插件代码是空的');
  if (Buffer.byteLength(code, 'utf8') > CODE_LIMIT) fail(`插件代码超过 ${CODE_LIMIT / 1024}KB`);
  try { new vm.Script(code, { filename: 'index.js' }); } catch (error) { fail(`插件代码有语法错误：${String(error.message).slice(0, 200)}`); }
  for (const [pattern, name] of UNAVAILABLE_IN_SANDBOX) if (pattern.test(code)) fail(`插件在沙箱里运行，没有 ${name}；只能用 donocraft.tool(name, handler) 注册处理函数，项目数据从 handler 的第二个参数读取`);
  for (const tool of manifest.tools) {
    if (!new RegExp(`donocraft\\.tool\\(\\s*['"\`]${tool.name}['"\`]`).test(code)) fail(`代码里没有注册 ${tool.name}，要写 donocraft.tool('${tool.name}', (input, project) => ...)`);
  }
  for (const command of manifest.contributes.commands) {
    if (!new RegExp(`donocraft\\.command\\(\\s*['"\`]${command.name}['"\`]`).test(code)) fail(`代码里没有注册 ${command.name}，要写 donocraft.command('${command.name}', (input, context) => ...)`);
  }
  for (const driver of manifest.contributes.drivers) {
    if (!new RegExp(`donocraft\\.driver\\(\\s*['"\`]${driver.name}['"\`]`).test(code)) fail(`代码里没有注册 ${driver.name}，要写 donocraft.driver('${driver.name}', (input, context) => ...)`);
  }
  return code;
}

// Package paths are relative portable names; only declared files are stored or exposed.
function checkFiles(files, manifest) {
  if (!files || typeof files !== 'object' || Array.isArray(files)) fail('files 必须是文件名到文本内容的对象');
  const names = [manifest.entry, ...manifest.resources];
  if (Object.keys(files).length !== names.length || names.some(name => !Object.hasOwn(files, name))) fail('files 必须与 entry/resources 文件清单一致');
  let bytes = 0;
  for (const name of names) {
    if (typeof files[name] !== 'string') fail(`${name} 必须是文本`);
    bytes += Buffer.byteLength(files[name], 'utf8');
  }
  if (bytes > CODE_LIMIT) fail(`插件文件总大小超过 ${CODE_LIMIT / 1024}KB`);
  checkCode(files[manifest.entry], manifest);
  return Object.fromEntries(names.map(name => [name, files[name]]));
}

// A plugin tool's result, checked against its outputSchema. Throws with a short reason.
function checkOutput(tool, value) {
  let serialised;
  try { serialised = JSON.stringify(value); } catch { fail('插件返回的不是 JSON 数据'); }
  if (serialised === undefined) fail('插件没有返回结果');
  if (Buffer.byteLength(serialised, 'utf8') > OUTPUT_LIMIT) fail(`插件返回的结果超过 ${OUTPUT_LIMIT / 1024}KB`);
  const result = tool.output.safeParse(JSON.parse(serialised));
  if (!result.success) fail(`插件返回的结果不符合 outputSchema：${result.error.issues[0].path.join('.') || '结果'} ${result.error.issues[0].message}`);
  return result.data;
}

// Whether an example's expect is met: every key it names matches; arrays match element by element.
function matchesExpected(actual, expected) {
  if (expected === null || typeof expected !== 'object') return Object.is(actual, expected);
  if (Array.isArray(expected)) return Array.isArray(actual) && actual.length === expected.length && expected.every((item, index) => matchesExpected(actual[index], item));
  return actual !== null && typeof actual === 'object' && !Array.isArray(actual) && Object.entries(expected).every(([key, value]) => matchesExpected(actual[key], value));
}

const permissionLabel = (permission) => PERMISSIONS[permission] || permission;

module.exports = {
  parseManifest, checkCode, checkFiles, checkOutput, matchesExpected, compareVersions, exposedName, permissionLabel, PluginManifestError,
  PLUGIN_ID, SEMVER, PERMISSIONS, SUPPORTED_PERMISSIONS, CODE_LIMIT, OUTPUT_LIMIT, TOOL_PREFIX, PLUGIN_COMMAND_NAME, AGENT_TOOLS,
};

const fs = require('node:fs');
const path = require('node:path');
const { z } = require('zod');
const { readTextFile } = require('./bounded-file.cjs');
const { writeAtomic } = require('./atomic-file.cjs');
const { DEFAULT_WORKBENCH, RECOVERY_WORKBENCH, parseWorkbench } = require('../shared/official-workbench.cjs');

// Only shipped implementations belong here; profile data never becomes a require/import path.
const implementations = {
  'official.project-state': { service: 'projectState', requires: [] },
  'official.policy': { service: 'policy', requires: ['projectState'] },
  'official.models': { service: 'models', requires: ['policy'] },
  'official.settings': { service: 'settings', requires: ['models'] },
  'official.extensions': { service: 'extensions', requires: ['policy', 'settings', 'models', 'projectState'] },
  'official.updates': { service: 'updates', requires: [] },
  'official.screenwriting': { service: 'screenwriting', requires: [] },
  'official.project-tools': { service: 'projectTools', requires: ['screenwriting', 'extensions'] },
  'official.dono-extensions': { service: 'donoExtensions', requires: [] },
  'official.dono': { service: 'dono', requires: ['projectTools', 'donoExtensions'] },
  'official.workbench.default': { service: 'workbench', requires: ['dono'], mode: 'default' },
  'official.workbench.recovery': { service: 'workbench', requires: [], mode: 'recovery' },
  'official.projects': { service: 'projects', requires: ['projectState', 'policy', 'settings', 'extensions', 'models', 'workbench'] },
};
const schema = z.object({
  api: z.literal(1), id: z.string().regex(/^official\.[a-z][a-z0-9-]{0,63}$/), mode: z.enum(['default', 'recovery']),
  plugins: z.array(z.object({ use: z.string().min(1).max(80), config: z.unknown().optional() }).strict()).min(1).max(24),
}).strict();
const emptyConfig = z.object({}).strict();
const workbenchConfig = z.object({ manifest: z.unknown().optional() }).strict();
function compileComposition(input) {
  const value = schema.parse(input), services = new Map();
  for (const row of value.plugins) {
    if (!Object.hasOwn(implementations, row.use)) throw new Error('组合引用了未登记的官方实现');
    const definition = implementations[row.use];
    if (services.has(definition.service)) throw new Error(`组合服务重复：${definition.service}`);
    if (definition.mode && definition.mode !== value.mode) throw new Error('工作台实现与组合模式不匹配');
    if (value.mode === 'recovery' && ['dono', 'projectTools', 'screenwriting', 'donoExtensions'].includes(definition.service)) throw new Error('恢复组合不能启动制作服务');
    let config;
    if (definition.service === 'workbench') {
      config = workbenchConfig.parse(row.config === undefined ? {} : row.config);
      if (value.mode === 'recovery' && config.manifest !== undefined) throw new Error('恢复工作台不允许覆盖受限声明');
      config.manifest = parseWorkbench(config.manifest === undefined ? (value.mode === 'recovery' ? RECOVERY_WORKBENCH : DEFAULT_WORKBENCH) : config.manifest);
      if (config.manifest.mode !== value.mode) throw new Error('工作台声明与组合模式不匹配');
    } else config = emptyConfig.parse(row.config === undefined ? {} : row.config);
    services.set(definition.service, { use: row.use, service: definition.service, requires: [...definition.requires], config });
  }
  const required = ['projectState', 'policy', 'models', 'settings', 'extensions', 'updates', 'workbench', 'projects'];
  if (value.mode === 'default') required.push('dono');
  for (const service of required) if (!services.has(service)) throw new Error(`组合缺少必需服务：${service}`);
  if (value.mode === 'default') services.get('projects').requires.push('dono');
  const sorted = [], visiting = new Set(), visited = new Set();
  function visit(service) {
    if (visited.has(service)) return;
    if (visiting.has(service)) throw new Error('组合依赖存在循环');
    const row = services.get(service);
    if (!row) throw new Error(`组合缺少依赖：${service}`);
    visiting.add(service);
    for (const dependency of row.requires) visit(dependency);
    visiting.delete(service); visited.add(service); sorted.push(row);
  }
  for (const service of services.keys()) visit(service);
  return { api: value.api, id: value.id, mode: value.mode, plugins: sorted };
}
function bundledComposition(mode) {
  if (!['default', 'recovery'].includes(mode)) throw new Error('未知官方组合');
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'compositions', `${mode}.json`), 'utf8'));
}
const configFile = directory => path.join(directory, 'official-composition.json');
const recoveryFile = directory => path.join(directory, 'official-recovery.json');
function loadComposition(directory) {
  const fallback = issue => ({ plan: compileComposition(bundledComposition('recovery')), issue });
  try {
    try { fs.lstatSync(recoveryFile(directory)); return fallback('previous-startup-failure'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let text;
    try { text = readTextFile(configFile(directory),64*1024); }
    catch (error) {
      if(error.code!=='ENOENT')throw error;
      return { plan: compileComposition(bundledComposition('default')), issue: null };
    }
    const input=JSON.parse(text);
    return { plan: compileComposition(input), issue: null };
  } catch { return fallback('invalid-composition'); }
}
function saveRecovery(directory) { writeAtomic(recoveryFile(directory), JSON.stringify({ api: 1 })); }
function restoreOfficial(directory) {
  fs.rmSync(configFile(directory), { force: true });
  fs.rmSync(recoveryFile(directory), { force: true });
}
function compositionInput(plan){return{api:plan.api,id:plan.id,mode:plan.mode,plugins:plan.plugins.map(row=>({use:row.use,config:row.use==='official.workbench.recovery'?{}:row.config}))};}
module.exports = { compositionInput, compileComposition, bundledComposition, loadComposition, saveRecovery, restoreOfficial };

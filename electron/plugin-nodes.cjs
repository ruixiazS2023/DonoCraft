const { randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { contributionId } = require('../shared/plugin-contract.cjs');
class PluginNodes {
  constructor({ host, agents }) {
    this.host = host;
    this.agents = agents;
  }
  scoped(project) {
    const check = () => {
      if (this.host.project?.id !== project.id || this.host.project?.rootPath !== project.rootPath)
        throw new Error('扩展流程所属项目未激活，请重新打开项目后核对恢复');
    };
    return {
      validate: (...args) => {
        check();
        return this.validate(...args);
      },
      execute: (...args) => {
        check();
        return this.execute(...args);
      },
    };
  }
  catalog(sessionId) {
    this.host.assertSession(sessionId);
    this.host.refresh();
    return this.host.registry
      .list('node')
      .map((e) => ({
        id: e.id,
        extension: JSON.parse(
          JSON.stringify({ ...e.node, parameters: undefined, pluginId: e.pluginId, version: e.version }),
        ),
      }));
  }
  resolve(extension) {
    const sessionId = this.host.project?.sessionId;
    this.host.assertSession(sessionId);
    this.host.refresh();
    const entry = this.host.registry
      .list('node')
      .find(
        (e) => e.id === contributionId(extension.pluginId, 'node', extension.name) && e.version === extension.version,
      );
    if (!entry) throw new Error(`节点插件缺失、停用或版本不匹配：${extension.pluginId}@${extension.version}`);
    const current = this.catalog(sessionId).find((e) => e.id === entry.id).extension;
    if (!isDeepStrictEqual(current, extension)) throw new Error('扩展节点定义已变化，请重新添加节点');
    return entry;
  }
  validate(extension, config) {
    const entry = this.resolve(extension);
    return entry.node.parameters.parse(config);
  }
  async execute(extension, config, upstream, { signal, recordOperation }) {
    const entry = this.resolve(extension),
      input = entry.node.parameters.parse(config),
      kind = entry.node.execution.kind;
    const target = this.host.registry
      .list(kind)
      .find((e) => e.pluginId === entry.pluginId && e[kind].name === entry.node.execution.name);
    if (kind === 'tool')
      return this.host.run(
        target,
        {
          config: input,
          input: upstream.map((value) => (value.kind === 'text' ? { kind: 'text', text: value.text } : value)),
        },
        this.host.project,
        signal,
      );
    if (kind === 'agent' || kind === 'driver') {
      const value =
        kind === 'agent'
          ? { task: JSON.stringify({ config: input, inputs: upstream }) }
          : { config: input, input: upstream };
      const operationId = randomUUID();
      recordOperation(operationId);
      const run = this.agents.start(entry.sessionId, target.handle, value, { signal, operationId });
      const result = await this.agents.wait(run.id);
      if (result.status !== 'completed') throw new Error(result.error || 'Agent 步骤未完成');
      return result.output.result;
    }
    throw new Error('人工审核由宿主处理');
  }
}
module.exports = { PluginNodes };

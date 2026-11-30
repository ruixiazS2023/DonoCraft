const { contributionId, exposedName, contributionEffect } = require('../shared/plugin-contract.cjs');

class PluginRegistry {
  constructor() { this.entries = new Map(); }
  register(instance, loaded) {
    const entries = [
      ...loaded.manifest.tools.map(tool => ({ tool, kind: 'tool', item: tool })),
      ...loaded.manifest.contributes.commands.map(command => ({ command, kind: 'command', item: command })),
      ...(loaded.manifest.contributes.localTasks || []).map(localTask=>({localTask,kind:'localTask',item:localTask})),
      ...(loaded.manifest.contributes.triggers || []).map(trigger => ({trigger,kind:'trigger',item:trigger})),
      ...(loaded.manifest.contributes.nodes || []).map(node => ({ node, kind: 'node', item: node })),
      ...(loaded.manifest.contributes.agents || []).map(agent => ({ agent, kind: 'agent', item: agent })),
      ...(loaded.manifest.contributes.drivers || []).map(driver => ({ driver, kind: 'driver', item: driver })),
      ...(loaded.manifest.contributes.views || []).map(view => ({ view, kind: 'view', item: view })),
      ...(loaded.manifest.contributes.workspaces || []).map(workspace => ({ workspace, kind: 'workspace', item: workspace })),
    ].map(({ item, ...entry }) => ({ ...entry, ...instance, ...loaded,
      id: contributionId(instance.pluginId, entry.kind, item.name),
      handle: `${instance.instanceId}/${entry.kind}/${item.name}`,
      modelName: entry.kind === 'tool' ? exposedName(instance.pluginId, item.name) : null,
      effect: contributionEffect({ permissions: item.permissions || [] }),
    }));
    const ids = new Set();
    for (const entry of entries) {
      if (ids.has(entry.id) || this.entries.has(entry.id)) throw new Error(`扩展重复注册：${entry.id}`);
      ids.add(entry.id);
    }
    for (const entry of entries) this.entries.set(entry.id, entry);
    return () => { for (const entry of entries) if (this.entries.get(entry.id) === entry) this.entries.delete(entry.id); };
  }
  list(kind) { return [...this.entries.values()].filter(entry => entry.kind === kind); }
  resolve(handle) { return [...this.entries.values()].find(entry => entry.handle === handle); }
}
module.exports = { PluginRegistry };

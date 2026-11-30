const path = require('node:path');
const { trackAsync } = require('./async-resources.cjs');
const fs = require('node:fs');
const { RecentProjects } = require('./recent-projects.cjs');
const { ProviderSettingsStore } = require('./provider-settings.cjs');
const { UserMemoryStore } = require('./user-memory.cjs');
const { RequestPatternStore } = require('./request-pattern-store.cjs');
const { createAgentModelAdapter } = require('./agent-model.cjs');
const { PluginStore } = require('./plugin-store.cjs');
const { PluginHost } = require('./plugin-host.cjs');
const { createElectronSandbox } = require('./plugin-sandbox.cjs');
const { createProjectState } = require('./official-projects.cjs');

function applicationPlugins(desktop, recoveryState, getComposition) {
  const { app, electronFetch } = desktop;
  const directory = app.getPath('userData');
  return { projectState: { name: 'donocraft.project-state', apply(child) { child.provide('projectState', createProjectState()); } },
  policy: { name: 'donocraft.policy', apply(child) {
    child.provide('policy', {
      assertCreate() {
        if (recoveryState.active) throw new Error('当前为恢复模式，已禁止制作和项目修改');
      },
    });
  } },
  models: { name: 'donocraft.models', apply(child) { child.provide('models', { create: createAgentModelAdapter }); } },
  settings: { name: 'donocraft.settings', apply(child) {
    const agentVideoCapabilities = new (require('./agent-video-capability-store.cjs').AgentVideoCapabilityStore)(path.join(directory, 'agent-video-capabilities.json'),
      { createAdapter: credentials => child.models.create(credentials, { fetchImpl: electronFetch }) });
    child.provide('settings', {
      recentProjects: new RecentProjects(path.join(directory, 'recent-projects.json')),
      agentVideoCapabilities,
      providerSettings: new ProviderSettingsStore(path.join(directory, 'provider-settings.json'), { videoCapability: credentials => agentVideoCapabilities.lookup(credentials) }),
      userMemory: new UserMemoryStore(path.join(directory, 'user-memory.json')),
      requestPatterns: new RequestPatternStore(path.join(directory, 'request-patterns.json')),
    });
  } },
  extensions: { name: 'donocraft.extensions', apply(child) {
    const policy = child.policy, { providerSettings } = child.settings, { queues } = child.projectState;
    const plugins = new PluginStore(path.join(directory, 'plugin-packages'));
    const pluginSandbox = createElectronSandbox({ preloadPath: path.join(__dirname, 'plugin-sandbox-preload.cjs') });
    const pluginHost = new PluginHost({ store: plugins, sandbox: pluginSandbox });
    const resources = { plugins, pluginSandbox, pluginHost };
    const waiters = [trackAsync(pluginHost, ['run', 'draft']), trackAsync(pluginSandbox, ['run'])];
    child.effect(() => async () => {
      resources.pluginPreviews?.closeAll(); resources.pluginViews?.releaseAll();
      pluginHost.close(); resources.pluginLocal?.close(); resources.pluginEvents?.stop();
      await Promise.all(waiters.map(wait => wait()));
      pluginSandbox.dispose();
      await Promise.allSettled([...resources.pluginAgents?.active.values() || [], ...resources.pluginLocal?.active.values() || []].map(value => value.promise));
    });
    resources.pluginAgents = new (require('./plugin-agents.cjs').PluginAgents)({ host: pluginHost, queue: () => queues.get(pluginHost.project?.rootPath),
      assertCreate: () => policy.assertCreate(), modelFactory: () => child.models.create(providerSettings.credentials('agent'), { fetchImpl: electronFetch }) });
    resources.pluginNodes = new (require('./plugin-nodes.cjs').PluginNodes)({ host: pluginHost, agents: resources.pluginAgents });
    resources.pluginSharing = new (require('./plugin-sharing.cjs').PluginSharing)({ host: pluginHost, composition: {directory,getCurrent:getComposition}, assertCurrent: () => policy.assertCreate() });
    resources.pluginLocal = new (require('./plugin-local.cjs').PluginLocal)({ host: pluginHost, root: path.join(directory, 'plugin-local'), assertCreate: () => policy.assertCreate() });
    resources.pluginEvents = new (require('./plugin-events.cjs').PluginEvents)({ host: pluginHost, nodes: resources.pluginNodes });
    resources.pluginViews = new (require('./plugin-views.cjs').PluginViews)({ host: pluginHost, root: path.join(directory, 'plugin-view-state'), confirmClose: desktop.confirmClose });
    resources.pluginPreviews = new (require('./plugin-preview.cjs').PluginPreviews)({ host: pluginHost, root: path.join(directory, 'plugin-previews') });
    for (const [resource, method] of [[resources.pluginSharing,'import'],[resources.pluginAgents,'execute'],[resources.pluginLocal,'execute'],[resources.pluginEvents,'tick'],[resources.pluginPreviews,'start']]) waiters.push(trackAsync(resource,[method]));
    resources.settle = () => Promise.all(waiters.map(wait => wait()));
    child.provide('extensions', resources);
  } },
  updates: { name: 'donocraft.updates', apply: async child => {
    const cacheDirectory = path.join(directory, 'updates');
    const updates = new (require('./app-updates.cjs').AppUpdates)({ version: require('../package.json').version,
      manifestUrl: require('../packaging/update-config.json').manifestUrl,
      cacheDirectory, fetchImpl: electronFetch, installer: desktop.installUpdate,
      onChange: status => desktop.emit('app-updates:changed', status),
    });
    try {
      const previous = await fs.promises.readFile(path.join(cacheDirectory, 'install-result'), 'utf8');
      if (previous === 'failed') updates.installationError = '上次更新未能完成安装，当前应用仍可使用，请重新下载更新';
      if (previous !== 'success') await fs.promises.rm(path.join(cacheDirectory, 'install-result'), { force: true });
    } catch (error) { if (error.code !== 'ENOENT') console.error('无法读取上次更新结果'); }
    child.effect(() => async () => { await updates.cancelDownload(); await updates.pending; });
    child.provide('updates', updates);
  } },
  };
}
module.exports = { applicationPlugins };

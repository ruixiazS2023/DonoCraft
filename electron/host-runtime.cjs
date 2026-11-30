const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { compositionInput, compileComposition, bundledComposition, loadComposition, saveRecovery, restoreOfficial } = require('./official-composition.cjs');
// Only shipped factories can satisfy a composition row. User packages still enter PluginHost's sandbox.
async function createOfficialHost({ pluginHost, localTasks, createAgentRuntime, desktop }) {
  if ((!desktop && (!pluginHost || !localTasks)) || (createAgentRuntime !== undefined && typeof createAgentRuntime !== 'function')) throw new Error('官方宿主依赖无效');
  const directory = desktop?.app.getPath('userData');
  if(directory)require('./composition-packages.cjs').recoverCompositionInstall(directory);
  const selection = directory ? loadComposition(directory) : { plan: compileComposition(bundledComposition('default')), issue: null };
  let plan = selection.plan, issue = selection.issue;
  const recoveryState = { active: plan.mode === 'recovery' };
  const { Context } = await import(pathToFileURL(path.join(__dirname, 'host-runtime/generated/cordis.mjs')).href);
  const root = new Context(), mounted = new Map();
  let closed = false;
  try {
    const plugins = {
      ...(desktop ? require('./official-application.cjs').applicationPlugins(desktop, recoveryState, () => compositionInput(plan)) : {}),
      screenwriting: { name: 'donocraft.screenwriting', apply(ctx) {
        ctx.provide('screenwriting', { source: () => require('./plugin-studio.cjs').studioSource() });
      } },
      projectTools: { name: 'donocraft.project-tools', apply(ctx) {
        const screenwriting = ctx.screenwriting;
        const host = desktop ? ctx.extensions.pluginHost : pluginHost;
        const local = desktop ? ctx.extensions.pluginLocal : localTasks;
        const assertOpen = () => { if (closed) throw new Error('官方宿主已关闭'); };
        ctx.provide('projectTools', { scoped: project => ({
          tools: () => { assertOpen(); return host.tools(project); },
          run: (entry, input, current, signal) => { assertOpen(); return host.run(entry, input, current, signal); },
          draft: (manifest, files) => { assertOpen(); return host.draft(manifest, files); },
          source: (id, version) => {
            assertOpen();
            if (id.startsWith('local-task:')) {
              if (host.project?.rootPath !== project.rootPath) throw new Error('项目会话已切换');
              return local.readSource(host.project.sessionId, id.slice(11));
            }
            return id === 'template:screenwriter' ? screenwriting.source() : host.store.source(id, version);
          },
        }) });
      } },
      donoExtensions: { name: 'donocraft.dono-extensions', apply(ctx) { ctx.provide('donoExtensions', require('./dono-extensions.cjs').createDonoExtensions(ctx)); } },
      dono: { name: 'donocraft.dono', apply(ctx) {
        const tools = ctx.projectTools;
        const factory = createAgentRuntime || ((Runtime) => (project, options) => new Runtime(project, options))(require('./agent-runtime.cjs').AgentRuntime);
        ctx.provide('dono', { create: (project, options) => factory(project, { ...options, plugins: tools.scoped(project), donoExtensions: ctx.donoExtensions }) });
      } },
      projects: { name: 'donocraft.projects', apply(ctx) {
        const projects = require('./official-projects.cjs').createProjectServices(ctx, {
          state: ctx.projectState, policy: ctx.policy, settings: ctx.settings, extensions: ctx.extensions,
          dono: recoveryState.active ? null : ctx.dono, readOnly: recoveryState.active, models: ctx.models, desktop,
        });
        ctx.provide('projects', projects);
        ctx.effect(() => () => projects.dispose());
      } },
    };
    const standalone = new Set(['screenwriting', 'projectTools', 'donoExtensions', 'dono', 'workbench']);
    async function mount(current, allowRecovery = true) {
      for (const row of current.plugins) {
        if (mounted.has(row.service) || !desktop && !standalone.has(row.service)) continue;
        const plugin = row.service === 'workbench' ? { name: 'donocraft.workbench', apply: ctx => require('./official-workbench.cjs').workbenchPlugin(row.config.manifest).apply(ctx) } : plugins[row.service];
        if (!plugin) throw new Error('缺少随包官方插件实现');
        const fiber = root.plugin({ ...plugin, inject: row.requires.filter(service => desktop || standalone.has(service)) });
        try { await fiber; mounted.set(row.service, fiber); }
        catch (error) {
          await fiber.dispose();
          if (!desktop || !allowRecovery || !['dono', 'workbench', 'donoExtensions'].includes(row.service)) throw error;
          recoveryState.active = true; issue = 'official-plugin-failure';
          root.get('extensions')?.pluginEvents.stop();
          plan = compileComposition(bundledComposition('recovery'));
          const retained = new Set(plan.plugins.map(entry => entry.service));
          for (const [service, mountedFiber] of [...mounted].reverse()) if (!retained.has(service)) {
            await mountedFiber.dispose(); mounted.delete(service);
          }
          saveRecovery(directory);
          await mount(plan, false);
          return;
        }
      }
    }
    await mount(plan);
    if (recoveryState.active) root.get('extensions')?.pluginEvents.stop();
    const services = desktop ? { models: root.models, appUpdates: root.updates, state: root.projectState,
      settings: root.settings, extensions: root.extensions } : null;
    const dono = recoveryState.active ? null : root.dono;
    return {
      services,
      workbench: root.workbench,
      composition: { id: plan.id, mode: plan.mode, implementations: plan.plugins.map(row => row.use), issue },
      restoreOfficial: () => { if (!directory) throw new Error('仅桌面版可恢复官方组合'); restoreOfficial(directory); },
      projects: desktop ? root.projects : null,
      createDono(project, options) {
        if (closed) throw new Error('官方宿主已关闭');
        if (!dono) throw new Error('恢复模式不能启动制作');
        return dono.create(project, options);
      },
      async dispose() { closed = true; await root.fiber.dispose(); },
    };
  } catch (error) { closed = true; await root.fiber.dispose(); throw error; }
}
module.exports = { createOfficialHost };

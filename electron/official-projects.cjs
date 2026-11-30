const { trackAsync } = require('./async-resources.cjs');
const { randomUUID } = require('node:crypto');
const { ProjectFiles } = require('./project-files.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { MediaLibrary } = require('./media-library.cjs');
const { VideoExporter } = require('./video-exporter.cjs');
const { ImageArtifactLibrary } = require('./image-artifact-library.cjs');
const { AudioArtifactLibrary, voiceSnapshot } = require('./audio-library.cjs');
const { AssetReferenceError, AssetReferenceLibrary } = require('./asset-reference-library.cjs');
const { ProviderSettingsError } = require('./provider-settings.cjs');
const { listShots, workflowState } = require('./project-store.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
const { captureEffectiveSettings } = require('./playbook-store.cjs');
const { continuityState, snapshotOf } = require('./continuity-store.cjs');

const mapNames = ['projectSessions', 'canvasMeasurements', 'queues', 'workflowRunners', 'agentRuntimes', 'mediaLibraries', 'videoExporters', 'imageArtifactLibraries', 'audioArtifactLibraries', 'assetReferenceLibraries', 'projectFiles', 'pendingPluginBundles', 'agentAttachments'];
function createProjectState() { return { ...Object.fromEntries(mapNames.map(name => [name, new Map()])), activeProject: null }; }

function createProjectServices(ctx, { state, policy, settings, extensions, dono, models, desktop, readOnly = false }) {
  const { projectSessions, canvasMeasurements, queues, workflowRunners, agentRuntimes, mediaLibraries, videoExporters, imageArtifactLibraries, audioArtifactLibraries, assetReferenceLibraries, projectFiles, pendingPluginBundles, agentAttachments } = state;
  const { providerSettings, agentVideoCapabilities, userMemory, requestPatterns, recentProjects } = settings;
  const { pluginHost, pluginLocal, pluginNodes, pluginAgents, pluginPreviews, pluginViews } = extensions;
  const { app, nativeImage, electronFetch, notifyWorkspace } = desktop;
  let activeProject = null, session = null, closed = false, activating = Promise.resolve();
  const scopes = new Map();
  const waits = new Map();
  const assertActive = project => { if (closed || activeProject?.rootPath !== project.rootPath) throw new Error('项目会话已失效'); };
  function createQueue(project, current = null) {
    const providers = [], defaultProviderIds = { image: 'local-demo', video: 'local-demo', audio: 'local-demo' };
    const { createMediaConnectionProvider } = require('./media-connection.cjs');
    const info = providerSettings.publicInfo();
    try {
      const referenceLibrary = assetReferenceLibraries.get(project.rootPath);
      for (const kind of ['image', 'video', 'audio']) {
        for (const credentials of providerSettings.mediaCredentials(kind)) {
          const options = { ...credentials, custom: credentials.providerId === 'custom', fetchImpl: (url, init) => electronFetch(url, init),
            readReference: versionId => referenceLibrary.preview(versionId),
            uploadVideoReference: (reference, signal) => require('./video-reference-upload.cjs').uploadVideoReference(reference, { signal }),
            readVideoReference: (artifactId, signal) => require('./video-reference.cjs').readVideoReference(project, artifactId, signal),
            readMediaInput: artifactId => imageArtifactLibraries.get(project.rootPath).preview(artifactId),
            readAudioReference: async artifactId => { const snapshot = require('./audio-library.cjs').audioReferenceSnapshot(project, artifactId);
              return { ...snapshot, file: await audioArtifactLibraries.get(project.rootPath).preview(snapshot.artifactId) }; },
          };
          const library = kind === 'image' ? imageArtifactLibraries.get(project.rootPath)
            : kind === 'audio' ? audioArtifactLibraries.get(project.rootPath) : mediaLibraries.get(project.rootPath);
          const bound = createMediaConnectionProvider(kind, credentials, { ...options,
            registerArtifact: (file, metadata) => kind === 'audio' ? library.register(file, metadata) : library.registerGeneratedArtifact(file, metadata),
            findArtifact: id => kind === 'audio' ? library.find(id) : library.generatedArtifactForJob(id),
          });
          providers.push(bound);
          if (credentials.profileId === info[kind].profileId) defaultProviderIds[kind] = bound.id;
        }
      }
    } catch { throw new ProviderSettingsError('生成服务初始化失败，请检查模型配置后重新打开项目'); }
    if (current) return current.refreshProviders(providers, defaultProviderIds);
    const queue = new JobQueue(project, { allowDemoGeneration: !app.isPackaged, assertCreate: () => policy.assertCreate(), providers, defaultProviderIds, onChange: () => notifyWorkspace({ projectId: project.id }) });
    if (readOnly) queue.stop();
    waits.get(project.rootPath).push(trackAsync(queue, ['execute', 'cancel']));
    return queue;
  }

  function replaceProjectQueues() {
    for (const current of queues.values()) createQueue(current.project, current);
  }

  function assertProviderSwitchAllowed(candidate) {
    for (const queue of queues.values()) {
      const protectedJobs = queue.list().filter(job => ['queued', 'running', 'reconciling'].includes(job.status) && job.executionLocation === 'remote');
      if (protectedJobs.some(job => !candidate.mediaRuntime?.[job.provider]?.includes(job.model))) {
        throw new ProviderSettingsError('这份连接仍有待完成的原任务；请保留其地址、密钥和任务模型。其他连接可以单独修改');
      }
    }
    if (candidate.agentRuntime !== providerSettings.runtimeSnapshot().agentRuntime && ([...agentRuntimes.values()].some(runtime => runtime.isBusy()) || pluginAgents?.isBusy())) {
      throw new ProviderSettingsError('Dono 正在调用这份语言模型连接，请等待或停止后再修改它');
    }
  }

  function requiresImage(project, mode) {
    const providerKind = mode === "video" || mode === "review" ? "video" : "image";
    return queues.get(project.rootPath)?.info(providerKind).kinds.includes("image") !== false;
  }

  function projectContinuity(project, shotId, mode) {
    return continuityState(project, shotId, mode, { requiresImage: requiresImage(project, mode) });
  }

  function prepareTrustedJobInput(project, input, { validateConfig = false, allowLineageOverride = false } = {}) {
    if (!input) return input;
    if (input.scope === 'project') {
      if (input.kind !== 'image' || input.shot !== 'PROJECT' || input.shotId || input.configId || input.nodeId) throw new Error('项目图片生成输入无效');
      return { ...input, shotId: null, assetRefs: [], settingSnapshot: captureEffectiveSettings(project), playbookSource: null };
    }
    const shot = listShots(project).find((item) => input.shotId ? item.id === input.shotId : item.shotNumber === input.shot);
    if (!shot) throw new Error('镜头不存在或不属于当前项目');
    if (input.configId) {
      const workspace = readWorkspace(project);
      const config = workspace.configs[input.configId];
      if (!config || config.shotId !== shot.id || config.kind !== input.kind || config.revision !== input.configRevision) throw new Error('生成配置已变化，请重新检查');
      if (validateConfig && (config.prompt !== input.prompt || (config.model || '') !== (input.model || '') || config.aspectRatio !== input.aspectRatio || config.durationSeconds !== input.durationSeconds ||
          (config.seed ? Number(config.seed) : null) !== (input.seed ?? null) || (!allowLineageOverride && (config.parentJobId !== (input.parentJobId || null) ||
          (config.parentJobId ? config.changeNote : '') !== (input.changeNote || '') || JSON.stringify(config.playbookSource || null) !== JSON.stringify(input.playbookSource || null))))) throw new Error('生成配置已变化，请重新检查');
      if (input.nodeId && !workflowState(project).nodes.some(node => node.id === input.nodeId && node.data.configId === config.id && node.shotId === shot.id)) throw new Error('节点配置不匹配');
      const frozen = workflowRunners.get(project.rootPath).frozenInput({ id: input.nodeId || config.id, shotId: shot.id, data: { kind: config.kind, configId: config.id } }, workspace, listShots(project));
      const trustedInput = { ...input };
      // A control removed from the saved configuration must not survive from the renderer.
      if (input.kind === 'video') for (const key of Object.keys(require('../shared/video-generation-controls.cjs').videoControlFields)) delete trustedInput[key];
      return { ...trustedInput, ...require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(frozen), shotId: shot.id, assetRefs: frozen.assetRefs, settingSnapshot: frozen.settingSnapshot,
        ...(input.kind === 'video' ? { resolution: frozen.resolution, durationSeconds: frozen.durationSeconds, videoReference: frozen.videoReference, additionalVideoReferences: frozen.additionalVideoReferences, audioReference: frozen.audioReference, additionalAudioReferences: frozen.additionalAudioReferences, videoInputMode: frozen.videoInputMode } : {}),
        providerId: frozen.providerId,
        ...(input.kind === 'audio' ? { voice: frozen.voice, audioOffsetSeconds: frozen.audioOffsetSeconds } : {}) };
    }
    if (input.kind === 'audio') return { ...input, shotId: shot.id, assetRefs: [], voice: voiceSnapshot(project, input.voice?.id),
      settingSnapshot: captureEffectiveSettings(project, shot.id) };
    const state = projectContinuity(project, shot.id, input.kind);
    if (validateConfig && state.summary.errors > 0) {
      // Say what is missing, so the user knows what to fix before asking again.
      const issue = state.issues.find((item) => item.severity === 'error');
      throw new Error(`还不能生成：${issue.title}。${issue.detail}`);
    }
    return { ...input, shotId: shot.id, assetRefs: snapshotOf(state.references),
      ...(input.kind === 'video' ? { resolution: input.resolution || queues.get(project.rootPath)?.info('video').resolution || null } : {}),
      settingSnapshot: captureEffectiveSettings(project, shot.id), playbookSource: input.playbookSource || null };
  }


  async function activateNow(project) {
    if (closed) throw new Error('项目服务已关闭');
    activeProject = state.activeProject = null;
    desktop.onActive(null);
    projectSessions.clear();
    pendingPluginBundles.clear();
    pluginPreviews.closeAll();
    pluginViews.releaseAll();
    pluginHost.close();
    if (session) { await session.dispose(); session = null; }
    canvasMeasurements.delete(project.rootPath);
    if (!scopes.has(project.rootPath)) {
      const scope = ctx.isolate('projectRuntime');
      const fiber = scope.plugin({ name: 'donocraft.project', apply(child) {
        const pending = []; waits.set(project.rootPath, pending);
        child.effect(() => async () => {
          agentRuntimes.get(project.rootPath)?.stopAll();
          workflowRunners.get(project.rootPath)?.stop();
          queues.get(project.rootPath)?.stop();
          mediaLibraries.get(project.rootPath)?.stop();
          videoExporters.get(project.rootPath)?.stop();
          await Promise.all(pending.map(wait => wait()));
          await Promise.allSettled([...workflowRunners.get(project.rootPath)?.extensionActive.values() || []].map(value => value.promise));
          for (const map of [agentAttachments, projectFiles, mediaLibraries, audioArtifactLibraries, videoExporters, imageArtifactLibraries, assetReferenceLibraries, queues, workflowRunners, agentRuntimes]) map.delete(project.rootPath);
          waits.delete(project.rootPath);
        });
        if (!projectFiles.has(project.rootPath)) projectFiles.set(project.rootPath, new ProjectFiles(project));
        if (!mediaLibraries.has(project.rootPath)) mediaLibraries.set(project.rootPath, new MediaLibrary(project));
        if (!audioArtifactLibraries.has(project.rootPath)) audioArtifactLibraries.set(project.rootPath, new AudioArtifactLibrary(project));
        if (!videoExporters.has(project.rootPath)) videoExporters.set(project.rootPath, new VideoExporter(project, {
          productionState: () => workflowRunners.get(project.rootPath)?.productionState() || { nodes: [] },
        }));
        if (!imageArtifactLibraries.has(project.rootPath)) imageArtifactLibraries.set(project.rootPath, new ImageArtifactLibrary(project, (file) => {
          const decoded = nativeImage.createFromPath(file);
          if (decoded.isEmpty()) throw new Error("图片文件损坏或格式不受支持");
          return decoded.getSize();
        }));
        if (!assetReferenceLibraries.has(project.rootPath)) {
          assetReferenceLibraries.set(project.rootPath, new AssetReferenceLibrary(project, {
            verifyImage: (file) => {
              const decoded = nativeImage.createFromPath(file);
              if (decoded.isEmpty()) throw new AssetReferenceError("参考图文件损坏或格式不受支持");
              return decoded.getSize();
            },
          }));
        }
        if (!queues.has(project.rootPath)) queues.set(project.rootPath, createQueue(project));
        if (!workflowRunners.has(project.rootPath)) workflowRunners.set(project.rootPath, new WorkflowRunner(project, queues.get(project.rootPath), { paused: readOnly, assertCreate: () => policy.assertCreate() }));
        else workflowRunners.get(project.rootPath).setQueue(queues.get(project.rootPath));
        if (dono && !agentRuntimes.has(project.rootPath)) agentRuntimes.set(project.rootPath, dono.create(project, {
          queue: queues.get(project.rootPath),
          assertCreate: () => { policy.assertCreate(); assertActive(project); },
          workflow: workflowRunners.get(project.rootPath),
          canvasMeasurements: () => canvasMeasurements.get(project.rootPath) || {},
          videoExporter: videoExporters.get(project.rootPath),
          userMemory,
          requestPatterns,
          videoCapability: () => agentVideoCapabilities.resolve(providerSettings.credentials('agent')),
          uploadAgentVideo: (reference, signal) => require('./video-reference-upload.cjs').uploadVideoReference(reference, { signal }),
          modelFactory: () => { policy.assertCreate(); const credentials = providerSettings.credentials('agent'); return models.create(credentials, { videoCapability: agentVideoCapabilities.lookup(credentials), fetchImpl: electronFetch }); },
          snapshotModelFactory: () => { const credentials = providerSettings?.credentials('agent'); return () => { policy.assertCreate(); return models.create(credentials, { videoCapability: agentVideoCapabilities.lookup(credentials), fetchImpl: electronFetch }); }; },
          prepareJobInput: (input) => prepareTrustedJobInput(project, input, { validateConfig: true, allowLineageOverride: true }),
          onProgress: (runId, progress, status) => desktop.emit("agent-runs:progress", { projectId: project.id, runId, progress, status }),
        }));
        else if (dono) agentRuntimes.get(project.rootPath).setQueue(queues.get(project.rootPath));

        agentAttachments.set(project.rootPath, new AgentAttachments(project, { mediaLibrary: mediaLibraries.get(project.rootPath) }));
        const runtime = agentRuntimes.get(project.rootPath); if (runtime) runtime.suspended = true;
        for (const [resource, methods] of [
          [runtime, ['deliver', 'executeTurn']],
          [mediaLibraries.get(project.rootPath), ['withRegistration', 'importFileNow', 'transcode']],
          [videoExporters.get(project.rootPath), ['export']],
          [assetReferenceLibraries.get(project.rootPath), ['importFile', 'importAssets']],
          [projectFiles.get(project.rootPath), ['import']],
          [agentAttachments.get(project.rootPath), ['import', 'importProject']],
        ]) if (resource) pending.push(trackAsync(resource, methods));
        child.provide('projectRuntime', { project, queue: queues.get(project.rootPath), workflow: workflowRunners.get(project.rootPath), dono: agentRuntimes.get(project.rootPath) });

      } });
      try { await fiber; scopes.set(project.rootPath, fiber); }
      catch (error) { await fiber.dispose(); throw error; }
    }
    const current = { ...project, sessionId: randomUUID() };
    activeProject = state.activeProject = current;
    projectSessions.set(current.sessionId, current);
    const assertCurrent = () => {
      if (closed || activeProject?.sessionId !== current.sessionId) throw new Error('项目会话已失效');
    };
    try {
      const runtime = agentRuntimes.get(project.rootPath);
      const sessionFiber = ctx.plugin({ name: 'donocraft.project-session', apply(child) {
        child.effect(() => async () => {
          pluginHost.close();
          pluginLocal.close();
          await Promise.allSettled([runtime?.suspend(), ...pluginAgents.active.values()].map(value => value?.promise || value));
          await Promise.allSettled([...pluginLocal.active.values()].map(value => value.promise));
        });
        pluginHost.open(current);
        runtime?.resume(assertCurrent);
      } });
      try { session = await sessionFiber; }
      catch (error) { await sessionFiber.dispose(); throw error; }
      if (closed) throw new Error('项目服务已关闭');
      if (readOnly) mediaLibraries.get(project.rootPath).stop();
      else mediaLibraries.get(project.rootPath).kick();
      queues.get(project.rootPath).kick();
      workflowRunners.get(project.rootPath).extensions = pluginNodes.scoped(project);
      workflowRunners.get(project.rootPath).tick();
      try { recentProjects.remember(project); }
      catch (error) { current.warning = require('./operation-error.cjs').operationError(error, '项目已打开，但最近项目列表未能保存；原记录保留'); }
      desktop.onActive(current);
      return current;
    } catch (error) {
      activeProject = state.activeProject = null; projectSessions.clear(); desktop.onActive(null); throw error;
    }
  }
  function activate(project) {
    const pending = activating.then(() => activateNow(project));
    activating = pending.catch(() => {});
    return pending;
  }
  async function quiesce() {
    closed = true;
    activeProject = state.activeProject = null;
    desktop.onActive(null);
    projectSessions.clear();
    await activating;
    activeProject = state.activeProject = null;
    projectSessions.clear(); desktop.onActive(null);
    pluginHost.close(); pluginPreviews.closeAll(); pluginViews.releaseAll(); pluginLocal.close(); extensions.pluginEvents.stop();
    if (session) await session.dispose();
    for (const runtime of agentRuntimes.values()) void runtime.suspend();
    for (const resource of [...queues.values(), ...workflowRunners.values(), ...mediaLibraries.values(), ...videoExporters.values()]) resource.stop();
    await Promise.all([...waits.values()].flatMap(pending => pending.map(wait => wait())));
    await Promise.allSettled([...workflowRunners.values()].flatMap(runner => [...runner.extensionActive.values()].map(value => value.promise)));
    await extensions.settle();
  }
  async function dispose() {
    await quiesce();
    closed = true;
    activeProject = state.activeProject = null;
    projectSessions.clear();
    await activating;
    if (session) await session.dispose();
    await Promise.all([...scopes.values()].map(fiber => fiber.dispose()));
  }
  return { ...state, activate, quiesce, dispose, createQueue, replaceProjectQueues, assertProviderSwitchAllowed, requiresImage, projectContinuity, prepareTrustedJobInput };
}
module.exports = { createProjectState, createProjectServices };

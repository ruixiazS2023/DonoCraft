const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, net, protocol, session, shell } = require("electron");
const electronFetch = require('./electron-fetch.cjs').createElectronFetch(net);
const fetch = electronFetch;
const community = require('../shared/community.json');
const { providerResourceUrl } = require('../shared/provider-resources.cjs');
const { createNativeUiLanguage } = require('./ui-language.cjs');
const nativeLanguage = createNativeUiLanguage();
const uiDialog = Object.fromEntries(['showOpenDialog', 'showSaveDialog', 'showMessageBox'].map(method =>
  [method, (window, options) => dialog[method](window, nativeLanguage.dialogOptions(options))]));
const { allowReadonlyChannel, viewOnlyWorkspace } = require('../shared/desktop-write-policy.cjs');
const { prepareUpdate, updateBlockReason, completeUpdate } = require('./app-update-install.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { initializeProject, openProject, renameProject, readDraft, writeDraft, listShots, createShot, setShotStatus, workflowState, saveWorkflow, PROJECT_FILE } = require("./project-store.cjs");
const { randomUUID } = require("node:crypto");
const { isTrustedUrl, resolveRendererFile } = require("./renderer-policy.cjs");
const { createOfficialHost } = require("./host-runtime.cjs");
const { allowRecoveryChannel } = require('../shared/official-workbench.cjs');
const { readWorkspace, saveWorkspace, renameShot, clearShotAdoption } = require("./workspace-store.cjs");
const { mediaResponse } = require("./media-response.cjs");
const { listVoices, saveVoice } = require('./audio-library.cjs');
const { AssetReferenceError } = require("./asset-reference-library.cjs");
const { assetResponse } = require("./asset-response.cjs");
const { createBackup, restoreBackup } = require("./project-backup.cjs");
const { DEFAULT_PROJECTS_ROOT_NAME, ensureProjectsRoot, resolveNewProjectPath } = require("./project-workspace.cjs");
const { ProviderSettingsError } = require("./provider-settings.cjs");
const {
  applyItem,
  applyTemplate,
  inspectItem,
  listItems,
  readSettings,
  savePreset,
  saveRecipe,
  saveSettings,
} = require("./playbook-store.cjs");
const { listMemories, deleteMemory } = require("./memory-store.cjs");
const { SCHEME_PRIVILEGES: PLUGIN_SCHEME } = require("./plugin-sandbox.cjs");
const {
  createAsset,
  normalizeAssetInput,
  createAssetVersion,
  assetDetail,
  listAssets,
  setAssetVersionLocked,
  setShotAssetReference,
  refsEqual,
} = require("./continuity-store.cjs");

app.setName("DonoCraft");

// Honor an explicit isolated profile before reading recent projects or credentials.
const userDataDirectory = app.commandLine.getSwitchValue("user-data-dir");
if (userDataDirectory) {
  if (!path.isAbsolute(userDataDirectory) || path.resolve(userDataDirectory) === path.parse(userDataDirectory).root) {
    throw new Error("用户数据目录必须是非根目录的绝对路径");
  }
  require("node:fs").mkdirSync(userDataDirectory, { recursive: true });
  app.setPath("userData", userDataDirectory);
}

protocol.registerSchemesAsPrivileged([
  { scheme: "donocraft", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: "donocraft-media", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "donocraft-asset", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "donocraft-file", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  { scheme: "donocraft-image", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: 'donocraft-audio', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  // Plugin sandbox pages (plugin-sandbox.cjs); served only in the sandbox session.
  PLUGIN_SCHEME,
]);

let mainWindow;
let shuttingDown = false, quitReady = false, quitTask = null, restartRequested = false;
const activeRequestTasks = new Set();
let updateInstalling = false, updateInstallContext = null, activeRequests = 0;
const updateCacheDirectory = path.join(app.getPath('userData'), 'updates');
let appUpdates;
async function installUpdate(downloaded) {
    if (!app.isPackaged) throw new Error('开发预览不能替换应用，请在已安装的桌面版中更新');
    const reason = updateBlockReason({ requests: activeRequests, queues: [...queues.values()], agents: [...agentRuntimes.values(), ...[pluginAgents,pluginLocal].filter(Boolean)],
      media: [...mediaLibraries.values()], references: [...assetReferenceLibraries.values()],
      exporters: [...videoExporters.values()], workflows: [...workflowRunners.values()] });
    if (reason) throw new Error(reason);
    updateInstalling = true;
    try {
      updateInstallContext = await prepareUpdate(downloaded, { cacheDirectory: updateCacheDirectory, userDataDirectory: app.getPath('userData') });
      app.quit();
    } catch (error) { updateInstalling = false; updateInstallContext = null; throw error; }
}

let activeProject = null;
let projectSessions;
let canvasMeasurements;
let queues;
let workflowRunners;
let agentRuntimes;
let mediaLibraries;
let videoExporters;
let imageArtifactLibraries;
let audioArtifactLibraries;
let assetReferenceLibraries;
let projectFiles;
let agentAttachments;
let recentProjects;
let providerSettings;
let agentVideoCapabilities;
let userMemory;
let requestPatterns;
// The user's local plugins and the sandbox their tools run in; both application-wide.
let plugins;
let pluginSandbox;
let pluginHost;
let officialHost;
let pluginViews;
let pluginAgents;
let pluginNodes;
let pluginEvents;
let pluginLocal;
let pluginSharing;
let pendingPluginBundles;
let pluginPreviews;
const viewService = sessionId => pluginPreviews?.views(sessionId) || pluginViews;
const ownsInstanceLock = app.requestSingleInstanceLock();
app.on("second-instance", () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

let createQueue, replaceProjectQueues, assertProviderSwitchAllowed, projectContinuity, prepareTrustedJobInput;

function notifyWorkspace(change) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('workspace:changed', change);
}

function activateProject(project) { return officialHost.projects.activate(project); }

function isDevelopment() {
  return !app.isPackaged && process.argv.includes("--dev");
}

function getRendererUrl() {
  return process.env.VCRAFT_DEV_SERVER_URL || process.env.DONOCRAFT_DEV_SERVER_URL || "http://localhost:3000";
}

function sendProjectChanged() {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("project:changed", activeProject);
}

function registerProductionProtocol() {
  protocol.handle('donocraft-audio', async request => {
    try {
      const url = new URL(request.url);
      const match = /^\/([\da-f-]{36})\/([\da-f-]{36})$/.exec(url.pathname);
      const project = match && projectSessions.get(match[1]);
      if (url.host !== 'app' || url.username || url.password || !project || activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      const file = await audioArtifactLibraries.get(project.rootPath).preview(match[2]);
      if (activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      return mediaResponse(file, request, path.extname(file).toLowerCase() === '.wav' ? 'audio/wav' : 'audio/mpeg');
    } catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle("donocraft-image", async (request) => {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    try {
      const url = new URL(request.url);
      if (url.host !== "app" || url.username || url.password) return new Response(null, { status: 404 });
      const match = /^\/([\da-f-]{36})\/([\da-f-]{36})$/.exec(url.pathname);
      const project = match && projectSessions.get(match[1]);
      if (!project || activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      const artifact = await imageArtifactLibraries.get(project.rootPath).preview(match[2]);
      if (activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      const response = await assetResponse(artifact, request);
      return activeProject?.sessionId === match[1] ? response : new Response(null, { status: 404 });
    } catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle("donocraft-file", async (request) => {
    try {
      const url = new URL(request.url);
      const sessionId = url.pathname.slice(1);
      const project = projectSessions.get(sessionId);
      if (url.host !== "app" || url.username || url.password || !project || activeProject?.sessionId !== sessionId) return new Response(null, { status: 404 });
      const { file, mimeType } = await projectFiles.get(project.rootPath).preview(url.searchParams.get("path"));
      if (activeProject?.sessionId !== sessionId) return new Response(null, { status: 404 });
      return mediaResponse(file, request, mimeType);
    } catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle("donocraft-asset", async (request) => {
    if (!["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    try {
      const url = new URL(request.url);
      if (url.host !== "app" || url.username || url.password) return new Response(null, { status: 404 });
      const match = /^\/([\da-f-]{36})\/([\da-f-]{36})$/.exec(url.pathname);
      const project = match && projectSessions.get(match[1]);
      if (!project || activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      const asset = await assetReferenceLibraries.get(project.rootPath).preview(match[2]);
      if (activeProject?.sessionId !== match[1]) return new Response(null, { status: 404 });
      const response = await assetResponse(asset, request);
      return activeProject?.sessionId === match[1] ? response : new Response(null, { status: 404 });
    } catch { return new Response(null, { status: 404 }); }
  });
  protocol.handle("donocraft-media", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host !== "app" || url.username || url.password) return new Response(null, { status: 404 });
      const match = /^\/([\da-f-]{36})\/([\da-f-]{36})$/.exec(url.pathname);
      const project = match && projectSessions.get(match[1]);
      if (!project) return new Response(null, { status: 404 });
      const file = await mediaLibraries.get(project.rootPath).previewPath(match[2]);
      return await mediaResponse(file, request);
    } catch { return new Response(null, { status: 404 }); }
  });
  if (isDevelopment()) return;
  protocol.handle("donocraft", async (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    const resolvedTarget = await resolveRendererFile(request.url, path.join(__dirname, "..", "out"));
    if (!resolvedTarget) return new Response("Not found", { status: 404 });
    return electronFetch(pathToFileURL(resolvedTarget).toString());
  });
}

function registerIpc() {
  const assertSender = (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents ||
        event.senderFrame !== mainWindow.webContents.mainFrame ||
        !isTrustedUrl(event.senderFrame.url, isDevelopment() ? getRendererUrl() : undefined)) {
      throw new Error("不允许的桌面请求来源");
    }
  };
  const handle = (channel, listener) => ipcMain.handle(channel, async (event, ...args) => {
    assertSender(event);
    if(pluginSharing?.blocked&&channel.startsWith('plugins:')&&!allowReadonlyChannel(channel))throw new Error('组合安装等待恢复，请重启应用');
    if (officialHost.workbench.mode === 'recovery' && !allowRecoveryChannel(channel)) throw new Error('当前为恢复模式，已禁止制作和项目修改');
    if (shuttingDown && !allowReadonlyChannel(channel)) throw new Error('应用正在退出收尾，已暂停新操作');
    if (channel.startsWith('app-updates:')) return listener(...args);
    if (updateInstalling) throw new Error('正在准备重启更新，请稍后再操作');
    activeRequests++;
    const task = Promise.resolve().then(() => listener(...args));
    activeRequestTasks.add(task);
    try {
      const value = await task;
      const settings = /^(provider-settings:(save|agent-model|profile-enabled|remove-key)|user-memory:delete|memory:clear|plugins:(install|reject|enable|disable|rollback|remove|bundle-import|studio-composition))$/.test(channel);
      const changed = /^(shots:(create|rename|update-status|clear-adoption)|jobs:(enqueue|cancel|retry|recover|select|releaseUnknown|save-settings)|workflow:(save)|workflow-runs:(create|choose-candidate|cancel|retry|review)|agent:(attach-files|attach-project-files|send|steer-inbox|resume-inbox|take-inbox|fork|thread-delete|thread-rename|undo-turn|apply-turn|continue-applied|discard-turn)|agent-runs:(update-parameters|confirm|batch|stop)|production:edit|continuity:(create-asset|create-version|import-reference|import-assets)|canvas:import|media:(import|retry|register-artifact|select-artifact)|project-files:import)/.test(channel);
      if (settings || changed) notifyWorkspace({ projectId: projectSessions.get(args[0])?.id, settings,
        files: /^(media:|canvas:import|project-files:import|agent:attach-)/.test(channel) });
      return value;
    } finally { activeRequests--; activeRequestTasks.delete(task); }
  });
  handle('workspace:read-async', sessionId => readWorkspace(currentProjectFor(sessionId)));
  handle('ui:language', language => nativeLanguage.setLanguage(language));
  handle('clipboard:write-text', text => {
    if (typeof text !== 'string' || text.length > 4000) throw new Error('复制内容无效');
    return clipboard.writeText(text);
  });
  handle('community:copy-qq-group', () => clipboard.writeText(community.qqGroup));
  handle('provider-settings:open-resource', (providerId, resource) => shell.openExternal(providerResourceUrl(providerId, resource)));
  handle('application:repair-installation', () => shell.openExternal(require('./native-recovery.cjs').OFFICIAL_DOWNLOAD_URL));
  handle('application:workbench', () => officialHost.workbench);
  handle('application:restore-official', () => { if(pluginSharing.busy)throw new Error('请等待安装完成');officialHost.restoreOfficial(); restartRequested=true;app.quit();return true; });
  handle('application:composition-status',()=>pluginSharing.compositionStatus());
  handle('application:restore-composition',()=>{pluginSharing.restoreComposition();restartRequested=true;app.quit();return true;});
  handle('application:restart',()=>{restartRequested=true;app.quit();return true;});
  handle('window:fullscreen-status', () => mainWindow?.isFullScreen() || false);
  handle('window:fullscreen-set', value => {
    if (typeof value !== 'boolean') throw new Error('全屏状态无效');
    mainWindow?.setFullScreen(value);
  });
  handle('app-updates:status', () => appUpdates.getStatus());
  handle('app-updates:check', () => appUpdates.check());
  handle('app-updates:download', () => appUpdates.download());
  handle('app-updates:cancel', () => appUpdates.cancelDownload());
  handle('app-updates:install', () => appUpdates.install());
  // Bounded synchronous writes let beforeunload wait for the SQLite commit.
  // No renderer-provided filesystem paths are accepted.
  for (const channel of ["draft:read", "draft:write"]) {
    ipcMain.on(channel, (event, sessionId, draft) => {
      try {
        assertSender(event);
    if (officialHost.workbench.mode === 'recovery' && !allowRecoveryChannel(channel)) throw new Error('当前为恢复模式，已禁止制作和项目修改');
    if (shuttingDown && !allowReadonlyChannel(channel)) throw new Error('应用正在退出收尾，已暂停新操作');
        const project = projectSessions.get(sessionId);
        if (!project) throw new Error("项目会话已失效，请重新打开项目");
        const value = channel === "draft:read" ? readDraft(project) : writeDraft(project, draft);
        event.returnValue = { ok: true, value };
      } catch {
        event.returnValue = { ok: false, error: "项目草稿读写失败，请检查磁盘、项目文件及剧本长度（最多 200000 字符）" };
      }
    });
  }
  for (const channel of ["workspace:read", "workspace:write", "workspace:workflow"]) {
    ipcMain.on(channel, (event, sessionId, input, base, canvas) => {
      try {
        assertSender(event);
    if (officialHost.workbench.mode === 'recovery' && !allowRecoveryChannel(channel)) throw new Error('当前为恢复模式，已禁止制作和项目修改');
    if (shuttingDown && !allowReadonlyChannel(channel)) throw new Error('应用正在退出收尾，已暂停新操作');
        const project = projectSessions.get(sessionId);
        if (!project || activeProject?.sessionId !== sessionId) throw new Error('项目会话已失效');
        if (officialHost.workbench.mode === 'recovery' && channel === 'workspace:write') {
          const saved = readWorkspace(project);
          input = viewOnlyWorkspace(saved, input, base, canvas, workflowState(project));
          base = saved; canvas = null;
        }
        event.returnValue = { ok: true, value: channel === 'workspace:read' ? readWorkspace(project) : channel === 'workspace:workflow' ? saveWorkflow(project, input, base || null) : saveWorkspace(project, input, base || null, canvas || null) };
      } catch (error) {
        event.returnValue = { ok: false, error: /^(工作区|画布|当前为恢复模式)/.test(error.message) ? error.message : '工作区保存失败，请检查输入、磁盘或项目会话' };
      }
    });
  }
  handle("runtime:get-info", () => ({
    mode: isDevelopment() ? "development" : "production",
    platform: process.platform,
    appVersion: app.getVersion(),
    desktop: true,
  }));
  const providerSettingsAction = (operation) => {
    try { return operation(); }
    catch (error) {
      if (error instanceof ProviderSettingsError) throw new Error(error.message);
      throw new Error("模型服务配置操作失败");
    }
  };
  handle("provider-settings:get", () => providerSettingsAction(() => providerSettings.publicInfo()));
  handle('voices:list', sessionId => listVoices(currentProjectFor(sessionId)));
  handle('audio-references:list', sessionId => { const project = currentProjectFor(sessionId); return require('./audio-library.cjs').listAudioReferences(project).map(ref => ({ ...ref, previewUrl: `donocraft-audio://app/${sessionId}/${ref.artifactId}` })); });
  handle('audio-references:import', async sessionId => {
    const project = currentProjectFor(sessionId);
    const result = await uiDialog.showOpenDialog(mainWindow, { title: '导入声音参考', properties: ['openFile'], filters: [{name:'音频',extensions:['mp3','wav']}] });
    if (result.canceled || !result.filePaths[0]) return null;
    const reference = await audioArtifactLibraries.get(project.rootPath).importReference(result.filePaths[0], undefined, () => currentProjectFor(sessionId));
    currentProjectFor(sessionId);
    return reference;
  });
  handle('voices:save', (sessionId, input) => saveVoice(currentProjectFor(sessionId), input));
  handle("provider-settings:agent-models", (input) => providerSettings.listAgentModels(fetch, input));
  handle("provider-settings:agent-model", (model, profileId) => providerSettingsAction(() => {
    return providerSettings.setAgentModel(model, profileId);
  }));
  handle("provider-settings:save", (input) => providerSettingsAction(() => {
    const candidate = providerSettings.previewSave(input);
    assertProviderSwitchAllowed(candidate);
    const result = providerSettings.save(input);
    replaceProjectQueues();
    return result;
  }));
  handle("provider-settings:profile-enabled", (profileId, enabled) => providerSettingsAction(() => {
    assertProviderSwitchAllowed(providerSettings.previewProfileEnabled(profileId, enabled));
    const result = providerSettings.setProfileEnabled(profileId, enabled); replaceProjectQueues(); return result;
  }));
  handle("provider-settings:remove-key", (kind, providerId, profileId) => providerSettingsAction(() => {
    assertProviderSwitchAllowed(providerSettings.previewRemove(kind, providerId, profileId));
    const result = providerSettings.removeApiKey(kind, providerId, profileId);
    replaceProjectQueues();
    return result;
  }));

  handle("project:get-active", () => activeProject);
  handle("shots:list", (sessionId) => {
    const project = projectSessions.get(sessionId); if (!project || activeProject?.sessionId !== sessionId) throw new Error("项目会话已失效");
    return listShots(project);
  });
  handle("shots:create", (sessionId, input) => {
    const project = projectSessions.get(sessionId); if (!project || activeProject?.sessionId !== sessionId) throw new Error("项目会话已失效");
    return createShot(project, input);
  });
  handle("shots:update-status", (sessionId, shotId, status) => {
    const project = projectSessions.get(sessionId); if (!project || activeProject?.sessionId !== sessionId) throw new Error("项目会话已失效");
    if (status === "approved") {
      const shot = listShots(project).find((item) => item.id === shotId);
      if (!shot) throw new Error("镜头不存在或不属于当前项目");
      const adopted = mediaLibraries.get(project.rootPath).listArtifacts(shotId).find((item) => item.selected_at && item.media_status === 'ready');
      if (adopted) {
        // Canvas frames are the complete input selection, and may intentionally
        // differ from the shot's general references. Use the same adopted-input
        // validation as delivery, including changed upstream frames/configuration.
        videoExporters.get(project.rootPath).prepare({ shotIds: [shotId], aspectRatio: '16:9', resolution: '720p', includeAudio: false });
        const input = adopted.job_id ? queues.get(project.rootPath).input(adopted.job_id) : null;
        if (!input?.configId && adopted.source_type === 'generated') {
          const check = projectContinuity(project, shotId, 'assets');
          if (check.summary.errors > 0 || check.issues.some((issue) => issue.code === 'video-assets-outdated')) throw new Error('采用版本的参考需要重新核对');
        }
        return setShotStatus(project, shotId, status);
      }
      throw new Error('请先采用一个已就绪的真实视频产物，再提交审核');
    }
    return setShotStatus(project, shotId, status);
  });
  handle("workflow:get", (sessionId) => workflowState(currentProjectFor(sessionId)));
  handle('workflow:layout-preview', (sessionId, input) => require('./canvas-layout.cjs').previewCanvasLayout(currentProjectFor(sessionId), input));
  handle('workflow:measurements', (sessionId, input) => {
    const project = currentProjectFor(sessionId);
    canvasMeasurements.set(project.rootPath, require('../shared/canvas-layout.cjs').canvasSizes(workflowState(project).nodes, input));
  });
  handle('jobs:settings', sessionId => queues.get(currentProjectFor(sessionId).rootPath).settings());
  handle('jobs:save-settings', (sessionId, input) => queues.get(currentProjectFor(sessionId).rootPath).saveSettings(input));
  handle("workflow-runs:list", (sessionId) => workflowRunners.get(currentProjectFor(sessionId).rootPath).list());
  handle('workflow:production-state', (sessionId) => workflowRunners.get(currentProjectFor(sessionId).rootPath).productionState());
  handle('workflow-runs:quote', (sessionId, input) => {
    const project = currentProjectFor(sessionId);
    const preview = workflowRunners.get(project.rootPath).preview(input);
    const queue = queues.get(project.rootPath);
    const sourceNodes = preview.snapshot.nodes.filter(node => node.id !== input.nodeId && input.scope === 'node');
    const sources = sourceNodes.map(node => ({ nodeId: node.id, label: node.label, reused: Boolean(node.reused), kind: node.kind }));
    const shownVersions = new Set(sourceNodes.map(node => preview.inputs.get(node.id)?.reference?.versionId).filter(Boolean));
    for (const reference of input.scope === 'node' ? preview.inputs.get(input.nodeId)?.assetRefs || [] : []) {
      if (shownVersions.has(reference.versionId)) continue;
      shownVersions.add(reference.versionId);
      sources.push({ nodeId: `reference:${reference.versionId}`, label: reference.name, reused: false, kind: 'image' });
    }
    return { fingerprint: preview.fingerprint, generations: preview.generations,
      sources,
      jobs: preview.snapshot.nodes.filter(node => !node.referenceVersionId && !node.mediaArtifactId && !node.reused && ['image', 'video', 'audio'].includes(node.kind))
        .map(node => ({ nodeId: node.id, label: node.label, candidateCount: node.candidateCount,
          voice: preview.inputs.get(node.id)?.voice || null, audioOffsetSeconds: preview.inputs.get(node.id)?.audioOffsetSeconds || 0,
          ...require('../shared/video-generation-controls.cjs').videoControlsSchema.parse(preview.inputs.get(node.id) || {}),
          audioReference: preview.inputs.get(node.id)?.audioReference || null, additionalAudioReferences: preview.inputs.get(node.id)?.additionalAudioReferences || [],
          videoReference: preview.inputs.get(node.id)?.videoReference || null, additionalVideoReferences: preview.inputs.get(node.id)?.additionalVideoReferences || [],
          provider: require('../shared/creation-options.cjs').candidateProviderInfo(queue, node.kind, preview.inputs.get(node.id), node.candidateCount) })) };
  });
  handle("workflow-runs:create", (sessionId, input) => workflowRunners.get(currentProjectFor(sessionId).rootPath).create(input));
  handle('workflow-runs:choose-candidate', (sessionId, runId, nodeId, jobId) => workflowRunners.get(currentProjectFor(sessionId).rootPath).chooseCandidate(runId, nodeId, jobId));
  handle("workflow-runs:cancel", (sessionId, id) => workflowRunners.get(currentProjectFor(sessionId).rootPath).cancel(id));
  handle("workflow-runs:retry", (sessionId, id) => workflowRunners.get(currentProjectFor(sessionId).rootPath).retry(id));
  handle("workflow-runs:review", (sessionId, id, nodeId, input) => workflowRunners.get(currentProjectFor(sessionId).rootPath).review(id, nodeId, input));
  const agentFor = (sessionId) => agentRuntimes.get(currentProjectFor(sessionId).rootPath);
  handle('agent:send', (sessionId, input) => agentFor(sessionId).send(input, { assertCurrent: () => currentProjectFor(sessionId) }));
  handle('agent:attach-files', async (sessionId, sources) => {
    const project = currentProjectFor(sessionId);
    if (sources === undefined) {
      const result = await uiDialog.showOpenDialog(mainWindow, { title: '添加附件', buttonLabel: '添加', properties: ['openFile', 'multiSelections'] });
      if (result.canceled || !result.filePaths.length) return null;
      sources = result.filePaths;
    }
    currentProjectFor(sessionId);
    return agentAttachments.get(project.rootPath).import(sources, { assertCurrent: () => currentProjectFor(sessionId) });
  });
  handle('agent:attach-project-files', (sessionId, relativePaths) => {
    const project = currentProjectFor(sessionId);
    return agentAttachments.get(project.rootPath).importProject(relativePaths, { assertCurrent: () => currentProjectFor(sessionId) });
  });
  handle('agent:thread-rename', (sessionId, threadId, title) => agentFor(sessionId).renameThread(threadId, title));
  handle('agent:thread-delete', (sessionId, threadId) => agentFor(sessionId).deleteThread(threadId));
  handle('agent:threads', (sessionId) => agentFor(sessionId).listThreads());
  handle('agent:inbox', (sessionId, threadId) => agentFor(sessionId).inbox(threadId));
  handle('agent:steer-inbox', (sessionId, id) => agentFor(sessionId).steerQueued(id, { assertCurrent: () => currentProjectFor(sessionId) }));
  handle('agent:resume-inbox', (sessionId, id) => agentFor(sessionId).resumeQueued(id));
  handle('agent:take-inbox', (sessionId, id) => agentFor(sessionId).takeInbox(id));
  handle('agent:fork', (sessionId, id) => agentFor(sessionId).fork(id));
  handle('agent:undo-turn', (sessionId, id) => agentFor(sessionId).undoTurn(id));
  handle('agent:apply-turn', (sessionId, id) => agentFor(sessionId).applyTurn(id));
  handle('agent:continue-applied', (sessionId, id) => agentFor(sessionId).continueAppliedTurn(id, { assertCurrent: () => currentProjectFor(sessionId) }));
  handle('agent:discard-turn', (sessionId, id) => agentFor(sessionId).discardTurn(id));
  handle('agent-runs:list', (sessionId, threadId) => agentFor(sessionId)?.list(threadId ?? null) || []);
  handle('agent-runs:update-parameters', (sessionId, id, expectedRevision, changes) => agentFor(sessionId).updateGenerationParameters(id, expectedRevision, changes));
  handle('agent-runs:confirm', (sessionId, id, expectedRevision) => agentFor(sessionId).confirm(id, {
    expectedRevision,
    chooseExportDestination: () => chooseVideoExportDestination(sessionId),
  }));
  handle('agent-runs:batch', (sessionId, operation, requests) => agentFor(sessionId).processBatch(operation, requests));
  handle('production:edit', (sessionId, input) => {
    const project = currentProjectFor(sessionId);
    require('./agent-production-store.cjs').editProduction(project, input);
    return readWorkspace(project);
  });
  handle('agent-runs:stop', (sessionId, id) => agentFor(sessionId).stop(id));
  handle('conversation:get', (sessionId, threadId) => agentFor(sessionId).recentConversation(threadId));
  handle('conversation:clear', (sessionId, threadId) => agentFor(sessionId).clearConversation(threadId));
  handle('memory:clear', async sessionId => {
    if ([...agentRuntimes.values()].some(runtime => runtime.isBusy())) throw new Error('请等待 Dono 处理完成后再清除记忆');
    if (sessionId !== null) agentFor(sessionId).clearMemory();
    await userMemory.clear();
  });
  handle('memory:list', (sessionId) => listMemories(currentProjectFor(sessionId)));
  handle('memory:delete', (sessionId, id) => deleteMemory(currentProjectFor(sessionId), id));
  handle('memory:undo', (sessionId, scope, id) => agentFor(sessionId).undoMemory(scope, id));
  // The user's preferences belong to the application, not to a project.
  handle('user-memory:list', () => userMemory.active());
  handle('user-memory:delete', (id) => userMemory.delete(id));
  // Packages are installed globally; activation and handles belong to a project session.
  handle('plugins:bundle-select',async sessionId=>{
    currentProjectFor(sessionId);const chosen=await uiDialog.showOpenDialog(mainWindow,{title:'导入工作室插件包',properties:['openFile'],filters:[{name:'DonoCraft 工作室',extensions:['json']}]});
    currentProjectFor(sessionId);if(chosen.canceled||!chosen.filePaths[0])return null;
    const bundle=require('./plugin-sharing.cjs').readBundleFile(chosen.filePaths[0]),summary=pluginSharing.inspect(bundle),token=randomUUID();pendingPluginBundles.clear();pendingPluginBundles.set(token,{sessionId,bundle});return{token,...summary};
  });
  handle('plugins:bundle-cancel',(sessionId,token)=>{currentProjectFor(sessionId);if(pendingPluginBundles.get(token)?.sessionId===sessionId)pendingPluginBundles.delete(token);return true;});
  handle('plugins:bundle-import',async(sessionId,token)=>{currentProjectFor(sessionId);const pending=pendingPluginBundles.get(token);if(!pending||pending.sessionId!==sessionId)throw new Error('导入预览已失效，请重新选择文件');pendingPluginBundles.delete(token);return pluginSharing.import(pending.bundle,sessionId);});
  handle('plugins:bundle-export',async(id,version)=>{const bundle=pluginSharing.export(id,version);const selected=await uiDialog.showSaveDialog(mainWindow,{title:'导出完整工作室插件',defaultPath:`${id}-${version}.donocraft-plugin.json`,filters:[{name:'DonoCraft 工作室',extensions:['json']}]});if(selected.canceled||!selected.filePath)return false;require('./atomic-file.cjs').writeAtomic(selected.filePath,JSON.stringify(bundle,null,2));return true;});
  handle('plugins:composition-export',async()=>{const bundle=pluginSharing.export();const selected=await uiDialog.showSaveDialog(mainWindow,{title:'导出当前组合',defaultPath:'DonoCraft-组合.json',filters:[{name:'DonoCraft 组合',extensions:['json']}]});if(selected.canceled||!selected.filePath)return false;require('./atomic-file.cjs').writeAtomic(selected.filePath,JSON.stringify(bundle,null,2));return true;});
  handle('plugins:fork',(id,version,newId,name)=>pluginSharing.fork(id,version,newId,name));
  handle('plugins:local-tasks', sessionId => pluginLocal.catalog(sessionId));
  handle('plugins:local-runs', sessionId => pluginLocal.list(sessionId));
  handle('plugins:local-bind', async(sessionId,handle) => {
    currentProjectFor(sessionId);const item=pluginLocal.catalog(sessionId).find(item=>item.handle===handle);if(!item)throw new Error('本机任务已失效');
    const result=await uiDialog.showOpenDialog(mainWindow,{title:`选择 ${item.interpreter} 解释器；此实验进程可访问本机文件与网络`,properties:['openFile'],buttonLabel:'绑定并启用本机实验'});
    currentProjectFor(sessionId);if(result.canceled||!result.filePaths[0])return null;return pluginLocal.bind(sessionId,handle,result.filePaths[0]);
  });
  handle('plugins:local-unbind',(sessionId,handle)=>pluginLocal.bind(sessionId,handle,null));
  handle('plugins:local-start',(sessionId,handle,input)=>pluginLocal.start(sessionId,handle,input));
  handle('plugins:local-stop',(sessionId,id)=>pluginLocal.stop(sessionId,id));
  handle('plugins:local-reveal',async(sessionId,id)=>{const project=currentProjectFor(sessionId);if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||!pluginLocal.list(sessionId).some(run=>run.id===id))throw new Error('本机任务不存在');const error=await shell.openPath(path.join(pluginLocal.directory(project),id));if(error)throw new Error(error);});
  handle('plugins:triggers', sessionId => pluginEvents.catalog(sessionId));
  handle('plugins:trigger-enable', (sessionId,id,enabled) => pluginEvents.enable(sessionId,id,enabled));
  handle('plugins:nodes', sessionId => pluginNodes.catalog(sessionId));
  handle('plugins:content-list', sessionId => require('./plugin-content.cjs').listContent(currentProjectFor(sessionId)));
  handle('plugins:content-read', (sessionId, id) => require('./plugin-content.cjs').readContent(currentProjectFor(sessionId), id));
  handle('plugins:agents', sessionId => pluginAgents.catalog(sessionId));
  handle('plugins:agent-runs', sessionId => pluginAgents.runs(sessionId));
  handle('plugins:agent-start', (sessionId, handle, input) => pluginAgents.start(sessionId, handle, input));
  handle('plugins:agent-stop', (sessionId, id) => pluginAgents.stop(sessionId, id));
  handle('plugins:agent-undo', (sessionId, id) => pluginAgents.undo(sessionId, id));
  handle('plugins:source', (id, version) => plugins.source(id, version));
  handle('plugins:export-source', async (id, version) => {
    const { manifest, files } = plugins.source(id, version);
    const result = await uiDialog.showSaveDialog(mainWindow, { title: '导出插件源码', defaultPath: `${id}-${version}.donocraft-plugin.json`, filters: [{ name: '插件源码', extensions: ['json'] }] });
    if (result.canceled || !result.filePath) return false;
    require('./atomic-file.cjs').writeAtomic(result.filePath, JSON.stringify({ format: 'donocraft-plugin', version: 1, manifest, files }, null, 2)); return true;
  });
  handle('plugins:preview-start', (sessionId, id, version) => pluginPreviews.start(sessionId, id, version));
  handle('plugins:preview-close', sessionId => pluginPreviews.close(sessionId));
  handle('plugins:studio-composition',sessionId=>require('./plugin-studio.cjs').installStudioComposition(pluginHost,sessionId,pluginSharing));
  handle('plugins:studio', async sessionId => {
    const result = await require('./plugin-studio.cjs').installStudio(pluginHost, sessionId);
    notifyWorkspace({ settings: true }); return result;
  });
  handle('plugins:catalog', sessionId => {
    if (officialHost.workbench.mode === 'recovery') {
      currentProjectFor(sessionId);
      return { documents: [], views: [], workspaces: [], errors: [], layout: { workspaceId: null, width: 280 } };
    }
    return viewService(sessionId).catalog(sessionId);
  });
  handle('plugins:layout', (sessionId, value) => viewService(sessionId).layout(sessionId, value));
  handle('plugins:view-open', (sessionId, handle, documentId) => viewService(sessionId).open(sessionId, handle, documentId));
  handle('plugins:view-request', (sessionId, id, method, args) => viewService(sessionId).request(sessionId, id, method, args));
  handle('plugins:view-close', (sessionId, id, release) => viewService(sessionId).close(sessionId, id, release === true));
  handle('plugins:view-error', (sessionId, id, message) => viewService(sessionId).error(sessionId, id, message));
  handle('plugins:list', sessionId => pluginHost.list(sessionId));
  for (const operation of ['install', 'reject', 'enable', 'disable', 'rollback', 'remove']) {
    handle(`plugins:${operation}`, (sessionId, id, version) => pluginHost.manage(operation, sessionId, id, version));
  }
  handle('plugins:commands', sessionId => {currentProjectFor(sessionId);return officialHost.workbench.mode==='recovery'?[]:pluginHost.commands(sessionId);});
  handle('plugins:command-preview', (sessionId, commandId, input) => pluginHost.preview(sessionId, commandId, input));
  handle('plugins:command-apply', (sessionId, proposalId) => pluginHost.apply(sessionId, proposalId));
  handle('plugins:command-undo', (sessionId, proposalId) => pluginHost.undo(sessionId, proposalId));
  // How often each kind of request came up, on this machine; category names only.
  handle('request-patterns:list', () => requestPatterns.list());
  handle('request-patterns:clear', () => requestPatterns.clear());
  handle("shots:rename", (sessionId, shotId, title) => renameShot(currentProjectFor(sessionId), shotId, title));
  handle('shots:clear-adoption', (sessionId, shotId) => clearShotAdoption(currentProjectFor(sessionId), shotId));
  handle("workflow:save", (sessionId, input) => saveWorkflow(currentProjectFor(sessionId), input));
  const currentProjectFor = (sessionId) => {
    const project = projectSessions.get(sessionId);
    if (!project || activeProject?.sessionId !== sessionId) throw new Error("项目会话已失效");
    return project;
  };
  const withPreviewUrls = (sessionId, state) => {
    const addUrl = (version) => ({
      ...version,
      image: version.image ? { ...version.image, previewUrl: `donocraft-asset://app/${sessionId}/${version.versionId || version.id}` } : null,
    });
    return {
      ...state,
      assets: state.assets.map((asset) => ({ ...asset, latestVersion: addUrl(asset.latestVersion) })),
      references: state.references.map(addUrl),
    };
  };
  handle("continuity:get", (sessionId, shotId, mode) => {
    const project = currentProjectFor(sessionId);
    return withPreviewUrls(sessionId, projectContinuity(project, shotId, mode));
  });
  handle('continuity:asset-detail', (sessionId, assetId) => {
    const detail = assetDetail(currentProjectFor(sessionId), assetId);
    return { ...detail, versions: detail.versions.map((version) => ({ ...version,
      image: version.image ? { ...version.image, previewUrl: `donocraft-asset://app/${sessionId}/${version.id}` } : null })) };
  });
  handle('continuity:list-assets', (sessionId) => withPreviewUrls(sessionId, { assets: listAssets(currentProjectFor(sessionId)), references: [] }).assets);
  handle("continuity:create-asset", (sessionId, shotId, input) => createAsset(currentProjectFor(sessionId), shotId, input));
  handle("canvas:import-image", async (sessionId, relative) => {
    const project = currentProjectFor(sessionId);
    const source = await projectFiles.get(project.rootPath).resolve(relative);
    const imported = await assetReferenceLibraries.get(project.rootPath).importAssets([source], { type: "reference" }, {
      assertCurrent: () => currentProjectFor(sessionId),
    });
    currentProjectFor(sessionId);
    if (!imported.assets.length) throw new Error(imported.failures[0]?.error || "图片导入失败");
    return { name: path.basename(relative), versionId: imported.assets[0].latestVersion.id };
  });
  handle("canvas:import-files", async (sessionId, sources) => {
    const project = currentProjectFor(sessionId);
    return require('./canvas-media-import.cjs').importCanvasFiles(sources, {
      images: assetReferenceLibraries.get(project.rootPath), videos: mediaLibraries.get(project.rootPath),
      assertCurrent: () => currentProjectFor(sessionId),
    });
  });
  handle('canvas:import-project-media', async (sessionId, relative) => {
    const project = currentProjectFor(sessionId);
    const source = await projectFiles.get(project.rootPath).resolve(relative);
    return require('./canvas-media-import.cjs').importCanvasFiles([source], {
      images: assetReferenceLibraries.get(project.rootPath), videos: mediaLibraries.get(project.rootPath),
      assertCurrent: () => currentProjectFor(sessionId),
    });
  });
  handle("project-files:list", async (sessionId, relative = "") => {
    const files = await projectFiles.get(currentProjectFor(sessionId).rootPath).list(relative);
    currentProjectFor(sessionId);
    return files.map((file) => ({ ...file, previewUrl: ["image", "video"].includes(file.kind)
      ? `donocraft-file://app/${sessionId}?${new URLSearchParams({ path: file.relativePath })}` : null }));
  });
  handle("project-files:import", async (sessionId, relative, kind) => {
    const library = projectFiles.get(currentProjectFor(sessionId).rootPath);
    if (!["files", "folder"].includes(kind)) throw new Error("无效导入类型");
    const defaultPath = await library.resolve(relative);
    const result = await uiDialog.showOpenDialog(mainWindow, { title: kind === "folder" ? "导入文件夹" : "批量导入文件", buttonLabel: "导入", defaultPath,
      properties: kind === "folder" ? ["openDirectory", "multiSelections"] : ["openFile", "multiSelections"] });
    if (result.canceled || !result.filePaths.length) return null;
    currentProjectFor(sessionId);
    return library.import(result.filePaths, relative, { assertCurrent: () => currentProjectFor(sessionId) });
  });
  handle("project-files:reveal", async (sessionId, relative = "") => {
    const file = await projectFiles.get(currentProjectFor(sessionId).rootPath).resolve(relative);
    currentProjectFor(sessionId);
    if (relative) shell.showItemInFolder(file);
    else { const error = await shell.openPath(file); if (error) throw new Error(error); }
  });
  handle("continuity:import-assets", async (sessionId, input) => {
    const project = currentProjectFor(sessionId);
    const named = input?.name !== undefined;
    const normalized = normalizeAssetInput({ ...input, name: named ? input.name : "图片" });
    const library = assetReferenceLibraries.get(project.rootPath);
    if (library.isImporting()) throw new Error("正在导入参考图，请稍后再试");
    const result = await uiDialog.showOpenDialog(mainWindow, {
      title: named ? "选择资产参考图" : "导入图片",
      buttonLabel: "导入",
      properties: named ? ["openFile"] : ["openFile", "multiSelections"],
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const imported = await library.importAssets(result.filePaths, {
      type: normalized.type, continuityNote: normalized.continuityNote, ...(named ? { name: normalized.name } : {}),
    }, { assertCurrent: () => currentProjectFor(sessionId) });
    return { ...imported, assets: withPreviewUrls(sessionId, { assets: imported.assets, references: [] }).assets };
  });
  handle("references:select-images", async (sessionId, shotId, relative) => {
    const project = currentProjectFor(sessionId);
    projectContinuity(project, shotId, "assets");
    const library = assetReferenceLibraries.get(project.rootPath);
    let sources;
    if (relative !== undefined) sources = [await projectFiles.get(project.rootPath).resolve(relative)];
    else {
      const result = await uiDialog.showOpenDialog(mainWindow, { title: "选择参考图片", buttonLabel: "选择图片", defaultPath: project.rootPath,
        properties: ["openFile", "multiSelections"], filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp"] }] });
      if (result.canceled || !result.filePaths.length) return null;
      sources = result.filePaths;
    }
    currentProjectFor(sessionId);
    if (projectContinuity(project, shotId, "assets").references.length + sources.length > 12) throw new Error("每个镜头最多选择 12 张参考图");
    const imported = await library.importAssets(sources, { type: "reference" }, { shotId, assertCurrent: () => currentProjectFor(sessionId) });
    return { ...imported, assets: withPreviewUrls(sessionId, { assets: imported.assets, references: [] }).assets };
  });
  handle("continuity:create-version", (sessionId, shotId, assetId, input) =>
    createAssetVersion(currentProjectFor(sessionId), shotId, assetId, input));
  handle("continuity:import-reference", async (sessionId, shotId, assetId) => {
    const project = currentProjectFor(sessionId);
    const library = assetReferenceLibraries.get(project.rootPath);
    const result = await uiDialog.showOpenDialog(mainWindow, {
      title: "选择资产参考图（将复制到当前项目）",
      buttonLabel: "添加参考图",
      properties: ["openFile"],
      filters: [{ name: "参考图", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    try {
      const version = await library.importFile(result.filePaths[0], shotId, assetId, {
        assertCurrent: () => {
          const current = currentProjectFor(sessionId);
          if (current.id !== project.id || current.rootPath !== project.rootPath) throw new AssetReferenceError("项目会话已失效，请重新打开项目");
        },
      });
      return {
        ...version,
        image: version.image ? { ...version.image, previewUrl: `donocraft-asset://app/${sessionId}/${version.id}` } : null,
      };
    } catch (error) {
      if (error instanceof AssetReferenceError) throw new Error(error.message);
      throw new Error("参考图导入失败，请检查项目文件和磁盘空间后重试");
    }
  });
  handle("continuity:set-version-locked", (sessionId, versionId, locked) =>
    setAssetVersionLocked(currentProjectFor(sessionId), versionId, locked));
  handle("continuity:set-reference", (sessionId, shotId, assetId, versionId, usage) =>
    setShotAssetReference(currentProjectFor(sessionId), shotId, assetId, versionId, usage));
  handle("playbook:settings-get", (sessionId, shotId = null) => readSettings(currentProjectFor(sessionId), shotId));
  handle("playbook:settings-save", (sessionId, input) => saveSettings(currentProjectFor(sessionId), input));
  handle("playbook:list", (sessionId) => listItems(currentProjectFor(sessionId)));
  handle("playbook:preset-save", (sessionId, input) => savePreset(currentProjectFor(sessionId), input));
  handle("playbook:recipe-save", (sessionId, input) => saveRecipe(currentProjectFor(sessionId), input));
  handle("playbook:inspect", (sessionId, itemId, shotId) => {
    const project = currentProjectFor(sessionId);
    return inspectItem(project, itemId, shotId, (kind) => queues.get(project.rootPath).info(kind));
  });
  handle("playbook:apply", (sessionId, input) => {
    const project = currentProjectFor(sessionId);
    return applyItem(project, input, (kind) => queues.get(project.rootPath).info(kind));
  });
  handle("playbook:template-apply", (sessionId, input) => applyTemplate(currentProjectFor(sessionId), input));
  handle("project:list-recent", () => recentProjects.list());
  handle("project:open-recent", async (id) => {
    if (typeof id !== "string" || id.length > 128) throw new Error("无效项目编号");
    const recent = recentProjects.find(id);
    if (!recent) throw new Error("项目不在最近列表中");
    try { await activateProject(await openProject(recent.rootPath)); return activeProject; }
    catch (error) { throw error; }
  });
  handle("project:remove-recent", (id) => {
    if (typeof id !== "string" || id.length > 128 || !recentProjects.find(id)) throw new Error("无效项目编号");
    recentProjects.forget(id);
  });
  handle("project:reveal-recent", async (id) => {
    if (typeof id !== "string" || id.length > 128) throw new Error("无效项目编号");
    const recent = recentProjects.find(id);
    if (!recent) throw new Error("项目不在最近列表中");
    const verified = await openProject(recent.rootPath);
    if (verified.id !== id) throw new Error("项目身份不匹配");
    shell.showItemInFolder(path.join(verified.rootPath, PROJECT_FILE));
  });
  handle("project:rename", async (sessionId, name) => {
    const project = projectSessions.get(sessionId);
    if (!project || activeProject?.sessionId !== sessionId) throw new Error("只能重命名当前项目");
    await activateProject(await renameProject(project, name));
    return activeProject;
  });
  const assertProjectIdle = (project) => {
    if (officialHost.workbench.mode === 'recovery') return;
    const runningJobs = queues.get(project.rootPath)?.isBusy();
    const runningMedia = mediaLibraries.get(project.rootPath)?.list().some((item) => ["queued", "processing"].includes(item.status));
    const importingReference = assetReferenceLibraries.get(project.rootPath)?.isImporting();
    if (runningJobs || runningMedia || importingReference) throw new Error("请等待生成、媒体代理和参考图导入结束后再备份");
  };
  handle("project:backup", async (sessionId) => {
    const project = projectSessions.get(sessionId);
    if (!project || activeProject?.sessionId !== sessionId) throw new Error("只能备份当前项目");
    assertProjectIdle(project);
    const safeName = project.name.replace(/[\\/:*?\"<>|]/g, "-").slice(0, 60) || "DonoCraft-项目";
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await uiDialog.showSaveDialog(mainWindow, { title: "创建完整项目备份", buttonLabel: "创建备份", defaultPath: path.join(app.getPath("documents"), `${safeName}-备份-${stamp}`), properties: ["createDirectory"] });
    if (result.canceled || !result.filePath) return null;
    const backup = await createBackup(project.rootPath, result.filePath);
    return { rootPath: backup.rootPath, createdAt: new Date().toISOString() };
  });
  handle("project:restore", async () => {
    const source = await uiDialog.showOpenDialog(mainWindow, { title: "选择 DonoCraft 备份目录", buttonLabel: "选择备份", properties: ["openDirectory"] });
    if (source.canceled || !source.filePaths[0]) return null;
    const target = await uiDialog.showSaveDialog(mainWindow, { title: "选择恢复位置（必须是新目录）", buttonLabel: "恢复项目", defaultPath: path.join(app.getPath("documents"), "DonoCraft-恢复项目"), properties: ["createDirectory"] });
    if (target.canceled || !target.filePath) return null;
    const restored = await restoreBackup(source.filePaths[0], target.filePath);
    await activateProject(restored);
    return activeProject;
  });
  const mediaFor = (sessionId) => {
    const project = projectSessions.get(sessionId);
    if (!project) throw new Error("项目会话已失效");
    return mediaLibraries.get(project.rootPath);
  };
  handle("media:list", (sessionId) => {
    const library = mediaFor(sessionId);
    return { items: library.list().map((item) => ({ ...item, previewUrl: item.status === "ready" ? `donocraft-media://app/${sessionId}/${item.id}` : null })), error: library.error };
  });
  handle("media:import", async (sessionId) => {
    const library = mediaFor(sessionId);
    const result = await uiDialog.showOpenDialog(mainWindow, {
      title: "导入视频到当前项目（复制原件并生成代理）", properties: ["openFile"],
      filters: [{ name: "本地视频", extensions: ["mp4", "mov", "mkv", "webm"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return library.importFile(result.filePaths[0]);
  });
  handle("media:register-artifact", async (sessionId, shotId) => {
    const project = currentProjectFor(sessionId);
    if (typeof shotId !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(shotId)) throw new Error("无效镜头编号");
    const result = await uiDialog.showOpenDialog(mainWindow, {
      title: "登记外部生成视频（复制到当前镜头）", buttonLabel: "登记视频产物", properties: ["openFile"],
      filters: [{ name: "本地视频", extensions: ["mp4", "mov", "mkv", "webm"] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    return mediaLibraries.get(project.rootPath).registerArtifact(result.filePaths[0], { shotId, sourceType: "imported" });
  });
  handle("media:export-shot", async (sessionId, shotId) => {
    const project = currentProjectFor(sessionId);
    const shots = listShots(project);
    const shot = shots.find((item) => item.id === shotId);
    if (!shot) throw new Error("镜头不存在或不属于当前项目");
    const result = await uiDialog.showSaveDialog(mainWindow, {
      title: "导出单镜头交付包", buttonLabel: "导出交付", defaultPath: path.join(app.getPath("documents"), `${shot.shotNumber}-交付.json`),
      filters: [{ name: "DonoCraft 交付清单", extensions: ["json"] }], properties: ["createDirectory"],
    });
    if (result.canceled || !result.filePath) return null;
    return mediaLibraries.get(project.rootPath).exportShotDelivery(shotId, result.filePath);
  });
  const exporterFor = sessionId => videoExporters.get(currentProjectFor(sessionId).rootPath);
  const chooseVideoExportDestination = async sessionId => {
    const project = currentProjectFor(sessionId);
    const name = project.name.replace(/[\\/:]/g, '-');
    const result = await uiDialog.showSaveDialog(mainWindow, { title: '合成导出成片', buttonLabel: '合成导出',
      defaultPath: path.join(app.getPath('documents'), `${name}-成片.mp4`),
      filters: [{ name: 'MP4 视频', extensions: ['mp4'] }], properties: ['createDirectory'] });
    currentProjectFor(sessionId);
    return result.canceled ? null : result.filePath;
  };
  handle('media:prepare-video-export', (sessionId, input) => exporterFor(sessionId).prepare(input));
  handle('media:video-export-status', sessionId => exporterFor(sessionId).status());
  handle('media:cancel-video-export', (sessionId, id) => exporterFor(sessionId).cancel(id));
  handle('media:export-video', (sessionId, input) => exporterFor(sessionId).export(input, () => chooseVideoExportDestination(sessionId)));
  handle('media:reveal-video-export', (sessionId, cardId) => {
    const card = cardId ? agentFor(sessionId).get(cardId) : null;
    if (card && (card.kind !== 'export' || card.status !== 'succeeded')) throw new Error('这张卡片没有已完成的成片');
    const state = card ? card.output?.export : exporterFor(sessionId).status();
    if (state?.status !== 'succeeded' || !state.result) throw new Error('当前没有已完成的成片');
    shell.showItemInFolder(state.result.videoPath);
  });
  handle("media:retry", (sessionId, id) => {
    if (typeof id !== "string" || !/^[\da-f-]{36}$/.test(id)) throw new Error("无效媒体编号");
    return mediaFor(sessionId).retry(id);
  });
  handle("media:select-artifact", (sessionId, id) => {
    if (typeof id !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(id)) throw new Error("无效产物编号");
    return mediaFor(sessionId).selectArtifact(id);
  });
  for (const action of ["list", "enqueue", "cancel", "retry", "recover", "versions", "select", "quote", "releaseUnknown"]) {
    handle(`jobs:${action}`, (sessionId, payload) => {
      const project = projectSessions.get(sessionId);
      if (!project) throw new Error("项目会话已失效");
      const queue = queues.get(project.rootPath);
      if (["cancel", "retry", "recover", "select"].includes(action) && (typeof payload !== "string" || payload.length > 64)) throw new Error("无效任务编号");
      try {
        const withTrustedAssetRefs = (input) => prepareTrustedJobInput(project, input, { validateConfig: action === 'enqueue' });
        const withImagePreviews = (jobs) => jobs.map((job) => {
          const media = job.kind === 'video' && job.artifactId ? mediaLibraries.get(project.rootPath).list().find(item => item.artifact_id === job.artifactId && item.status === 'ready') : null;
          return { ...job, artifactPreviewUrl: job.kind === 'image' && job.artifactId ? `donocraft-image://app/${sessionId}/${job.artifactId}`
            : job.kind === 'audio' && job.artifactId ? `donocraft-audio://app/${sessionId}/${job.artifactId}`
            : media ? `donocraft-media://app/${sessionId}/${media.id}` : null };
        });
        if (action === "list") return { jobs: withImagePreviews(queue.list(withTrustedAssetRefs(payload))), provider: queue.info(payload?.kind, withTrustedAssetRefs(payload)), error: queue.error };
        if (action === 'quote') return queue.info(payload?.kind, withTrustedAssetRefs(payload));
        if (action === "versions") return { jobs: withImagePreviews(queue.versions(payload?.kind, payload?.shot)), provider: queue.info(payload?.kind), error: queue.error };
        if (action === "recover") return queue.recover(payload);
        if (action === "retry") {
          const input = queue.input(payload);
          if (input.scope === "project") return queue.retry(payload);
          const shot = listShots(project).find((item) => input.shotId ? item.id === input.shotId : item.shotNumber === input.shot);
          if (!shot) throw new Error("镜头不存在或不属于当前项目");
          const trusted = prepareTrustedJobInput(project, input);
          if (!refsEqual(input.assetRefs, trusted.assetRefs) || (input.kind === 'audio' && JSON.stringify(input.voice) !== JSON.stringify(trusted.voice))) throw new Error('任务参考资料或音色版本已过期');
        }
        return queue[action](action === "enqueue" ? withTrustedAssetRefs(payload) : payload);
      } catch (error) {
        if (error instanceof require('./generation-provider.cjs').GenerationProviderError) throw new Error(error.message);
        throw new Error(require('./generation-provider.cjs').safeMessage(error?.message));
      }
    });
  }

  handle("project:create", async () => {
    let projectsRoot;
    try {
      projectsRoot = await ensureProjectsRoot(app.getPath("documents"));
    } catch (error) {
      await uiDialog.showMessageBox(mainWindow, {
        type: "error",
        title: "无法准备项目根目录",
        message: error instanceof Error ? error.message : `无法创建 ${DEFAULT_PROJECTS_ROOT_NAME} 文件夹`,
      });
      return null;
    }

    const result = await uiDialog.showSaveDialog(mainWindow, {
      title: "创建本地视频项目",
      defaultPath: path.join(projectsRoot, "新建项目"),
      buttonLabel: "创建项目",
      properties: ["createDirectory"],
    });
    if (result.canceled || !result.filePath) return null;

    try {
      const projectPath = await resolveNewProjectPath(result.filePath);
      await activateProject(await initializeProject(projectPath));
      return activeProject;
    } catch (error) {
      await uiDialog.showMessageBox(mainWindow, {
        type: "error",
        title: "无法创建项目",
        message: error instanceof Error ? error.message : "项目初始化失败",
      });
      return null;
    }
  });

  handle("project:open", async () => {
    const result = await uiDialog.showOpenDialog(mainWindow, {
      title: "打开本地视频项目",
      buttonLabel: "打开项目",
      properties: ["openDirectory"],
    });
    if (result.canceled || result.filePaths.length === 0) return null;

    try {
      await activateProject(await openProject(result.filePaths[0], { initialize: officialHost.workbench.mode !== 'recovery' }));
      return activeProject;
    } catch (error) {
      await uiDialog.showMessageBox(mainWindow, {
        type: "error",
        title: "无法打开项目",
        message: error instanceof Error ? error.message : "项目读取失败",
      });
      return null;
    }
  });
}

function createWindow() {
  const icon = path.join(__dirname, '..', isDevelopment() ? 'public' : 'out', 'app-icon.png');
  if (process.platform === 'darwin') app.dock?.setIcon(icon);
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: "#0f1112",
    title: "DonoCraft",
    icon,
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : {}),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      scrollBounce: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on('did-start-navigation', event => { if (event.isMainFrame && !event.isSameDocument) { pluginViews?.releaseAll(); pluginPreviews?.closeAll(); } });
  mainWindow.webContents.on('render-process-gone', () => pluginViews?.releaseAll());
  for (const [event, value] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    mainWindow.on(event, () => { if (!mainWindow.isDestroyed()) mainWindow.webContents.send('window:fullscreen-changed', value); });
  }
  mainWindow.webContents.once('did-finish-load', () => { void completeUpdate(app.getVersion(), updateCacheDirectory); });
  mainWindow.webContents.on('will-prevent-unload', cancelUpdateShutdown);
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const allowed = isTrustedUrl(url, isDevelopment() ? getRendererUrl() : undefined);
    if (!allowed) event.preventDefault();
  });
  // Plugin srcdoc frames may not navigate themselves to network/file pages.
  mainWindow.webContents.on('will-frame-navigate', event => {
    if (!event.isMainFrame) event.preventDefault();
  });
  const allowRendererPermission = (contents, permission, details) => permission === 'fullscreen'
    && contents === mainWindow.webContents && details?.isMainFrame === true
    && isTrustedUrl(details.requestingUrl, isDevelopment() ? getRendererUrl() : undefined);
  session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, details) => allowRendererPermission(contents, permission, details));
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) => callback(allowRendererPermission(contents, permission, details)));

  if (isDevelopment()) {
    mainWindow.loadURL(getRendererUrl());
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadURL("donocraft://app/");
  }
}

app.whenReady().then(async () => {
  if (!ownsInstanceLock) { app.quit(); return; }
  try {
    officialHost = await createOfficialHost({ desktop: {
      app, nativeImage, electronFetch, notifyWorkspace, installUpdate,
      emit: (channel, value) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, value); },
      onActive: value => { activeProject = value; if (value) sendProjectChanged(); },
      confirmClose: async title => {
        const { response } = await uiDialog.showMessageBox(mainWindow, { type: 'question', title: '关闭插件视图', message: `${title} 有未保存的更改`,
          buttons: ['保存并关闭', '保留草稿并关闭', '放弃更改', '取消'], defaultId: 0, cancelId: 3 });
        return ['save', 'keep', 'discard', 'cancel'][response];
      },
    } });
    const services = officialHost.services;
    appUpdates = services.appUpdates;
    ({ recentProjects, providerSettings, agentVideoCapabilities, userMemory, requestPatterns } = services.settings);
    ({ plugins, pluginSandbox, pluginHost, pluginAgents, pluginNodes, pluginSharing, pluginLocal, pluginEvents, pluginViews, pluginPreviews } = services.extensions);
    ({ projectSessions, canvasMeasurements, queues, workflowRunners, agentRuntimes, mediaLibraries, videoExporters, imageArtifactLibraries, audioArtifactLibraries, assetReferenceLibraries, projectFiles, pendingPluginBundles, agentAttachments } = services.state);
    ({ createQueue, replaceProjectQueues, assertProviderSwitchAllowed, projectContinuity, prepareTrustedJobInput } = officialHost.projects);
  } catch (error) {
    console.error('官方服务无法启动', error.code || error.name);
    await require('./native-recovery.cjs').nativeRecovery({ app, dialog: uiDialog, shell });
    app.quit(); return;
  }
  registerProductionProtocol();
  registerIpc();
  const latest = recentProjects.latest();
  if (latest) {
    try { await activateProject(await openProject(latest.rootPath)); }
    catch (error) { console.warn(require('./operation-error.cjs').operationError(error, '未自动打开上次项目；最近列表保留，可重新选择')); }
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
function cancelUpdateShutdown() {
  restartRequested=false;
  if (updateInstalling || updateInstallContext) appUpdates?.update({ status: 'ready', message: '项目保存失败，已取消重启更新；请保存后重试' });
  updateInstalling = false; updateInstallContext = null;
}
let volatileQuitApproved = false;
app.on('before-quit', event => {
  if (quitReady || !officialHost) return;
  event.preventDefault();
  if (quitTask) return;
  quitTask = (async () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const saved = await mainWindow.webContents.executeJavaScript(`(async () => {
        const saved = window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true }));
        if (!saved) return false;
        document.body.dataset.donocraftQuitting = 'true';
        document.body.inert = true;
        await new Promise(resolve => setTimeout(resolve, 0));
        const pending = [];
        window.dispatchEvent(new CustomEvent('donocraft:prepare-quit', { detail: { waitUntil: task => pending.push(task) } }));
        try { await Promise.all(pending); return true; }
        catch { delete document.body.dataset.donocraftQuitting; document.body.inert = false; return false; }
      })()`);
      if (!saved) { cancelUpdateShutdown(); return; }
    }
    shuttingDown = true;
    await officialHost.projects.quiesce();
    while (activeRequestTasks.size) await Promise.allSettled([...activeRequestTasks]);
    for (const queue of queues.values()) queue.flushOutcomes();
    for (const runtime of agentRuntimes.values()) runtime.flushCompletions();
    const volatile = require('./media-result-store.cjs').hasVolatileMediaResults() || [...queues.values()].some(queue => queue.volatileOutcomes.size) || [...agentRuntimes.values()].some(runtime => runtime.volatileCompletions.size);
    if (volatile && !volatileQuitApproved) {
      const result = await uiDialog.showMessageBox(mainWindow, { type: 'warning', title: '仍有结果未能保存',
        message: '项目数据库和备用记录都保存失败，部分任务结果或对话仍只在内存中。',
        detail: '应用已暂停新任务，并保留内存结果。请修复磁盘空间或权限后再次退出；现在退出可能丢失这些结果，不会自动重新提交生成。',
        buttons: ['留在应用', '仍然退出'], defaultId: 0, cancelId: 0,
      });
      if (result.response !== 1) {
        cancelUpdateShutdown();
        if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.webContents.executeJavaScript('delete document.body.dataset.donocraftQuitting; document.body.inert = false');
        return;
      }
      volatileQuitApproved = true;
    }
    await officialHost.dispose();
    quitReady = true;
    if(restartRequested)app.relaunch();
    app.quit();
  })().catch(async error => {
    cancelUpdateShutdown();
    console.error('退出清理未完成', error.message);
    if (mainWindow && !mainWindow.isDestroyed()) await mainWindow.webContents.executeJavaScript('delete document.body.dataset.donocraftQuitting; document.body.inert = false').catch(() => {});
    await uiDialog.showMessageBox(mainWindow, { type: 'error', title: '退出清理未完成', message: '应用已保留，请检查未保存结果后重试退出。' }).catch(() => {});
  }).finally(() => { quitTask = null; });
});
app.on('will-quit', () => {
  if (quitReady && updateInstallContext) require('node:fs').writeFileSync(updateInstallContext.go, 'install', { mode: 0o600 });
});

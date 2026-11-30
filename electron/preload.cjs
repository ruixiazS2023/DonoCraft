const { contextBridge, ipcRenderer, webUtils } = require("electron");
const selectedAgentFiles = new Set();

if (process.platform === "darwin") {
  window.addEventListener("DOMContentLoaded", () => {
    document.documentElement.classList.add("desktop-macos");
  }, { once: true });
}

function draftCall(channel, sessionId, draft, base, canvas) {
  const result = ipcRenderer.sendSync(channel, sessionId, draft, base, canvas);
  if (!result?.ok) throw new Error(result?.error || "草稿读写失败");
  return result.value;
}

function switchProject(channel, ...args) {
  if (!window.dispatchEvent(new Event("donocraft:flush-draft", { cancelable: true }))) {
    return Promise.reject(new Error("当前草稿保存失败，已取消项目切换"));
  }
  return ipcRenderer.invoke(channel, ...args);
}

async function importBundle(sessionId, token) {
  if (!window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true }))) throw new Error('当前草稿保存失败，已取消安装');
  const wasInert = document.body.inert;
  document.body.inert = true;
  try {
    const pending = [];
    window.dispatchEvent(new CustomEvent('donocraft:prepare-quit', { detail: { waitUntil: task => pending.push(task) } }));
    await Promise.all(pending);
    return await ipcRenderer.invoke('plugins:bundle-import', sessionId, token);
  } finally { if (document.body.dataset.donocraftQuitting !== 'true') document.body.inert = wasInert; }
}

contextBridge.exposeInMainWorld("donocraftDesktop", {
  openOfficialDownload: () => ipcRenderer.invoke('application:repair-installation'),
  getCompositionStatus:()=>ipcRenderer.invoke('application:composition-status'),
  restorePreviousComposition:()=>ipcRenderer.invoke('application:restore-composition'),
  restartApplication:()=>ipcRenderer.invoke('application:restart'),
  exportCurrentComposition:()=>ipcRenderer.invoke('plugins:composition-export'),
  getOfficialWorkbench: () => ipcRenderer.invoke('application:workbench'),
  restoreOfficialComposition: () => ipcRenderer.invoke('application:restore-official'),
  writeClipboardText: text => ipcRenderer.invoke('clipboard:write-text', text),
  onWorkspaceChanged: listener => {
    const handler = (_event, change) => listener(change);
    ipcRenderer.on('workspace:changed', handler);
    return () => ipcRenderer.removeListener('workspace:changed', handler);
  },
  listMedia: (sessionId) => ipcRenderer.invoke("media:list", sessionId),
  importMedia: (sessionId) => ipcRenderer.invoke("media:import", sessionId),
  registerVideoArtifact: (sessionId, shotId) => ipcRenderer.invoke("media:register-artifact", sessionId, shotId),
  exportShotDelivery: (sessionId, shotId) => ipcRenderer.invoke("media:export-shot", sessionId, shotId),
  prepareVideoExport: (sessionId, input) => ipcRenderer.invoke('media:prepare-video-export', sessionId, input),
  exportProjectVideo: (sessionId, input) => ipcRenderer.invoke('media:export-video', sessionId, input),
  getVideoExportStatus: sessionId => ipcRenderer.invoke('media:video-export-status', sessionId),
  cancelVideoExport: (sessionId, id) => ipcRenderer.invoke('media:cancel-video-export', sessionId, id),
  revealVideoExport: (sessionId, cardId) => ipcRenderer.invoke('media:reveal-video-export', sessionId, cardId),
  retryMedia: (sessionId, id) => ipcRenderer.invoke("media:retry", sessionId, id),
  selectArtifact: (sessionId, id) => ipcRenderer.invoke("media:select-artifact", sessionId, id),
  listJobs: (sessionId, input) => ipcRenderer.invoke("jobs:list", sessionId, input),
  listJobVersions: (sessionId, context) => ipcRenderer.invoke("jobs:versions", sessionId, context),
  enqueueJob: (sessionId, input) => ipcRenderer.invoke("jobs:enqueue", sessionId, input),
  getQueueSettings: sessionId => ipcRenderer.invoke('jobs:settings', sessionId),
  saveQueueSettings: (sessionId, input) => ipcRenderer.invoke('jobs:save-settings', sessionId, input),
  cancelJob: (sessionId, id) => ipcRenderer.invoke("jobs:cancel", sessionId, id),
  releaseUnknownJob: (sessionId, input) => ipcRenderer.invoke('jobs:releaseUnknown', sessionId, input),
  recoverJob: (sessionId, id) => ipcRenderer.invoke("jobs:recover", sessionId, id),
  retryJob: (sessionId, id) => ipcRenderer.invoke("jobs:retry", sessionId, id),
  selectJobVersion: (sessionId, id) => ipcRenderer.invoke("jobs:select", sessionId, id),
  getRuntimeInfo: () => ipcRenderer.invoke("runtime:get-info"),
  setUiLanguage: language => ipcRenderer.invoke('ui:language', language),
  copyFeedbackGroup: () => ipcRenderer.invoke('community:copy-qq-group'),
  openProviderResource: (providerId, resource) => ipcRenderer.invoke('provider-settings:open-resource', providerId, resource),
  getWindowFullscreen: () => ipcRenderer.invoke('window:fullscreen-status'),
  setWindowFullscreen: value => ipcRenderer.invoke('window:fullscreen-set', value),
  onWindowFullscreenChanged: listener => {
    const handler = (_event, value) => listener(value);
    ipcRenderer.on('window:fullscreen-changed', handler);
    return () => ipcRenderer.removeListener('window:fullscreen-changed', handler);
  },
  getAppUpdateStatus: () => ipcRenderer.invoke('app-updates:status'),
  checkAppUpdates: () => ipcRenderer.invoke('app-updates:check'),
  downloadAppUpdate: () => ipcRenderer.invoke('app-updates:download'),
  cancelAppUpdateDownload: () => ipcRenderer.invoke('app-updates:cancel'),
  installAppUpdate: () => switchProject('app-updates:install'),
  onAppUpdateChanged: (listener) => {
    const handler = (_event, status) => listener(status);
    ipcRenderer.on('app-updates:changed', handler);
    return () => ipcRenderer.removeListener('app-updates:changed', handler);
  },
  getProviderSettings: () => ipcRenderer.invoke("provider-settings:get"),
  listAudioReferences: sessionId => ipcRenderer.invoke('audio-references:list', sessionId),
  importAudioReference: sessionId => ipcRenderer.invoke('audio-references:import', sessionId),
  listVoices: sessionId => ipcRenderer.invoke('voices:list', sessionId),
  saveVoice: (sessionId, input) => ipcRenderer.invoke('voices:save', sessionId, input),
  listAgentModels: (input) => ipcRenderer.invoke("provider-settings:agent-models", input),
  setAgentModel: (model, profileId) => ipcRenderer.invoke("provider-settings:agent-model", model, profileId),
  saveProviderSettings: (input) => ipcRenderer.invoke("provider-settings:save", input),
  setProviderProfileEnabled: (profileId, enabled) => ipcRenderer.invoke("provider-settings:profile-enabled", profileId, enabled),
  quoteGeneration: (sessionId, input) => ipcRenderer.invoke('jobs:quote', sessionId, input),
  removeProviderApiKey: (kind, providerId, profileId) => ipcRenderer.invoke("provider-settings:remove-key", kind, providerId, profileId),
  getActiveProject: () => ipcRenderer.invoke("project:get-active"),
  listShots: (sessionId) => ipcRenderer.invoke("shots:list", sessionId),
  renameShot: (sessionId, shotId, title) => ipcRenderer.invoke("shots:rename", sessionId, shotId, title),
  createShot: (sessionId, input) => ipcRenderer.invoke("shots:create", sessionId, input),
  updateShotStatus: (sessionId, shotId, status) => ipcRenderer.invoke("shots:update-status", sessionId, shotId, status),
  getWorkflow: (sessionId) => ipcRenderer.invoke("workflow:get", sessionId),
  previewCanvasLayout: (sessionId, input) => ipcRenderer.invoke('workflow:layout-preview', sessionId, input),
  reportCanvasMeasurements: (sessionId, sizes) => ipcRenderer.invoke('workflow:measurements', sessionId, sizes),
  listWorkflowRuns: (sessionId) => ipcRenderer.invoke("workflow-runs:list", sessionId),
  getProductionState: (sessionId) => ipcRenderer.invoke('workflow:production-state', sessionId),
  quoteWorkflowRun: (sessionId, input) => ipcRenderer.invoke('workflow-runs:quote', sessionId, input),
  createWorkflowRun: (sessionId, input) => ipcRenderer.invoke("workflow-runs:create", sessionId, input),
  chooseWorkflowCandidate: (sessionId, runId, nodeId, jobId) => ipcRenderer.invoke('workflow-runs:choose-candidate', sessionId, runId, nodeId, jobId),
  cancelWorkflowRun: (sessionId, id) => ipcRenderer.invoke("workflow-runs:cancel", sessionId, id),
  retryWorkflowRun: (sessionId, id) => ipcRenderer.invoke("workflow-runs:retry", sessionId, id),
  reviewWorkflowRun: (sessionId, id, nodeId, input) => ipcRenderer.invoke("workflow-runs:review", sessionId, id, nodeId, input),
  attachAgentProjectFiles: (sessionId, relativePaths) => ipcRenderer.invoke('agent:attach-project-files', sessionId, relativePaths),
  sendAgentMessage: (sessionId, input) => ipcRenderer.invoke('agent:send', sessionId, input),
  attachAgentFiles: (sessionId, sources) => {
    if (sources !== undefined) {
      if (!Array.isArray(sources) || sources.some(source => !selectedAgentFiles.has(source))) throw new Error('请通过拖拽或选择添加本地文件');
      for (const source of sources) selectedAgentFiles.delete(source);
    }
    return ipcRenderer.invoke('agent:attach-files', sessionId, sources);
  },
  getPathForFile: (file) => {
    const source = webUtils.getPathForFile(file);
    if (source) selectedAgentFiles.add(source);
    return source;
  },
  listAgentInbox: (sessionId, threadId) => ipcRenderer.invoke('agent:inbox', sessionId, threadId),
  steerAgentInbox: (sessionId, id) => ipcRenderer.invoke('agent:steer-inbox', sessionId, id),
  resumeAgentInbox: (sessionId, id) => ipcRenderer.invoke('agent:resume-inbox', sessionId, id),
  takeAgentInbox: (sessionId, id) => ipcRenderer.invoke('agent:take-inbox', sessionId, id),
  forkAgentThread: (sessionId, id) => ipcRenderer.invoke('agent:fork', sessionId, id),
  renameAgentThread: (sessionId, threadId, title) => ipcRenderer.invoke('agent:thread-rename', sessionId, threadId, title),
  deleteAgentThread: (sessionId, threadId) => ipcRenderer.invoke('agent:thread-delete', sessionId, threadId),
  listAgentThreads: (sessionId) => ipcRenderer.invoke('agent:threads', sessionId),
  undoAgentTurn: (sessionId, id) => ipcRenderer.invoke('agent:undo-turn', sessionId, id),
  applyAgentTurn: (sessionId, id) => ipcRenderer.invoke('agent:apply-turn', sessionId, id),
  continueAppliedAgentTurn: (sessionId, id) => ipcRenderer.invoke('agent:continue-applied', sessionId, id),
  discardAgentTurn: (sessionId, id) => ipcRenderer.invoke('agent:discard-turn', sessionId, id),
  listAgentRuns: (sessionId, threadId) => ipcRenderer.invoke('agent-runs:list', sessionId, threadId ?? null),
  updateAgentGenerationParameters: (sessionId, id, expectedRevision, changes) => ipcRenderer.invoke('agent-runs:update-parameters', sessionId, id, expectedRevision, changes),
  confirmAgentRun: (sessionId, id, expectedRevision) => ipcRenderer.invoke('agent-runs:confirm', sessionId, id, expectedRevision),
  processAgentBatch: (sessionId, operation, requests) => ipcRenderer.invoke('agent-runs:batch', sessionId, operation, requests),
  stopAgentRun: (sessionId, id) => ipcRenderer.invoke('agent-runs:stop', sessionId, id),
  getConversation: (sessionId, threadId) => ipcRenderer.invoke('conversation:get', sessionId, threadId),
  clearConversation: (sessionId, threadId) => ipcRenderer.invoke('conversation:clear', sessionId, threadId),
  listMemories: (sessionId) => ipcRenderer.invoke('memory:list', sessionId),
  clearDonoMemory: sessionId => ipcRenderer.invoke('memory:clear', sessionId),
  deleteMemory: (sessionId, id) => ipcRenderer.invoke('memory:delete', sessionId, id),
  undoMemory: (sessionId, scope, id) => ipcRenderer.invoke('memory:undo', sessionId, scope, id),
  listUserMemories: () => ipcRenderer.invoke('user-memory:list'),
  deleteUserMemory: (id) => ipcRenderer.invoke('user-memory:delete', id),
  selectPluginBundle:sessionId=>ipcRenderer.invoke('plugins:bundle-select',sessionId),
  cancelPluginBundle:(sessionId,token)=>ipcRenderer.invoke('plugins:bundle-cancel',sessionId,token),
  importPluginBundle:importBundle,
  exportPluginBundle:(id,version)=>ipcRenderer.invoke('plugins:bundle-export',id,version),
  forkPlugin:(id,version,newId,name)=>ipcRenderer.invoke('plugins:fork',id,version,newId,name),
  pluginLocalTasks: sessionId => ipcRenderer.invoke('plugins:local-tasks',sessionId),
  pluginLocalRuns: sessionId => ipcRenderer.invoke('plugins:local-runs',sessionId),
  bindPluginLocal: (sessionId,handle) => ipcRenderer.invoke('plugins:local-bind',sessionId,handle),
  unbindPluginLocal: (sessionId,handle) => ipcRenderer.invoke('plugins:local-unbind',sessionId,handle),
  startPluginLocal: (sessionId,handle,input) => ipcRenderer.invoke('plugins:local-start',sessionId,handle,input),
  stopPluginLocal: (sessionId,id) => ipcRenderer.invoke('plugins:local-stop',sessionId,id),
  revealPluginLocal: (sessionId,id) => ipcRenderer.invoke('plugins:local-reveal',sessionId,id),
  pluginTriggers: sessionId => ipcRenderer.invoke('plugins:triggers', sessionId),
  enablePluginTrigger: (sessionId,id,enabled) => ipcRenderer.invoke('plugins:trigger-enable', sessionId,id,enabled),
  pluginNodes: sessionId => ipcRenderer.invoke('plugins:nodes', sessionId),
  pluginContents: sessionId => ipcRenderer.invoke('plugins:content-list', sessionId),
  readPluginContent: (sessionId, id) => ipcRenderer.invoke('plugins:content-read', sessionId, id),
  pluginAgents: sessionId => ipcRenderer.invoke('plugins:agents', sessionId),
  pluginAgentRuns: sessionId => ipcRenderer.invoke('plugins:agent-runs', sessionId),
  startPluginAgent: (sessionId, handle, input) => ipcRenderer.invoke('plugins:agent-start', sessionId, handle, input),
  stopPluginAgent: (sessionId, id) => ipcRenderer.invoke('plugins:agent-stop', sessionId, id),
  undoPluginAgent: (sessionId, id) => ipcRenderer.invoke('plugins:agent-undo', sessionId, id),
  readPluginSource: (id, version) => ipcRenderer.invoke('plugins:source', id, version),
  exportPluginSource: (id, version) => ipcRenderer.invoke('plugins:export-source', id, version),
  startPluginPreview: (sessionId, id, version) => ipcRenderer.invoke('plugins:preview-start', sessionId, id, version),
  closePluginPreview: sessionId => ipcRenderer.invoke('plugins:preview-close', sessionId),
  installStudioComposition:sessionId=>ipcRenderer.invoke('plugins:studio-composition',sessionId),
  installStudioPlugin: sessionId => ipcRenderer.invoke('plugins:studio', sessionId),
  pluginCatalog: sessionId => ipcRenderer.invoke('plugins:catalog', sessionId),
  savePluginLayout: (sessionId, value) => ipcRenderer.invoke('plugins:layout', sessionId, value),
  openPluginView: (sessionId, handle, documentId) => ipcRenderer.invoke('plugins:view-open', sessionId, handle, documentId),
  requestPluginView: (sessionId, id, method, args) => ipcRenderer.invoke('plugins:view-request', sessionId, id, method, args),
  closePluginView: (sessionId, id, release) => ipcRenderer.invoke('plugins:view-close', sessionId, id, release),
  errorPluginView: (sessionId, id, message) => ipcRenderer.invoke('plugins:view-error', sessionId, id, message),
  listPlugins: (sessionId) => ipcRenderer.invoke('plugins:list', sessionId),
  installPlugin: (sessionId, id, version) => ipcRenderer.invoke('plugins:install', sessionId, id, version),
  rejectPlugin: (sessionId, id, version) => ipcRenderer.invoke('plugins:reject', sessionId, id, version),
  enablePlugin: (sessionId, id, version) => ipcRenderer.invoke('plugins:enable', sessionId, id, version),
  disablePlugin: (sessionId, id) => ipcRenderer.invoke('plugins:disable', sessionId, id),
  rollbackPlugin: (sessionId, id) => ipcRenderer.invoke('plugins:rollback', sessionId, id),
  removePlugin: (sessionId, id) => ipcRenderer.invoke('plugins:remove', sessionId, id),
  listPluginCommands: (sessionId) => ipcRenderer.invoke('plugins:commands', sessionId),
  previewPluginCommand: (sessionId, commandId, input) => ipcRenderer.invoke('plugins:command-preview', sessionId, commandId, input),
  applyPluginCommand: (sessionId, proposalId) => ipcRenderer.invoke('plugins:command-apply', sessionId, proposalId),
  undoPluginCommand: (sessionId, proposalId) => ipcRenderer.invoke('plugins:command-undo', sessionId, proposalId),
  listRequestPatterns: () => ipcRenderer.invoke('request-patterns:list'),
  clearRequestPatterns: () => ipcRenderer.invoke('request-patterns:clear'),
  saveWorkflow: (sessionId, input) => ipcRenderer.invoke("workflow:save", sessionId, input),
  getContinuityState: (sessionId, shotId, mode) => ipcRenderer.invoke("continuity:get", sessionId, shotId, mode),
  getAssetDetail: (sessionId, assetId) => ipcRenderer.invoke('continuity:asset-detail', sessionId, assetId),
  clearShotAdoption: (sessionId, shotId) => ipcRenderer.invoke('shots:clear-adoption', sessionId, shotId),
  listProjectAssets: (sessionId) => ipcRenderer.invoke('continuity:list-assets', sessionId),
  editProduction: (sessionId, input) => ipcRenderer.invoke('production:edit', sessionId, input),
  createContinuityAsset: (sessionId, shotId, input) => ipcRenderer.invoke("continuity:create-asset", sessionId, shotId, input),
  createContinuityVersion: (sessionId, shotId, assetId, input) => ipcRenderer.invoke("continuity:create-version", sessionId, shotId, assetId, input),
  importAssetReference: (sessionId, shotId, assetId) => ipcRenderer.invoke("continuity:import-reference", sessionId, shotId, assetId),
  importAssets: (sessionId, input) => ipcRenderer.invoke("continuity:import-assets", sessionId, input),
  selectReferenceImages: (sessionId, shotId, relative) => ipcRenderer.invoke("references:select-images", sessionId, shotId, relative),
  listProjectFiles: (sessionId, relative) => ipcRenderer.invoke("project-files:list", sessionId, relative),
  importCanvasImage: (sessionId, relative) => ipcRenderer.invoke("canvas:import-image", sessionId, relative),
  importCanvasProjectMedia: (sessionId, relative) => ipcRenderer.invoke('canvas:import-project-media', sessionId, relative),
  importCanvasFiles: (sessionId, sources) => {
    if (!Array.isArray(sources) || sources.some(source => !selectedAgentFiles.has(source))) throw new Error('请通过拖拽选择图片或视频');
    for (const source of sources) selectedAgentFiles.delete(source);
    return ipcRenderer.invoke("canvas:import-files", sessionId, sources);
  },
  importProjectFiles: (sessionId, relative, kind) => ipcRenderer.invoke("project-files:import", sessionId, relative, kind),
  revealProjectFile: (sessionId, relative) => ipcRenderer.invoke("project-files:reveal", sessionId, relative),
  setAssetVersionLocked: (sessionId, versionId, locked) => ipcRenderer.invoke("continuity:set-version-locked", sessionId, versionId, locked),
  setShotAssetReference: (sessionId, shotId, assetId, versionId, usage) => ipcRenderer.invoke("continuity:set-reference", sessionId, shotId, assetId, versionId, usage),
  getPlaybookSettings: (sessionId, shotId) => ipcRenderer.invoke("playbook:settings-get", sessionId, shotId),
  savePlaybookSettings: (sessionId, input) => ipcRenderer.invoke("playbook:settings-save", sessionId, input),
  listPlaybookItems: (sessionId) => ipcRenderer.invoke("playbook:list", sessionId),
  savePromptPreset: (sessionId, input) => ipcRenderer.invoke("playbook:preset-save", sessionId, input),
  saveSuccessRecipe: (sessionId, input) => ipcRenderer.invoke("playbook:recipe-save", sessionId, input),
  inspectPlaybookItem: (sessionId, itemId, shotId) => ipcRenderer.invoke("playbook:inspect", sessionId, itemId, shotId),
  applyPlaybookItem: (sessionId, input) => ipcRenderer.invoke("playbook:apply", sessionId, input),
  applyPlaybookTemplate: (sessionId, input) => ipcRenderer.invoke("playbook:template-apply", sessionId, input),
  listRecentProjects: () => ipcRenderer.invoke("project:list-recent"),
  openRecentProject: (id) => switchProject("project:open-recent", id),
  removeRecentProject: (id) => ipcRenderer.invoke("project:remove-recent", id),
  revealRecentProject: (id) => ipcRenderer.invoke("project:reveal-recent", id),
  renameProject: (sessionId, name) => switchProject("project:rename", sessionId, name),
  backupProject: (sessionId) => switchProject("project:backup", sessionId),
  restoreProject: () => switchProject("project:restore"),
  createProject: () => switchProject("project:create"),
  openProject: () => switchProject("project:open"),
  readDraft: (sessionId) => draftCall("draft:read", sessionId),
  readWorkspaceAsync: sessionId => ipcRenderer.invoke("workspace:read-async", sessionId),
  readWorkspace: (sessionId) => draftCall("workspace:read", sessionId),
  writeWorkflow: (sessionId, workflow, base) => draftCall("workspace:workflow", sessionId, workflow, base),
  writeWorkspace: (sessionId, workspace, base, canvas) => draftCall("workspace:write", sessionId, workspace, base, canvas),
  writeDraft: (sessionId, draft) => draftCall("draft:write", sessionId, draft),
  onProjectChanged: (listener) => {
    const handler = (_event, project) => listener(project);
    ipcRenderer.on("project:changed", handler);
    return () => ipcRenderer.removeListener("project:changed", handler);
  },
  onAgentProgress: (listener) => {
    const handler = (_event, update) => listener(update);
    ipcRenderer.on("agent-runs:progress", handler);
    return () => ipcRenderer.removeListener("agent-runs:progress", handler);
  },
});

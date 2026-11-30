const VIEW_FIELDS = ['revision', 'activeShotId', 'activeConfigId', 'module', 'view', 'resourceTab', 'search', 'shotFilter', 'previews', 'comparisons', 'playheads', 'selectedNodeId', 'scope', 'viewports', 'focus', 'resourcesOpen', 'inspectorOpen', 'versionsOpen', 'panelSizes', 'configSelections'];
const READONLY_CHANNELS = new Set([
  'application:repair-installation','application:workbench', 'application:restore-official','application:composition-status','application:restore-composition','application:restart',
  'runtime:get-info', 'clipboard:write-text', 'ui:language', 'community:copy-qq-group', 'window:fullscreen-status', 'window:fullscreen-set',
  'provider-settings:save', 'provider-settings:agent-model', 'provider-settings:profile-enabled', 'provider-settings:get', 'provider-settings:agent-models', 'provider-settings:remove-key', 'provider-settings:open-resource',
  'project:get-active', 'project:list-recent', 'project:open-recent', 'project:open', 'project:remove-recent', 'project:reveal-recent', 'project:backup', 'project:restore',
  'workspace:read-async', 'shots:list', 'workflow:get', 'workflow:measurements', 'workflow:layout-preview', 'workflow:production-state', 'workflow-runs:list', 'workflow-runs:quote', 'workflow-runs:cancel',
  'jobs:settings', 'jobs:list', 'jobs:versions', 'jobs:quote', 'jobs:cancel', 'jobs:releaseUnknown',
  'agent:take-inbox', 'agent:threads', 'agent:inbox', 'agent-runs:list', 'agent-runs:stop', 'agent:discard-turn', 'conversation:get', 'conversation:clear',
  'memory:list', 'memory:delete', 'user-memory:list', 'user-memory:delete',
  'plugins:bundle-cancel','plugins:bundle-export','plugins:composition-export', 'plugins:local-tasks', 'plugins:local-runs', 'plugins:local-stop', 'plugins:local-reveal', 'plugins:triggers', 'plugins:nodes', 'plugins:content-list', 'plugins:content-read', 'plugins:source', 'plugins:agents', 'plugins:agent-runs', 'plugins:agent-stop', 'plugins:export-source', 'plugins:preview-close', 'plugins:catalog', 'plugins:layout', 'plugins:view-open', 'plugins:view-close', 'plugins:view-error',
  'plugins:list', 'plugins:commands', 'plugins:disable', 'plugins:remove', 'plugins:reject',
  'request-patterns:list', 'request-patterns:clear', 'continuity:get', 'continuity:asset-detail', 'continuity:list-assets',
  'playbook:settings-get', 'playbook:list', 'playbook:inspect', 'project-files:list', 'project-files:reveal',
  'media:list', 'media:export-shot', 'media:prepare-video-export', 'media:export-video', 'media:video-export-status', 'media:cancel-video-export', 'media:reveal-video-export', 'media:reveal',
  'voices:list', 'global-settings:get', 'global-settings:save',
]);
function allowReadonlyChannel(channel) { return channel.startsWith('app-updates:') || READONLY_CHANNELS.has(channel); }
function viewOnlyWorkspace(saved, input, base = saved, canvas = null, workflow = null) {
  const creative = value => Object.fromEntries(Object.entries(value || {}).filter(([key]) => !VIEW_FIELDS.includes(key)));
  if (JSON.stringify(creative(input)) !== JSON.stringify(creative(base || saved)) || (canvas && JSON.stringify(canvas.workflow) !== JSON.stringify(canvas.base || workflow))) throw new Error('当前为恢复模式，已禁止制作和项目修改');
  return { ...saved, ...Object.fromEntries(VIEW_FIELDS.filter(key => key in input).map(key => [key, input[key]])) };
}
module.exports = { VIEW_FIELDS, allowReadonlyChannel, viewOnlyWorkspace };

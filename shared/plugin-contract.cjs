const { createHash } = require('node:crypto');
const API_VERSION = '1.0.0';
const PACKAGE_FORMAT = 2;
const FILE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))[a-zA-Z0-9_-]+(?:[./-][a-zA-Z0-9_-]+)*$/;
const contributionId = (pluginId, kind, name) => `${pluginId}/${kind}/${name}`;
// Stable model-safe aliases; the registry retains the full, reversible identity mapping.
const exposedName = (pluginId, name) => `plugin_${createHash('sha256').update(pluginId).digest('hex').slice(0, 16)}_${name}`;
const contributionEffect = contribution => (contribution.permissions.includes('canvas.propose') || contribution.permissions.includes('project.write')) ? 'write' : 'read';
module.exports = { API_VERSION, PACKAGE_FORMAT, FILE_PATH, contributionId, exposedName, contributionEffect };

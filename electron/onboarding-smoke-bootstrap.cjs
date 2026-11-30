const { shell } = require('electron');
globalThis.onboardingOpened = [];
shell.openExternal = async url => {
  if (globalThis.onboardingFailOpen) { globalThis.onboardingFailOpen = false; throw new Error('Browser unavailable'); }
  globalThis.onboardingOpened.push(url);
};
require('./agent-smoke-bootstrap.cjs');

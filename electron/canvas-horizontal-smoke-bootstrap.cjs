// Hold a real periodic graph read to verify it cannot overwrite a newer local save.
const { ipcMain } = require('electron');
const register = ipcMain.handle.bind(ipcMain);
globalThis.horizontalRefresh = { holdNext: false, held: false, release: null };
ipcMain.handle = (channel, handler) => register(channel, channel !== 'workflow:get' ? handler : async (...args) => {
  const graph = await handler(...args);
  const refresh = globalThis.horizontalRefresh;
  if (refresh.holdNext) {
    refresh.holdNext = false; refresh.held = true; refresh.graph = graph;
    await new Promise(resolve => { refresh.release = () => { refresh.held = false; resolve(); }; });
  }
  return graph;
});
require('./workspace-smoke-bootstrap.cjs');

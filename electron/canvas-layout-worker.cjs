const { parentPort } = require('node:worker_threads');
const { arrangeCanvasElk } = require('../shared/canvas-layout-elk.cjs');
parentPort.on('message', async ({ nodes, options }) => {
  try { parentPort.postMessage({ layout: await arrangeCanvasElk(nodes, options) }); }
  catch (error) { parentPort.postMessage({ error: error.message }); }
});

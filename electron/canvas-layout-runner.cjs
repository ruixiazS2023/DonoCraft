const { Worker } = require('node:worker_threads');
const path = require('node:path');
const slots = new Set();

function retire(slot, error) {
  if (slot.retiring) return;
  slot.retiring = true;
  slot.failure = error;
  clearTimeout(slot.idleTimer);
  clearTimeout(slot.request?.timer);
  // Keep the slot occupied until exit, including timeout/error recovery.
  void slot.worker.terminate().catch(error => slot.request?.reject(error));
}

function createSlot() {
  const worker = new Worker(path.join(__dirname, 'canvas-layout-worker.cjs'), { execArgv: [] });
  const slot = { worker, request: null, retiring: false };
  slots.add(slot);
  worker.on('message', value => {
    if (!slot.request || slot.retiring) return;
    if (value.error) { retire(slot, new Error(value.error)); return; }
    const request = slot.request;
    clearTimeout(request.timer);
    slot.request = null;
    // Retain the engine for nearby requests without retaining idle process life
    // or keeping its heap indefinitely after the user stops arranging.
    worker.unref();
    slot.idleTimer = setTimeout(() => retire(slot), 60000);
    slot.idleTimer.unref();
    request.resolve(value.layout);
  });
  worker.on('error', error => retire(slot, error));
  worker.on('exit', code => {
    slots.delete(slot);
    clearTimeout(slot.idleTimer);
    clearTimeout(slot.request?.timer);
    slot.request?.reject(slot.failure || new Error(`画布整理进程已退出（${code}）`));
    slot.request = null;
  });
  return slot;
}

// Geometry only crosses this boundary. DB reads, authorization and stale-state
// checks stay with the caller; the worker cannot commit project changes.
function arrangeCanvasElk(nodes, options = {}) {
  let slot = [...slots].find(slot => !slot.request && !slot.retiring);
  if (!slot && slots.size >= 2) return Promise.reject(new Error('正在整理画布，请稍后重试'));
  if (!Array.isArray(nodes) || nodes.length > 100) return Promise.reject(new Error('整理最多支持 100 个节点'));
  return new Promise((resolve, reject) => {
    try { slot ||= createSlot(); }
    catch (error) { reject(error); return; }
    clearTimeout(slot.idleTimer);
    slot.worker.ref();
    slot.request = { resolve, reject, timer: setTimeout(() => retire(slot,
      new Error('画布整理超时，请缩小整理范围后重试')), 30000) };
    try { slot.worker.postMessage({ nodes, options }); }
    catch (error) { retire(slot, error); }
  });
}
module.exports = { arrangeCanvasElk };

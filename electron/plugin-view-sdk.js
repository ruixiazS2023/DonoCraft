// Runs in the opaque-origin frame, without Electron preload or Node.
(() => {
  let port, context, earlyError;
  const reportError = message => { if (port) port.postMessage({ type: 'error', message }); else earlyError = message; }; let sequence = 0;
  const pending = new Map(), listeners = new Set();
  const ready = new Promise(resolve => {
    window.addEventListener('message', function connect(event) {
      if (event.source !== parent || event.data?.type !== 'donocraft-view-connect' || !event.ports[0] || port) return;
      window.removeEventListener('message', connect);
      port = event.ports[0]; context = event.data.context;
      port.onmessage = ({ data }) => {
        if (data.type === 'ping') { port.postMessage({ type: 'pong' }); return; }
        if (data.type === 'context') { context = data.context; for (const listener of listeners) listener(context); }
        if (data.type === 'response') {
          const request = pending.get(data.id); if (!request) return;
          pending.delete(data.id); clearTimeout(request.timer);
          if (data.error) request.reject(new Error(data.error)); else request.resolve(data.value);
        }
      };
      resolve(context); if (earlyError) reportError(earlyError);
    });
  });
  const request = async (method, args = {}) => {
    await ready;
    if (pending.size >= 32) throw new Error('视图请求过多');
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('视图请求超时')); }, 10000);
      pending.set(id, { resolve, reject, timer }); port.postMessage({ type: 'request', id, method, args });
    });
  };
  Object.defineProperty(window, 'donocraftView', { value: Object.freeze({ ready, request,
    subscribe(listener) { listeners.add(listener); if (context) listener(context); return () => listeners.delete(listener); },
  }) });
  parent.postMessage({ type: 'donocraft-view-ready', token: document.currentScript.nonce }, '*');
  window.addEventListener('error', event => { reportError(event.message); });
  window.addEventListener('unhandledrejection', event => { reportError(String(event.reason?.message || event.reason)); });
})();

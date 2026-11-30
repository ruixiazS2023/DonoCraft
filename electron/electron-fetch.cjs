const { Readable } = require('node:stream');

// Electron net.fetch rejects manual redirects instead of exposing Location.
// Use the same Chromium/system-proxy stack, but stop at ClientRequest's redirect
// event so the common media policy can validate the next hop before requesting it.
function createElectronFetch(net) {
  return (url, init = {}) => {
    if (init.redirect !== 'manual' || (init.method || 'GET').toUpperCase() !== 'GET') return net.fetch(url, init);
    return new Promise((resolve, reject) => {
      let settled = false, stream;
      const request = net.request({ url: String(url), method: 'GET', redirect: 'manual', credentials: 'omit', cache: init.cache });
      const headersFor = values => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(values || {})) {
          for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
        }
        return headers;
      };
      const fail = error => { if (!settled) { settled = true; reject(error); } else stream?.destroy(error); };
      const abort = () => { fail(init.signal.reason || new Error('媒体请求已取消')); request.abort(); };
      const cleanup = () => init.signal?.removeEventListener('abort', abort);
      request.on('error', error => { cleanup(); fail(error); });
      request.once('redirect', (status, _method, location, responseHeaders) => {
        try {
          const headers = headersFor(responseHeaders); headers.set('location', location);
          const response = new Response(null, { status, headers });
          settled = true; resolve(response);
        } catch (error) { fail(error); }
        cleanup(); request.abort();
      });
      request.once('response', incoming => {
        try {
          stream = new Readable({
            read() { incoming.resume?.(); },
            destroy(error, callback) { request.abort(); callback(error); },
          });
          stream.on('error', () => {}); // Also handle errors for bodyless HTTP responses.
          incoming.once('end', () => { cleanup(); stream.push(null); });
          incoming.on('error', error => { cleanup(); stream.destroy(error); });
          incoming.once('aborted', () => { cleanup(); stream.destroy(new Error('媒体响应提前中断')); });
          incoming.on('data', chunk => {
            if (!stream.push(chunk)) incoming.pause?.();
            // Some Electron versions expose only events. Bound their queued data too.
            if (stream.readableLength > 16 * 1024 * 1024) stream.destroy(new Error('媒体写入暂时跟不上下载速度，请检查磁盘后恢复'));
          });
          const body = [204, 205, 304].includes(incoming.statusCode) ? null : Readable.toWeb(stream, { strategy: { highWaterMark: 1024 * 1024, size: chunk => chunk.byteLength } });
          const response = new Response(body, { status: incoming.statusCode, headers: headersFor(incoming.headers) });
          settled = true; resolve(response);
        } catch (error) { cleanup(); fail(error); request.abort(); }
      });
      try {
        for (const [name, value] of new Headers(init.headers || {})) request.setHeader(name, value);
        if (init.signal?.aborted) { abort(); return; }
        init.signal?.addEventListener('abort', abort, { once: true });
        request.end();
      } catch (error) { fail(error); request.abort(); }
    });
  };
}
module.exports = { createElectronFetch };

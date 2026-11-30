const http = require('node:http');
const { createStorageAdapter } = require('./storage-adapter-factory.cjs');
const { MediaService } = require('./media-service.cjs');
const { StorageAdapterError } = require('./storage-adapter.cjs');

const MAX_REQUEST_BYTES = 100 * 1024 * 1024;

function json(response, status, value, extra = {}) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  response.end(JSON.stringify(value));
}

async function readBody(request, maxBytes) {
  const declared = Number(request.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) throw new StorageAdapterError('请求体过大', 'too_large');
  const chunks = []; let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw new StorageAdapterError('请求体过大', 'too_large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, total);
}

function parseJson(body) {
  try { const value = JSON.parse(body.toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value; }
  catch { throw new StorageAdapterError('请求 JSON 无效', 'input_invalid'); }
}

function errorResponse(response, error) {
  const status = error.code === 'unauthorized' ? 401 : error.code === 'forbidden' ? 403 : error.code === 'too_large' ? 413 : error.code === 'input_invalid' ? 400 : error.code === 'config_invalid' ? 503 : 502;
  json(response, status, { error: error.message });
}

function corsHeaders(request) {
  const allowed = process.env.DONOCRAFT_MEDIA_ORIGIN;
  const origin = request.headers.origin;
  return allowed && origin === allowed ? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'Authorization, Content-Type, X-DonoCraft-Project', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'Origin' } : {};
}

function createMediaServer({ service, host = '127.0.0.1', port = 0 } = {}) {
  if (!service || typeof service.upload !== 'function') throw new Error('媒体服务未初始化');
  const server = http.createServer(async (request, response) => {
    const headers = corsHeaders(request);
    if (request.method === 'OPTIONS') { response.writeHead(204, headers); return response.end(); }
    try {
      const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (request.method === 'GET' && url.pathname === '/healthz') return json(response, 200, { ok: true }, headers);
      if (request.method === 'POST' && url.pathname === '/v1/media/upload') {
        const contentType = String(request.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase();
        const body = await readBody(request, service.maxBytes);
        const result = await service.upload({ headers: request.headers, projectId: request.headers['x-donocraft-project'], contentType, body });
        return json(response, 201, result, headers);
      }
      if (request.method === 'POST' && url.pathname === '/v1/media/read-url') {
        const input = parseJson(await readBody(request, 64 * 1024));
        const result = await service.readUrl({ headers: request.headers, projectId: input.projectId, objectKey: input.objectKey, expiresIn: input.expiresIn || 900 });
        return json(response, 200, result, headers);
      }
      return json(response, 404, { error: 'Not found' }, headers);
    } catch (error) { return errorResponse(response, error instanceof StorageAdapterError ? error : new StorageAdapterError('媒体服务暂时不可用')); }
  });
  return { server, listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server.address())); }), close: () => new Promise(resolve => server.close(() => resolve())) };
}

function fromEnvironment() {
  const required = ['DONOCRAFT_MEDIA_TOKEN'];
  for (const key of required) if (!process.env[key]) throw new Error(`${key} 未配置`);
  const storage = createStorageAdapter(process.env);
  return new MediaService({ storage, accessToken: process.env.DONOCRAFT_MEDIA_TOKEN, maxBytes: Number(process.env.DONOCRAFT_MEDIA_MAX_BYTES) || undefined });
}

if (require.main === module) {
  const service = fromEnvironment();
  const app = createMediaServer({ service, host: process.env.DONOCRAFT_MEDIA_HOST || '127.0.0.1', port: Number(process.env.DONOCRAFT_MEDIA_PORT || 8787) });
  app.listen().then(address => console.log(`DonoCraft Media API：http://${address.address}:${address.port}`)).catch(error => { console.error(error.message); process.exitCode = 1; });
}

module.exports = { createMediaServer, fromEnvironment, readBody };

const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const { GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { normalizeBaseUrl, normalizeApiKey } = require('./provider-settings.cjs');

function apiError(code, terminal = true, headers) {
  const type = [1004, 2049, 401, 403].includes(code) ? 'auth' : [1008, 402].includes(code) ? 'quota'
    : [1002, 1039, 429].includes(code) ? 'rate_limit' : [1026, 1027, 2013, 400, 422].includes(code) ? 'input' : 'service';
  return new GenerationProviderError(type, `MiniMax 请求失败（错误码 ${code}）`, { remoteTerminal: terminal,
    retryable: ['rate_limit', 'service'].includes(type), retryAfterMs: retryAfterMs(headers) });
}

function createMiniMaxApi({ baseUrl, apiKey, fetchImpl = fetch, requestTimeoutMs = 30000 }) {
  const base = normalizeBaseUrl(baseUrl), key = normalizeApiKey(apiKey);
  const { requestFailure, withResponseDetails } = createResponseDiagnostics(key);
  return async (route, context, { body, version = 1, maxBytes = 2 * 1024 * 1024, timeoutMs = requestTimeoutMs } = {}) => {
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)]);
    let response, reader;
    try {
      const endpoint = version === 2 ? `${base.replace(/\/v[12]$/, '')}/v2` : base;
      response = await fetchImpl(`${endpoint}${route}`, { method: body ? 'POST' : 'GET', redirect: 'error', signal,
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
      if (!response.ok) throw withResponseDetails(apiError(response.status, Boolean(body) && response.status < 500, response.headers), response.status, await readErrorResponse(response, signal), response.headers, body ? 'submit' : 'poll');
      if (!response.body || Number(response.headers.get('content-length')) > maxBytes) throw new Error('invalid response');
      reader = response.body.getReader();
      const cancel = () => { void reader.cancel().catch(() => {}); };
      signal.addEventListener('abort', cancel, { once: true });
      let bytes = 0;
      const chunks = [];
      try {
        while (true) {
          const { value, done } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > maxBytes) throw new Error('oversized');
          chunks.push(Buffer.from(value));
        }
      } finally { signal.removeEventListener('abort', cancel); }
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('invalid response');
      if (version === 1) {
        if (!Number.isInteger(payload.base_resp?.status_code)) throw new Error('invalid response');
        if (payload.base_resp.status_code !== 0) throw withResponseDetails(apiError(payload.base_resp.status_code, Boolean(body) || [1026, 1027].includes(payload.base_resp.status_code)), response.status, payload, response.headers, body ? 'submit' : 'poll');
      } else if (payload.type === 'error' || payload.error) throw withResponseDetails(apiError(500, false), response.status, payload, response.headers, body ? 'submit' : 'poll');
      return payload;
    } catch (error) {
      if (error instanceof GenerationProviderError) throw withResponseDetails(error, response?.status, null, response?.headers, body ? 'submit' : 'poll');
      throw requestFailure(error, response, body ? 'submit' : 'poll', body ? '未能确认 MiniMax 提交结果，请核对原任务，避免重复计费' : 'MiniMax 响应无法读取，稍后继续核对同一任务', context.signal.aborted);
    } finally { await reader?.cancel().catch(() => {}); if (!reader) await response?.body?.cancel().catch(() => {}); }
  };
}

module.exports = { createMiniMaxApi, apiError };

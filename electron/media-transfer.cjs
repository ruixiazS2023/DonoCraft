const { cleanupTemporary, recordCleanupFailure } = require('./operation-error.cjs');
const { operationError, systemErrorCode } = require('./operation-error.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { assertPublicMediaUrl } = require('./media-address.cjs');
const { createMediaHostResolver } = require('./media-host-resolver.cjs');

async function readMediaBody(response, { maxBytes, signal, write } = {}) {
  const reader = response.body?.getReader();
  if (!reader) throw new GenerationProviderError('network', '媒体响应为空', { retryable: true });
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', cancel, { once: true });
  const chunks = []; let size = 0, header = Buffer.alloc(0);
  try {
    if (Number(response.headers.get('content-length')) > maxBytes) throw new GenerationProviderError('storage', '媒体响应超过大小限制');
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read(); signal?.throwIfAborted(); if (done) break;
      const chunk = Buffer.from(value); size += chunk.length;
      if (size > maxBytes) throw new GenerationProviderError('storage', '媒体响应超过大小限制');
      if (header.length < 16) header = Buffer.concat([header, chunk]).subarray(0, 16);
      if (write) await write(chunk); else chunks.push(chunk);
    }
    if (!size) throw new GenerationProviderError('network', '媒体响应为空', { retryable: true });
    return write ? { size, header } : Buffer.concat(chunks, size);
  } finally { signal?.removeEventListener('abort', cancel); await reader.cancel().catch(() => {}); }
}

function createMediaTransfer({ fetchImpl = fetch, resolveHost = createMediaHostResolver(fetchImpl) } = {}) {
  async function downloadFile(rawUrl, { directory, signal, timeoutMs = 300000, maxBytes, accept = '*/*',
    authenticated = false, headers = {}, recordDiagnostic } = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('缺少媒体大小上限');
    const combined = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(timeoutMs)]);
    let origin;
    try {
      const parsed = new URL(rawUrl);
      if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error();
      origin = parsed.origin;
    } catch { throw new GenerationProviderError('service', '媒体下载地址无效'); }
    // Authenticated content routes belong to the user-configured API. Every cross-origin
    // redirect becomes a credential-free public-media request and gets the same DNS check.
    let failure;
    for (let attempt = 0; attempt < 3; attempt++) {
      let current, credentialsAllowed = authenticated, response, partial;
      try {
        current = authenticated ? new URL(rawUrl) : await assertPublicMediaUrl(rawUrl, host => resolveHost(host, combined));
        for (let hops = 0; ; hops++) {
          combined.throwIfAborted();
          response = await fetchImpl(current.toString(), { method: 'GET', redirect: 'manual', credentials: 'omit', signal: combined,
            headers: { Accept: accept, ...(credentialsAllowed ? headers : {}) } });
          if (response.status < 300 || response.status >= 400) break;
          const location = response.headers.get('location'); await response.body?.cancel().catch(() => {});
          if (!location || hops >= 5) throw new GenerationProviderError('service', '媒体下载跳转无效或过多');
          const next = new URL(location, current);
          if (next.username || next.password) throw new GenerationProviderError('service', '媒体跳转不能包含账号信息');
          if (current.protocol === 'https:' && next.protocol !== 'https:') throw new GenerationProviderError('service', '媒体下载不能降级为非HTTPS');
          credentialsAllowed = credentialsAllowed && next.origin === origin;
          current = credentialsAllowed ? next : await assertPublicMediaUrl(next.toString(), host => resolveHost(host, combined));
        }
        if (!response.ok) throw new GenerationProviderError('network', `媒体下载失败（HTTP ${response.status}）`, {
          retryable: response.status === 429 || response.status >= 500, retryAfterMs: retryAfterMs(response.headers), details: { httpStatus: response.status, stage: 'download' } });
        const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        partial = path.join(directory, `${randomUUID()}.part`);
        const handle = await fs.open(partial, 'wx', 0o600);
        let received, writeFailure;
        try {
          received = await readMediaBody(response, { maxBytes, signal: combined, write: async chunk => {
            let at = 0;
            while (at < chunk.length) {
              const { bytesWritten } = await handle.write(chunk, at, chunk.length - at);
              if (!bytesWritten) throw new GenerationProviderError('storage', '媒体文件写入未完成');
              at += bytesWritten;
            }
          } });
          await handle.sync();
        } catch (error) { writeFailure = error; throw error; }
        finally { try { await handle.close(); } catch (error) { if (!writeFailure) throw error; recordCleanupFailure(error, { recordDiagnostic }); } }
        return { file: partial, contentType, ...received };
      } catch (error) {
        if (partial) await fs.rm(partial, { force: true }).catch(() => {});
        failure = error instanceof GenerationProviderError ? error : new GenerationProviderError(
          signal?.aborted ? 'cancelled' : ['ENOSPC', 'EACCES', 'EROFS'].includes(error.code) ? 'storage' : 'network',
          signal?.aborted ? '媒体下载已停止' : operationError(error, '媒体下载中断或超时，生成任务不会重新提交'), { retryable: !signal?.aborted && !['ENOSPC', 'EACCES', 'EROFS'].includes(error.code), details: { systemCode: systemErrorCode(error), stage: 'download' } });
        if (!failure.retryable || combined.aborted || attempt === 2) throw failure;
        try { await delay(Math.min(failure.retryAfterMs || 500 * (attempt + 1), 10000), undefined, { signal: combined }); }
        catch { throw new GenerationProviderError(signal?.aborted ? 'cancelled' : 'network', signal?.aborted ? '媒体下载已停止' : '媒体下载超时，生成任务不会重新提交'); }
      } finally { await response?.body?.cancel().catch(() => {}); }
    }
    throw failure;
  }
  async function downloadBytes(url, options) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-media-transfer-'));
    try { const result = await downloadFile(url, { ...options, directory }); return await fs.readFile(result.file); }
    finally { await cleanupTemporary(directory, options); }
  }
  return { downloadFile, downloadBytes };
}
function videoExtension(header, contentType) {
  if (header.length >= 12 && header.toString("ascii", 4, 8) === "ftyp") return contentType === "video/quicktime" ? ".mov" : ".mp4";
  if (header.length >= 4 && header.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) {
    return contentType === "video/webm" ? ".webm" : ".mkv";
  }
  throw new GenerationProviderError("service", "下载结果不是受支持的视频文件", { retryable: false });
}

async function downloadVideo(fetchImpl, rawUrl, directory, options) {
  const received = await createMediaTransfer({ fetchImpl, resolveHost: options.resolveHost }).downloadFile(rawUrl, {
    directory, signal: options.signal, timeoutMs: options.downloadTimeoutMs, maxBytes: options.maxVideoBytes,
    accept: 'video/*,application/octet-stream;q=0.8', authenticated: options.authenticated, headers: options.headers, recordDiagnostic: options.recordDiagnostic,
  });
  try {
    if (received.contentType && !['video/mp4', 'video/quicktime', 'video/webm', 'video/x-matroska', 'application/octet-stream'].includes(received.contentType)) {
      throw new GenerationProviderError('service', '视频下载响应类型无效');
    }
    const complete = path.join(directory, `result${videoExtension(received.header, received.contentType)}`);
    await fs.rename(received.file, complete);
    return complete;
  } finally { await fs.rm(received.file, { force: true }).catch(() => {}); }
}

module.exports = { createMediaTransfer, readMediaBody, downloadVideo };

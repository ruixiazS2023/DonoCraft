const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv } = require('node:crypto');
const { safePath } = require('./image-artifact-library.cjs');
const { assertSafeResult, GenerationProviderError } = require('./generation-provider.cjs');
const { openDatabase } = require('./project-store.cjs');
const { systemErrorCode, recordCleanupFailure } = require('./operation-error.cjs');
const MAX_BYTES = 80 * 1024 * 1024;
// Only receipts that failed BOTH durable stores stay here. New generation work
// pauses while any exist; already in-flight responses are never discarded.
const volatileReceipts = new Map();
const cacheKey = (project, jobId) => `${project.rootPath}:${project.id}:${jobId}`;
const hasVolatileMediaResults = () => volatileReceipts.size > 0;
const hasVolatileMediaResult = (project, jobId) => volatileReceipts.has(cacheKey(project, jobId));
const clearVolatileMediaResult = (project, jobId) => volatileReceipts.delete(cacheKey(project, jobId));

// Same durable receipt for synchronous images and speech. Provider credentials stay
// outside the project; the project holds only authenticated encrypted result data.
function createMediaResultStore({ apiKey, baseUrl }, context) {
  const { id, rootPath } = context.project || {};
  const jobId = context.job?.id;
  if (!id || !rootPath || !/^[\da-f-]{36}$/i.test(jobId || '')) throw new Error('媒体恢复记录缺少项目或任务归属');
  const relative = `.donocraft/media-results/${jobId}.bin`;
  const memoryKey = cacheKey(context.project, jobId);
  const key = createHash('sha256').update(apiKey).update('\0').update(baseUrl).digest();
  const aad = Buffer.from(`${id}:${jobId}`);
  let revision = 0;
  const withDb = operation => {
    const db = openDatabase(rootPath);
    try { return operation(db); } finally { db.close(); }
  };
  const receiptErrors = copies => copies.flatMap((item, index) => item.status === 'rejected' ? [{ error: item.reason, layer: index ? 'receipt_database' : 'receipt_file' }] : []);
  const unavailable = errors => new GenerationProviderError('storage', '媒体恢复记录不可读取或保存，请核对磁盘与原模型连接；不会重新生成', {
    submissionUnknown: true, details: { stage: 'recover', systemCode: systemErrorCode(errors[0]?.error),
      causes: errors.map(({ error, layer }) => ({ layer, systemCode: systemErrorCode(error) || 'MEDIA_RECEIPT_INVALID' })) },
  });
  const recordDegraded = copies => {
    const failures = copies.flatMap((item, index) => item.status === 'rejected' ? [{ layer: index ? 'receipt_database' : 'receipt_file', systemCode: systemErrorCode(item.reason) || 'MEDIA_RECEIPT_INVALID' }] : []);
    if (failures.length) try { context.recordDiagnostic?.({ code: 'storage', message: '媒体恢复记录的一份副本不可用，已使用另一存储层保留原结果', details: { stage: 'recover', causes: failures } }); } catch {}
  };
  const validate = value => {
    if (value.url !== undefined && (typeof value.url !== 'string' || !value.url || value.url.length > 8192)) throw new Error('媒体结果地址无效');
    if (value.bytes !== undefined && (!Buffer.isBuffer(value.bytes) || !value.bytes.length || value.bytes.length > MAX_BYTES)) throw new Error('媒体结果数据无效');
    if (Boolean(value.url) === Boolean(value.bytes)) throw new Error('媒体结果必须是地址或二进制数据之一');
    return assertSafeResult(value.extra || {});
  };
  const decode = bytes => {
    if (!Buffer.isBuffer(bytes) || bytes.length < 35 || bytes.length > MAX_BYTES + 65536 + 64 || bytes[0] !== 1 || ![1, 2].includes(bytes[1])) throw new Error('媒体恢复格式无效');
    const decoder = createDecipheriv('aes-256-gcm', key, bytes.subarray(2, 14));
    decoder.setAAD(Buffer.concat([aad, bytes.subarray(0, 2)])); decoder.setAuthTag(bytes.subarray(14, 30));
    const plain = Buffer.concat([decoder.update(bytes.subarray(30)), decoder.final()]);
    const extraSize = plain.readUInt32BE(0);
    if (extraSize > 65536 || extraSize > plain.length - 4) throw new Error('媒体恢复元数据无效');
    const extra = JSON.parse(plain.subarray(4, 4 + extraSize).toString('utf8'));
    const savedRevision = extra.__receiptRevision || 0;
    delete extra.__receiptRevision;
    if (!Number.isSafeInteger(savedRevision) || savedRevision < 0) throw new Error('媒体恢复顺序无效');
    const data = plain.subarray(4 + extraSize);
    const value = bytes[1] === 1 ? { url: data.toString('utf8'), extra } : { bytes: data, extra };
    validate(value); return { value, revision: savedRevision };
  };
  const readFile = async () => {
      let handle, failure;
      try {
        const file = await safePath(rootPath, relative);
        handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
        const stat = await handle.stat();
        if (!stat.isFile() || stat.nlink !== 1 || stat.size < 35 || stat.size > MAX_BYTES + 65536 + 64) throw new Error('媒体恢复记录无效');
        return decode(await handle.readFile());
      } catch (error) { failure = error; if (error.code === 'ENOENT') return null; throw error; }
      finally { try { await handle?.close(); } catch (error) { if (!failure) throw error; recordCleanupFailure(error, context); } }
  };
  return {
    id: `media-result:${jobId}`,
    async read() {
      // Each copy is independently authenticated; one inaccessible/corrupt copy must
      // not hide a valid newer receipt in the other storage layer.
      const copies = await Promise.allSettled([readFile(), Promise.resolve().then(() => {
        const row = withDb(db => db.prepare('SELECT payload FROM generation_result_receipts WHERE project_id = ? AND job_id = ?').get(id, jobId));
        return row ? decode(row.payload) : null;
      })]);
      const valid = copies.filter(item => item.status === 'fulfilled' && item.value).map(item => item.value);
      const memory = volatileReceipts.get(memoryKey);
      let memoryError;
      if (memory) try { valid.push(decode(memory)); } catch (error) { memoryError = error; }
      valid.sort((a, b) => b.revision - a.revision);
      if (valid.length) { recordDegraded(copies); revision = valid[0].revision; return valid[0].value; }
      const errors = receiptErrors(copies);
      if (memoryError) errors.push({ error: memoryError, layer: 'receipt_memory' });
      if (errors.length) throw unavailable(errors);
      return null;
    },
    async write(value) {
      // New store instances also advance past an older surviving copy, even if
      // two checkpoints are written within the same millisecond.
      if (!revision) try { await this.read(); } catch { /* Saving a received result may repair unusable copies. */ }
      revision = Math.max(Date.now(), revision + 1);
      const extra = Buffer.from(JSON.stringify({ ...validate(value), __receiptRevision: revision })), length = Buffer.alloc(4);
      if (extra.length > 65536) throw new Error('媒体恢复元数据过大');
      length.writeUInt32BE(extra.length);
      const prefix = Buffer.from([1, value.url ? 1 : 2]), nonce = randomBytes(12);
      const encoder = createCipheriv('aes-256-gcm', key, nonce);
      encoder.setAAD(Buffer.concat([aad, prefix]));
      const encrypted = Buffer.concat([encoder.update(Buffer.concat([length, extra, value.url ? Buffer.from(value.url) : value.bytes])), encoder.final()]);
      const payload = Buffer.concat([prefix, nonce, encoder.getAuthTag(), encrypted]);
      const writeFile = async () => {
        const file = await safePath(rootPath, relative, true);
        const temporary = await safePath(rootPath, `${relative}.${randomUUID()}.tmp`, true);
        let handle, failure;
        try {
          handle = await fs.open(temporary, 'wx', 0o600);
          await handle.writeFile(payload);
          await handle.sync(); await handle.close(); handle = null;
          await safePath(rootPath, relative, true);
          await fs.rename(temporary, file);
        } catch (error) { failure = error; throw error; }
        finally {
          try { await handle?.close(); } catch (error) { if (!failure) throw error; recordCleanupFailure(error, context); }
          await fs.rm(temporary, { force: true }).catch(error => recordCleanupFailure(error, context));
        }
      };
      const copies = await Promise.allSettled([writeFile(), Promise.resolve().then(() => withDb(db => db.prepare(`INSERT INTO generation_result_receipts (project_id, job_id, payload) VALUES (?, ?, ?)
        ON CONFLICT(project_id, job_id) DO UPDATE SET payload = excluded.payload`).run(id, jobId, payload)))]);
      if (copies.every(item => item.status === 'rejected')) {
        volatileReceipts.set(memoryKey, payload);
        const error = unavailable(receiptErrors(copies));
        error.message = '媒体恢复记录两处写入均失败，原结果暂保留在内存；请保持应用开启并修复磁盘，不会重新生成';
        throw error;
      }
      volatileReceipts.delete(memoryKey);
      recordDegraded(copies);
    },
    async clear() {
      volatileReceipts.delete(memoryKey);
      const copies = await Promise.allSettled([(async () => {
        try { const file = await safePath(rootPath, relative); await fs.unlink(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      })(), Promise.resolve().then(() => withDb(db => db.prepare('DELETE FROM generation_result_receipts WHERE project_id = ? AND job_id = ?').run(id, jobId)))]);
      if (copies.some(item => item.status === 'rejected')) throw unavailable(receiptErrors(copies));
    },
  };
}
module.exports = { createMediaResultStore, hasVolatileMediaResults, hasVolatileMediaResult, clearVolatileMediaResult };

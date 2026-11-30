const { operationError, systemErrorCode } = require('./operation-error.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createMediaResultStore } = require('./media-result-store.cjs');
const { safePath } = require('./image-artifact-library.cjs');
const { hashFile } = require('./media-library.cjs');
const { GenerationProviderError } = require('./generation-provider.cjs');

// The remote task ID, result URL and completed download each survive the next
// boundary. Recovery never submits a generation or discards a completed file.
function createVideoResultHandler({ apiKey, baseUrl, download, registerArtifact, provider, model }) {
  const store = context => createMediaResultStore({ apiKey, baseUrl }, context);
  async function remember(remoteId, context) {
    try { await store(context).write({ bytes: Buffer.from([0]), extra: { providerTaskId: remoteId } }); }
    catch (error) {
      // Independent fallback: the project DB may still be writable when the result directory is not.
      let reportError;
      try { await context.report({ providerJobId: remoteId, providerStatus: 'accepted', progress: .05 }); } catch (failure) { reportError = failure; }
      throw new GenerationProviderError('storage', operationError(error, `远端任务 ${remoteId} 已受理，恢复记录写盘失败；请核对原任务，禁止直接重提`),
        { submissionUnknown: true, details: { systemCode: systemErrorCode(error), stage: 'submit', causes: [
          ...(error.details?.causes || []), ...(reportError ? [{ layer: 'queue_commit', systemCode: systemErrorCode(reportError) }] : []),
        ] } });
    }
  }
  async function taskId(context) {
    if (context.job.providerJobId) return context.job.providerJobId;
    const receipt = await store(context).read();
    if (receipt?.extra?.providerTaskId) return receipt.extra.providerTaskId;
    throw new GenerationProviderError('storage', '没有原远端任务编号或结果记录；请核对控制台，不会重新提交', { submissionUnknown: true });
  }
  async function save(url, input, context, extra) {
    const receipt = store(context), relativeDirectory = `.donocraft/media-results/video-${context.job.id}`;
    try {
      let saved = await receipt.read();
      if (!saved?.url) {
        saved = { url, extra }; await receipt.write(saved);
      }
      let file;
      if (saved.extra.file) {
        if (!new RegExp(`^${relativeDirectory.replaceAll('.', '\\.')}\\/result\\.(mp4|mov|webm|mkv)$`).test(saved.extra.file)) throw Error('缓存路径无效');
        try {
          file = await safePath(context.project.rootPath, saved.extra.file);
          if ((await fs.stat(file)).size !== saved.extra.sizeBytes || await hashFile(file, context.signal) !== saved.extra.sha256) throw Error('视频缓存已变化');
        }
        catch (error) { if (error.code !== 'ENOENT') throw error; file = null; }
      }
      if (!file) {
        const placeholder = await safePath(context.project.rootPath, `${relativeDirectory}/placeholder`, true);
        file = await download(saved.url, path.dirname(placeholder), context);
        saved.extra.file = path.posix.join(relativeDirectory, path.basename(file));
        saved.extra.sizeBytes = (await fs.stat(file)).size;
        saved.extra.sha256 = await hashFile(file, context.signal);
        await receipt.write(saved);
      }
      context.signal.throwIfAborted();
      const artifact = await registerArtifact(file, { shotId: input.shotId, jobId: context.job.id, signal: context.signal,
        metadata: { provider, model: context.job.model || model, providerTaskId: saved.extra.providerTaskId } });
      const result = { state: 'succeeded', artifactId: artifact.id, providerTaskId: saved.extra.providerTaskId,
        ...(saved.extra.billing ? { billing: saved.extra.billing } : {}) };
      await receipt.clear().catch(() => {});
      await fs.rm(path.dirname(file), { recursive: true, force: true }).catch(() => {});
      return result;
    } catch (error) {
      if (error instanceof GenerationProviderError) { error.submissionUnknown = true; error.retryable = false; throw error; }
      throw new GenerationProviderError(context.signal.aborted ? 'cancelled' : 'storage', operationError(error, '原视频结果记录保留，下载或登记尚未完成；可恢复原任务，不会重复生成'), { submissionUnknown: true, details: { ...error?.details, systemCode: systemErrorCode(error), stage: 'register' } });
    }
  }
  async function restore(input, context) {
    const saved = await store(context).read();
    return saved?.url ? save(saved.url, input, context, saved.extra) : null;
  }
  return { remember, taskId, restore, save };
}
module.exports = { createVideoResultHandler };

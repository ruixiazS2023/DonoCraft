const { operationError, systemErrorCode, recordCleanupFailure } = require('./operation-error.cjs');
const { GenerationProviderError } = require('./generation-provider.cjs');
const { createMediaResultStore } = require('./media-result-store.cjs');
const { createMediaTransfer } = require('./media-transfer.cjs');

// A result receipt is saved before decoding/registering. Recovery has no path back
// to request(): it can only download the same URL or save already-received bytes.
function createMediaResultHandler({ apiKey, baseUrl, fetchImpl, resolveHost, findArtifact, request, save,
  existingResult = artifact => ({ artifactId: artifact.id, recovered: true }), maxBytes = 50 * 1024 * 1024, timeoutMs = 300000 }) {
  const transfer = createMediaTransfer({ fetchImpl, resolveHost });
  const execute = async (input, context, recovering) => {
    let received = false, retained = false, checkpoint;
    try {
      const existing = await findArtifact?.(context.job.id);
      if (existing) return existingResult(existing, input);
      if (context.signal?.aborted) throw new GenerationProviderError('cancelled', '本地媒体处理已停止');
      checkpoint = createMediaResultStore({ apiKey, baseUrl }, context);
      let value = await checkpoint.read();
      retained = Boolean(value);
      if (recovering && !value) throw new GenerationProviderError('storage', '未保留原媒体结果，无法恢复；不会重新提交生成', { submissionUnknown: true });
      if (!value) {
        value = await request(input, context); received = true;
        await checkpoint.write(value); retained = true;
      }
      received = true;
      await context.report({ providerJobId: checkpoint.id, providerStatus: value.url ? 'downloading' : 'saving', progress: .7 });
      if (value.url) {
        const bytes = await transfer.downloadBytes(value.url, { signal: context.signal, timeoutMs, maxBytes, recordDiagnostic: context.recordDiagnostic });
        value = { bytes, extra: value.extra || {} };
        // Persist downloaded bytes too: decoding/storage recovery must survive URL expiry.
        await checkpoint.write(value); retained = true;
      }
      context.signal.throwIfAborted();
      const result = await save(value, input, context);
      await checkpoint.clear().catch(error => recordCleanupFailure(error, context));
      return result;
    } catch (error) {
      if (!received) throw error;
      if (error instanceof GenerationProviderError) {
        error.submissionUnknown = true;
        error.retryable = false;
        throw error;
      }
      throw new GenerationProviderError(context.signal.aborted ? 'cancelled' : 'storage',
        operationError(error, retained ? '媒体结果已保留，本地处理未完成；恢复只处理原结果，不会重新生成' : '媒体结果已收到，但恢复记录保存失败；请核对磁盘与服务记录，不会重新生成'),
        { submissionUnknown: true, details: { ...error?.details, systemCode: systemErrorCode(error), stage: 'register' } });
    }
  };
  return { reconcileWithoutTaskId: true, run: (input, context) => execute(input, context, false), reconcile: (input, context) => execute(input, context, true) };
}
module.exports = { createMediaResultHandler };

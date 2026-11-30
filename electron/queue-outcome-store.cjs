const { createProjectRecoveryJournal } = require('./project-recovery-journal.cjs');
const { assertSafeResult } = require('./generation-provider.cjs');
const UUID = /^[\da-f-]{36}$/i;
function createQueueOutcomeStore(project) {
  function validate(value) {
    const { result, ...evidence } = value;
    assertSafeResult(evidence);
    if (result !== null) assertSafeResult(result);
    if (value.projectId !== project.id || !UUID.test(value.id || '') || !Number.isSafeInteger(value.attempt) || value.attempt < 1 ||
      !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(value.provider || '') || !['succeeded', 'failed', 'cancelled', 'reconciling'].includes(value.status) ||
      !Number.isFinite(Date.parse(value.at)) || typeof value.progress !== 'number' || value.progress < 0 || value.progress > 1 ||
      (value.providerJobId !== null && (typeof value.providerJobId !== 'string' || value.providerJobId.length > 256)) ||
      ![null, 'auth', 'quota', 'rate_limit', 'input', 'network', 'service', 'cancelled', 'storage', 'unknown'].includes(value.failure?.code ?? null)) {
      throw new Error('任务恢复记录格式或归属无效');
    }
    return value;
  }
  return createProjectRecoveryJournal(project, { name: 'job-outcomes', validate, maxBytes: 128 * 1024 });
}
module.exports = { createQueueOutcomeStore };

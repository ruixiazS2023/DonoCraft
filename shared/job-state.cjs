const isLocallyStopped = job => job?.status === 'reconciling' && job.providerStatus === 'stopped_unknown';
const isActiveJob = job => ['queued', 'running', 'reconciling'].includes(job?.status) && !isLocallyStopped(job);

module.exports = { isLocallyStopped, isActiveJob };

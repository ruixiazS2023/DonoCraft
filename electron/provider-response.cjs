const { GenerationProviderError, safeDiagnosticDetails } = require('./generation-provider.cjs');
const { readMediaBody } = require('./media-transfer.cjs');
const { systemErrorCode } = require('./operation-error.cjs');

function diagnosticDetails(value, secrets) {
  const details = safeDiagnosticDetails(value);
  const scrub = object => {
    for (const [field, item] of Object.entries(object)) {
      if (typeof item === 'string' && secrets.some(secret => item.includes(secret))) delete object[field];
      else if (Array.isArray(item)) item.forEach(scrub);
    }
  };
  scrub(details);
  return details;
}
function responseDetails(status, payload, headers, stage, secrets = []) {
  return diagnosticDetails({ httpStatus: status,
    supplierCode: payload?.error?.code ?? payload?.code ?? payload?.task_code ?? payload?.task?.error?.code ?? payload?.base_resp?.status_code,
    providerStatus: payload?.task_status ?? payload?.status ?? payload?.task?.status,
    requestId: payload?.request_id ?? payload?.requestId ?? payload?.error?.request_id ?? payload?.trace_id
      ?? headers?.get('x-request-id') ?? headers?.get('x-tt-logid') ?? headers?.get('request-id'), stage }, secrets);
}
function withResponseDetails(error, status, payload, headers, stage, secrets = []) {
  const details = diagnosticDetails({ ...error.details, ...safeDiagnosticDetails(payload?.responseDetails), ...responseDetails(status, payload, headers, stage, secrets) }, secrets);
  let original = error.message;
  for (const secret of secrets) original = original.replaceAll(secret, '[已隐藏]');
  const parts = [details.supplierCode && !original.includes(details.supplierCode) ? `服务码 ${details.supplierCode}` : '',
    details.httpStatus && !original.includes(`HTTP ${details.httpStatus}`) ? `HTTP ${details.httpStatus}` : '',
    details.requestId && !original.includes(details.requestId) ? `请求 ${details.requestId}` : ''].filter(Boolean);
  // Keep correlation evidence within the existing safe error-message limit.
  const suffix = parts.length ? `；${parts.join('；')}`.slice(0, 200) : '';
  const ambiguousService = stage === 'submit' && error.code === 'service' && (!status || status < 400 || status >= 500);
  const submissionUnknown = error.submissionUnknown || ambiguousService;
  const message = submissionUnknown && !original.includes('提交结果尚未确认，请核对控制台') ? `${original}；提交结果尚未确认，请核对控制台` : original;
  return new GenerationProviderError(error.code, message.slice(0, Math.max(1, 240 - suffix.length)) + suffix,
    { ...error, details, submissionUnknown, remoteTerminal: ambiguousService ? false : error.remoteTerminal, retryable: submissionUnknown ? false : error.retryable });
}
async function readErrorResponse(response, signal) {
  try { return JSON.parse((await readMediaBody(response, { maxBytes: 65536, signal })).toString('utf8')); }
  catch { return null; }
}
function requestFailure(error, response, stage, message, cancelled = false, secrets = []) {
  return new GenerationProviderError(cancelled ? 'cancelled' : 'network', message, {
    retryable: stage !== 'submit' && !cancelled, submissionUnknown: stage === 'submit',
    details: diagnosticDetails({ ...safeDiagnosticDetails(error?.details), ...responseDetails(response?.status, null, response?.headers, stage, secrets), systemCode: systemErrorCode(error) }, secrets),
  });
}
// Shape validation alone cannot recognize a provider echoing an arbitrary API key.
// Bind the actual credential at the request boundary; never add it to diagnostics.
function createResponseDiagnostics(apiKey) {
  const secrets = typeof apiKey === 'string' && apiKey ? [...new Set([apiKey, encodeURIComponent(apiKey), Buffer.from(apiKey).toString('base64'), Buffer.from(apiKey).toString('base64url')])] : [];
  return {
    responseDetails: (status, payload, headers, stage) => responseDetails(status, payload, headers, stage, secrets),
    withResponseDetails: (error, status, payload, headers, stage) => withResponseDetails(error, status, payload, headers, stage, secrets),
    requestFailure: (error, response, stage, message, cancelled = false) => requestFailure(error, response, stage, message, cancelled, secrets),
  };
}
module.exports = { responseDetails, withResponseDetails, readErrorResponse, requestFailure, createResponseDiagnostics };

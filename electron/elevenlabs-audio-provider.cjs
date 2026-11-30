const { cleanupTemporary } = require('./operation-error.cjs');
const { createResponseDiagnostics, readErrorResponse } = require('./provider-response.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { defineProvider, GenerationProviderError, retryAfterMs } = require('./generation-provider.cjs');
const { normalizeBaseUrl } = require('./provider-settings.cjs');
const { createMediaResultHandler } = require('./media-result-handler.cjs');
const { readMediaBody } = require('./media-transfer.cjs');

function createElevenLabsAudioProvider({ custom = false, baseUrl, apiKey, model, fetchImpl = fetch, registerArtifact, findArtifact }) {
  const base = normalizeBaseUrl(baseUrl);
  const { requestFailure, withResponseDetails } = createResponseDiagnostics(apiKey);
  const resultFor = (artifact, input) => ({ artifactId: artifact.id, voiceProfileId: input.voice.id,
    voiceRevision: input.voice.revision, characters: input.prompt.length, duration: artifact.duration });
  const handlers = createMediaResultHandler({ apiKey, baseUrl: base, fetchImpl, findArtifact, maxBytes: 20 * 1024 * 1024,
    existingResult: resultFor,
    async request(input, context) {
      if (!input.voice || input.voice.provider !== (custom ? 'custom' : 'elevenlabs') || !input.prompt.trim()) throw new GenerationProviderError('input', '配音需要台词与固定音色');
      const signal = AbortSignal.any([context.signal, AbortSignal.timeout(120000)]);
      await context.report({ providerStatus: 'synthesizing', progress: .1 });
      let response;
      try {
        response = await fetchImpl(custom ? `${base}/audio/speech` : `${base}/text-to-speech/${encodeURIComponent(input.voice.voiceId)}?output_format=mp3_44100_128`, {
          method: 'POST', headers: { ...(custom ? { Authorization: `Bearer ${apiKey}` } : { 'xi-api-key': apiKey }), 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
          body: JSON.stringify(custom ? { input: input.prompt, model: context.job.model || model, voice: input.voice.voiceId, response_format: 'mp3' }
            : { text: input.prompt, model_id: context.job.model || model, voice_settings: { stability: .5, similarity_boost: .75 } }), signal, redirect: 'error',
        });
        if (!response.ok) throw withResponseDetails(new GenerationProviderError([401, 403].includes(response.status) ? 'auth' : response.status === 429 ? 'rate_limit' : response.status === 402 ? 'quota' : response.status < 500 ? 'input' : 'service',
          `配音服务拒绝请求（HTTP ${response.status}）`, { remoteTerminal: response.status < 500, submissionUnknown: response.status >= 500, retryAfterMs: retryAfterMs(response.headers) }), response.status, await readErrorResponse(response, signal), response.headers, 'submit');
        if (!response.headers.get('content-type')?.toLowerCase().startsWith('audio/')) throw new GenerationProviderError('service', '配音接口返回的内容不是音频', { submissionUnknown: true });
        return { bytes: await readMediaBody(response, { maxBytes: 20 * 1024 * 1024, signal }) };
      } catch (error) {
        if (error instanceof GenerationProviderError) { if (!error.remoteTerminal) error.submissionUnknown = true; throw withResponseDetails(error, response?.status, null, response?.headers, 'submit'); }
        throw requestFailure(error, response, 'submit', '配音响应未完整收到，请核对服务记录；不会自动重复生成', context.signal.aborted);
      } finally { await response?.body?.cancel().catch(() => {}); }
    },
    async save({ bytes }, input, context) {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-tts-'));
      try {
        const file = path.join(directory, 'speech.mp3');
        await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
        const artifact = await registerArtifact(file, { shotId: input.shotId, jobId: context.job.id, signal: context.signal });
        return resultFor(artifact, input);
      } finally { await cleanupTemporary(directory, context); }
    },
  });
  return defineProvider({ id: 'elevenlabs-audio', displayName: 'ElevenLabs 配音', model, kinds: ['audio'], sourceType: 'generated',
    executionLocation: 'remote', realGeneration: true, sendsAssets: false, cost: { mode: 'unknown' }, ...handlers });
}
module.exports = { createElevenLabsAudioProvider };

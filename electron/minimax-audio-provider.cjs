const { cleanupTemporary } = require('./operation-error.cjs');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { defineProvider, GenerationProviderError } = require('./generation-provider.cjs');
const { normalizeModel } = require('./provider-settings.cjs');
const { createMiniMaxApi } = require('./minimax-api.cjs');
const { createMediaResultHandler } = require('./media-result-handler.cjs');
const { estimateMiniMaxAudioCost } = require('./minimax-pricing.cjs');

function createMiniMaxAudioProvider({ baseUrl, apiKey, model, fetchImpl = fetch, registerArtifact, findArtifact, requestTimeoutMs = 120000 }) {
  model = normalizeModel(model, 'audio', 'minimax');
  const api = createMiniMaxApi({ baseUrl, apiKey, fetchImpl, requestTimeoutMs });
  const validate = input => {
    normalizeModel(input.model || model, 'audio', 'minimax');
    if (input.voice?.provider !== 'minimax' || !input.prompt?.trim()) throw new GenerationProviderError('input', '请选择 MiniMax 固定音色并填写台词');
    return estimateMiniMaxAudioCost({ baseUrl, model }, input);
  };
  const resultFor = (artifact, input) => ({ artifactId: artifact.id, voiceProfileId: input.voice.id,
    voiceRevision: input.voice.revision, characters: input.prompt.length, duration: artifact.duration });
  const handlers = createMediaResultHandler({ apiKey, baseUrl, fetchImpl, findArtifact, maxBytes: 20 * 1024 * 1024,
    existingResult: resultFor,
    async request(input, context) {
      const estimate = validate({ ...input, model: context.job.model || model });
      if (context.job.costEstimate && JSON.stringify(estimate) !== JSON.stringify(context.job.costEstimate)) throw new GenerationProviderError('input', 'MiniMax 计价已变化，请重新确认');
      await context.report({ providerStatus: 'synthesizing', progress: 0.1 });
      const payload = await api('/t2a_v2', context, { maxBytes: 42 * 1024 * 1024, body: {
        model: context.job.model || model, text: input.prompt, stream: false, output_format: 'hex',
        voice_setting: { voice_id: input.voice.voiceId, speed: 1, vol: 1, pitch: 0 },
        audio_setting: { sample_rate: 32000, bitrate: 128000, format: 'mp3', channel: 1 },
      } });
      const hex = payload.data?.audio;
      if (payload.data?.status !== 2 || typeof hex !== 'string' || !hex.length || hex.length % 2 || hex.length > 40 * 1024 * 1024 || !/^[0-9a-f]+$/i.test(hex)) {
        throw new GenerationProviderError('service', 'MiniMax 未返回有效的完整 MP3 音频', { remoteTerminal: true });
      }
      return { bytes: Buffer.from(hex, 'hex'), extra: Number.isSafeInteger(payload.extra_info?.usage_characters) && payload.extra_info.usage_characters >= 0
        ? { usageCharacters: payload.extra_info.usage_characters } : {} };
    },
    async save({ bytes, extra }, input, context) {
      const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-minimax-audio-'));
      try {
        const file = path.join(directory, 'speech.mp3');
        await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
        const artifact = await registerArtifact(file, { shotId: input.shotId, jobId: context.job.id, signal: context.signal });
        return { ...resultFor(artifact, input), ...extra };
      } finally { await cleanupTemporary(directory, context); }
    },
  });
  return defineProvider({ id: 'minimax-audio', displayName: 'MiniMax 配音', model, kinds: ['audio'], sourceType: 'generated',
    executionLocation: 'remote', realGeneration: true, sendsAssets: false, cost: { mode: 'unknown' }, estimateCost: validate, ...handlers });
}
module.exports = { createMiniMaxAudioProvider };

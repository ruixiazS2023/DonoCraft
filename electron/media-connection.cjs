const { createHash } = require('node:crypto');
const { defineProvider, GenerationProviderError } = require('./generation-provider.cjs');
function connectionRuntimeId(kind, channel) {
  if (channel.providerId === 'local-demo') return 'local-demo';
  return `${kind}-connection-${createHash('sha256').update(JSON.stringify([channel.profileId, channel.providerId, channel.baseUrl, channel.apiKey, channel.protocol])).digest('hex').slice(0, 24)}`;
}
function bindMediaConnection(provider, channel, kind) {
  const validate = input => {
    if (kind === 'audio' && input.voice) {
      const voiceProvider = channel.providerId === 'custom' ? (channel.protocol === 'speech' ? 'custom' : 'elevenlabs') : channel.providerId;
      if (input.voice.provider !== voiceProvider) throw new GenerationProviderError('input', '音色与所选配置的配音协议不匹配');
    }
    if (input.model && !channel.models.includes(input.model)) throw new GenerationProviderError('input', '请先在这份配置中添加所选模型');
  };
  return defineProvider({ ...provider, id: connectionRuntimeId(kind, channel), supplierId: provider.id,
    protocol: channel.protocol, connectionId: channel.profileId, models: channel.models, displayName: channel.profileName,
    estimateCost(input) { validate(input); return provider.estimateCost ? provider.estimateCost(input) : provider.cost; },
    run(input, context) { validate(input); return provider.run(input, context); },
  });
}
function createMediaConnectionProvider(kind, channel, options) {
  const args = { ...channel, ...options, custom: channel.providerId === 'custom' };
  let provider;
  if (kind === 'image') provider = ['volcengine-ark', 'minimax', 'aliyun-wan'].includes(channel.providerId)
    ? require('./native-image-providers.cjs').createNativeImageProvider(args)
    : require('./openai-image-provider.cjs').createOpenAIImageProvider(args);
  else if (kind === 'audio') provider = channel.providerId === 'minimax'
    ? require('./minimax-audio-provider.cjs').createMiniMaxAudioProvider(args)
    : require('./elevenlabs-audio-provider.cjs').createElevenLabsAudioProvider({ ...args, custom: channel.providerId === 'custom' && channel.protocol === 'speech' });
  else if (kind === 'video') provider = channel.providerId === 'custom' && channel.protocol === 'videos'
    ? require('./custom-video-provider.cjs').createCustomVideoProvider(args)
    : channel.providerId === 'volcengine-ark' || channel.providerId === 'custom' && channel.protocol === 'ark'
      ? require('./ark-video-provider.cjs').createArkVideoProvider(args)
      : channel.providerId === 'minimax' ? require('./minimax-video-provider.cjs').createMiniMaxVideoProvider(args)
      : require('./cloud-video-providers.cjs').createCloudVideoProvider({ ...args, providerId: channel.providerId });
  else throw new Error('生成类型无效');
  return bindMediaConnection(provider, channel, kind);
}
module.exports = { connectionRuntimeId, bindMediaConnection, createMediaConnectionProvider };

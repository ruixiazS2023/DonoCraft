const customProtocols = Object.freeze({
  agent: [{ id: 'chat', name: 'Chat Completions' }, { id: 'responses', name: 'Responses' }, { id: 'messages', name: 'Anthropic Messages' }],
  image: [{ id: 'images', name: 'Images / Generations & Edits' }],
  video: [{ id: 'videos', name: 'Videos / 第三方兼容协议' }, { id: 'ark', name: '方舟 / Contents Generation Tasks' }],
  audio: [{ id: 'speech', name: 'Audio / Speech' }, { id: 'elevenlabs', name: 'ElevenLabs / Text to Speech' }],
});
function normalizeProtocol(kind, providerId, value) {
  if (providerId !== 'custom') return undefined;
  const protocol = value || customProtocols[kind][0].id;
  if (!customProtocols[kind].some(item => item.id === protocol)) throw new Error('请选择支持的接口协议');
  return protocol;
}
function assertCustomVideoEndpoint(baseUrl) {
  if (new URL(baseUrl).hostname === 'api.openai.com') throw new Error('OpenAI 官方 Videos API 已于 2026-09-24 停用，请选择其他视频服务；Videos 协议仅用于仍提供该接口的兼容服务');
}
module.exports = { customProtocols, normalizeProtocol, assertCustomVideoEndpoint };

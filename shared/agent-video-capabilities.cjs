// ponytail: explicit model/endpoint list; extend after checking native video and tool support,
// or replace it with trusted vendor capability metadata when a provider exposes that contract.
function agentVideoCapability(channel = {}) {
  channel ||= {};
  const model = channel.model || '';
  let url;
  try { url = new URL(channel.baseUrl); } catch { return { status: 'unknown', model }; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return { status: 'unknown', model };
  const pathname = url.pathname.replace(/\/$/, '');
  const chat = channel.providerId === 'custom' ? channel.protocol === 'chat' : ['aliyun', 'zhipu'].includes(channel.providerId);
  if (!chat) return { status: 'unknown', model };
  const aliyun = ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'].includes(url.hostname)
    || /^[a-z0-9-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(url.hostname);
  if (['aliyun', 'custom'].includes(channel.providerId) && aliyun && pathname === '/compatible-mode/v1'
    && model === 'qwen3-vl-plus') {
    return { status: 'supported', model, provider: 'aliyun', mode: 'native', maxBytes: 200 * 1024 * 1024 };
  }
  if (['zhipu', 'custom'].includes(channel.providerId) && url.hostname === 'open.bigmodel.cn' && pathname === '/api/paas/v4'
    && ['glm-4.6v', 'glm-4.6v-flashx'].includes(model)) {
    return { status: 'supported', model, provider: 'zhipu', mode: 'native', maxBytes: 200 * 1024 * 1024 };
  }
  return { status: 'unknown', model };
}
const VIDEO_MODEL_REQUIRED = '当前接口未通过画面验证，不能传输视频画面。';
function assertAgentVideoCapability(capability) {
  if (capability?.status !== 'supported') throw Object.assign(new Error(VIDEO_MODEL_REQUIRED), { setup: true, videoCapability: true });
}
module.exports = { agentVideoCapability, assertAgentVideoCapability, VIDEO_MODEL_REQUIRED };

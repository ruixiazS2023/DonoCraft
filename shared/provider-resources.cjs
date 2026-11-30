// Official public entry points, checked 2026-10-15. Never derive these URLs from a saved API host or key.
const aliyun = { website: 'https://bailian.console.aliyun.com/', keyGuide: 'https://help.aliyun.com/zh/model-studio/get-api-key', note: '在百炼控制台创建 API Key；地址、模型与 Key 需属于同一地域和业务空间。' };
const providerResources = Object.freeze({
  openai: { website: 'https://platform.openai.com/', keyGuide: 'https://help.openai.com/en/articles/4936850-where-do-i-find-my-openai-api-key', note: '在 OpenAI API 平台创建 Key，并确认 API 账户额度和模型权限。' },
  aliyun,
  'aliyun-wan': { ...aliyun, regions: 'https://help.aliyun.com/zh/model-studio/regions' },
  deepseek: { website: 'https://platform.deepseek.com/', keyGuide: 'https://api-docs.deepseek.com/', note: '登录 DeepSeek 开放平台，在 API Keys 中创建密钥，并确认账户额度。' },
  zhipu: { website: 'https://bigmodel.cn/', keyGuide: 'https://docs.bigmodel.cn/cn/guide/start/quick-start', note: '在智谱开放平台创建 API Key；使用套餐时，请核对套餐对应的专属地址。' },
  kimi: { website: 'https://platform.kimi.com/', keyGuide: 'https://platform.kimi.com/docs/get-api-key', note: '登录 Kimi 开放平台，在 API Keys 中创建密钥，并确认模型调用权限。' },
  anthropic: { website: 'https://platform.claude.com/', keyGuide: 'https://platform.claude.com/docs/en/get-api-key', note: '在 Claude Console 的 API keys 中创建密钥，并确认工作区和模型权限。' },
  'volcengine-ark': { website: 'https://console.volcengine.com/ark', keyGuide: 'https://docs.volcengine.com/docs/ark/manage-api-keys?lang=zh', note: '在火山方舟创建 API Key，开通所需的豆包对话、Seedream 图片或 Seedance 视频模型；也可填写对应推理接入点 ID。' },
  minimax: { website: 'https://platform.minimax.cn/', keyGuide: 'https://platform.minimax.cn/docs/guides/quickstart-preparation', note: '在 MiniMax 开放平台创建 API Key，确认对话、图片、视频与语音的权限和额度；图片参考仅支持人物主体，不是通用图片编辑。' },
  kling: { website: 'https://kling.ai/', keyGuide: 'https://kling.ai/dev', note: '在可灵开发者平台申请接口权限与密钥；网页端会员与 API 权益请分别确认。' },
  elevenlabs: { website: 'https://elevenlabs.io/', keyGuide: 'https://elevenlabs.io/docs/eleven-api/quickstart', note: '在 ElevenLabs 的 Developers → API Keys 中创建密钥，并允许语音合成。' },
});
for (const resource of Object.values(providerResources)) Object.freeze(resource);

function providerResourceUrl(providerId, resource) {
  if (typeof providerId !== 'string' || !Object.hasOwn(providerResources, providerId) || !['website', 'keyGuide', 'regions'].includes(resource) || !Object.hasOwn(providerResources[providerId], resource)) {
    throw new Error('官方入口不存在');
  }
  return providerResources[providerId][resource];
}
module.exports = { providerResources, providerResourceUrl };

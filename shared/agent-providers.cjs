const AGENT_PROVIDERS = Object.freeze({
  custom: Object.freeze({ name: '自定义服务', baseUrl: '', protocol: 'chat', models: [] }),
  openai: Object.freeze({ name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', protocol: 'responses', models: ['gpt-5.2'] }),
  aliyun: Object.freeze({ name: '阿里云百炼', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', protocol: 'chat', models: ['qwen-plus', 'qwen-flash', 'qwen3-vl-plus'] }),
  deepseek: Object.freeze({ name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', protocol: 'chat', models: ['deepseek-flash', 'deepseek-v4-pro'] }),
  zhipu: Object.freeze({ name: '智谱', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', protocol: 'chat', models: ['glm-5.3', 'glm-4.7', 'glm-4.6v'] }),
  kimi: Object.freeze({ name: 'Kimi', baseUrl: 'https://api.moonshot.cn/v1', protocol: 'chat', models: ['kimi-k2.6', 'kimi-k2.5'] }),
  anthropic: Object.freeze({ name: 'Claude / Anthropic', baseUrl: 'https://api.anthropic.com/v1', protocol: 'messages', models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'] }),
  'volcengine-ark': Object.freeze({ name: '火山方舟', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', protocol: 'chat', models: ['doubao-seed-2-1-pro-260628'] }),
  minimax: Object.freeze({ name: 'MiniMax', baseUrl: 'https://api.minimax.cn/v1', protocol: 'chat', models: ['MiniMax-M3', 'MiniMax-M2.7'] }),
});

module.exports = { AGENT_PROVIDERS };

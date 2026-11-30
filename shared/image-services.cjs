const { OPENAI_IMAGE_MODEL_IDS } = require('./image-models.cjs');
const imageServices = Object.freeze({
  openai: { name: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', models: OPENAI_IMAGE_MODEL_IDS, suggestions: OPENAI_IMAGE_MODEL_IDS },
  'volcengine-ark': { name: '火山方舟', defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3', models: [], suggestions: ['doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-260128'] },
  minimax: { name: 'MiniMax', defaultBaseUrl: 'https://api.minimax.cn/v1', models: ['image-01', 'image-01-live'], suggestions: ['image-01', 'image-01-live'] },
  'aliyun-wan': { name: '阿里云万相', defaultBaseUrl: '', models: ['wan2.7-image-pro', 'wan2.7-image'], suggestions: ['wan2.7-image-pro', 'wan2.7-image'] },
});
module.exports = { imageServices };

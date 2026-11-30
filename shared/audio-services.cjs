const minimax = require('./minimax-options.cjs');
const audioServices = Object.freeze({
  elevenlabs: { name: 'ElevenLabs', baseUrl: 'https://api.elevenlabs.io/v1', models: ['eleven_multilingual_v2', 'eleven_flash_v2_5'] },
  minimax: { name: 'MiniMax', baseUrl: minimax.baseUrl, models: minimax.audioModels },
});
module.exports = { audioServices };

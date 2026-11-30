const OPENAI_IMAGE_MODELS = Object.freeze([
  Object.freeze({ id: 'gpt-image-2', name: 'GPT Image 2' }),
  Object.freeze({ id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare' }),
  Object.freeze({ id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' }),
]);
const OPENAI_IMAGE_MODEL_IDS = Object.freeze(OPENAI_IMAGE_MODELS.map(model => model.id));

module.exports = { OPENAI_IMAGE_MODELS, OPENAI_IMAGE_MODEL_IDS };

// One entry point for all built-in Agent prompts. No project access or model calls here.
module.exports = {
  ...require('./agent.cjs'),
  ...require('./completion.cjs'),
  ...require('./storyboard.cjs'),
  ...require('./context.cjs'),
  ...require('./memory.cjs'),
  ...require('./specialists.cjs'),
  ...require('./tools.cjs'),
};

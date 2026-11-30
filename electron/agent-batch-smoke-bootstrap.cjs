require('./agent-model.cjs').createAgentModelAdapter = credentials => ({
  model: credentials.model,
  specialize: require('./fixtures/completion-review.cjs'),
  async converse({ tools }) {
    for (let index = 0; index < 3; index++) {
      const result = JSON.parse(await tools.find(tool => tool.name === 'canvas_prepare').execute({ shot: null, nodeId: `portrait-${index}` }));
      if (result.status === 'failed') throw new Error(result.error);
    }
    return { reply: '已准备三个角色图片任务，等待确认。' };
  },
});
require('./parallel-generation-smoke-bootstrap.cjs');

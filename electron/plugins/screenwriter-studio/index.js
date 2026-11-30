donocraft.driver('writers_room', async (input) => {
  const draft = await donocraft.request('agent.run', { name: 'writer', task: input.task });
  const review = await donocraft.request('agent.run', { name: 'reviewer', task: '审查当前剧本，围绕以下目标给出改进意见：' + input.task });
  const revision = await donocraft.request('agent.run', { name: 'writer', task: input.task + '\n审稿意见：' + review.result });
  return { summary: String(revision.result), runs: [draft.runId, review.runId, revision.runId] };
});

donocraft.tool('scene_check', input => {
  const text=input.input.map(item=>item.text).join('\n');
  const dialogue=text.split('\n').filter(line=>/[:：]/.test(line)).length;
  return {text,report:`检查方向：${input.config.focus}；${text.length} 字，${dialogue} 行对白。请核对人物目标、阻力与场景转折。`};
});

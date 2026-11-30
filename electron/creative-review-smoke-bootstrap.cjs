const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
require('./agent-model.cjs').createAgentModelAdapter = () => ({
  model: 'creative-review-fixture',
  async specialize({ role, schema, input, images, onUsage }) {
    if (role === 'completion') return require('./fixtures/completion-review.cjs')({ input });
    assert.equal(images.length, 1);
    const { sources } = JSON.parse(input);
    onUsage({ requests: 1, inputTokens: 10, outputTokens: 5, totalTokens: 15 });
    return schema.parse({ shots: sources.map(source => ({ shotId: source.shotId,
      states: { start: '仅作测试的起点记录', middle: '仅作测试的中点记录', end: '仅作测试的终点记录' }, uncertainty: '夹具不评价实际画面质量' })),
      joins: sources.slice(1).map((source, index) => ({ from: sources[index].shotId, to: source.shotId, difference: '桌面状态需人工核对', confidence: 'uncertain' })) });
  },
  async converse({ instructions, input, images, onEvent, onUsage }) {
    assert.match(instructions, /观众原先知道/);
    assert.match(instructions, /搜索必须有触发/);
    assert.match(instructions, /动作接点/);
    assert.match(instructions, /同一发现不因多拆特写/);
    assert.equal(images.length, 1);
    assert.match(input, /<media-review>/);
    assert.match(input, /<visual-observations>/);
    const evidence = JSON.parse(input.match(/<media-review>\n([\s\S]*?)\n<\/media-review>/)[1]);
    assert.equal(evidence.clips.length, 3);
    globalThis.creativeReviewEvidence = { titles: evidence.clips.map(clip => clip.title),
      seconds: evidence.clips.map(clip => clip.seconds), instructionsSha256: createHash('sha256').update(instructions).digest('hex') };
    onUsage({ requests: 1, inputTokens: 20, outputTokens: 5, totalTokens: 25 });
    const reply = '已查看三个镜头的起中尾画面样本。搜索改为一次有触发的判断，剪接按手和报告状态核对；连续速度和声音仍待播放验收。本轮没有修改项目或准备生成。';
    onEvent({ type: 'output', delta: reply });
    return { reply };
  },
});
require('./canvas-elk-smoke-bootstrap.cjs');

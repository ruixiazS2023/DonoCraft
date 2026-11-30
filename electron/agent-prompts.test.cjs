const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const prompts = require('./prompts/index.cjs');
const packaging = require('../packaging/electron-builder.cjs');
const { STORYBOARD_INSTRUCTIONS } = require('./prompts/storyboard.cjs');

test('each mode keeps Dono identity and only receives its own permissions and requested collaboration', () => {
  for (const mode of ['auto', 'ask', 'plan']) for (const collaboration of ['single', 'specialists']) {
    const instructions = prompts.buildAgentInstructions({ mode, collaboration });
    assert.ok(instructions.startsWith(`你叫 ${prompts.AGENT_NAME}，`));
    assert.equal(instructions.includes(prompts.ASK_INSTRUCTIONS), mode === 'ask');
    assert.equal(instructions.includes(prompts.PLAN_INSTRUCTIONS), mode === 'plan');
    assert.equal(instructions.includes(prompts.COLLABORATION_INSTRUCTIONS), collaboration === 'specialists');
    assert.match(instructions, /用户点击后才执行/);
    assert.ok(instructions.includes(STORYBOARD_INSTRUCTIONS));
  }
});

test('the storyboard consultant receives the same creative review rules without gaining tools or write permissions', () => {
  assert.ok(prompts.SPECIALIST_INSTRUCTIONS.storyboard.includes(STORYBOARD_INSTRUCTIONS));
  assert.match(prompts.SPECIALIST_INSTRUCTIONS.storyboard, /没有工具访问权/);
  assert.match(prompts.SPECIALIST_INSTRUCTIONS.storyboard, /修改已有镜头的建议写在 issues/);
});

test('storyboard rules require an executable audio plan and honest voice consistency limits', () => {
  assert.match(STORYBOARD_INSTRUCTIONS, /声音实施/);
  assert.match(STORYBOARD_INSTRUCTIONS, /独立 audio 节点/);
  assert.match(STORYBOARD_INSTRUCTIONS, /Voice ID\/版本/);
  assert.match(STORYBOARD_INSTRUCTIONS, /固定 Voice ID 只能保证配置一致/);
  assert.match(STORYBOARD_INSTRUCTIONS, /只准备确认卡/);
  assert.match(STORYBOARD_INSTRUCTIONS, /视频 prompt 只保留动作与环境声并明确无旁白/);
});

test('short-film rules reach every mode and the consultant with story scope, action and frame checks', () => {
  const required = ['目标时长是本段观看时间', '起始状态→动作过程→结果状态', '逐对设计剪接',
    '关键线索必须有实际的信息载体', '已有人物的首帧不能要求从空画面开始', '不默认维持原来的六镜',
    '先删剧情节点，再拆镜', '未读取画布和首帧资料时不得直接声称能沿用'];
  for (const instructions of ['auto', 'ask', 'plan'].map(mode => prompts.buildAgentInstructions({ mode }))
    .concat(prompts.SPECIALIST_INSTRUCTIONS.storyboard)) {
    for (const rule of required) assert.ok(instructions.includes(rule), rule);
  }
  assert.match(prompts.TURN_INSTRUCTIONS, /不能只改镜头描述或其中一个节点就声称全部应用/);
  assert.match(prompts.PARAMETER_DESCRIPTIONS['shotFields.prompt'], /匹配首帧/);
  assert.match(prompts.PARAMETER_DESCRIPTIONS['storyboard_create.summary'], /选取的原文范围/);
});

test('templates preserve literal user and project text, empty sections and input order', () => {
  const content = '${AGENT_NAME} {{mode}} `text`\n原文不应被当成模板';
  const source = prompts.renderProjectScript({ script: content, inline: true });
  const message = prompts.renderUserMessage(content);
  const plan = prompts.renderApprovedPlan('先改剧本再拆镜');
  assert.ok(source.includes(content));
  assert.ok(message.includes(content));
  assert.equal(prompts.renderProjectScript({ script: '', inline: true }), '');
  assert.equal(prompts.renderApprovedPlan(''), '');
  assert.equal(prompts.renderAttachments([]), '');
  const input = prompts.buildTurnInput({ recent: '历史', overview: '概况', focus: '', preferences: '', settings: '', memory: '', script: source, plan, message });
  assert.equal(input, `历史\n\n概况${source}${plan}${message}`);
  assert.match(prompts.renderProjectScript({ script: '长剧本', inline: false }), /script_read 分段读取/);
  assert.match(prompts.TOOL_RESULT_NOTES['plugin_draft.data'](true), /测试全部通过/);
  assert.match(prompts.TOOL_RESULT_NOTES['plugin_draft.data'](false), /有 example 没通过/);
});

test('the desktop package includes every centralized prompt module and can load them together', () => {
  const files = fs.readdirSync(path.join(__dirname, 'prompts')).filter(file => file.endsWith('.cjs'));
  for (const file of files) {
    const relative = `electron/prompts/${file}`;
    assert.ok(packaging.files.some(pattern => !pattern.startsWith('!') && path.matchesGlob(relative, pattern)), `${relative} missing from desktop package`);
    assert.doesNotThrow(() => require(`./prompts/${file}`));
  }
});


test('单智能体编辑与核验保留原授权范围、完整成片顺序和内部证据边界', () => {
  for (const mode of ['auto', 'ask']) {
    const instructions = prompts.buildAgentInstructions({ mode, collaboration: 'single' });
    assert.match(instructions, /未要求修改的字段传null/);
    assert.match(instructions, /不同时改描述、提示词或剧本引用/);
    assert.match(instructions, /一次传shots=\[A,B\]/);
  }
  const review = prompts.COMPLETION_CHECK_INSTRUCTIONS;
  for (const rule of ['要求必须来自用户原话', 'callId只用于内部核验', '只核验实际适用的告知与禁止修改分支',
    '可附加真实只读callId作为读回证据', '不能拼接finalChanges:updated等自造编号', '不要求额外制造一次节点写入']) {
    assert.ok(review.includes(rule), rule);
  }
});

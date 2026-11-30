const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agentLayoutBounds, defaultAgentLayout, parseAgentLayout } = require('../app/lib/agent-layout.ts');

test('Agent 分栏偏好仅接受有界数值', () => {
  assert.deepEqual(parseAgentLayout(JSON.stringify(defaultAgentLayout)), defaultAgentLayout);
  for (const raw of ['{', ' '.repeat(1025), JSON.stringify({ sidebar: -1, conversationRatio: .5 }), JSON.stringify({ sidebar: 216, conversationRatio: 1.1 }), JSON.stringify({ sidebar: '216', conversationRatio: .5 }), JSON.stringify({ sidebar: 216, conversationRatio: null })]) {
    assert.throws(() => parseAgentLayout(raw));
  }
});

test('Agent 面板可以拖到两端完全收起', () => {
  for (const width of [780, 801, 980, 1180, 1181, 1440, 1920]) {
    for (const sidebar of [180, 216, 360]) {
      for (const conversationRatio of [0, .2, .5, .9, 1]) {
        const bounds = agentLayoutBounds(width, { sidebar, conversationRatio });
        assert.ok(bounds.conversation >= 0);
        if (conversationRatio === 0) assert.equal(bounds.conversation, 0);
        if (conversationRatio === 1) assert.equal(bounds.conversation, bounds.available);
        assert.ok(bounds.available - bounds.conversation >= 0);
        assert.equal(bounds.available, width - 92);
        assert.equal(bounds.sidebar, sidebar, '按需展开的侧栏不占用面板宽度');
        assert.equal(bounds.splitVisible, true);
      }
    }
  }
});

test('桌面显示缩放后的窄窗口保留单面板切换，不改写分栏偏好', () => {
  const preferences = { sidebar: 280, conversationRatio: .7 };
  const desktop = agentLayoutBounds(1440, preferences);
  const narrow = agentLayoutBounds(768, preferences);
  assert.equal(narrow.splitVisible, false);
  assert.equal(narrow.conversation, 676);
  assert.deepEqual(agentLayoutBounds(1440, preferences), desktop);
  assert.deepEqual(preferences, { sidebar: 280, conversationRatio: .7 });
});

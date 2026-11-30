const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseScript, replaceScriptText } = require('../app/lib/script-structure.ts');

test('无标题的已有剧本仍是一篇可编辑正文', () => {
  const script = '雨夜。\n她走进车站。';
  const chapters = parseScript(script);
  assert.equal(chapters.length, 1);
  assert.equal(chapters[0].scenes.length, 1);
  assert.equal(chapters[0].scenes[0].contentStart, 0);
  assert.equal(chapters[0].scenes[0].contentEnd, script.length);
});

test('章节、场景标题构成可导航的目录并保留正文位置', () => {
  const script = '# 第一章\n\n## 站台\n雨夜。\n\n## 车厢\n列车驶来。\n\n第十二章 · 回家\n第1场 · 清晨\n天亮了。';
  const chapters = parseScript(script);
  assert.deepEqual(chapters.map(chapter => chapter.title), ['第一章', '第十二章 · 回家']);
  assert.deepEqual(chapters.map(chapter => chapter.scenes.map(scene => scene.title)), [['站台', '车厢'], ['第1场 · 清晨']]);
  assert.equal(script.slice(chapters[0].scenes[0].contentStart, chapters[0].scenes[0].contentEnd), '雨夜。');
  assert.equal(script.slice(chapters[1].scenes[0].contentStart, chapters[1].scenes[0].contentEnd), '天亮了。');
  const empty = parseScript('# \n\n## \n');
  assert.equal(empty[0].titleStart, 2);
  assert.equal(empty[0].scenes[0].title, '');
  assert.equal(empty[0].scenes[0].titleStart, 7);
});

test('局部改稿只移动受影响的镜头关联', () => {
  const script = '甲乙丙。\n第二场。';
  const ranges = { first: { start: 0, end: 4 }, second: { start: 5, end: script.length } };
  const next = replaceScriptText(script, ranges, 0, 4, '甲乙重写丙。');
  assert.equal(next.script, '甲乙重写丙。\n第二场。');
  assert.deepEqual(next.scriptRanges, { first: { start: 0, end: 6 }, second: { start: 7, end: next.script.length } });
  const inserted = replaceScriptText(next.script, next.scriptRanges, 0, 0, '# 第一章\n');
  assert.deepEqual(inserted.scriptRanges.first, { start: 6, end: 12 });
});

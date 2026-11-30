const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agentMarkdownPlugins } = require('../app/lib/agent-markdown-plugins.ts');

async function renderer() {
  const { createElement } = await import('react');
  const { renderToStaticMarkup } = await import('react-dom/server');
  const { default: Markdown } = await import('react-markdown');
  const { default: remarkGfm } = await import('remark-gfm');
  return (source, repair = true) => renderToStaticMarkup(createElement(Markdown,
    { remarkPlugins: repair ? agentMarkdownPlugins : [remarkGfm], skipHtml: true }, source));
}

test('Dono 加粗容错修复截图正文，保留前后文字与空格', async () => {
  const render = await renderer();
  assert.equal(render('**仅移动这三个节点，新增一个审核节点和两条连线。**原有连线、生成参数、采用版本、素材及其他镜头均保持不变，没有生成或运行。'),
    '<p><strong>仅移动这三个节点，新增一个审核节点和两条连线。</strong>原有连线、生成参数、采用版本、素材及其他镜头均保持不变，没有生成或运行。</p>');
  assert.equal(render('**「注意」**请确认。'), '<p><strong>「注意」</strong>请确认。</p>');
  assert.equal(render('**仅移动这三个节点，新增一个审核节点和两条连线。 **原有连线不变。'),
    '<p><strong>仅移动这三个节点，新增一个审核节点和两条连线。</strong> 原有连线不变。</p>');
  assert.equal(render('前 ** 加粗 ** 后 **第二段 **。'),
    '<p>前  <strong>加粗</strong>  后 <strong>第二段</strong> 。</p>');
  assert.match(render('- **说明 **后文\n\n> **引用 **后文'), /<li><strong>说明<\/strong> 后文/);
});

const cases = [
  ['中文开头标点', '请看**「重点」**再确认', '<p>请看<strong>「重点」</strong>再确认</p>'],
  ['中文斜体', '*注意。*后文', '<p><em>注意。</em>后文</p>'],
  ['中文粗斜体', '***注意。***后文', '<p><em><strong>注意。</strong></em>后文</p>'],
  ['中文删除线', '~~旧方案。~~已替换', '<p><del>旧方案。</del>已替换</p>'],
  ['加粗嵌套链接', '**先看[文档](https://example.com)。**后文', '<p><strong>先看<a href="https://example.com">文档</a>。</strong>后文</p>'],
  ['加粗嵌套代码', '**先看 `S02`。**后文', '<p><strong>先看 <code>S02</code>。</strong>后文</p>'],
  ['嵌套粗斜体', '**先看*重点*。**后文', '<p><strong>先看<em>重点</em>。</strong>后文</p>'],
  ['跨行加粗', '**第一行\n第二行。**后文', '<p><strong>第一行\n第二行。</strong>后文</p>'],
  ['同段转义不阻断加粗', '前\\*字面星号，**注意。**后文', '<p>前*字面星号，<strong>注意。</strong>后文</p>'],
  ['同段实体不阻断加粗', '前&#38;实体，**注意。**后文', '<p>前&amp;实体，<strong>注意。</strong>后文</p>'],
  ['下划线标准写法', '__重点。__ 后文 _说明。_ 后文', '<p><strong>重点。</strong> 后文 <em>说明。</em> 后文</p>'],
  ['标识符与词内下划线', 'shot__id__v2 foo_bar_baz __注意。__后文', '<p>shot__id__v2 foo_bar_baz __注意。__后文</p>'],
  ['ATX 标题', '## **标题。**后文', '<h2><strong>标题。</strong>后文</h2>'],
  ['Setext 标题', '标题\n===', '<h1>标题</h1>'],
  ['引用', '> *注意。*后文', '<blockquote>\n<p><em>注意。</em>后文</p>\n</blockquote>'],
  ['有序嵌套列表', '3. **重点。**后文\n   - *说明。*后文', '<ol start="3">\n<li><strong>重点。</strong>后文\n<ul>\n<li><em>说明。</em>后文</li>\n</ul>\n</li>\n</ol>'],
  ['水平分隔线', '前文\n\n---\n\n后文', '<p>前文</p>\n<hr/>\n<p>后文</p>'],
  ['硬换行', '第一行  \n第二行', '<p>第一行<br/>\n第二行</p>'],
  ['行内代码保留标记', '`**重点。**后文 ~~旧。~~新`', '<p><code>**重点。**后文 ~~旧。~~新</code></p>'],
  ['围栏代码保留标记', '```txt\n**重点。**后文\n```', '<pre><code class="language-txt">**重点。**后文\n</code></pre>'],
  ['链接标题内加粗', '[**重点。**后文](https://example.com)', '<p><a href="https://example.com"><strong>重点。</strong>后文</a></p>'],
  ['脚注', '说明[^1]\n\n[^1]: 备注', /data-footnote-ref/],
  ['自动链接', 'https://example.com', '<p><a href="https://example.com">https://example.com</a></p>'],
  ['表格含中文强调和竖线转义', '| 列 |\n| --- |\n| **重点。**后文 a\\|b |', /<td><strong>重点。<\/strong>后文 a\|b<\/td>/],
  ['任务列表只读', '- [x] **完成。**后文\n- [ ] 未完成', /<input type="checkbox" disabled="" checked=""\/> <strong>完成。<\/strong>/],
];
for (const [name, source, expected] of cases) test(`Markdown：${name}`, async () => {
  const render = await renderer();
  const result = render(source);
  if (expected instanceof RegExp) assert.match(result, expected);
  else assert.equal(result, expected);
});

test('中文混合格式的每个流式前缀可渲染，完成后格式正确', async () => {
  const render = await renderer();
  const source = '**先看 `S02` 和[文档](https://example.com)。**然后~~旧方案。~~换成*新版。*继续';
  for (let i = 0; i <= source.length; i++) assert.doesNotThrow(() => render(source.slice(0, i)));
  assert.equal(render('**尚未结束。'), '<p>**尚未结束。</p>');
  assert.equal(render('*尚未结束。'), '<p>*尚未结束。</p>');
  assert.equal(render('~~尚未结束。'), '<p>~~尚未结束。</p>');
  assert.match(render(source), /<strong>先看 <code>S02<\/code> 和<a href="https:\/\/example.com">文档<\/a>。<\/strong>然后<del>旧方案。<\/del>换成<em>新版。<\/em>继续/);
});

test('正常 Markdown、代码、转义、未闭合流式内容与独立星号保持原样', async () => {
  const render = await renderer();
  for (const source of [
    '**正常加粗** 与 *斜体*、***粗斜体***',
    '`**代码 **`', '```js\nconst s = "**代码 **";\n```',
    '    **缩进代码 **', '\\*\\*字面星号 **', '&#42;&#42;实体 **',
    '**尚未结束 ', '***多星号 ***', '** **', '2 * 3 = 6',
    '**English.**suffix', '\\*\\*中文。**后文', '`**中文。**后文`',
    '[链接](https://example.com/a**b**)', '![**图片 **](image.png)',
    '| 列 |\n| --- |\n| **正常** |', '- [x] 完成\n\n---',
  ]) assert.equal(render(source), render(source, false), source);
});

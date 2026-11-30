const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { createInstance } = require('i18next');
const english = require('../shared/ui-english.json');
const { parseUiLanguage, translateUiText } = require('../shared/ui-language.cjs');
const { createNativeUiLanguage } = require('./ui-language.cjs');
const { allowReadonlyChannel } = require('../shared/desktop-write-policy.cjs');

test('界面语言仅支持中文/英文，原生对话框翻译显示字段但保留用户内容和路径', () => {
  assert.equal(parseUiLanguage('en'), 'en');
  for (const value of [null, 'en-US', 'fr', '<script>', {}]) assert.equal(parseUiLanguage(value), 'zh-CN');
  const native = createNativeUiLanguage();
  const input = { title: '添加附件', buttonLabel: '添加', defaultPath: '/用户/全局设置.txt', properties: ['openFile'], filters: [{ name: '图片文件', extensions: ['png'] }] };
  assert.deepEqual(native.dialogOptions(input), input);
  native.setLanguage('en');
  assert.deepEqual(native.dialogOptions(input), { ...input, title: 'Add attachment', buttonLabel: 'Add', filters: [{ name: 'Image files', extensions: ['png'] }] });
  assert.equal(input.title, '添加附件');
  assert.equal(native.text('我的中文文件.txt'), '我的中文文件.txt');
  assert.throws(() => native.setLanguage('fr'), /Unsupported/);
  assert.ok(allowReadonlyChannel('ui:language'));
});

test('固定界面词条和动态占位翻译保留数据原文、不解释HTML', () => {
  const instance = createInstance();
  instance.init({ lng: 'en', initAsync: false, keySeparator: false, nsSeparator: false, resources: { en: { translation: english } }, interpolation: { escapeValue: false } });
  assert.equal(translateUiText(instance, '全局设置'), 'Settings');
  assert.equal(translateUiText(instance, '3 个本地项目'), '3 local projects');
  assert.equal(translateUiText(instance, '{{value0}} 个本地项目', { value0: '中文文件<script>' }), '中文文件<script> local projects');
  assert.equal(translateUiText(instance, '用户写的中文剧本'), '用户写的中文剧本');
  instance.changeLanguage('zh-CN');
  assert.equal(translateUiText(instance, '全局设置'), '全局设置');
});

test('所有字面量翻译有英文，插值完整，没有分词标记或空词条', () => {
  for (const [key, value] of Object.entries(english)) {
    assert.equal(typeof value, 'string', key);
    assert.ok(value.trim(), key);
    assert.ok(!value.includes('▁'), key);
    const tokens = text => [...text.matchAll(/\{\{value\d+\}\}/g)].map(x => x[0]).sort();
    assert.deepEqual(tokens(value), tokens(key), key);
  }
  const files = [];
  const walk = dir => { for (const item of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, item.name); if (item.isDirectory()) walk(file); else if (/\.tsx$/.test(file)) files.push(file); } };
  walk(path.join(__dirname, '../app'));
  const missing = new Set();
  for (const file of files) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), 99, true, ts.ScriptKind.TSX);
    const visit = node => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 't' && node.arguments.length && ts.isStringLiteral(node.arguments[0]) && /[\u4e00-\u9fff]/.test(node.arguments[0].text) && !Object.hasOwn(english, node.arguments[0].text)) missing.add(node.arguments[0].text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  assert.deepEqual([...missing], []);
});

test('语言词典覆盖原生对话框，翻译不进入组件身份与表单值', () => {
  const main = ts.createSourceFile('main.cjs', fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8'), 99, true, ts.ScriptKind.JS);
  const missing = [];
  const collect = node => {
    if (ts.isStringLiteral(node) && /[\u4e00-\u9fff]/.test(node.text) && !Object.hasOwn(english, node.text)) missing.push(node.text);
    else if (ts.isTemplateExpression(node)) {
      const key = node.head.text + node.templateSpans.map((span, i) => `{{value${i}}}` + span.literal.text).join('');
      if (/[\u4e00-\u9fff]/.test(key) && !Object.hasOwn(english, key)) missing.push(key);
    } else ts.forEachChild(node, collect);
  };
  const visit = node => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(main) === 'uiDialog') {
      const options = node.arguments[1];
      for (const property of options?.properties || []) if (ts.isPropertyAssignment(property) && ['title', 'buttonLabel', 'message', 'detail', 'buttons', 'filters'].includes(property.name.getText(main))) collect(property.initializer);
    }
    ts.forEachChild(node, visit);
  };
  visit(main);
  assert.deepEqual(missing, []);
  for (const file of fs.readdirSync(path.join(__dirname, '../app/components')).filter(name => name.endsWith('.tsx'))) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(__dirname, '../app/components', file), 'utf8'), 99, true, ts.ScriptKind.TSX);
    const stable = node => {
      if (ts.isJsxAttribute(node) && ['key', 'id', 'name', 'value', 'className', 'data-state', 'data-mode'].includes(node.name.getText(source)) && node.initializer && ts.isJsxExpression(node.initializer)) {
        const expression = node.initializer.expression;
        assert.ok(!(expression && ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === 't'), `${file}: ${node.getText(source)}`);
      }
      ts.forEachChild(node, stable);
    };
    stable(source);
  }
});

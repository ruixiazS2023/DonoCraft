const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { RequestPatternStore, CATEGORY_LIMIT, REPEATED, categoryName } = require('./request-pattern-store.cjs');

function store(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-request-patterns-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const filePath = path.join(root, 'nested', 'request-patterns.json');
  return { filePath, patterns: new RequestPatternStore(filePath) };
}

test('a kind of request is counted and marked repeated from the third time', (t) => {
  const { patterns } = store(t);
  const counts = [];
  for (let index = 0; index < REPEATED; index += 1) counts.push(patterns.note('检查对白长度'));
  assert.deepEqual(counts.map((item) => [item.count, item.repeated]), [[1, false], [2, false], [3, true]]);
  patterns.note('检查格式');
  assert.deepEqual(patterns.list().map((item) => [item.category, item.count, item.repeated]), [['检查对白长度', 3, true], ['检查格式', 1, false]]);
});

test('names are compared without case or spacing differences; bad names are refused', (t) => {
  const { patterns } = store(t);
  patterns.note('Check  Dialogue');
  assert.equal(patterns.note(' check dialogue ').count, 2);
  assert.equal(categoryName('检查 对白'), '检查 对白');
  for (const bad of ['', '检', 'x'.repeat(17), '<script>', '检查\u0000对白', null, 42]) assert.throws(() => patterns.note(bad), /2—16 字/, String(bad));
  assert.equal(patterns.list().length, 1);
});

test('the counts persist privately, hold only categories and times, and can be cleared', (t) => {
  const { filePath, patterns } = store(t);
  patterns.note('检查对白长度');
  patterns.note('检查对白长度');
  assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
  const saved = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  assert.deepEqual(Object.keys(saved), ['categories']);
  assert.deepEqual(Object.keys(saved.categories['检查对白长度']).sort(), ['count', 'firstAt', 'lastAt']);
  assert.equal(new RequestPatternStore(filePath).list()[0].count, 2);

  patterns.clear();
  assert.deepEqual(new RequestPatternStore(filePath).list(), []);
  fs.writeFileSync(filePath, '{"categories":{"好":{"count":1,"firstAt":"a","lastAt":"a"},"坏":{"count":-1}}}');
  const invalid = fs.readFileSync(filePath, 'utf8');
  const damaged = new RequestPatternStore(filePath);
  assert.throws(() => damaged.list(), /本地记录不可读取/);
  assert.throws(() => damaged.note('检查对白长度'), /本地记录不可读取/);
  assert.throws(() => damaged.clear(), /本地记录不可读取/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), invalid);
  fs.writeFileSync(filePath, 'not json');
  assert.throws(() => new RequestPatternStore(filePath).list(), /本地记录不可读取/);
  assert.equal(fs.readFileSync(filePath, 'utf8'), 'not json');
});

test('beyond the limit the least recently asked categories are dropped', (t) => {
  const { patterns } = store(t);
  for (let index = 0; index < CATEGORY_LIMIT; index += 1) patterns.categories[`类别${index}`] = { count: 1, firstAt: `2026-01-01T00:00:${String(index % 60).padStart(2, '0')}.${String(index).padStart(3, '0')}Z`, lastAt: `2026-01-01T00:00:00.${String(index).padStart(3, '0')}Z` };
  patterns.note('新的类别');
  assert.equal(patterns.list().length, CATEGORY_LIMIT);
  assert.ok(!patterns.categories['类别0'] && patterns.categories['类别1'] && patterns.categories['新的类别']);
});

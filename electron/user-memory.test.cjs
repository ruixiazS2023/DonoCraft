const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UserMemoryStore, ACTIVE_LIMIT } = require('./user-memory.cjs');

async function storePath(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-user-memory-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return path.join(root, 'nested', 'user-memory.json');
}

test('preferences persist across restarts, are private to the user and are not written twice', async (t) => {
  const file = await storePath(t);
  const store = new UserMemoryStore(file);
  const vertical = store.learn({ text: '  我习惯\n竖屏 9:16 ', via: 'remember', projectId: 'p1', runId: 'r1' });
  assert.deepEqual([vertical.text, vertical.status, vertical.via, vertical.source, vertical.existing], ['我习惯 竖屏 9:16', 'active', 'remember', { projectId: 'p1', runId: 'r1' }, false]);
  assert.equal(store.learn({ text: '我习惯 竖屏 9:16', via: 'learned' }).existing, true);
  const reopened = new UserMemoryStore(file);
  assert.deepEqual(reopened.active().map((item) => item.text), ['我习惯 竖屏 9:16']);
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  for (const invalid of ['', 'x'.repeat(201), 42]) assert.throws(() => store.learn({ text: invalid, via: 'learned' }));
});

test('a correction supersedes; undo restores the old preference and delete forgets the whole history', async (t) => {
  const file = await storePath(t);
  const store = new UserMemoryStore(file);
  const slow = store.learn({ text: '我喜欢慢节奏', via: 'learned' });
  const fast = store.learn({ text: '我喜欢快节奏', via: 'learned', replacesId: slow.id });
  assert.deepEqual(store.active().map((item) => [item.id, item.supersedesId, item.key]), [[fast.id, slow.id, slow.key]]);
  store.undo(fast.id);
  assert.deepEqual(new UserMemoryStore(file).active().map((item) => item.id), [slow.id]);
  assert.throws(() => store.undo(fast.id), /已删除或已被替换/);
  const again = store.learn({ text: '我喜欢中等节奏', via: 'learned', replacesId: slow.id });
  store.delete(again.id);
  assert.deepEqual(store.list(), []);
  assert.throws(() => store.delete('not-an-id'), /记忆编号无效/);
});

test('a damaged file is preserved and blocks reads/writes; valid preferences still obey the limit', async (t) => {
  const file = await storePath(t);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, '{ not json');
  const damaged = new UserMemoryStore(file);
  assert.throws(() => damaged.list(), /本地记录不可读取/);
  assert.throws(() => damaged.learn({ text: '不能覆盖旧文件', via: 'learned' }), /本地记录不可读取/);
  assert.throws(() => damaged.clear(), /本地记录不可读取/);
  assert.equal(await fs.readFile(file, 'utf8'), '{ not json');
  const store = new UserMemoryStore(await storePath(t));
  for (let index = 0; index <= ACTIVE_LIMIT; index += 1) store.learn({ text: `偏好 ${index}`, via: 'learned' });
  const active = new UserMemoryStore(store.filePath).active();
  assert.equal(active.length, ACTIVE_LIMIT);
  assert.ok(!active.some((item) => item.text === '偏好 0'));
});


test('clearing preferences persists and removes superseded versions', async t => {
  const file = await storePath(t);
  const store = new UserMemoryStore(file);
  const old = store.learn({ text: '我喜欢慢节奏', via: 'learned' });
  store.learn({ text: '我喜欢快节奏', via: 'learned', replacesId: old.id });
  store.clear();
  assert.deepEqual(store.list(), []);
  assert.deepEqual(new UserMemoryStore(file).active(), []);
  store.clear();
  store.learn({ text: '我喜欢冷色', via: 'learned' });
  store.save = () => { throw new Error('disk full'); };
  assert.throws(() => store.clear(), /disk full/);
  assert.equal(store.active()[0].text, '我喜欢冷色');
});

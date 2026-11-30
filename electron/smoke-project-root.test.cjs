const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { assertIsolatedProject } = require('./smoke-project-root.cjs');

test('验收项目必须在真实隔离根目录内，不能是根本身、相邻目录或逃逸链接', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-smoke-path-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }));
  const root = path.join(temp, 'root'), child = path.join(root, 'Documents', 'project');
  const outside = path.join(temp, 'root-other');
  fs.mkdirSync(child, { recursive: true });
  fs.mkdirSync(outside);
  assertIsolatedProject(child, root);
  for (const target of [root, temp, outside]) assert.throws(() => assertIsolatedProject(target, root), /Expected isolated/);
  assert.throws(() => assertIsolatedProject(child, null), /missing fixture root/);
  fs.symlinkSync(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => assertIsolatedProject(path.join(root, 'escape'), root), /Expected isolated/);
});

test('Windows 验收路径按原生真实路径比较，允许大小写及短路径别名但拒绝越界', () => {
  const module = { exports: {} };
  const root = 'C:\\Users\\RunnerAdmin\\AppData\\Local\\Temp\\fixture';
  const aliases = new Map([['C:\\Users\\RUNNER~1\\AppData\\Local\\Temp\\fixture', root]]);
  const realpathSync = Object.assign(() => assert.fail('must use native canonical paths'), {
    native: value => aliases.get(value) || value,
  });
  vm.runInNewContext(fs.readFileSync(require.resolve('./smoke-project-root.cjs'), 'utf8'), {
    module, process, require: name => name === 'node:fs' ? { realpathSync } : path.win32,
  });
  const check = module.exports.assertIsolatedProject;
  check(root.toLowerCase() + '\\Documents\\project', root);
  check(root + '\\Documents\\project', [...aliases.keys()][0]);
  for (const target of [root, root + '-other\\project', path.win32.dirname(root), 'D:\\outside']) {
    assert.throws(() => check(target, root), /Expected isolated/);
  }
});

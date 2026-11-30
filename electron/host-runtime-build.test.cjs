const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { buildHostRuntime } = require('../scripts/build-host-runtime.cjs');

test('本地源码完整性不匹配时拒绝生成宿主运行产物', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-vendor-'));
  try {
    await fs.cp(path.join(__dirname, '../vendor'), path.join(root, 'vendor'), { recursive: true });
    await fs.appendFile(path.join(root, 'vendor/cordis/src/index.ts'), '\n// unreviewed change\n');
    await assert.rejects(buildHostRuntime(root), /框架源码与记录不一致/);
    await assert.rejects(fs.access(path.join(root, 'electron/host-runtime/generated/cordis.mjs')), { code: 'ENOENT' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

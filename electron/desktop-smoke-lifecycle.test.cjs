const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { runSmoke } = require('../scripts/run-electron-smoke.cjs');

test('验收临时目录在子进程退出后清理，失败或挂起不会被视为通过', () => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-smoke-lifecycle-test-'));
  const script = path.join(fixture, 'child.cjs');
  const report = path.join(fixture, 'root.txt');
  try {
    for (const mode of ['success', 'failure', 'hang']) {
      fs.writeFileSync(script, `const fs = require('node:fs');
        const root = process.env.DONOCRAFT_DESKTOP_SMOKE_ROOT;
        fs.writeFileSync(${JSON.stringify(report)}, root);
        fs.writeFileSync(root + '/open.txt', 'fixture');
        process.on('exit', () => { if (!fs.existsSync(root + '/open.txt')) process.exitCode = 7; });
        ${mode === 'hang' ? 'setInterval(() => {}, 1000);' : `process.exitCode = ${mode === 'failure' ? 2 : 0};`}`);
      const run = () => runSmoke(script, { executable: process.execPath, timeout: 500 });
      if (mode === 'success') run();
      else assert.throws(run, mode === 'failure' ? /进程失败：2/ : /ETIMEDOUT/);
      assert.equal(fs.existsSync(fs.readFileSync(report, 'utf8')), false);
    }
  } finally { fs.rmSync(fixture, { recursive: true, force: true }); }
});

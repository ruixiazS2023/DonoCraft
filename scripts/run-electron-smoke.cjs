const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function runSmoke(script, { executable = require('electron'), timeout = 90000, afterExit } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-desktop-smoke-'));
  try {
    const child = spawnSync(executable, [path.resolve(script)], {
      env: { ...process.env, DONOCRAFT_DESKTOP_SMOKE_ROOT: root },
      stdio: 'inherit', timeout,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(`桌面验收进程失败：${child.signal || child.status}`);
    afterExit?.(root);
  } finally {
    // Chromium and SQLite still own Windows file handles during Electron's quit event.
    // The parent removes only its own fixture after the child has actually exited.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 200 });
  }
}

if (require.main === module) {
  try {
    if (!process.argv[2]) throw new Error('缺少桌面验收脚本');
    runSmoke(process.argv[2]);
  } catch (error) { console.error(error); process.exitCode = 1; }
}
module.exports = { runSmoke };

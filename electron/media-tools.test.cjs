const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { resolveMediaTool } = require('./media-tools.cjs');

test('安装版只使用包内可执行媒体工具，不回退到宿主环境', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-tool-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'media'));
  fs.mkdirSync(path.join(root, 'host'));
  fs.writeFileSync(path.join(root, 'host/ffmpeg'), '', { mode: 0o755 });
  const options = { packaged: true, resourcesPath: root, directories: [path.join(root, 'host')] };
  assert.throws(() => resolveMediaTool('ffmpeg', options), /重新安装/);
  fs.writeFileSync(path.join(root, 'media/ffmpeg'), '', { mode: 0o644 });
  assert.throws(() => resolveMediaTool('ffmpeg', options), /重新安装/);
  fs.chmodSync(path.join(root, 'media/ffmpeg'), 0o755);
  assert.equal(resolveMediaTool('ffmpeg', options), path.join(root, 'media/ffmpeg'));
  assert.throws(() => resolveMediaTool('../ffmpeg', options), /不支持/);
  assert.throws(() => resolveMediaTool('ffprobe', options), /重新安装/);
});

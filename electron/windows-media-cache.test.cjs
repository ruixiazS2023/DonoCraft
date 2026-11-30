const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');

test('编译缓存可复用；二进制、许可或源码损坏均被拒绝', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-media-cache-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'build/media'), { recursive: true });
  fs.mkdirSync(path.join(root, 'build/media-sources'));
  const files = ['ffmpeg.exe', 'ffprobe.exe', 'COPYING.GPLv2', 'FFmpeg-LICENSE.md', 'x264-COPYING'];
  for (const name of files) fs.writeFileSync(path.join(root, 'build/media', name), name);
  const bytes = Buffer.from('verified source fixture');
  fs.writeFileSync(path.join(root, 'build/media-sources/source.tar'), bytes);
  const sources = { source: { archive: 'source.tar', sha256: createHash('sha256').update(bytes).digest('hex') } };
  const script = path.resolve(__dirname, '../scripts/windows-media-cache.cjs');
  const realRequire = createRequire(script), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), {
    require: name => name === '../packaging/media-sources.json' ? sources : realRequire(name), module,
  });
  const { mediaCache } = module.exports;
  mediaCache(root, 'record'); mediaCache(root, 'verify');
  for (const name of files) {
    const file = path.join(root, 'build/media', name);
    fs.writeFileSync(file, 'corrupted');
    assert.throws(() => mediaCache(root, 'verify'), /媒体缓存内容校验失败/);
    fs.writeFileSync(file, name);
  }
  fs.writeFileSync(path.join(root, 'build/media-sources/source.tar'), 'corrupted');
  assert.throws(() => mediaCache(root, 'verify'), /媒体源码校验失败/);
  assert.throws(() => mediaCache(root, 'record'), /媒体源码校验失败/);
  fs.writeFileSync(path.join(root, 'build/media-sources/source.tar'), bytes);
  fs.unlinkSync(path.join(root, 'build/media/ffprobe.exe'));
  assert.throws(() => mediaCache(root, 'verify'), /ENOENT/);
});

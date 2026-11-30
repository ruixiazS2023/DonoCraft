const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const sources = require('../packaging/media-sources.json');
const checksum = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const binaries = ['ffmpeg.exe', 'ffprobe.exe', 'COPYING.GPLv2', 'FFmpeg-LICENSE.md', 'x264-COPYING'];
function snapshot(root) {
  const files = {};
  for (const name of binaries) {
    const relative = `build/media/${name}`;
    files[relative] = checksum(path.join(root, relative));
  }
  for (const source of Object.values(sources)) {
    const relative = `build/media-sources/${source.archive}`;
    files[relative] = checksum(path.join(root, relative));
    assert.equal(files[relative], source.sha256, `媒体源码校验失败：${source.archive}`);
  }
  return { schemaVersion: 1, files };
}
function mediaCache(root, mode) {
  const record = path.join(root, 'build/windows-media-cache.json');
  const current = snapshot(root);
  if (mode === 'record') fs.writeFileSync(record, JSON.stringify(current, null, 2) + '\n');
  else if (mode === 'verify') assert.deepEqual(current, JSON.parse(fs.readFileSync(record, 'utf8')), '媒体缓存内容校验失败');
  else throw new Error('媒体缓存操作必须是 record 或 verify');
}
if (require.main === module) {
  try { mediaCache(path.resolve(__dirname, '..'), process.argv[2]); console.log('媒体源码、工具与许可缓存校验通过'); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { mediaCache };

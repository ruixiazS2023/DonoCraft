const fs = require('node:fs');
function readTextFile(file, limit) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limit) throw new Error('文件必须是大小受限的普通文件');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error('文件已变化');
    const buffer = Buffer.alloc(limit + 1); let length = 0, count;
    while (length < buffer.length && (count = fs.readSync(fd, buffer, length, buffer.length - length, null)) > 0) length += count;
    if (length > limit) throw new Error('文件过大');
    return buffer.subarray(0, length).toString('utf8');
  } finally { fs.closeSync(fd); }
}
module.exports = { readTextFile };

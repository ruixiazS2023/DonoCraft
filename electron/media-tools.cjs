const fs = require('node:fs');
const path = require('node:path');

function resolveMediaTool(name, { packaged = false, resourcesPath, platform = process.platform, directories = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] } = {}) {
  if (!['ffmpeg', 'ffprobe'].includes(name)) throw new Error('不支持的媒体工具');
  const filename = platform === 'win32' ? `${name}.exe` : name;
  const candidates = packaged
    ? [path.join(resourcesPath, 'media', filename)]
    : [path.join(__dirname, '..', 'build', 'media', filename), ...directories.map((directory) => path.join(directory, filename))];
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) { fs.accessSync(file, fs.constants.X_OK); return file; }
    } catch { /* Try the next development candidate; packaged builds never use host tools. */ }
  }
  throw new Error(packaged ? '安装包中的媒体工具缺失或不可执行，请重新安装 DonoCraft' : '未找到媒体工具，请运行 npm run desktop:media-tools 或安装 FFmpeg');
}

function executable(name) {
  const packaged = Boolean(process.versions.electron && require('electron').app?.isPackaged);
  return resolveMediaTool(name, { packaged, resourcesPath: process.resourcesPath });
}

module.exports = { executable, resolveMediaTool };

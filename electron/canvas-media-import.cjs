const fs = require('node:fs/promises');
const path = require('node:path');

async function importCanvasFiles(sources, { images, videos, assertCurrent }) {
  if (!Array.isArray(sources) || !sources.length || sources.length > 8 || sources.some(source => typeof source !== 'string' || source.length > 4096 || !path.isAbsolute(source))) {
    throw new Error('每次最多添加 8 个本地图片或视频文件');
  }
  const result = { items: [], failures: [] };
  for (const source of sources) {
    assertCurrent();
    const name = path.basename(source);
    try {
      if (/\.(png|jpe?g|webp)$/i.test(name)) {
        const info = await fs.lstat(source);
        if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || info.size > 25 * 1024 ** 2) throw new Error('图片必须是非空独立文件且不超过 25MB');
        const imported = await images.importAssets([source], { type: 'reference' }, { assertCurrent });
        if (!imported.assets.length) throw new Error(imported.failures[0]?.error || '图片导入失败');
        result.items.push({ kind: 'image', name, versionId: imported.assets[0].latestVersion.id });
      } else if (/\.(mp4|mov|mkv|webm)$/i.test(name)) {
        const artifact = await videos.registerArtifact(source, { sourceType: 'imported', assertCurrent });
        result.items.push({ kind: 'video', name, artifactId: artifact.id });
      } else throw new Error('仅支持 PNG、JPG、WebP、MP4、MOV、MKV 和 WebM');
    } catch (error) { result.failures.push({ name, error: error.message || '文件导入失败' }); }
    assertCurrent();
  }
  return result;
}

module.exports = { importCanvasFiles };

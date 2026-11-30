const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const { GenerationProviderError } = require('./generation-provider.cjs');
const { createStorageAdapter } = require('../media-api/storage-adapter-factory.cjs');
const extensions = { 'video/mp4': 'mp4', 'video/quicktime': 'mov' };

async function uploadVideoReference(reference, { signal, storage, config = process.env }) {
  const extension = Object.hasOwn(extensions, reference.mimeType) && extensions[reference.mimeType];
  if (!extension) throw new GenerationProviderError('input', '仅支持上传 MP4 或 MOV 视频');
  let handle;
  try {
    handle = await fs.open(reference.file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat=await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== reference.sizeBytes || stat.size > 200*1024*1024) throw new Error();
    // Bound the read even if the local file grows after stat().
    const bounded=Buffer.alloc(stat.size+1);let length=0;
    while(length<bounded.length){const part=await handle.read(bounded,length,bounded.length-length,length);if(!part.bytesRead)break;length+=part.bytesRead;signal.throwIfAborted();}
    if(length!==stat.size)throw new Error();
    const bytes=bounded.subarray(0,length);signal.throwIfAborted();
    if(createHash('sha256').update(bytes).digest('hex')!==reference.sha256)throw new Error();
    try {
      storage ??= createStorageAdapter(config);
    } catch {
      throw new GenerationProviderError('input', '请先为 DonoCraft 配置私有 R2 存储，再提交本地视频', { retryable: false });
    }
    const key = `donocraft/video-inputs/${randomUUID()}.${extension}`;
    await storage.putObject({
      key, body: bytes, contentType: reference.mimeType, sha256: reference.sha256,
      signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
    });
    signal.throwIfAborted();
    return storage.createReadUrl({ key, expiresIn: 3600 });
  } catch (error) {
    if (error instanceof GenerationProviderError && !signal.aborted) throw error;
    throw new GenerationProviderError(signal.aborted?'cancelled':'input',signal.aborted?'已取消输入视频上传':'输入视频上传失败或素材已变化，请重新准备',{retryable:false}); }
  finally{await handle?.close();}
}
module.exports={uploadVideoReference};

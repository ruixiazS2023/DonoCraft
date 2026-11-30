const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createHash } = require('node:crypto');
const { GenerationProviderError } = require('./generation-provider.cjs');
async function readFrozenAudio(reference, readReference, signal) {
  let handle;
  try {
    const file = await readReference?.(reference.artifactId);
    if (!file || Object.entries(reference).some(([key,value]) => file[key] !== value)) throw new Error();
    handle = await fs.open(file.file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== reference.sizeBytes || stat.size > 15 * 1024 * 1024) throw new Error();
    const bounded = Buffer.alloc(stat.size + 1); let length = 0;
    while (length < bounded.length) { const part = await handle.read(bounded, length, bounded.length - length, length); if (!part.bytesRead) break; length += part.bytesRead; signal.throwIfAborted(); }
    if (length !== stat.size) throw new Error();
    const bytes = bounded.subarray(0, length); signal.throwIfAborted();
    if (bytes.length !== reference.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== reference.sha256) throw new Error();
    return bytes;
  } catch { throw new GenerationProviderError(signal.aborted ? 'cancelled' : 'input', signal.aborted ? '声音参考发送已取消' : '声音参考已失效或变化，已阻止发送'); }
  finally { await handle?.close(); }
}
async function audioContent(input, readReference, signal) {
  const content = [];
  for (const reference of require('../shared/video-reference-inputs.cjs').audioReferencesFor(input)) {
    const bytes = await readFrozenAudio(reference, readReference, signal);
    content.push({ type:'audio_url', audio_url:{url:`data:audio/${reference.mimeType === 'audio/wav' ? 'wav' : 'mp3'};base64,${bytes.toString('base64')}`}, role:'reference_audio' });
  }
  return content;
}
module.exports = { readFrozenAudio, audioContent };

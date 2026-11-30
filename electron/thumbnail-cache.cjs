const sharp = require('sharp');
// Content-addressed, bounded process cache; originals remain authoritative.
const cache = new Map(), pending = new Map(), waiting = [];
let bytes = 0, active = 0;
const MAX_BYTES = 32 * 1024 * 1024, MAX_ENTRIES = 128;
async function thumbnail(asset) {
  const key = asset.sha256;
  if (cache.has(key)) {
    const value = cache.get(key); cache.delete(key); cache.set(key, value); return value;
  }
  if (pending.has(key)) return pending.get(key);
  const job = (async () => {
    if (active >= 2) await new Promise(resolve => waiting.push(resolve));
    else active++;
    try {
      const value = await sharp(asset.file, { limitInputPixels: 100_000_000 }).rotate()
        .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
      if (value.length <= MAX_BYTES) {
        cache.set(key, value); bytes += value.length;
        while (bytes > MAX_BYTES || cache.size > MAX_ENTRIES) {
          const oldest = cache.keys().next().value; bytes -= cache.get(oldest).length; cache.delete(oldest);
        }
      }
      return value;
    } finally {
      const next = waiting.shift(); if (next) next(); else active--;
    }
  })();
  pending.set(key, job);
  try { return await job; } finally { pending.delete(key); }
}
module.exports = { thumbnail };

const { createHash, randomUUID, timingSafeEqual } = require('node:crypto');
const { StorageAdapterError, assertStorageAdapter } = require('./storage-adapter.cjs');

const DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

function safeProjectId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(value)) throw new StorageAdapterError('项目标识无效', 'input_invalid');
  return value;
}

function hashBody(body) { return createHash('sha256').update(body).digest('hex'); }

function bearer(headers, token) {
  if (!token) throw new StorageAdapterError('媒体服务未配置访问令牌', 'config_invalid');
  const value = headers.authorization;
  const expected = `Bearer ${token}`;
  if (typeof value !== 'string' || value.length !== expected.length || !timingSafeEqual(Buffer.from(value), Buffer.from(expected))) {
    throw new StorageAdapterError('媒体服务访问未授权', 'unauthorized');
  }
}

class MediaService {
  constructor({ storage, accessToken, maxBytes = DEFAULT_MAX_BYTES, clock = () => new Date() }) {
    this.storage = assertStorageAdapter(storage);
    this.accessToken = accessToken;
    this.maxBytes = Number.isInteger(maxBytes) && maxBytes > 0 && maxBytes <= 100 * 1024 * 1024 ? maxBytes : DEFAULT_MAX_BYTES;
    this.clock = clock;
  }

  authorize(headers) { bearer(headers, this.accessToken); }

  async upload({ headers, projectId, contentType, body }) {
    this.authorize(headers);
    const project = safeProjectId(projectId);
    if (!IMAGE_TYPES.has(contentType)) throw new StorageAdapterError('仅支持 PNG、JPEG 或 WebP 图片', 'input_invalid');
    if (!Buffer.isBuffer(body) || !body.length) throw new StorageAdapterError('图片内容为空', 'input_invalid');
    if (body.length > this.maxBytes) throw new StorageAdapterError(`图片不能超过 ${Math.floor(this.maxBytes / 1024 / 1024)} MB`, 'too_large');
    const digest = hashBody(body);
    const id = randomUUID();
    const key = `projects/${project}/references/${this.clock().toISOString().slice(0, 10)}/${id}.${EXTENSIONS[contentType]}`;
    await this.storage.putObject({ key, body, contentType, sha256: digest });
    const expiresIn = 900;
    return { assetId: id, objectKey: key, mimeType: contentType, sizeBytes: body.length, sha256: digest,
      url: this.storage.createReadUrl({ key, expiresIn }), expiresIn };
  }

  async readUrl({ headers, projectId, objectKey, expiresIn = 900 }) {
    this.authorize(headers);
    const project = safeProjectId(projectId);
    if (typeof objectKey !== 'string' || !objectKey.startsWith(`projects/${project}/references/`)) throw new StorageAdapterError('对象不属于当前项目', 'forbidden');
    if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 3600) throw new StorageAdapterError('临时链接有效期无效', 'input_invalid');
    return { objectKey, url: this.storage.createReadUrl({ key: objectKey, expiresIn }), expiresIn };
  }
}

module.exports = { DEFAULT_MAX_BYTES, IMAGE_TYPES, MediaService, safeProjectId };

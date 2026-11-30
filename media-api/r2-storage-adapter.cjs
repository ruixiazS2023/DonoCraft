const { createHash, createHmac } = require('node:crypto');
const { StorageAdapterError } = require('./storage-adapter.cjs');

const SERVICE = 's3';
const REGION = 'auto';
const UNSIGNED_PAYLOAD = 'UNSIGNED-PAYLOAD';

function encode(value) {
  return encodeURIComponent(String(value)).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key, value, encoding) {
  return createHmac('sha256', key).update(value).digest(encoding);
}

function signingKey(secret, date) {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), REGION), SERVICE), 'aws4_request');
}

function amzDate(now) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new StorageAdapterError('签名时间无效', 'signature_error');
  const iso = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  return { value: iso, short: iso.slice(0, 8) };
}

function canonicalQuery(query) {
  return Object.entries(query).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${encode(key)}=${encode(value)}`).join('&');
}

function canonicalHeaders(headers) {
  const normalized = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase().trim(), String(value).trim().replace(/\s+/g, ' ')]));
  const names = Object.keys(normalized).sort();
  return { names, value: names.map(name => `${name}:${normalized[name]}\n`).join('') };
}

function canonicalUri(endpoint, bucket, key) {
  const base = endpoint.pathname.replace(/\/+$/, '');
  const encodedKey = key.split('/').map(encode).join('/');
  return `${base}/${encode(bucket)}/${encodedKey}` || '/';
}

function signature({ method, endpoint, bucket, key, accessKeyId, secretAccessKey, headers = {}, query = {}, payloadHash, now, includeDateHeader = true }) {
  const timestamp = amzDate(now);
  const host = endpoint.host;
  const signed = canonicalHeaders({ host, ...headers, ...(includeDateHeader ? { 'x-amz-date': timestamp.value } : {}) });
  const allQuery = { ...query };
  const uri = canonicalUri(endpoint, bucket, key);
  const canonicalRequest = [method, uri, canonicalQuery(allQuery), signed.value, signed.names.join(';'), payloadHash].join('\n');
  const scope = `${timestamp.short}/${REGION}/${SERVICE}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', timestamp.value, scope, sha256(canonicalRequest)].join('\n');
  const signatureValue = hmac(signingKey(secretAccessKey, timestamp.short), stringToSign, 'hex');
  return { timestamp, host, uri, canonicalRequest, scope, signedHeaders: signed.names.join(';'), signature: signatureValue };
}

function validateEndpoint(value) {
  let endpoint;
  try { endpoint = new URL(value); } catch { throw new StorageAdapterError('对象存储 Endpoint 无效', 'config_invalid'); }
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new StorageAdapterError('对象存储 Endpoint 必须是无凭证的 HTTPS 地址', 'config_invalid');
  }
  return endpoint;
}

function validateCredential(value, label) {
  if (typeof value !== 'string' || !value || value.length > 512 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new StorageAdapterError(`${label}无效`, 'config_invalid');
  }
  return value;
}

function validateBucket(value) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value)) {
    throw new StorageAdapterError('对象存储桶名称无效', 'config_invalid');
  }
  return value;
}

function validateKey(value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || value.startsWith('/') || value.includes('\\') || value.split('/').some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f\u007f]/.test(part))) {
    throw new StorageAdapterError('对象路径无效', 'input_invalid');
  }
  return value;
}

function responseError(response) {
  return new StorageAdapterError(`对象存储请求失败（${response.status}）`, response.status === 404 ? 'not_found' : 'storage_error');
}

class R2StorageAdapter {
  constructor({ endpoint, bucket, accessKeyId, secretAccessKey, fetchImpl = globalThis.fetch, now = () => new Date() }) {
    this.endpoint = validateEndpoint(endpoint);
    this.bucket = validateBucket(bucket);
    this.accessKeyId = validateCredential(accessKeyId, 'Access Key ID');
    this.secretAccessKey = validateCredential(secretAccessKey, 'Secret Access Key');
    if (typeof fetchImpl !== 'function') throw new StorageAdapterError('对象存储网络客户端不可用', 'config_invalid');
    this.fetch = fetchImpl;
    this.now = now;
  }

  objectUrl(key) {
    validateKey(key);
    return `${this.endpoint.origin}${canonicalUri(this.endpoint, this.bucket, key)}`;
  }

  async putObject({ key, body, contentType, sha256: expectedHash, signal }) {
    validateKey(key);
    if (!Buffer.isBuffer(body) || !body.length) throw new StorageAdapterError('上传内容为空', 'input_invalid');
    if (typeof contentType !== 'string' || !/^[\x21-\x7e]{1,120}$/.test(contentType)) throw new StorageAdapterError('媒体类型无效', 'input_invalid');
    const payloadHash = sha256(body);
    if (expectedHash && expectedHash !== payloadHash) throw new StorageAdapterError('上传内容哈希不匹配', 'input_invalid');
    const signed = signature({ method: 'PUT', endpoint: this.endpoint, bucket: this.bucket, key, accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey, headers: { 'content-type': contentType, 'x-amz-content-sha256': payloadHash }, payloadHash, now: this.now() });
    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${signed.scope}, SignedHeaders=${signed.signedHeaders}, Signature=${signed.signature}`;
    const response = await this.fetch(`${this.endpoint.origin}${signed.uri}`, { method: 'PUT', headers: {
      'content-type': contentType, 'x-amz-content-sha256': payloadHash, 'x-amz-date': signed.timestamp.value, Authorization: authorization,
    }, body, signal, redirect: 'error', credentials: 'omit' });
    await response.body?.cancel();
    if (!response.ok) throw responseError(response);
    return { key, etag: response.headers.get('etag') || null, sha256: payloadHash };
  }

  createReadUrl({ key, expiresIn = 900 }) {
    validateKey(key);
    if (!Number.isInteger(expiresIn) || expiresIn < 60 || expiresIn > 86400) throw new StorageAdapterError('临时链接有效期无效', 'input_invalid');
    const current = this.now();
    const timestamp = amzDate(current);
    const signed = signature({ method: 'GET', endpoint: this.endpoint, bucket: this.bucket, key, accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey, query: { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${this.accessKeyId}/${timestamp.short}/${REGION}/${SERVICE}/aws4_request`, 'X-Amz-Date': timestamp.value, 'X-Amz-Expires': expiresIn, 'X-Amz-SignedHeaders': 'host' }, payloadHash: UNSIGNED_PAYLOAD, now: current, includeDateHeader: false });
    const query = canonicalQuery({ 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${this.accessKeyId}/${signed.timestamp.short}/${REGION}/${SERVICE}/aws4_request`, 'X-Amz-Date': signed.timestamp.value, 'X-Amz-Expires': expiresIn, 'X-Amz-SignedHeaders': 'host', 'X-Amz-Signature': signed.signature });
    return `${this.endpoint.origin}${signed.uri}?${query}`;
  }

  async deleteObject({ key }) {
    validateKey(key);
    const emptyHash = sha256(Buffer.alloc(0));
    const signed = signature({ method: 'DELETE', endpoint: this.endpoint, bucket: this.bucket, key, accessKeyId: this.accessKeyId,
      secretAccessKey: this.secretAccessKey, headers: { 'x-amz-content-sha256': emptyHash }, payloadHash: emptyHash, now: this.now() });
    const authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${signed.scope}, SignedHeaders=${signed.signedHeaders}, Signature=${signed.signature}`;
    const response = await this.fetch(`${this.endpoint.origin}${signed.uri}`, { method: 'DELETE', headers: {
      'x-amz-content-sha256': emptyHash, 'x-amz-date': signed.timestamp.value, Authorization: authorization,
    } });
    if (!response.ok && response.status !== 404) throw responseError(response);
    return { key, deleted: response.status !== 404 };
  }
}

module.exports = { R2StorageAdapter, encode, sha256, signature, validateKey };

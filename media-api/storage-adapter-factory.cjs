const { StorageAdapterError } = require('./storage-adapter.cjs');
const { R2StorageAdapter } = require('./r2-storage-adapter.cjs');

const PROVIDERS = new Map([
  ['r2', R2StorageAdapter],
]);

function required(config, key) {
  const value = config[key];
  if (typeof value !== 'string' || !value.trim()) throw new StorageAdapterError(`缺少对象存储配置：${key}`, 'config_invalid');
  return value;
}

function createStorageAdapter(config = process.env) {
  const provider = String(config.DONOCRAFT_STORAGE_PROVIDER || 'r2').trim().toLowerCase();
  const Adapter = PROVIDERS.get(provider);
  if (!Adapter) throw new StorageAdapterError(`不支持的对象存储提供商：${provider}`, 'config_invalid');

  if (provider === 'r2') {
    return new Adapter({
      endpoint: required(config, 'DONOCRAFT_R2_ENDPOINT'),
      bucket: required(config, 'DONOCRAFT_R2_BUCKET'),
      accessKeyId: required(config, 'DONOCRAFT_R2_ACCESS_KEY_ID'),
      secretAccessKey: required(config, 'DONOCRAFT_R2_SECRET_ACCESS_KEY'),
    });
  }

  throw new StorageAdapterError(`对象存储提供商未实现：${provider}`, 'config_invalid');
}

module.exports = { createStorageAdapter, PROVIDERS };

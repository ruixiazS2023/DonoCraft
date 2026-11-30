class StorageAdapterError extends Error {
  constructor(message, code = 'storage_error') {
    super(message);
    this.name = 'StorageAdapterError';
    this.code = code;
  }
}

function assertStorageAdapter(adapter) {
  for (const method of ['putObject', 'createReadUrl', 'deleteObject']) {
    if (!adapter || typeof adapter[method] !== 'function') {
      throw new StorageAdapterError(`对象存储适配器缺少 ${method}`, 'adapter_invalid');
    }
  }
  return adapter;
}

module.exports = { StorageAdapterError, assertStorageAdapter };

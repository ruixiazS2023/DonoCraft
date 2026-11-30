const test = require('node:test');
const assert = require('node:assert/strict');
const { StorageAdapterError } = require('./storage-adapter.cjs');
const { createStorageAdapter } = require('./storage-adapter-factory.cjs');

const base = {
  DONOCRAFT_STORAGE_PROVIDER: 'r2',
  DONOCRAFT_R2_ENDPOINT: 'https://account.r2.cloudflarestorage.com',
  DONOCRAFT_R2_BUCKET: 'image',
  DONOCRAFT_R2_ACCESS_KEY_ID: 'access-key-id',
  DONOCRAFT_R2_SECRET_ACCESS_KEY: 'secret-access-key',
};

test('storage provider selection creates the configured adapter without changing the media service', () => {
  const adapter = createStorageAdapter(base);
  assert.equal(typeof adapter.putObject, 'function');
  assert.equal(typeof adapter.createReadUrl, 'function');
  assert.equal(typeof adapter.deleteObject, 'function');
});

test('storage provider selection fails closed for unknown providers and missing credentials', () => {
  assert.throws(() => createStorageAdapter({ ...base, DONOCRAFT_STORAGE_PROVIDER: 'oss' }), error => error instanceof StorageAdapterError && error.code === 'config_invalid');
  assert.throws(() => createStorageAdapter({ ...base, DONOCRAFT_R2_SECRET_ACCESS_KEY: '' }), error => error instanceof StorageAdapterError && error.code === 'config_invalid');
});

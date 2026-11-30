const { test } = require('node:test');
const assert = require('node:assert/strict');
const { R2StorageAdapter } = require('./r2-storage-adapter.cjs');

const fixedTime = () => new Date('2026-10-06T05:00:00.000Z');

test('R2 adapter creates a temporary GET URL without exposing the secret', () => {
  const adapter = new R2StorageAdapter({ endpoint: 'https://account.r2.cloudflarestorage.com', bucket: 'image', accessKeyId: 'access-key-id', secretAccessKey: 'secret-access-key', now: fixedTime });
  const url = new URL(adapter.createReadUrl({ key: 'projects/p1/references/frame.png', expiresIn: 900 }));
  assert.equal(url.pathname, '/image/projects/p1/references/frame.png');
  assert.equal(url.searchParams.get('X-Amz-Algorithm'), 'AWS4-HMAC-SHA256');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.equal(url.searchParams.get('X-Amz-Expires'), '900');
  assert.match(url.searchParams.get('X-Amz-Signature'), /^[a-f0-9]{64}$/);
  assert.doesNotMatch(url.toString(), /secret-access-key/);
});

test('R2 adapter signs uploads with the content hash and does not send credentials in the URL', async () => {
  let request;
  const adapter = new R2StorageAdapter({ endpoint: 'https://account.r2.cloudflarestorage.com', bucket: 'image', accessKeyId: 'access-key-id', secretAccessKey: 'secret-access-key', now: fixedTime,
    fetchImpl: async (url, init) => { request = { url, init }; return new Response(null, { status: 200, headers: { etag: '"etag"' } }); } });
  const body = Buffer.from('image-bytes');
  const result = await adapter.putObject({ key: 'projects/p1/references/frame.png', body, contentType: 'image/png' });
  assert.equal(result.etag, '"etag"');
  assert.equal(request.init.method, 'PUT');
  assert.equal(request.init.body, body);
  assert.match(request.init.headers.Authorization, /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date/);
  assert.equal(new URL(request.url).search, '');
  assert.doesNotMatch(request.init.headers.Authorization, /secret-access-key/);
});

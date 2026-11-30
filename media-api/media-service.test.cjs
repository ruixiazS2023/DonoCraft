const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MediaService } = require('./media-service.cjs');
const { createMediaServer } = require('./server.cjs');

function fakeStorage() {
  const objects = new Map();
  return {
    objects,
    async putObject(input) { objects.set(input.key, input); return { key: input.key, etag: null, sha256: input.sha256 }; },
    createReadUrl({ key, expiresIn }) { return `https://storage.example/${encodeURIComponent(key)}?expires=${expiresIn}`; },
    async deleteObject({ key }) { objects.delete(key); return { key, deleted: true }; },
  };
}

async function serverFor(t) {
  const storage = fakeStorage();
  const service = new MediaService({ storage, accessToken: 'local-media-token', clock: () => new Date('2026-10-06T05:00:00.000Z'), maxBytes: 1024 });
  const app = createMediaServer({ service, port: 0 });
  const address = await app.listen();
  t.after(() => app.close());
  return { storage, base: `http://127.0.0.1:${address.port}` };
}

test('media API authenticates and stores an image through the adapter', async t => {
  const { storage, base } = await serverFor(t);
  const response = await fetch(`${base}/v1/media/upload`, { method: 'POST', headers: { authorization: 'Bearer local-media-token', 'x-donocraft-project': 'project-1', 'content-type': 'image/png' }, body: Buffer.from('image-bytes') });
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.mimeType, 'image/png');
  assert.equal(result.sizeBytes, 11);
  assert.match(result.objectKey, /^projects\/project-1\/references\/2026-10-06\/[\da-f-]+\.png$/);
  assert.equal(storage.objects.size, 1);
  assert.equal(storage.objects.get(result.objectKey).body.toString(), 'image-bytes');
});

test('media API rejects missing auth, unsupported files, oversize bodies and foreign objects', async t => {
  const { base } = await serverFor(t);
  const missing = await fetch(`${base}/v1/media/upload`, { method: 'POST', headers: { 'x-donocraft-project': 'project-1', 'content-type': 'image/png' }, body: Buffer.from('image') });
  assert.equal(missing.status, 401);
  const type = await fetch(`${base}/v1/media/upload`, { method: 'POST', headers: { authorization: 'Bearer local-media-token', 'x-donocraft-project': 'project-1', 'content-type': 'text/plain' }, body: Buffer.from('image') });
  assert.equal(type.status, 400);
  const large = await fetch(`${base}/v1/media/upload`, { method: 'POST', headers: { authorization: 'Bearer local-media-token', 'x-donocraft-project': 'project-1', 'content-type': 'image/png' }, body: Buffer.alloc(1025) });
  assert.equal(large.status, 413);
  const foreign = await fetch(`${base}/v1/media/read-url`, { method: 'POST', headers: { authorization: 'Bearer local-media-token', 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'project-1', objectKey: 'projects/project-2/references/a.png' }) });
  assert.equal(foreign.status, 403);
});

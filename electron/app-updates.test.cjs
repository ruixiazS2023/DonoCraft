const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { AppUpdates, publicHttpsUrl } = require('./app-updates.cjs');
const { signRelease } = require('../shared/update-signature.cjs');
const keys = generateKeyPairSync('ed25519');
const signingPublicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
const base = 'https://downloads.example.com/donocraft/';
const bytes = Buffer.from('verified installation package');
const release = (version = '0.2.0') => ({ schemaVersion: 1, version, publishedAt: '2026-10-10T00:00:00Z', notes: ['改进制作体验'],
  artifacts: ['dmg', 'zip'].map(format => ({ platform: 'mac-arm64', format, fileName: `DonoCraft-${version}-mac-arm64.${format}`,
    url: `${base}releases/${version}/DonoCraft-${version}-mac-arm64.${format}`, sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') })) });
const signature = value => signRelease(value, keys.privateKey, signingPublicKey);
const server = value => async url => url.endsWith('/release.sig') ? new Response(signature(value)) : url.endsWith('/release.json') ? Response.json(value) : new Response(bytes);
const options = (extra = {}) => ({ version: '0.1.0', manifestUrl: base + 'release.json', platform: 'darwin', arch: 'arm64',
  signingPublicKey, fetchImpl: server(release()), ...extra });
async function fixture(t, extra = {}) {
  const cacheDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-update-test-'));
  t.after(() => fs.rm(cacheDirectory, { recursive: true, force: true }));
  return new AppUpdates(options({ cacheDirectory, ...extra }));
}

test('未配置不联网；检查合并并缓存 60 秒，Mac 选择 ZIP', async () => {
  const empty = new AppUpdates(options({ manifestUrl: null, fetchImpl: () => { throw Error('must not fetch'); } }));
  assert.equal((await empty.getStatus()).status, 'unconfigured');
  let calls = 0, now = 100000;
  const updates = new AppUpdates(options({ now: () => now, fetchImpl: async (url, init) => {
    if (url.endsWith('/release.json')) calls++;
    assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit'); return server(release())(url);
  } }));
  const results = await Promise.all([updates.getStatus(), updates.check()]);
  assert.equal(results[0].status, 'available'); assert.equal(results[0].artifact.format, 'zip');
  assert.equal(calls, 1); await updates.check(); assert.equal(calls, 1);
  now += 60001; await updates.check(); assert.equal(calls, 2);
});

test('签名验证后仅下载主进程选定的包，校验大小/哈希，进度到就绪才能安装', async t => {
  const fetched = [], events = [], installed = [];
  const updates = await fixture(t, { onChange: status => events.push(status), installer: data => installed.push(data),
    fetchImpl: async (url, init) => { fetched.push(url); assert.equal(init.redirect, 'error'); return server(release())(url); } });
  await assert.rejects(updates.download()); await assert.rejects(updates.install());
  await updates.check();
  const pending = updates.download('https://evil.example.com');
  assert.equal(updates.download(), pending);
  assert.equal((await pending).status, 'ready');
  assert.deepEqual(await fs.readFile(updates.downloaded.file), bytes);
  assert.ok(!fetched.some(url => url.includes('evil')));
  assert.ok(events.some(status => status.status === 'downloading'));
  assert.ok(events.some(status => status.status === 'verifying'));
  assert.equal(updates.state.progress, 100);
  assert.equal((await updates.check()).status, 'ready');
  await updates.install(); assert.equal(installed.length, 1); assert.equal(installed[0].version, '0.2.0');
});

test('语义版本、预览渠道、平台不支持和未发布', async () => {
  for (const [current, latest, expected] of [['0.9.0', '0.10.0', 'available'], ['0.2.0', '0.2.0', 'current'],
    ['0.3.0', '0.2.0', 'current'], ['0.1.0', '0.2.0-preview.1', 'current'],
    ['0.2.0-preview.2', '0.2.0-preview.10', 'available'], ['0.2.0-preview.1', '0.2.0', 'available']]) {
    assert.equal((await new AppUpdates(options({ version: current, fetchImpl: server(release(latest)) })).check()).status, expected);
  }
  assert.equal((await new AppUpdates(options({ arch: 'x64' })).check()).status, 'unsupported');
  assert.equal((await new AppUpdates(options({ fetchImpl: server({ schemaVersion: 1, version: null, publishedAt: null, notes: [], artifacts: [] }) })).check()).status, 'unpublished');
});

test('拒绝私网/危险配置、跨域、错误文件名和损坏清单', async () => {
  for (const value of ['http://example.com/release.json', 'https://127.0.0.1/release.json', 'https://[::1]/release.json',
    'https://localhost/release.json', 'https://server.internal/release.json', 'https://user:pass@example.com/release.json',
    'https://example.com/release.json?token=secret', 'file:///tmp/release.json', 'https://example.com:444/release.json']) assert.throws(() => publicHttpsUrl(value));
  const bad = release(); bad.artifacts[0].url = 'https://other.example.com/DonoCraft-0.2.0-mac-arm64.dmg';
  const mismatch = release(); mismatch.artifacts[0].url = `${base}releases/DonoCraft-other.dmg`;
  const outside = release(); outside.artifacts[0].url = 'https://downloads.example.com/elsewhere/DonoCraft-0.2.0-mac-arm64.dmg';
  for (const response of [Response.json(bad), Response.json(mismatch), Response.json(outside), Response.json(release('01.2.0')),
    new Response('not json'), new Response('x'.repeat(65537)), new Response('{}', { status: 503 }),
    new Response('{}', { headers: { 'content-length': '999999' } })]) {
    assert.equal((await new AppUpdates(options({ fetchImpl: async () => response })).check()).status, 'error');
  }
});

test('缺失、错误密钥、篡改、过大签名禁止下载', async () => {
  const altered = release(); altered.notes = ['被篡改的版本说明'];
  for (const signed of [new Response('', { status: 404 }), new Response('x'.repeat(2048)), new Response('a'.repeat(88)),
    new Response(signature(altered))]) {
    const updates = new AppUpdates(options({ fetchImpl: async url => url.endsWith('.sig') ? signed : Response.json(release()) }));
    assert.equal((await updates.check()).status, 'error'); await assert.rejects(updates.download());
  }
  const otherKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  assert.equal((await new AppUpdates(options({ signingPublicKey: otherKey })).check()).status, 'error');
});

test('下载长度/哈希不符、超限、断网或重定向失败会清除临时包，可以重试', async t => {
  for (const response of [new Response(bytes.subarray(1)), new Response(Buffer.alloc(bytes.length)),
    new Response(Buffer.alloc(bytes.length + 1)), new Response(bytes, { headers: { 'content-length': '999' } }),
    new Response('', { status: 503 })]) {
    let fail = true;
    const updates = await fixture(t, { fetchImpl: async url => url.endsWith('.zip') && fail ? response : server(release())(url) });
    await updates.check(); assert.equal((await updates.download()).status, 'download-error');
    assert.equal(updates.downloaded, null); assert.deepEqual(await fs.readdir(updates.cacheDirectory), []);
    fail = false; assert.equal((await updates.download()).status, 'ready');
  }
  const updates = await fixture(t, { downloadTimeoutMs: 5, fetchImpl: (url, { signal }) => url.endsWith('.zip') ?
    new Promise((_resolve, reject) => { if (signal.aborted) reject(Error('offline')); else signal.addEventListener('abort', () => reject(Error('offline')), { once: true }); }) : server(release())(url) });
  await updates.check(); assert.equal((await updates.download()).status, 'download-error');
});

test('下载可取消，检查不会打断下载，任务阻止安装后保留就绪包', async t => {
  let started;
  const downloading = new Promise(resolve => { started = resolve; });
  const updates = await fixture(t, { fetchImpl: (url, { signal }) => url.endsWith('.zip') ?
    new Promise((_resolve, reject) => { started(); signal.addEventListener('abort', () => reject(Error('cancel')), { once: true }); }) : server(release())(url) });
  await updates.check(); const pending = updates.download(); await downloading;
  assert.equal((await updates.check()).status, 'downloading');
  assert.equal((await updates.cancelDownload()).status, 'available'); await pending;
  assert.deepEqual(await fs.readdir(updates.cacheDirectory), []);
  const blocked = await fixture(t, { installer: () => { throw Error('制作任务仍在进行'); } });
  await blocked.check(); await blocked.download(); await assert.rejects(blocked.install(), /任务/);
  assert.equal(blocked.state.status, 'ready'); assert.ok(blocked.downloaded);
});

test('检查超时不泄露内部错误，检查失败移除旧更新入口', async () => {
  let now = 100000, fail = false;
  const updates = new AppUpdates(options({ now: () => now, fetchImpl: url => {
    if (fail) throw Error('secret endpoint'); return server(release())(url);
  } }));
  await updates.check(); now += 60001; fail = true;
  assert.equal((await updates.check()).status, 'error'); assert.ok(!updates.state.message.includes('secret'));
  await assert.rejects(updates.download());
  const timed = new AppUpdates(options({ timeoutMs: 5, fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => {
    if (signal.aborted) reject(Error('timeout')); else signal.addEventListener('abort', () => reject(Error('timeout')), { once: true });
  }) }));
  assert.equal((await timed.check()).status, 'error');
});

test('安装前发现缓存包被修改时回到重新下载状态，移除坏缓存', async t => {
  const updates = await fixture(t, { installer: () => { throw Object.assign(Error('更新包已变化，请重新下载'), { code: 'UPDATE_PACKAGE_INVALID' }); } });
  await updates.check(); await updates.download();
  await assert.rejects(updates.install(), /重新下载/);
  assert.equal(updates.state.status, 'download-error'); assert.equal(updates.downloaded, null);
  assert.deepEqual(await fs.readdir(updates.cacheDirectory), []);
});

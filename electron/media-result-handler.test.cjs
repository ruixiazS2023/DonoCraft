const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createMediaResultHandler } = require('./media-result-handler.cjs');
const { createMediaResultStore } = require('./media-result-store.cjs');
const { createMediaTransfer } = require('./media-transfer.cjs');
const { createMediaHostResolver } = require('./media-host-resolver.cjs');

async function context(t) {
  const rootPath = await fs.mkdtemp(path.join(os.tmpdir(), 'media-result-'));
  t.after(() => fs.rm(rootPath, { recursive: true, force: true }));
  const { initializeProject, openDatabase } = require('./project-store.cjs');
  const project = await initializeProject(path.join(rootPath, 'project'), { name: '媒体恢复核验' }), id = randomUUID();
  const db = openDatabase(project.rootPath), now = new Date().toISOString();
  try { db.prepare(`INSERT INTO generation_jobs (id,project_id,status,provider,model,idempotency_key,input_json,created_at,updated_at)
    VALUES (?,?,'running','fixture','fixture',?,'{}',?,?)`).run(id,project.id,randomUUID(),now,now); } finally { db.close(); }
  return { project, job: { id }, signal: new AbortController().signal, report: async () => {} };
}
const credentials = { apiKey: 'fixture-media-key', baseUrl: 'https://api.example/v1' };

test('同步媒体保存失败后重开只恢复已加密的原字节，不重新提交', async t => {
  const ctx = await context(t), bytes = Buffer.from('original-received-media');
  let submissions = 0;
  const first = createMediaResultHandler({ ...credentials, request: async () => { submissions++; return { bytes, extra: { usageCharacters: 8 } }; },
    save: async () => { throw Error('disk failure'); } });
  await assert.rejects(first.run({}, ctx), error => error.submissionUnknown && !error.retryable);
  const receipt = createMediaResultStore(credentials, ctx);
  assert.deepEqual((await receipt.read()).bytes, bytes);
  const files = await fs.readdir(path.join(ctx.project.rootPath, '.donocraft/media-results'));
  assert.ok(!(await fs.readFile(path.join(ctx.project.rootPath, '.donocraft/media-results', files[0]))).includes(bytes));
  const reopened = createMediaResultHandler({ ...credentials, request: async () => assert.fail('recovery resubmitted'),
    save: async value => { assert.deepEqual(value.bytes, bytes); return { artifactId: 'saved', ...value.extra }; } });
  assert.deepEqual(await reopened.reconcile({}, ctx), { artifactId: 'saved', usageCharacters: 8 });
  assert.equal(await receipt.read(), null);
  assert.equal(submissions, 1);
});

test('无恢复记录时拒绝重新提交，其他连接也无法解密结果', async t => {
  const ctx = await context(t);
  const handler = createMediaResultHandler({ ...credentials, request: async () => assert.fail('resubmitted'), save: async () => {} });
  await assert.rejects(handler.reconcile({}, ctx), /未保留原媒体结果/);
  await createMediaResultStore(credentials, ctx).write({ url: 'https://cdn.example/result?signature=private' });
  await assert.rejects(createMediaResultStore({ ...credentials, apiKey: 'different-key' }, ctx).read(), /不可读取/);
});

test('公共下载仅重试GET，跨主机跳转移除API凭据', async t => {
  const ctx = await context(t), calls = [];
  const transfer = createMediaTransfer({ resolveHost: async () => [{ address: '8.8.8.8' }], fetchImpl: async (url, init) => {
    calls.push({ url, init });
    if (calls.length === 1) return new Response(null, { status: 503 });
    if (url.includes('api.example')) return Response.redirect('https://new-cdn.example/result');
    return new Response('original-media');
  } });
  const bytes = await transfer.downloadBytes('https://api.example/content', { maxBytes: 100, signal: ctx.signal, authenticated: true,
    headers: { Authorization: 'Bearer fixture-key' } });
  assert.equal(bytes.toString(), 'original-media');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.init.method === 'GET'));
  assert.equal(calls[2].init.headers.Authorization, undefined);
});

test('任意新CDN的Fake-IP都需经公网DNS核实，真实私网不绕过', async () => {
  const calls = [];
  const resolver = createMediaHostResolver(async url => {
    calls.push(url);
    const query = new URL(url), type = query.searchParams.get('type');
    return Response.json({ Status: 0, Question: [{ name: 'new-cdn.example.' }], Answer: type === 'A' ? [{ type: 1, data: '8.8.8.8' }] : [] });
  }, async () => [{ address: '198.18.0.20', family: 4 }]);
  assert.deepEqual(await resolver('new-cdn.example'), [{ address: '8.8.8.8', family: 4 }]);
  assert.equal(calls.length, 2);
  const privateResolver = createMediaHostResolver(async () => assert.fail('private bypass'), async () => [{ address: '127.0.0.1' }]);
  assert.deepEqual(await privateResolver('private.example'), [{ address: '127.0.0.1' }]);
});


test('视频登记失败保留文件，下一次恢复不重复下载或生成', async t => {
  const ctx = await context(t), source = Buffer.from('cached-video');
  const { createVideoResultHandler } = require('./video-result-handler.cjs');
  let downloads = 0;
  const options = { ...credentials, provider: 'fixture-video', model: 'fixture',
    download: async (_, directory) => { downloads++; const file = path.join(directory, 'result.mp4'); await fs.writeFile(file, source); return file; } };
  const first = createVideoResultHandler({ ...options, registerArtifact: async () => { throw Object.assign(Error('disk'), { code: 'EACCES' }); } });
  await first.remember('remote-original', ctx);
  assert.equal(await first.taskId(ctx), 'remote-original');
  await assert.rejects(first.save('https://cdn.example/video', {}, ctx, { providerTaskId: 'remote-original' }), error => error.submissionUnknown && error.details.systemCode === 'EACCES');
  const reopened = createVideoResultHandler({ ...options, registerArtifact: async file => { assert.deepEqual(await fs.readFile(file), source); return { id: 'saved-video' }; } });
  assert.equal((await reopened.restore({}, ctx)).artifactId, 'saved-video');
  assert.equal(downloads, 1);
});

test('未知供应商服务码及请求ID保留，敏感错误正文不保留', () => {
  const { withResponseDetails } = require('./provider-response.cjs');
  const { GenerationProviderError } = require('./generation-provider.cjs');
  const error = withResponseDetails(new GenerationProviderError('service', '服务失败'), 500,
    { error: { code: 'FutureProvider.Unlisted42', message: 'Bearer must-never-be-persisted' }, request_id: 'trace-42' }, null, 'submit');
  assert.equal(error.details.supplierCode, 'FutureProvider.Unlisted42');
  assert.equal(error.details.requestId, 'trace-42');
  assert.equal(error.submissionUnknown, true);
  assert.ok(!JSON.stringify(error).includes('must-never'));
});

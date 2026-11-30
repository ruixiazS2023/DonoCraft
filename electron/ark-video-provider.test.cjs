const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createArkVideoProvider, isPrivateAddress, promptFor, assertPublicMediaUrl } = require("./ark-video-provider.cjs");

const jobId = "11111111-1111-4111-8111-111111111111";
const shotId = "22222222-2222-4222-8222-222222222222";
const versionId = "33333333-3333-4333-8333-333333333333";
const artifactId = "44444444-4444-4444-8444-444444444444";
const key = "ark-secret-key";
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypisom00000000")]);

function json(value, init = {}) {
  return new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", ...init.headers }, ...init });
}

async function fixture(t, fetchImpl, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "donocraft-ark-provider-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const reference = path.join(root, "reference.png");
  const referenceBytes = Buffer.from("trusted-reference");
  const referenceSha = createHash("sha256").update(referenceBytes).digest("hex");
  await fs.writeFile(reference, referenceBytes);
  const reports = [];
  const registrations = [];
  const provider = createArkVideoProvider({
    baseUrl: "https://ark.example/api/v3",
    apiKey: key,
    model: "ep-seedance-2",
    fetchImpl,
    readReference: async () => ({ file: reference, mimeType: "image/png", sizeBytes: referenceBytes.length, sha256: referenceSha }),
    readMediaInput: async () => ({ file: reference, mimeType: "image/png", sizeBytes: referenceBytes.length, sha256: referenceSha }),
    registerArtifact: async (file, options) => {
      registrations.push({ bytes: await fs.readFile(file), options });
      return { id: artifactId };
    },
    findArtifact: async () => null,
    resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
    sleep: async () => {},
    pollIntervalMs: 0,
    maxPollMs: 1000,
    ...overrides,
  });
  const input = {
    kind: "video", shot: "S01", shotId, script: "六月烈日下出现白霜", prompt: "固定机位，人物抬手",
    aspectRatio: "16:9", durationSeconds: 8, seed: 42,
    assetRefs: [{ assetId: "55555555-5555-4555-8555-555555555555", versionId, type: "character", name: "郭大石",
      version: 1, continuityNote: "深色圆领袍", locked: true,
      image: { format: "png", mimeType: "image/png", width: 10, height: 10, sizeBytes: referenceBytes.length, sha256: referenceSha } }],
  };
  const context = await require('./fixtures/provider-context.cjs').providerContext({ signal: new AbortController().signal, report: async (value) => reports.push(value),
    rootPath: root, job: { id: jobId, attempt: 1, model: "ep-seedance-2", providerJobId: null } }, t);
  return { provider, input, context, reports, registrations };
}

test("submits, polls, downloads and registers a real video without forwarding authorization to media hosts", async (t) => {
  const calls = [];
  let polls = 0;
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") return json({ id: "task-123", status: "queued" });
    if (url.includes("/task-123")) return json(++polls === 1
      ? { id: "task-123", status: "processing", progress: 35 }
      : { id: "task-123", status: "succeeded", content: { video_url: "https://media.example/result?signature=temporary" } });
    return new Response(mp4, { status: 200, headers: { "content-type": "video/mp4", "content-length": String(mp4.length) } });
  });
  const result = await state.provider.run(state.input, state.context);
  assert.deepEqual({ ...result, billing: undefined }, { state: "succeeded", providerTaskId: "task-123", artifactId, billing: undefined });
  assert.equal(result.billing.mode, 'unavailable');
  assert.equal(result.billing.amount, null);
  assert.equal(state.registrations.length, 1);
  assert.deepEqual(state.registrations[0].bytes, mp4);
  assert.equal(state.registrations[0].options.jobId, jobId);
  assert.equal(state.registrations[0].options.metadata.providerTaskId, "task-123");
  const submitted = JSON.parse(calls.find((call) => call.init.method === "POST").init.body);
  assert.equal(submitted.model, "ep-seedance-2");
  assert.equal(submitted.ratio, "16:9");
  assert.equal(submitted.duration, 8);
  assert.equal(submitted.resolution, '720p');
  assert.match(submitted.content[1].image_url.url, /^data:image\/png;base64,/);
  assert.equal(calls.filter((call) => call.url.startsWith("https://ark.example")).every((call) => call.init.headers.Authorization === `Bearer ${key}`), true);
  assert.equal(calls.filter((call) => call.url.startsWith("https://media.example")).every((call) => !call.init.headers.Authorization), true);
  assert.doesNotMatch(JSON.stringify(result), /secret|signature|video_url/i);
});

test('official usage is reported before download failure and changed budgets do not block retrieval', async t => {
  const model = 'doubao-seedance-2-0-260128';
  let posts = 0;
  const state = await fixture(t, async (url, init) => {
    if (init.method === 'POST') { posts++; return json({ id: 'usage-task', status: 'queued' }); }
    if (url.includes('/usage-task')) return json({ id: 'usage-task', status: 'succeeded', model, resolution: '720p',
      usage: { completion_tokens: 90000, total_tokens: 99999 }, content: { video_url: 'https://media.example/result' } });
    return new Response('', { status: 503 });
  }, { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model, billing: { maxAmount: 1 } });
  const input = { ...state.input, durationSeconds: 4, assetRefs: [] };
  state.context.job.model = model;
  await assert.rejects(state.provider.run(input, state.context), /超过单次预算/);
  assert.equal(posts, 0);
  state.context.job.providerJobId = 'usage-task';
  state.context.job.costEstimate = require('./video-pricing.cjs').estimateVideoCost({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model }, input);
  await assert.rejects(state.provider.reconcile(input, state.context));
  assert.equal(state.reports.find(report => report.billing)?.billing.amount, 4.14);
  assert.equal(posts, 0);
});

test('official video payload preserves explicit first and last frame roles', async t => {
  let body;
  const state = await fixture(t, async (url, init) => {
    if (init.method === 'POST') { body = JSON.parse(init.body); return json({ id: 'frames-task', status: 'queued' }); }
    if (url.includes('/frames-task')) return json({ id: 'frames-task', status: 'succeeded', content: { video_url: 'https://media.example/result' } });
    return new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
  });
  const first = { ...state.input.assetRefs[0], role: 'first_frame' };
  const last = { ...first, assetId: '66666666-6666-4666-8666-666666666666', versionId: '77777777-7777-4777-8777-777777777777', role: 'last_frame' };
  await state.provider.run({ ...state.input, assetRefs: [first, last] }, state.context);
  assert.deepEqual(body.content.slice(1).map(item => item.role), ['first_frame', 'last_frame']);
  assert.ok(body.content.slice(1).every(item => item.image_url.url.startsWith('data:image/png;base64,')));
});

test('SetLimitExceeded exposes the official account limit cause as a terminal quota error', async t => {
  const state = await fixture(t, async () => json({ id: 'limited-task', status: 'failed', error: { code: 'SetLimitExceeded', message: key } }));
  await assert.rejects(state.provider.run(state.input, state.context), error => {
    assert.equal(error.code, 'quota'); assert.equal(error.retryable, false); assert.equal(error.remoteTerminal, true);
    assert.match(error.message, /安全体验模式/); assert.ok(!error.message.includes(key)); return true;
  });
});

test('all media hosts require verified public addresses without provider-specific Fake-IP bypasses', async () => {
  for (const host of ['ark-acg-cn-beijing.tos-cn-beijing.volces.com', 'algeng-video-infer.oss-cn-shanghai.aliyuncs.com',
    'dashscope-a717.oss-accelerate.aliyuncs.com', 'new-cdn.example']) {
    for (const address of ['198.18.0.203', '127.0.0.1', '10.0.0.1', '169.254.169.254', '::ffff:7f00:1']) {
      await assert.rejects(assertPublicMediaUrl(`https://${host}/media`, async () => [{ address }]));
    }
    assert.equal((await assertPublicMediaUrl(`https://${host}/media`, async () => [{ address: '8.8.8.8' }])).hostname, host);
  }
});

test('reconciliation retrieves the same official video through a verified resolver, without forwarding keys or resubmitting', async t => {
  const calls = [];
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (url.includes('/tasks/')) return json({ id: 'fake-ip-task', status: 'succeeded', usage: { completion_tokens: 87300 },
      content: { video_url: 'https://ark-acg-cn-beijing.tos-cn-beijing.volces.com/video' } });
    return new Response(mp4, { headers: { 'content-type': 'video/mp4' } });
  }, { baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', resolveHost: async () => [{ address: '8.8.8.8' }] });
  state.context.job.providerJobId = 'fake-ip-task';
  const result = await state.provider.reconcile(state.input, state.context);
  assert.equal(result.artifactId, artifactId);
  assert.ok(calls.every(call => call.init.method === 'GET'));
  assert.equal(calls[1].init.headers.Authorization, undefined);
});

test("Guyscode Official V3 sends a first frame and downloads its private content redirect", async (t) => {
  const calls = [];
  let polls = 0;
  const remoteId = "seedance_test_123";
  const contentPath = `/api/v3/contents/generations/tasks/${remoteId}/content`;
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") return json({ id: remoteId, status: "queued" }, { status: 202 });
    if (url.endsWith(`/${remoteId}`)) return json(++polls === 1
      ? { id: remoteId, status: "running" }
      : { id: remoteId, status: "succeeded", content: { video_url: contentPath } });
    if (url.endsWith(contentPath)) return new Response(null, { status: 307,
      headers: { location: "https://media.example/video?signature=private" } });
    return new Response(mp4, { headers: { "content-type": "video/mp4" } });
  }, { baseUrl: "https://api.guyscode.com/api/v3", model: "doubao-seedance-2-0-260128" });
  state.context.job.model = "doubao-seedance-2-0-260128";
  assert.equal(state.provider.cancel, undefined);
  const input = { ...state.input, seed: null, assetRefs: [{ ...state.input.assetRefs[0], type: "reference" }] };
  const result = await state.provider.run(input, state.context);
  assert.equal(result.artifactId, artifactId);
  const submit = calls.find((call) => call.init.method === "POST");
  assert.equal(submit.url, "https://api.guyscode.com/api/v3/contents/generations/tasks");
  assert.equal(submit.init.headers["Idempotency-Key"], jobId);
  const body = JSON.parse(submit.init.body);
  assert.equal(body.model, "doubao-seedance-2-0-260128");
  assert.equal(body.content[1].role, "first_frame");
  assert.equal(body.seed, undefined);
  assert.equal(calls.find((call) => call.url.endsWith(contentPath)).init.headers.Authorization, `Bearer ${key}`);
  assert.equal(calls.find((call) => call.url.startsWith("https://media.example")).init.headers.Authorization, undefined);
  assert.deepEqual(state.registrations[0].bytes, mp4);
});

test("Guyscode Official V3 never forwards credentials through a private content redirect", async (t) => {
  const calls = [];
  const remoteId = "seedance_private_123";
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") return json({ id: remoteId, status: "succeeded",
      content: { video_url: `/api/v3/contents/generations/tasks/${remoteId}/content` } });
    return new Response(null, { status: 307, headers: { location: "http://127.0.0.1/private" } });
  }, { baseUrl: "https://api.guyscode.com/api/v3" });
  await assert.rejects(state.provider.run({ ...state.input, seed: null }, state.context), /公网校验/);
  assert.equal(calls.length, 2);
});

test("Guyscode Official V3 rejects a missing API version before sending assets", async (t) => {
  await assert.rejects(fixture(t, async () => json({}), { baseUrl: "https://api.guyscode.com" }),
    /\/api\/v3/);
});

test("Guyscode Official V3 rejects an unsupported seed before paid submission", async (t) => {
  let calls = 0;
  const state = await fixture(t, async () => { calls += 1; return json({}); }, { baseUrl: "https://api.guyscode.com/api/v3" });
  await assert.rejects(state.provider.run(state.input, state.context), /不支持固定随机种子/);
  assert.equal(calls, 0);
});

test("Guyscode stale upstream submission uncertainty remains recoverable without resubmitting", async (t) => {
  const methods = [];
  const remoteId = "seedance_unknown_123";
  const state = await fixture(t, async (_url, init) => {
    methods.push(init.method);
    return json({ id: remoteId, status: "running", updated_at: Math.floor(Date.now() / 1000) - 180,
      error: { code: "UPSTREAM_SUBMISSION_UNKNOWN", message: "video generation failed" } });
  }, { baseUrl: "https://api.guyscode.com/api/v3" });
  state.context.job.providerJobId = remoteId;
  await assert.rejects(state.provider.reconcile({ ...state.input, seed: null }, state.context), (error) =>
    error.code === "service" && error.retryable && !error.remoteTerminal && /请勿重复提交/.test(error.message));
  assert.deepEqual(methods, ["GET"]);
  assert.equal(state.reports.at(-1).providerJobId, remoteId);
});

test("Guyscode Seedance 2.5 treats a selected image as a reference, not a first frame", async (t) => {
  const calls = [];
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    return json({ id: "seedance_25", status: "failed" });
  }, { baseUrl: "https://api.guyscode.com/api/v3", model: "doubao-seedance-2-5-260628" });
  state.context.job.model = "doubao-seedance-2-5-260628";
  const input = { ...state.input, seed: null, assetRefs: [{ ...state.input.assetRefs[0], type: "reference" }] };
  await assert.rejects(state.provider.run(input, state.context), /视频生成失败/);
  const body = JSON.parse(calls.find((call) => call.init.method === "POST").init.body);
  assert.equal(body.content[1].role, "reference_image");
});

test("reconciles from a saved task id without submitting another paid request", async (t) => {
  const methods = [];
  const state = await fixture(t, async (url, init) => {
    methods.push(init.method);
    if (url.startsWith("https://ark.example")) return json({ id: "existing-task", status: "succeeded", video_url: "https://media.example/video" });
    return new Response(mp4, { headers: { "content-type": "video/mp4" } });
  });
  state.context.job.providerJobId = "existing-task";
  const result = await state.provider.reconcile(state.input, state.context);
  assert.equal(result.artifactId, artifactId);
  assert.deepEqual(methods, ["GET", "GET"]);
});

test("sends a hash-verified workflow image before continuity references", async (t) => {
  const calls = [];
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (init.method === "POST") return json({ id: "media-input", status: "succeeded", video_url: "https://media.example/video" });
    return new Response(mp4, { headers: { "content-type": "video/mp4" } });
  });
  const expected = await state.provider.run({ ...state.input, mediaInputs: [{
    sourceNodeId: "image-1", artifactId, jobId, kind: "image", mimeType: "image/png", width: 10, height: 10,
    sizeBytes: Buffer.from("trusted-reference").length,
    sha256: createHash("sha256").update(Buffer.from("trusted-reference")).digest("hex"),
    sourcePort: "image:out", targetPort: "video:in",
  }] }, state.context);
  assert.equal(expected.artifactId, artifactId);
  const submitted = JSON.parse(calls.find((call) => call.init.method === "POST").init.body);
  assert.equal(submitted.content.length, 3);
  assert.match(submitted.content[1].image_url.url, /^data:image\/png;base64,/);

  const changed = await fixture(t, async () => json({}), {
    readMediaInput: async () => ({ file: path.join(state.context.project.rootPath, "reference.png"), mimeType: "image/png", sizeBytes: 1, sha256: "b".repeat(64) }),
  });
  await assert.rejects(changed.provider.run({ ...state.input, mediaInputs: [{
    sourceNodeId: "image-1", artifactId, jobId, kind: "image", mimeType: "image/png", width: 10, height: 10,
    sizeBytes: 17, sha256: "a".repeat(64), sourcePort: "image:out", targetPort: "video:in",
  }] }, changed.context), /发生变化/);
});

test("returns an existing registered artifact before querying or downloading again", async (t) => {
  let calls = 0;
  const state = await fixture(t, async () => { calls += 1; return json({}); }, {
    findArtifact: async () => ({ id: artifactId }),
  });
  state.context.job.providerJobId = "existing-task";
  const result = await state.provider.reconcile(state.input, state.context);
  assert.equal(result.recovered, true);
  assert.equal(calls, 1); // Reconcile verifies the remote task once; finish avoids downloading it again.
});

test("classifies API authentication, rate limiting and service failures", async (t) => {
  for (const [status, code, retryable] of [[401, "auth", false], [403, "auth", false], [429, "rate_limit", true], [503, "service", false]]) {
    const state = await fixture(t, async () => json({ error: "hidden" }, { status }));
    await assert.rejects(state.provider.run(state.input, state.context), (error) => error.code === code && error.retryable === retryable && error.submissionUnknown === (status === 503));
  }
});

test('excess reference images are rejected before sending instead of silently dropping inputs', async t => {
  const state = await fixture(t, async () => assert.fail('must not send'));
  const input = { ...state.input, assetRefs: Array.from({ length: 5 }, () => state.input.assetRefs[0]) };
  await assert.rejects(state.provider.run(input, state.context), /参考素材数量/);
});

test("rejects oversized API responses, private media addresses and oversized downloads", async (t) => {
  const oversizedJson = await fixture(t, async () => new Response("{}", { headers: { "content-length": String(3 * 1024 * 1024) } }));
  await assert.rejects(oversizedJson.provider.run(oversizedJson.input, oversizedJson.context), /大小限制/);

  const privateMedia = await fixture(t, async (url, init) => init.method === "POST"
    ? json({ id: "private-task", status: "succeeded", video_url: "https://127.0.0.1/internal.mp4" })
    : new Response(mp4));
  await assert.rejects(privateMedia.provider.run(privateMedia.input, privateMedia.context), /公网校验/);

  const oversizedVideo = await fixture(t, async (url, init) => init.method === "POST"
    ? json({ id: "large-task", status: "succeeded", video_url: "https://media.example/large.mp4" })
    : new Response(mp4, { headers: { "content-type": "video/mp4", "content-length": String(mp4.length) } }), { maxVideoBytes: 8 });
  await assert.rejects(oversizedVideo.provider.run(oversizedVideo.input, oversizedVideo.context), (error) => error.code === "storage");
});

test("validates every redirect and supports explicit remote cancellation", async (t) => {
  const calls = [];
  const state = await fixture(t, async (url, init) => {
    calls.push({ url, init });
    if (init.method === "DELETE") return new Response(null, { status: 204 });
    if (init.method === "POST") return json({ id: "redirect-task", status: "succeeded", video_url: "https://media.example/redirect" });
    return new Response(null, { status: 302, headers: { location: "http://127.0.0.1/private" } });
  });
  await assert.rejects(state.provider.run(state.input, state.context), /不能降级为非HTTPS/);
  state.context.job.providerJobId = "redirect-task";
  assert.deepEqual(await state.provider.cancel(state.input, state.context), { cancelled: true });
  assert.equal(calls.find((call) => call.init.method === "DELETE").init.headers.Authorization, `Bearer ${key}`);
  assert.equal(calls.find((call) => call.url.startsWith("https://media.example")).init.headers.Authorization, undefined);
});

test("detects private IPv4 and IPv6 ranges", () => {
  for (const address of ["127.0.0.1", "10.2.3.4", "172.16.0.1", "192.168.1.1", "169.254.169.254", "::1", "fd00::1", "fe80::1"]) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  assert.equal(isPrivateAddress("93.184.216.34"), false);
  assert.equal(isPrivateAddress("2606:2800:220:1:248:1893:25c8:1946"), false);
});

test("includes bounded continuity and revision instructions in the video prompt", () => {
  const value = promptFor({ prompt: "固定机位", script: "", changeNote: "推进慢一点", assetRefs: [
    { type: "character", name: "主角", version: 2, continuityNote: "保持蓝色外套" },
  ] });
  assert.match(value, /固定机位/);
  assert.match(value, /连续性要求/);
  assert.match(value, /保持蓝色外套/);
  assert.match(value, /修改要求：\n推进慢一点/);
});

test('未开通模型错误提示开通服务，不误报普通生成参数错误',async t=>{
 const f=await fixture(t,async()=>json({error:{code:'ModelNotOpen',message:'private account detail'}},{status:404}));
 await assert.rejects(()=>f.provider.run(f.input,f.context),error=>error.code==='auth'&&/开通/.test(error.message)&&!error.message.includes('private'));
});

test('Seedance2.5编辑遵循官方duration=-1与adaptive，首尾帧同样adaptive，恢复只查同一任务', async t => {
  const bodies = [], model = 'doubao-seedance-2-5-260628';
  const videoReference = { artifactId, mimeType:'video/mp4', width:1280, height:720, duration:24, sizeBytes:10, sha256:'a'.repeat(64) };
  let uploads = 0;
  const state = await fixture(t, async (url, init) => {
    if (init.method === 'POST') { bodies.push(JSON.parse(init.body)); return json({id:'edit-25',status:'queued'}); }
    if (url.includes('/edit-25')) return json({id:'edit-25',status:'succeeded',content:{video_url:'https://media.example/result'}});
    return new Response(mp4,{headers:{'Content-Type':'video/mp4'}});
  }, { model, readVideoReference:async()=>({...videoReference,file:'unused'}),uploadVideoReference:async()=>{uploads++;return 'https://media.example/source';} });
  state.context.job.model=model;
  const input={...state.input,model,assetRefs:[],videoReference,videoInputMode:'video',durationSeconds:24};
  await state.provider.run(input,state.context);
  assert.equal(bodies[0].duration,-1); assert.equal(bodies[0].ratio,'adaptive'); assert.equal(bodies[0].omni_reference_task_type,'edit');
  assert.equal(input.durationSeconds,24);assert.equal(state.provider.estimateCost(input).mode,'unknown');
  state.context.job.providerJobId='edit-25';await state.provider.reconcile(input,state.context);
  assert.equal(bodies.length,1);assert.equal(uploads,1);
  await state.provider.run({...state.input,model,assetRefs:[{...state.input.assetRefs[0],role:'first_frame'}],durationSeconds:30},state.context);
  assert.equal(bodies[1].ratio,'adaptive');assert.equal(bodies[1].duration,30);assert.equal(bodies[1].omni_reference_task_type,undefined);
  await state.provider.run({...input,videoTaskType:'reference',aspectRatio:'4:3',durationSeconds:12},state.context);
  assert.equal(bodies[2].omni_reference_task_type,'reference');assert.equal(bodies[2].ratio,'4:3');assert.equal(bodies[2].duration,12);
  await state.provider.run({...input,videoTaskType:'extend',durationSeconds:30},state.context);
  assert.equal(bodies[3].omni_reference_task_type,'extend');assert.equal(bodies[3].ratio,'adaptive');assert.equal(bodies[3].duration,30);
});

test('Seedance多视频与WAV/MP3声音参考按顺序发送，冻结变化和不支持组合在付费前拒绝，恢复不重传', async t => {
  const model='doubao-seedance-2-0-260128', root=await fs.mkdtemp(path.join(os.tmpdir(),'ark-audio-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('frozen-audio'),audioFile=path.join(root,'voice.wav');await fs.writeFile(audioFile,bytes);
  const audio={artifactId:'88888888-8888-4888-8888-888888888888',jobId:null,name:'节奏',mimeType:'audio/wav',duration:2,sizeBytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  const secondAudio={...audio,artifactId:'99999999-9999-4999-8999-999999999999',mimeType:'audio/mpeg'};
  const video={artifactId,mimeType:'video/mp4',width:1280,height:720,duration:2,sizeBytes:10,sha256:'a'.repeat(64)}, second={...video,artifactId:versionId};
  let body,posts=0,uploads=0;
  const state=await fixture(t,async(url,init)=>{if(init.method==='POST'){posts++;body=JSON.parse(init.body);return json({id:'omni',status:'queued'});}if(url.includes('/omni'))return json({id:'omni',status:'succeeded',content:{video_url:'https://media.example/result'}});return new Response(mp4,{headers:{'Content-Type':'video/mp4'}});},{model,readAudioReference:async id=>({...([audio,secondAudio].find(ref=>ref.artifactId===id)),file:audioFile}),readVideoReference:async id=>({...([video,second].find(ref=>ref.artifactId===id)),file:'unused'}),uploadVideoReference:async ref=>{uploads++;return `https://media.example/${ref.artifactId}`;}});
  state.context.job.model=model;
  const input={...state.input,model,seed:null,videoReference:video,additionalVideoReferences:[second],audioReference:audio,additionalAudioReferences:[secondAudio],generateAudio:false};
  await state.provider.run(input,state.context);
  assert.equal(body.content.filter(ref=>ref.type==='video_url').length,2);assert.equal(body.content.filter(ref=>ref.type==='audio_url').length,2);assert.equal(body.generate_audio,false);
  assert.match(body.content.find(ref=>ref.type==='audio_url').audio_url.url,/^data:audio\/wav;base64,/);
  state.context.job.providerJobId='omni';await state.provider.reconcile(input,state.context);assert.equal(posts,1);assert.equal(uploads,2);
  await fs.writeFile(audioFile,'changed');await assert.rejects(state.provider.run(input,state.context),/声音参考/);assert.equal(posts,1);assert.equal(uploads,2);
  await assert.rejects(state.provider.run({...input,assetRefs:[{...state.input.assetRefs[0],role:'first_frame'}]},state.context),/混用/);
});

test('Ark submission rejection preserves safe HTTP/code/request diagnostics without raw provider messages or secrets', async t => {
  const requestId = '20261017013500123456789abcdef0123456789';
  const cases = [
    ['InputImageSensitiveContentDetected.PrivacyInformation', 'input', /真人人脸/],
    ['InputImageSensitiveContentDetected', 'input', /参考图片未通过内容审核/],
    ['InvalidParameter.TaskTypeMismatch', 'input', /任务类型/],
    ['InvalidParameter', 'input', /参数/],
    ['ModelNotOpen', 'auth', /尚未开通/],
    ['SetLimitExceeded', 'quota', /使用限额/],
  ];
  for (const [code, category, message] of cases) {
    let calls = 0;
    const f = await fixture(t, async () => { calls++;return json({ error: { code, param: 'resolution', message: `${key} https://media.example/?signature=private data:image/png;base64,private` } }, { status: 400, headers: { 'x-tt-logid': requestId } }); });
    await assert.rejects(f.provider.run(f.input, f.context), error => {
      assert.equal(error.code, category);assert.equal(error.retryable, false);assert.equal(error.remoteTerminal, true);
      assert.match(error.message, message);assert.ok(error.message.includes(code));assert.ok(error.message.includes(requestId));assert.ok(error.message.includes('HTTP 400'));
      assert.equal(error.message.includes(key), false);assert.equal(/private|base64|media.example/.test(error.message), false);return true;
    });
    assert.equal(calls, 1);
  }
});

test('Ark unknown and malformed rejections expose HTTP status, not arbitrary code, parameter or request IDs', async t => {
  for (const payload of [{ error: { code: key, param: key, message: key }, request_id: key }, null]) {
    const f = await fixture(t, async () => json(payload, { status: 422, headers: { 'x-request-id': key } }));
    await assert.rejects(f.provider.run(f.input, f.context), error => error.code === 'input' && /HTTP 422/.test(error.message) && !error.message.includes(key));
  }
});

test('Ark asynchronous content rejection is terminal and actionable instead of retrying unchanged input', async t => {
  let calls = 0;
  const f = await fixture(t, async (_url, options) => { calls++;return options.method === 'POST'
    ? json({ id: 'face-task', status: 'queued' })
    : json({ id: 'face-task', status: 'failed', error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: key } }); });
  await assert.rejects(f.provider.run(f.input, f.context), error => error.code === 'input' && !error.retryable && error.remoteTerminal && /真人人脸/.test(error.message) && !error.message.includes(key));
  assert.equal(calls, 2);
});

test('Ark real HTTP 400 content rejection survives the native request path and never polls or retries', async t => {
  const http = require('node:http');let posts = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];for await (const bytes of req) chunks.push(bytes);
    assert.equal(req.url, '/api/v3/contents/generations/tasks');assert.equal(req.method, 'POST');posts++;
    const body = JSON.parse(Buffer.concat(chunks));assert.equal(body.model, 'ep-seedance-2');assert.equal(body.content[1].type, 'image_url');
    res.writeHead(400, { 'Content-Type': 'application/json', 'x-tt-logid': '20261017013500123456789abcdef0123456789' });
    res.end(JSON.stringify({ error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'private upstream details' } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const f = await fixture(t, fetch, { baseUrl: `http://127.0.0.1:${server.address().port}/api/v3` });
  await assert.rejects(f.provider.run(f.input, f.context), error => error.code === 'input' && /PrivacyInformation/.test(error.message) && /HTTP 400/.test(error.message) && !error.message.includes('private'));
  assert.equal(posts, 1);assert.deepEqual(f.registrations, []);
});

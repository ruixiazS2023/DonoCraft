const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { createMiniMaxVideoProvider } = require('./minimax-video-provider.cjs');
const { createMiniMaxAudioProvider } = require('./minimax-audio-provider.cjs');
const { assertSafeResult } = require('./generation-provider.cjs');
const { initializeProject, createShot, saveWorkflow } = require('./project-store.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { saveVoice, listVoices, audioReferenceSnapshot } = require('./audio-library.cjs');
const { runTool } = require('./media-library.cjs');
const { candidateProviderInfo } = require('../shared/creation-options.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { AudioArtifactLibrary } = require('./audio-library.cjs');
const ok = value => Response.json({ ...value, base_resp: { status_code: 0, status_msg: 'success' } });
const model = 'MiniMax-Hailuo-2.3';
const input = fields => ({ kind: 'video', shot: 'S01', shotId: randomUUID(), script: '场景', prompt: '一片平静的海面',
  model, aspectRatio: '16:9', durationSeconds: 6, seed: null, assetRefs: [], mediaInputs: [], ...fields });
const context = fields => require('./fixtures/provider-context.cjs').providerContext({ job: { model }, ...fields });
const mp4 = Buffer.from([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50, 0, 0, 0, 0]);
const options = fields => ({ baseUrl: 'https://api.minimax.cn/v1', apiKey: 'test-minimax-secret', model,
  resolveHost: async () => [{ address: '8.8.8.8' }], sleep: async () => {}, ...fields });

function h3Mock(requests, status = 'succeeded') {
  return async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/v2/video_generation') && init.method === 'POST') return Response.json({ task_id: '987654321012345678' });
    if (url.includes('/v2/query/video_generation/')) return Response.json({ task: { id: '987654321012345678', status, content: { url: 'https://media.minimax.example/h3.mp4' } } });
    return new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
  };
}

test('MiniMax H3 submits the V2 multimodal task and downloads the generated video', async () => {
  const requests = [];
  const provider = createMiniMaxVideoProvider(options({ model: 'MiniMax-H3', fetchImpl: h3Mock(requests), registerArtifact: async file => {
    assert.deepEqual(await fs.readFile(file), mp4);
    return { id: 'h3-artifact' };
  } }));
  const result = await provider.run(input({ model: 'MiniMax-H3', durationSeconds: 5, resolution: '2k', prompt: '警长在雾中说：别跟丢。' }), await context({ job: { id: randomUUID(), model: 'MiniMax-H3' } }));
  assert.equal(result.artifactId, 'h3-artifact');
  assert.equal(requests.filter(req => req.init.method === 'POST').length, 1);
  assert.deepEqual(JSON.parse(requests[0].init.body), { model: 'MiniMax-H3', content: [{ type: 'text', text: '警长在雾中说：别跟丢。' }], duration: 5, resolution: '2K', ratio: '16:9' });
});

test('H3 Max sends checked local image and voice references, rejects mixed modes and changed files before POST', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'h3-ref-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const imageBytes = Buffer.from('image-reference'), audioBytes = Buffer.from('audio-reference');
  const imageFile = path.join(root, 'image.png'), audioFile = path.join(root, 'audio.mp3');
  await fs.writeFile(imageFile, imageBytes); await fs.writeFile(audioFile, audioBytes);
  const image = { mimeType: 'image/png', width: 1024, height: 576, sizeBytes: imageBytes.length, sha256: createHash('sha256').update(imageBytes).digest('hex') };
  const audioReference = { jobId: randomUUID(), artifactId: randomUUID(), name: '警长', mimeType: 'audio/mpeg', duration: 3,
    sizeBytes: audioBytes.length, sha256: createHash('sha256').update(audioBytes).digest('hex') };
  const requests = [], h3Model = 'MiniMax-H3-Max';
  const provider = createMiniMaxVideoProvider(options({ model: h3Model, fetchImpl: h3Mock(requests),
    readReference: async () => ({ ...image, file: imageFile }), readAudioReference: async () => ({ ...audioReference, file: audioFile }), registerArtifact: async () => ({ id: 'video' }) }));
  const value = input({ model: h3Model, resolution: '480p', assetRefs: [{ versionId: randomUUID(), name: '警长', type: 'character', version: 1, image, role: 'reference_image' }], audioReference });
  await provider.run(value, await context({ job: { id: randomUUID(), model: h3Model } }));
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.content[1].role, 'reference_image');
  assert.equal(body.content[2].role, 'reference_audio');
  assert.equal(body.content[2].audio_url.url, `data:audio/mp3;base64,${audioBytes.toString('base64')}`);
  assert.deepEqual(body.extra, { prompt_expansion_mode: 'disabled' });
  assert.equal(body.resolution, '480P');
  assert.throws(() => provider.estimateCost({ ...value, assetRefs: [{ ...value.assetRefs[0], role: 'first_frame' }] }), /不能.*混用/);
  assert.throws(() => provider.estimateCost({ ...value, durationSeconds: 4 }), /5–15/);
  assert.throws(() => provider.estimateCost({ ...value, resolution: '2k' }), /480p/);
  requests.length = 0;
  await fs.writeFile(audioFile, Buffer.from('wrong-reference'));
  await assert.rejects(provider.run(value, await context({ job: { id: randomUUID(), model: h3Model } })), /声音参考已失效或变化/);
  assert.equal(requests.length, 0);
});

test('H3 recovery uses the saved V2 task even after the configured default changes', async () => {
  const requests = [];
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: h3Mock(requests), registerArtifact: async () => ({ id: 'recovered' }) }));
  await provider.reconcile(input({ model: 'MiniMax-H3' }), await context({ job: { id: randomUUID(), model: 'MiniMax-H3', providerJobId: '987654321012345678' } }));
  assert.match(requests[0].url, /\/v2\/query\/video_generation\//);
  assert.equal(requests.some(req => req.init.method === 'POST'), false);
  for (const status of ['failed', 'cancelled']) {
    const terminal = createMiniMaxVideoProvider(options({ model: 'MiniMax-H3', fetchImpl: h3Mock([], status) }));
    await assert.rejects(terminal.reconcile(input(), await context({ job: { id: randomUUID(), model: 'MiniMax-H3', providerJobId: '987654321012345678' } })), error => error.remoteTerminal === true);
  }
});

test('H3 HTTP errors are classified without leaking secrets and mismatched query IDs stay recoverable', async () => {
  for (const [status, code] of [[401, 'auth'], [402, 'quota'], [422, 'input'], [429, 'rate_limit']]) {
    const requests = [];
    const provider = createMiniMaxVideoProvider(options({ model: 'MiniMax-H3', fetchImpl: async (url, init) => {
      requests.push({ url, init });
      return Response.json({ type: 'error', error: { message: 'Bearer test-minimax-secret' } }, { status });
    } }));
    await assert.rejects(provider.run(input({ model: 'MiniMax-H3' }), await context({ job: { id: randomUUID(), model: 'MiniMax-H3' } })), error => error.code === code && !error.message.includes('secret'));
    assert.equal(requests.length, 1);
  }
  const mismatch = createMiniMaxVideoProvider(options({ model: 'MiniMax-H3', fetchImpl: h3Mock([]) }));
  await assert.rejects(mismatch.reconcile(input(), await context({ job: { id: randomUUID(), model: 'MiniMax-H3', providerJobId: '123' } })), error => !error.remoteTerminal && /不匹配/.test(error.message));
});

function videoMock(requests, statuses = ['Preparing', 'Queueing', 'Processing', 'Success']) {
  return async (url, init) => {
    requests.push({ url, init });
    if (url.endsWith('/video_generation') && init.method === 'POST') return ok({ task_id: '123456789012345678' });
    if (url.includes('/query/')) return ok({ task_id: '123456789012345678', status: statuses.shift() || 'Success', file_id: '234567890123456789' });
    if (url.includes('/files/')) return ok({ file: { download_url: 'https://media.minimax.example/video.mp4?signature=temporary-secret' } });
    return new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
  };
}

test('MiniMax text video submits once, polls, retrieves and saves locally without persisting keys or download URLs', async () => {
  const requests = [], updates = [];
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: videoMock(requests), registerArtifact: async (file, metadata) => {
    assert.deepEqual(await fs.readFile(file), mp4);
    assert.equal(metadata.metadata.provider, 'minimax-video');
    return { id: 'artifact-local' };
  } }));
  const result = await provider.run(input(), await context({ report: async value => updates.push(value) }));
  assert.equal(result.artifactId, 'artifact-local');
  assertSafeResult(result);
  assert.doesNotMatch(JSON.stringify([result, updates]), /test-minimax-secret|temporary-secret|download_url/);
  assert.equal(requests.filter(req => req.init.method === 'POST').length, 1);
  assert.deepEqual(JSON.parse(requests[0].init.body), { model, prompt: '一片平静的海面', prompt_optimizer: false, duration: 6, resolution: '768P' });
  assert.equal(requests.at(-1).init.headers.Authorization, undefined);
  assert.match(requests.find(req => req.url.includes('/files/')).url, /234567890123456789$/);
  assert.deepEqual(updates.map(item => item.providerStatus), ['Preparing', 'Preparing', 'Queueing', 'Processing', 'Success']);
});

test('MiniMax first/last frames use local data URLs with explicit roles and no object storage', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-ref-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('reference-bytes'), file = path.join(root, 'image.png');
  await fs.writeFile(file, bytes);
  const image = { mimeType: 'image/png', width: 1024, height: 576, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  const ref = role => ({ assetId: randomUUID(), versionId: randomUUID(), name: role, type: 'reference', version: 1, image, role });
  const requests = [];
  const provider = createMiniMaxVideoProvider(options({ model: 'MiniMax-Hailuo-02', fetchImpl: videoMock(requests),
    readReference: async () => ({ ...image, file }), registerArtifact: async () => ({ id: 'video' }) }));
  await provider.run(input({ model: 'MiniMax-Hailuo-02', assetRefs: [ref('first_frame'), ref('last_frame')] }), await context({ job: { id: randomUUID(), model: 'MiniMax-Hailuo-02' } }));
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.first_frame_image, `data:image/png;base64,${bytes.toString('base64')}`);
  assert.equal(body.last_frame_image, body.first_frame_image);
});

test('MiniMax rejects unsupported specifications and references before any request', () => {
  let requests = 0;
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: async () => { requests++; }, registerArtifact: async () => {} }));
  const invalid = [{ durationSeconds: 4 }, { durationSeconds: 10, resolution: '1080p' }, { seed: 1 }, { resolution: '720p' },
    { model: 'MiniMax-Hailuo-2.3-Fast' }, { aspectRatio: '9:16' }, { prompt: 'a'.repeat(2001) },
    { assetRefs: [{ role: 'reference_image', image: {} }] }, { assetRefs: [{ role: 'last_frame', image: {} }] }];
  for (const fields of invalid) assert.throws(() => provider.estimateCost(input(fields)));
  assert.equal(requests, 0);
});

test('MiniMax estimates custom per-task costs only for matching duration, applies candidate and unknown-price budget limits', () => {
  const provider = createMiniMaxVideoProvider(options({ billing: { resolution: '768p', mode: 'manual', model, unit: 'task', unitPrice: 2,
    durationSeconds: 6, currency: 'CNY', maxAmount: 3 } }));
  assert.equal(provider.estimateCost(input()).amount, 2);
  assert.equal(provider.estimateCost(input()).details.reason, undefined);
  const queue = { info: (_kind, value) => ({ cost: provider.estimateCost(value) }) };
  const total = candidateProviderInfo(queue, 'video', input(), 2).cost;
  assert.equal(total.amount, 4);
  assert.equal(total.details.blocked, true);
  const mismatch = provider.estimateCost(input({ durationSeconds: 10 }));
  assert.equal(mismatch.mode, 'unknown');
  assert.equal(mismatch.details.blocked, true);
});

test('MiniMax reconciliation queries the saved task and downloads without creating another video', async () => {
  const requests = [];
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: videoMock(requests, ['Success']), registerArtifact: async () => ({ id: 'recovered-video' }) }));
  const result = await provider.reconcile(input(), await context({ job: { id: randomUUID(), model, providerJobId: '123456789012345678' } }));
  assert.equal(result.artifactId, 'recovered-video');
  assert.equal(requests.some(req => req.init.method === 'POST'), false);
});

test('MiniMax API errors do not expose response secrets and query failures keep the remote task recoverable', async () => {
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: async () => Response.json({ base_resp: { status_code: 1004, status_msg: 'Bearer test-minimax-secret' } }) }));
  await assert.rejects(provider.run(input(), await context()), error => error.code === 'auth' && error.remoteTerminal && !error.message.includes('secret'));
  const queryProvider = createMiniMaxVideoProvider(options({ fetchImpl: async () => Response.json({ base_resp: { status_code: 1013, status_msg: 'upstream service failure' } }) }));
  await assert.rejects(queryProvider.reconcile(input(), await context({ job: { id: randomUUID(), providerJobId: '123' } })), error => !error.remoteTerminal && error.retryable);
});

test('MiniMax refuses private video download addresses without sending API credentials to media hosts', async () => {
  const requests = [];
  const fetchImpl = videoMock(requests, ['Success']);
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: async (url, init) => url.includes('/files/')
    ? ok({ file: { download_url: 'https://127.0.0.1/private.mp4' } }) : fetchImpl(url, init), registerArtifact: async () => assert.fail('unexpected artifact') }));
  await assert.rejects(provider.run(input(), await context()), /公网校验/);
  assert.equal(requests.length, 2);
});

test('MiniMax audio uses a frozen voice, decodes hex MP3 and cleans the temporary file', async () => {
  const requests = [], bytes = Buffer.from('ID3-fixture-mp3');
  let savedFile;
  const provider = createMiniMaxAudioProvider(options({ model: 'speech-2.8-hd', fetchImpl: async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    return ok({ data: { status: 2, audio: bytes.toString('hex') }, extra_info: { usage_characters: 8 } });
  }, registerArtifact: async file => { savedFile = file; assert.deepEqual(await fs.readFile(file), bytes); return { id: 'speech', duration: 2 }; } }));
  const voice = { id: randomUUID(), name: '旁白', provider: 'minimax', voiceId: 'Chinese (Mandarin)_Lyrical_Voice', characterId: null, revision: 2 };
  const result = await provider.run({ kind: 'audio', prompt: '你好，欢迎回来。', voice, shotId: randomUUID() }, await context({ job: { id: randomUUID(), model: 'speech-2.8-hd' } }));
  assert.equal(requests[0].url, 'https://api.minimax.cn/v1/t2a_v2');
  assert.equal(requests[0].body.voice_setting.voice_id, voice.voiceId);
  assert.equal(requests[0].body.output_format, 'hex');
  assert.equal(requests[0].body.stream, false);
  assert.equal(result.voiceRevision, 2);
  assert.equal(result.usageCharacters, 8);
  assertSafeResult(result);
  await assert.rejects(fs.stat(savedFile), { code: 'ENOENT' });
});

test('MiniMax audio rejects provider mismatches, malformed hex and business failures', async () => {
  let requests = 0, artifacts = 0;
  const voice = { id: randomUUID(), name: '旁白', provider: 'minimax', voiceId: 'male-qn-qingse', revision: 1 };
  const provider = createMiniMaxAudioProvider(options({ model: 'speech-2.8-hd', fetchImpl: async () => { requests++; return ok({ data: { status: 2, audio: 'abc' } }); },
    registerArtifact: async () => { artifacts++; } }));
  assert.throws(() => provider.estimateCost({ prompt: '你好', voice: { ...voice, provider: 'elevenlabs' } }), /MiniMax 固定音色/);
  assert.equal(requests, 0);
  await assert.rejects(provider.run({ prompt: '你好', voice }, await context({ job: { id: randomUUID(), model: 'speech-2.8-hd' } })), /完整 MP3/);
  assert.equal(artifacts, 0);
});

test('MiniMax voices survive reopening and editing the provider updates the stored snapshot', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-voice-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const voice = saveVoice(project, { provider: 'elevenlabs', name: '旁白', voiceId: 'voice_old', characterId: null });
  const updated = saveVoice(project, { ...voice, provider: 'minimax', voiceId: 'Chinese (Mandarin)_Lyrical_Voice' });
  assert.equal(listVoices(project)[0].provider, 'minimax');
  assert.equal(updated.revision, 2);
});

test('MiniMax submission network failure cannot silently retry a paid task', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-queue-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root), shot = createShot(project, { title: '海面' });
  let requests = 0;
  const provider = createMiniMaxVideoProvider(options({ fetchImpl: async () => { requests++; throw Error('network timeout'); } }));
  const queue = new JobQueue(project, { providers: [provider] });
  t.after(() => queue.stop());
  const job = queue.enqueueDetailed(input({ shotId: shot.id, shot: shot.shotNumber }));
  for (let i = 0; i < 100 && queue.list()[0].status !== 'reconciling'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(queue.list()[0].status, 'reconciling');
  assert.equal(queue.settings().reserved.unknownCount, 0);
  assert.deepEqual(queue.settings().reserved.amounts, [{ currency: 'CNY', amount: 2 }]);
  assert.equal(queue.list()[0].retryable, false);
  assert.throws(() => queue.retry(job.id), /重试/);
  assert.equal(requests, 1);
});

test('MiniMax fixed voice flows through canvas confirmation, real MP3 registration, adoption and local preview', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minimax-audio-flow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root), shot = createShot(project, { title: '欢迎回家' });
  const voice = saveVoice(project, { name: '旁白', provider: 'minimax', voiceId: 'male-qn-qingse', characterId: null });
  const file = path.join(root, 'h3-reference.mp3');
  await runTool('ffmpeg', ['-y', '-stream_loop', '14', '-i', path.join(__dirname, 'fixtures/dubbing.mp3'), '-t', '3', '-c:a', 'copy', file]);
  const library = new AudioArtifactLibrary(project), bytes = await fs.readFile(file);
  let posts = 0;
  const provider = createMiniMaxAudioProvider(options({ model: 'speech-2.8-hd', fetchImpl: async () => { posts++; return ok({ data: { audio: bytes.toString('hex'), status: 2 } }); },
    registerArtifact: (file, opts) => library.register(file, opts), findArtifact: id => library.find(id) }));
  const video = createMiniMaxVideoProvider(options({ model: 'MiniMax-H3', fetchImpl: h3Mock([]), registerArtifact: async () => ({ id: randomUUID() }) }));
  const queue = new JobQueue(project, { providers: [provider, video] }), runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  t.after(() => { runner.stop(); queue.stop(); });
  const configId = `${shot.id}:audio`;
  writeWorkspace(project, { ...readWorkspace(project), configs: { [configId]: { id: configId, shotId: shot.id, kind: 'audio',
    name: '旁白', prompt: '欢迎回家。', model: '', aspectRatio: '16:9', durationSeconds: 6, seed: '', parentJobId: null, changeNote: '', revision: 0, voiceProfileId: voice.id } } });
  saveWorkflow(project, { nodes: [{ id: 'audio-node', type: 'media', shotId: shot.id, position: { x: 0, y: 0 },
    data: { kind: 'audio', kindLabel: '台词配音', label: '旁白', configId, meta: '', status: '待运行', tone: 'amber' } }], edges: [] });
  const preview = runner.preview({ scope: 'node', nodeId: 'audio-node' });
  assert.equal(posts, 0);
  const run = runner.create({ scope: 'node', nodeId: 'audio-node', confirmedGenerations: 1, fingerprint: preview.fingerprint });
  for (let i = 0; i < 300 && runner.get(run.id).status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(runner.get(run.id).status, 'succeeded');
  const job = queue.list()[0];
  queue.select(job.id);
  const artifact = library.find(job.id);
  assert.ok(artifact.duration > 0);
  assert.deepEqual(await fs.readFile(await library.preview(artifact.id)), bytes);
  assert.equal(queue.input(job.id).voice.provider, 'minimax');
  assert.equal(posts, 1);
  const snapshot = audioReferenceSnapshot(project, artifact.id);
  assert.equal(snapshot.name, '旁白');
  const videoId = `${shot.id}:video`, workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, configs: { ...workspace.configs, [videoId]: { ...workspace.configs[configId], id: videoId, kind: 'video', voiceProfileId: null,
    prompt: '警长说：欢迎回家。', referenceAudioArtifactId: artifact.id } } });
  saveWorkflow(project, { nodes: [{ id: 'video-node', type: 'media', shotId: shot.id, position: { x: 0, y: 0 },
    data: { kind: 'video', kindLabel: '视频', label: '警长视频', configId: videoId, meta: '', status: '待运行', tone: 'amber' } }], edges: [] });
  const videoPreview = runner.preview({ scope: 'node', nodeId: 'video-node' });
  const frozen = videoPreview.inputs.get('video-node');
  assert.deepEqual(frozen.audioReference, snapshot);
  assert.throws(() => queue.enqueueDetailed({ ...frozen, audioReference: { ...snapshot, name: '替换素材' } }), /声音参考已变化/);
  const videoJob = queue.enqueueDetailed(frozen);
  const reopenedQueue = new JobQueue(project, { providers: [provider, video] });
  assert.deepEqual(reopenedQueue.input(videoJob.id).audioReference, snapshot);
  reopenedQueue.stop();
  assert.equal(readWorkspace(project).configs[videoId].referenceAudioArtifactId, artifact.id);
  assert.throws(() => audioReferenceSnapshot(project, randomUUID()), /当前项目/);
  const edited = readWorkspace(project);
  writeWorkspace(project, { ...edited, configs: { ...edited.configs, [videoId]: { ...edited.configs[videoId], referenceAudioArtifactId: null, revision: 1 } } });
  assert.throws(() => runner.create({ scope: 'node', nodeId: 'video-node', confirmedGenerations: 1, fingerprint: videoPreview.fingerprint }), /变化/);
});

test('H3 video reference uploads verified snapshot, keeps unknown input fees, and recovery never uploads again', async () => {
  const videoReference={artifactId:randomUUID(),mimeType:'video/mp4',width:1280,height:720,duration:2,sizeBytes:100,sha256:'a'.repeat(64)};
  const requests=[];let uploads=0,changed=false;
  const provider=createMiniMaxVideoProvider(options({model:'MiniMax-H3',billing:{resolution:'768p'},fetchImpl:h3Mock(requests),readVideoReference:async()=>({...videoReference,sha256:changed?'b'.repeat(64):videoReference.sha256,file:'/trusted/project/source.mp4'}),uploadVideoReference:async()=>{uploads++;return 'https://private.example/input.mp4?temporary';},registerArtifact:async()=>({id:'result'})}));
  const value=input({model:'MiniMax-H3',durationSeconds:4,resolution:'768p',videoReference}),ctx=await context({job:{id:randomUUID(),model:'MiniMax-H3'}});
  assert.equal(provider.estimateCost(value).mode,'unknown');
  await provider.run(value,ctx);assert.equal(uploads,1);
  assert.deepEqual(JSON.parse(requests[0].init.body).content[1],{type:'video_url',video_url:{url:'https://private.example/input.mp4?temporary'},role:'reference_video'});
  await provider.reconcile(value,{...ctx,job:{...ctx.job,providerJobId:'987654321012345678'}});assert.equal(uploads,1);assert.equal(requests.filter(r=>r.init.method==='POST').length,1);
  changed=true;await assert.rejects(provider.run(value,ctx),/已变化/);assert.equal(uploads,1);
  assert.throws(()=>provider.estimateCost({...value,videoReference:{...videoReference,sizeBytes:51*1024*1024}}),/50MB/);
  const bounded=createMiniMaxVideoProvider(options({model:'MiniMax-H3',billing:{resolution:'768p',maxAmount:10}}));assert.equal(bounded.estimateCost(value).details.blocked,true);
});

test('H3单尾帧、九张参考图、多视频和WAV参考可达真实请求，素材数量与总时长受校验', async t => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'h3-core-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const bytes=Buffer.from('reference'),file=path.join(root,'ref.png');await fs.writeFile(file,bytes);
  const image={mimeType:'image/png',width:1280,height:720,sizeBytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  const requests=[],model='MiniMax-H3',videos=[0,1].map(()=>({artifactId:randomUUID(),mimeType:'video/mp4',width:1280,height:720,duration:3,sizeBytes:10,sha256:'a'.repeat(64)})),audio={jobId:null,artifactId:randomUUID(),name:'音效',mimeType:'audio/wav',duration:3,sizeBytes:bytes.length,sha256:image.sha256};let uploads=0;
  const provider=createMiniMaxVideoProvider(options({model,readReference:async()=>({...image,file}),readAudioReference:async()=>({...audio,file}),readVideoReference:async id=>({...videos.find(v=>v.artifactId===id),file:'unused'}),uploadVideoReference:async()=>{uploads++;return 'https://media.example/input';},fetchImpl:h3Mock(requests),registerArtifact:async()=>({id:'result'})}));
  const ref={assetId:randomUUID(),versionId:randomUUID(),type:'scene',name:'首尾构图',version:1,image,role:'last_frame'},ctx=await context({job:{id:randomUUID(),model}});
  await provider.run(input({model,assetRefs:[ref]}),ctx);
  let body=JSON.parse(requests.find(req=>req.init.method==='POST').init.body);assert.equal(body.content[1].role,'last_frame');assert.equal(body.ratio,'adaptive');
  assert.throws(()=>provider.estimateCost(input({model,assetRefs:[ref],aspectRatio:'9:16'})),/画幅/);
  assert.doesNotThrow(()=>provider.estimateCost(input({model,assetRefs:[ref],aspectRatio:'adaptive'})));
  requests.length=0;
  const refs=Array.from({length:9},()=>({...ref,versionId:randomUUID(),role:'reference_image'})),value=input({model,assetRefs:refs,videoReference:videos[0],additionalVideoReferences:[videos[1]],audioReference:audio});
  await provider.run(value,ctx);body=JSON.parse(requests.find(req=>req.init.method==='POST').init.body);assert.equal(body.content.filter(ref=>ref.type==='image_url').length,9);assert.equal(body.content.filter(ref=>ref.type==='video_url').length,2);assert.match(body.content.find(ref=>ref.type==='audio_url').audio_url.url,/^data:audio\/wav/);assert.equal(uploads,2);
  assert.throws(()=>provider.estimateCost({...value,additionalVideoReferences:[{...videos[1],duration:14}]}),/总时长/);
  assert.throws(()=>provider.estimateCost({...value,assetRefs:[ref]}),/混用/);
});

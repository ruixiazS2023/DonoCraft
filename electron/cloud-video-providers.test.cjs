const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { createCloudVideoProvider } = require('./cloud-video-providers.cjs');
const { defineProvider, GenerationProviderError } = require('./generation-provider.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { initializeProject, openDatabase } = require('./project-store.cjs');
const { videoServices } = require('../shared/video-services.cjs');

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from('ftypisom00000000')]);
const key = 'fixture-cloud-secret';
async function fixture(t, providerId, overrides = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-cloud-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('immutable-reference'), sha256 = createHash('sha256').update(bytes).digest('hex');
  const file = path.join(root, 'reference.png');
  await fs.writeFile(file, bytes);
  const image = { mimeType: 'image/png', format: 'png', width: 1280, height: 720, sizeBytes: bytes.length, sha256 };
  const reference = { assetId: randomUUID(), versionId: randomUUID(), type: 'scene', name: '街道', version: 1, continuityNote: '', image, role: 'first_frame' };
  const calls = [], registrations = [], reports = [];
  const model = overrides.model || (providerId === 'kling' ? 'kling-v3' : 'wan2.6-t2v');
  const input = { kind: 'video', shot: 'S01', shotId: randomUUID(), script: '街道', prompt: '缓慢推进，远处传来雨声', aspectRatio: '16:9', durationSeconds: 5, seed: null, assetRefs: [], mediaInputs: [] };
  const context = await require('./fixtures/provider-context.cjs').providerContext({ rootPath: root, job: { model, providerJobId: null }, report: async update => reports.push(update) }, t);
  let polls = 0;
  const provider = createCloudVideoProvider({ providerId, baseUrl: videoServices[providerId].defaultBaseUrl, apiKey: key, model,
    billing: { resolution: providerId === 'kling' ? '1080p' : '720p', unit: 'second', mode: 'manual', unitPrice: 0.5, model, maxAmount: 3 },
    readReference: async () => ({ ...image, file }), readMediaInput: async () => ({ ...image, file }),
    sleep: async () => {}, resolveHost: async () => [{ address: '8.8.8.8' }],
    registerArtifact: async (file, options) => { registrations.push({ bytes: await fs.readFile(file), options }); return { id: 'registered-video' }; },
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url === 'https://media.example/result.mp4') return new Response(mp4, { headers: { 'Content-Type': 'video/mp4' } });
      const task = { task_id: 'task-123', task_status: init.method === 'POST' ? providerId === 'kling' ? 'submitted' : 'PENDING'
        : ++polls === 1 ? providerId === 'kling' ? 'processing' : 'RUNNING' : providerId === 'kling' ? 'succeed' : 'SUCCEEDED',
        video_url: 'https://media.example/result.mp4', task_result: { videos: [{ url: 'https://media.example/result.mp4' }] } };
      return Response.json(providerId === 'kling' ? { code: 0, data: task } : { output: task });
    }, ...overrides });
  return { provider, input, context, calls, registrations, reports, reference, file, image };
}

for (const id of ['kling', 'aliyun-wan']) {
  test(`${id}: text task submits once, polls matching ID and downloads without forwarding credentials`, async t => {
    const f = await fixture(t, id);
    const result = await f.provider.run(f.input, f.context);
    assert.equal(result.artifactId, 'registered-video');
    const submissions = f.calls.filter(call => call.init.method === 'POST');
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].init.headers.Authorization, `Bearer ${key}`);
    const body = JSON.parse(submissions[0].init.body);
    if (id === 'kling') {
      assert.ok(submissions[0].url.endsWith('/videos/text2video'));
      assert.equal(body.model_name, 'kling-v3');
      assert.equal(body.duration, '5');
      assert.equal(body.mode, 'pro');
      assert.equal(body.sound, 'on');
      assert.equal(body.multi_shot, false);
      assert.equal(body.external_task_id, f.context.job.id);
    } else {
      assert.ok(submissions[0].url.endsWith('/services/aigc/video-generation/video-synthesis'));
      assert.equal(submissions[0].init.headers['X-DashScope-Async'], 'enable');
      assert.equal(body.model, 'wan2.6-t2v');
      assert.equal(body.parameters.duration, 5);
      assert.equal(body.parameters.size, '1280*720');
      assert.equal(body.parameters.prompt_extend, false);
      assert.equal(body.parameters.shot_type, 'single');
    }
    assert.deepEqual(f.registrations[0].bytes, mp4);
    assert.equal(f.registrations[0].options.metadata.provider, `${id}-video`);
    assert.equal(f.calls.at(-1).init.headers?.Authorization, undefined);
    assert.ok(!JSON.stringify(result).includes(key));
    assert.equal(f.provider.estimateCost(f.input).amount, 2.5);
  });

  test(`${id}: first frame sends verified local bytes with the vendor's Base64 format; changed files never submit`, async t => {
    const f = await fixture(t, id, id === 'aliyun-wan' ? { model: 'wan2.6-i2v' } : {});
    f.input.model = f.context.job.model;
    f.input.assetRefs = [f.reference];
    await f.provider.run(f.input, f.context);
    const submission = f.calls.find(call => call.init.method === 'POST'), body = JSON.parse(submission.init.body);
    const base64 = (await fs.readFile(f.file)).toString('base64');
    if (id === 'kling') {
      assert.ok(submission.url.endsWith('/videos/image2video'));
      assert.equal(body.image, base64);
      assert.equal(body.aspect_ratio, undefined);
    } else {
      assert.equal(body.input.img_url, `data:image/png;base64,${base64}`);
      assert.equal(body.parameters.resolution, '720P');
      assert.equal(body.parameters.size, undefined);
    }
    await fs.writeFile(f.file, 'changed');
    f.calls.length = 0;
    await assert.rejects(f.provider.run(f.input, f.context), /变化/);
    assert.equal(f.calls.length, 0);
  });

  test(`${id}: reference roles, aspect, prompt and budget errors stop before spending`, async t => {
    const f = await fixture(t, id);
    for (const invalid of [
      { assetRefs: [{ ...f.reference, role: 'reference_image' }] },
      ...(id === 'aliyun-wan' ? [{ assetRefs: [{ ...f.reference, role: 'last_frame' }] }] : []),
      { assetRefs: [f.reference, f.reference] },
      { durationSeconds: 20 }, { resolution: '480p' }, { prompt: '很'.repeat(2501) }, { audioReference: {} },
    ]) await assert.rejects(f.provider.run({ ...f.input, ...invalid }, f.context), error => error.code === 'input');
    if (id === 'aliyun-wan') {
      await assert.rejects(f.provider.run({ ...f.input, model: 'wan2.6-i2v' }, { ...f.context, job: { ...f.context.job, model: 'wan2.6-i2v' } }), /首帧/);
      await assert.rejects(f.provider.run({ ...f.input, assetRefs: [f.reference] }, f.context), /t2v/);
    } else await assert.rejects(f.provider.run({ ...f.input, seed: 7 }, f.context), /种子/);
    await assert.rejects(f.provider.run({ ...f.input, durationSeconds: 10 }, f.context), /预算/);
    assert.equal(f.calls.length, 0);
  });

  test(`${id}: recovery only queries original task, rejects private downloads and never repeats a POST`, async t => {
    const urls = [];
    const f = await fixture(t, id, { fetchImpl: async (url, init) => {
      urls.push({ url, init });
      const task = { task_id: 'saved-task', task_status: id === 'kling' ? 'succeed' : 'SUCCEEDED', video_url: 'https://127.0.0.1/secret', task_result: { videos: [{ url: 'https://127.0.0.1/secret' }] } };
      return Response.json(id === 'kling' ? { code: 0, data: task } : { output: task });
    } });
    f.context.job.providerJobId = 'saved-task';
    await assert.rejects(f.provider.reconcile(f.input, f.context), error => error.code === 'service');
    assert.equal(urls.length, 1);
    assert.ok(urls[0].url.endsWith('/saved-task'));
    assert.equal(urls[0].init.method, 'GET');
    const cached = await fixture(t, id, { findArtifact: async () => ({ id: 'existing' }), fetchImpl: async () => assert.fail('cached artifact should not query') });
    cached.context.job.providerJobId = 'saved-task';
    assert.equal((await cached.provider.reconcile(cached.input, cached.context)).artifactId, 'existing');
  });

  test(`${id}: rejected versus ambiguous submission is classified without exposing vendor error bodies`, async t => {
    const auth = await fixture(t, id, { fetchImpl: async () => Response.json({ message: key }, { status: 401 }) });
    await assert.rejects(auth.provider.run(auth.input, auth.context), error => error.code === 'auth' && error.remoteTerminal && !error.message.includes(key));
    const unknown = await fixture(t, id, { fetchImpl: async () => { throw new Error(key); } });
    await assert.rejects(unknown.provider.run(unknown.input, unknown.context), error => error.code === 'network' && !error.remoteTerminal && !error.retryable && !error.message.includes(key));
    const oversized = await fixture(t, id, { fetchImpl: async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)) });
    await assert.rejects(oversized.provider.run(oversized.input, oversized.context), error => !error.remoteTerminal && !error.retryable);
    assert.throws(() => fCostUnknown(id), /预算/);
  });
}

function fCostUnknown(id) {
  const provider = createCloudVideoProvider({ providerId: id, baseUrl: videoServices[id].defaultBaseUrl, apiKey: key,
    model: videoServices[id].models[0], billing: { unit: 'second', resolution: id === 'kling' ? '1080p' : '720p', maxAmount: 2 } });
  require('./video-pricing.cjs').assertCostWithinBudget(provider.estimateCost({ kind: 'video', prompt: '雨夜', script: '雨夜', aspectRatio: '16:9', durationSeconds: 5, assetRefs: [] }));
}

test('queue pins provider and model independently of defaults, retries on the original service and fails closed for unconfigured routing', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-video-routing-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const seen = [];
  const providers = ['kling', 'aliyun-wan'].map(id => defineProvider({ id: `${id}-video`, displayName: id, model: videoServices[id].models[0], kinds: ['video'],
    sourceType: 'generated', executionLocation: 'remote', realGeneration: true, sendsAssets: true, cost: { mode: 'none' },
    run: async () => { seen.push(`${id}-video`); throw new GenerationProviderError('service', 'fixture rejection', { remoteTerminal: true, retryable: true }); } }));
  let queue = new JobQueue(project, { providers, defaultVideoProviderId: 'kling-video' });
  t.after(() => queue.stop());
  const input = { kind: 'video', shot: 'S01', script: '雨夜', prompt: '雨夜', aspectRatio: '16:9', durationSeconds: 5 };
  queue.stop();
  const job = queue.enqueue({ ...input, videoProviderId: 'kling' });
  queue = new JobQueue(project, { providers, defaultVideoProviderId: 'aliyun-wan-video' });
  assert.equal(queue.info('video').id, 'aliyun-wan-video');
  assert.equal(queue.list().find(item => item.id === job).provider, 'kling-video');
  assert.equal(queue.list().find(item => item.id === job).model, 'kling-v2-6');
  assert.equal(queue.list({ ...input, videoProviderId: 'kling' }).length, 1);
  assert.equal(queue.videoServices().filter(service => service.default)[0].providerId, 'aliyun-wan');
  assert.throws(() => queue.enqueue({ ...input, videoProviderId: 'minimax' }), /尚未配置/);
  // Simulate a confirmed remote rejection; manual retry must retain the original service.
  const db = openDatabase(root);
  try { db.prepare("UPDATE generation_jobs SET status = 'failed', retryable = 1, provider_status = 'failed' WHERE id = ?").run(job); }
  finally { db.close(); }
  queue.retry(job);
  for (let i = 0; i < 100 && !seen.length; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(seen, ['kling-video']);
  for (let i = 0; i < 100 && queue.list().find(item => item.id === job).status !== 'failed'; i++) await new Promise(resolve => setTimeout(resolve, 10));
});

test('Wan2.7 editing sends one input video, explicit reference images, and only truncates input duration', async t => {
  const videoReference={artifactId:randomUUID(),mimeType:'video/mp4',width:1280,height:720,duration:4,sizeBytes:100,sha256:'a'.repeat(64)};
  let uploads=0,changed=false;
  const f=await fixture(t,'aliyun-wan',{model:'wan2.7-videoedit',billing:{resolution:'720p'},readVideoReference:async()=>({...videoReference,duration:changed?5:4,file:'/trusted/source.mp4'}),uploadVideoReference:async()=>{uploads++;return 'https://private.example/source.mp4?signature';}});
  const value={...f.input,model:'wan2.7-videoedit',durationSeconds:4,videoReference,assetRefs:[{...f.reference,role:'reference_image'}]};
  assert.equal(f.provider.estimateCost(value).amount,4.8);await f.provider.run(value,f.context);
  const body=JSON.parse(f.calls.find(c=>c.init.method==='POST').init.body);assert.equal(body.model,'wan2.7-videoedit');assert.equal(body.input.media[0].type,'video');assert.equal(body.input.media[1].type,'reference_image');assert.equal(body.parameters.resolution,'720P');assert.equal(body.parameters.duration,4);assert.equal(body.parameters.shot_type,undefined);assert.equal(body.parameters.size,undefined);
  await f.provider.reconcile(value,{...f.context,job:{...f.context.job,providerJobId:'task-123'}});assert.equal(uploads,1);assert.equal(f.calls.filter(c=>c.init.method==='POST').length,1);
  changed=true;await assert.rejects(f.provider.run(value,f.context),/已变化/);assert.equal(uploads,1);
  assert.throws(()=>f.provider.estimateCost({...value,durationSeconds:5}),/不能超过/);assert.throws(()=>f.provider.estimateCost({...value,videoReference:null}),/需要/);assert.throws(()=>f.provider.estimateCost({...value,assetRefs:[f.reference]}),/首尾帧/);
});

test('万相专属API Host统一用于创建与查询，不把模型授权发送到下载主机', async t => {
  const f=await fixture(t,'aliyun-wan',{baseUrl:'llm-fixture.cn-beijing.maas.aliyuncs.com'});
  await f.provider.run(f.input,f.context);
  const apiCalls=f.calls.filter(c=>c.url!=='https://media.example/result.mp4');
  assert.ok(apiCalls.every(c=>c.url.startsWith('https://llm-fixture.cn-beijing.maas.aliyuncs.com/api/v1/')));
  assert.ok(apiCalls.some(c=>c.url.includes('/tasks/task-123')));
  assert.equal(f.calls.at(-1).init.headers?.Authorization,undefined);
});

test('可灵尾帧与3.0自定义多镜头真实请求参数、无声计价匹配和非法组合前置校验', async t => {
  const f=await fixture(t,'kling');
  await f.provider.run({...f.input,assetRefs:[{...f.reference,role:'last_frame'}]},f.context);
  let body=JSON.parse(f.calls.find(call=>call.init.method==='POST').init.body);
  assert.equal(body.image,undefined);assert.ok(body.image_tail);assert.match(body.image_tail,/^[A-Za-z0-9+/]+=*$/);
  f.calls.length=0;
  await f.provider.run({...f.input,shotMode:'custom',multiShots:[{prompt:'海边',durationSeconds:2},{prompt:'山顶',durationSeconds:3}],negativePrompt:'模糊'},f.context);
  body=JSON.parse(f.calls.find(call=>call.init.method==='POST').init.body);
  assert.equal(body.multi_shot,true);assert.equal(body.shot_type,'customize');assert.equal(body.negative_prompt,'模糊');assert.deepEqual(body.multi_prompt.map(shot=>shot.duration),['2','3']);
  f.calls.length=0;
  assert.throws(()=>f.provider.estimateCost({...f.input,shotMode:'custom',multiShots:[{prompt:'',durationSeconds:5}]}),/填写/);
  assert.throws(()=>f.provider.estimateCost({...f.input,shotMode:'custom',multiShots:[{prompt:'海边',durationSeconds:4}]}),/之和/);
  assert.throws(()=>f.provider.estimateCost({...f.input,shotMode:'multi',assetRefs:[{...f.reference,role:'last_frame'}]}),/尾帧/);
  assert.equal(f.provider.estimateCost({...f.input,generateAudio:false}).mode,'unknown');assert.equal(f.calls.length,0);
});

test('万相2.6用官方临时音频上传协议发送WAV、多镜头与负面提示词，恢复只查原任务', async t => {
  const { uploadWanAudio }=require('./wan-audio-upload.cjs');
  const f=await fixture(t,'aliyun-wan');let policies=0,uploads=0,creates=0,body,headers;
  const audio={artifactId:randomUUID(),jobId:null,name:'节奏.wav',mimeType:'audio/wav',duration:3,sizeBytes:5,sha256:createHash('sha256').update('audio').digest('hex')};
  const audioFile=path.join(path.dirname(f.file),'audio.wav');await fs.writeFile(audioFile,'audio');
  const policy={upload_host:'https://dashscope-file-fixture.oss-cn-beijing.aliyuncs.com',upload_dir:'dashscope-instant/fixture/2026-10-15',policy:'signed-policy',signature:'signed-signature',oss_access_key_id:'temporary-key',max_file_size_mb:15};
  const fetchImpl=async(url,init)=>{
    if(url.includes('/uploads?')){policies++;assert.equal(init.headers.Authorization,`Bearer ${key}`);return Response.json({data:policy});}
    if(url.includes('dashscope-file-fixture.oss-cn-beijing')){uploads++;assert.equal(init.headers?.Authorization,undefined);assert.equal(init.body.get('file').type,'audio/wav');return new Response('');}
    if(init.method==='POST'){creates++;body=JSON.parse(init.body);headers=init.headers;return Response.json({output:{task_id:'wan-audio',task_status:'PENDING'}});}
    if(url.includes('/tasks/'))return Response.json({output:{task_id:'wan-audio',task_status:'SUCCEEDED',video_url:'https://media.example/result.mp4'}});
    return new Response(mp4,{headers:{'Content-Type':'video/mp4'}});
  };
  const provider=createCloudVideoProvider({providerId:'aliyun-wan',baseUrl:videoServices['aliyun-wan'].defaultBaseUrl,apiKey:key,model:'wan2.6-t2v',readAudioReference:async()=>({...audio,file:audioFile}),fetchImpl,registerArtifact:async()=>({id:'result'}),resolveHost:async()=>[{address:'8.8.8.8'}],sleep:async()=>{}});
  const input={...f.input,audioReference:audio,shotMode:'multi',negativePrompt:'模糊',aspectRatio:'4:3',resolution:'1080p'};
  await provider.run(input,f.context);
  assert.match(body.input.audio_url,/^oss:\/\/dashscope-instant\//);assert.equal(headers['X-DashScope-OssResourceResolve'],'enable');assert.equal(body.parameters.prompt_extend,true);assert.equal(body.parameters.shot_type,'multi');assert.equal(body.parameters.size,'1632*1248');assert.equal(body.input.negative_prompt,'模糊');
  await provider.reconcile(input,{...f.context,job:{...f.context.job,providerJobId:'wan-audio'}});assert.equal(creates,1);assert.equal(policies,1);assert.equal(uploads,1);
  const opts={baseUrl:videoServices['aliyun-wan'].defaultBaseUrl,apiKey:key,model:'wan2.6-t2v',readAudioReference:async()=>({...audio,file:audioFile}),signal:f.context.signal,fetchImpl:async()=>Response.json({data:{...policy,upload_host:'https://attacker.example'}})};
  await assert.rejects(uploadWanAudio(audio,opts),/上传失败/);
  await fs.writeFile(audioFile,'other');await assert.rejects(provider.run(input,f.context),/声音参考/);assert.equal(creates,1);
});


test('Wan automatic price and budget stop a real submission before any fetch', async t => {
  const f = await fixture(t, 'aliyun-wan', { billing: { resolution: '720p', maxAmount: 2 } });
  const quote = f.provider.estimateCost(f.input);
  assert.equal(quote.amount, 3);assert.equal(quote.details.unitPrice, 0.6);assert.equal(quote.details.blocked, true);
  await assert.rejects(f.provider.run(f.input, f.context), error => error.code === 'quota');
  assert.equal(f.calls.length, 0);
});

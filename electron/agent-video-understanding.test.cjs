const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { agentVideoCapability } = require('../shared/agent-video-capabilities.cjs');
const { createAgentModelAdapter, AgentModelError } = require('./agent-model.cjs');
const { initializeProject } = require('./project-store.cjs');
const { MediaLibrary, runTool } = require('./media-library.cjs');
const { AgentAttachments } = require('./agent-attachments.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { observeAttachedVideos } = require('./agent-video-understanding.cjs');

const qwen = { providerId: 'aliyun', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-plus', apiKey: 'fixture-key' };
const glm = { providerId: 'zhipu', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.6v', apiKey: 'fixture-key' };
const supported = agentVideoCapability(qwen), unknown = { status: 'unknown', model: 'text-only' };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function until(predicate) { const end = Date.now() + 5000; while (!await predicate()) { if (Date.now() > end) throw new Error('等待状态超时'); await new Promise(r => setTimeout(r, 10)); } }
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-video-understanding-'));
  const project = await initializeProject(path.join(root, 'project')), library = new MediaLibrary(project), queue = new JobQueue(project);
  t.after(async () => { library.stop(); queue.stop(); await fs.rm(root, { recursive: true, force: true }); });
  const source = path.join(root, 'input.mp4');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24', '-t', '2', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', source]);
  const { attachments } = await new AgentAttachments(project, { mediaLibrary: library }).import([source]);
  return { project, library, queue, file: attachments[0], source };
}
function runtimeFor(t, f, options) {
  const runtime = new AgentRuntime(f.project, { queue: f.queue, prepareJobInput: input => input, retryDelayMs: 1, ...options });
  t.after(async () => { runtime.stopAll(); await runtime.turn?.promise; });
  return runtime;
}

test('视频能力按具体模型/原生协议/官方地址确认，文字模型、网关、相似名字和异常URL均不发送', () => {
  for (const credentials of [qwen, glm, { ...qwen, baseUrl: 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' }, { ...qwen, baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' }, { ...glm, providerId: 'custom', protocol: 'chat' }]) assert.equal(agentVideoCapability(credentials).status, 'supported');
  for (const credentials of [{}, { ...qwen, model: 'qwen-plus' }, { ...glm, model: 'glm-4.7' }, { ...qwen, model: 'qwen3-vl-plus-gateway' }, { ...qwen, baseUrl: 'https://gateway.example/v1' }, { ...qwen, baseUrl: 'https://dashscope.aliyuncs.com.evil.example/compatible-mode/v1' }, { ...qwen, baseUrl: 'http://dashscope.aliyuncs.com/compatible-mode/v1' }, { ...qwen, baseUrl: qwen.baseUrl + '?route=other' }, { ...qwen, baseUrl: qwen.baseUrl.replace('https://', 'https://user:pass@') }, { ...glm, providerId: 'custom', protocol: 'messages' }, { ...qwen, providerId: 'openai' }]) assert.equal(agentVideoCapability(credentials).status, 'unknown');
});

test('两家原生video_url序列化、费用用量与返回签名脱敏；未知模型在SDK调用前拦截', async () => {
  const url = 'https://fixture.oss-cn-shenzhen.aliyuncs.com/video.mp4?Signature=secret-signature-value';
  for (const credentials of [qwen, glm]) {
    let request;
    const adapter = createAgentModelAdapter(credentials, { videoClient: { chat: { completions: { create: async (body, options) => { request = { body, options }; return { choices: [{ message: { content: `彩色图案在运动 ${url} secret-signature-value` } }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }; } } } } });
    const usages = [];
    const text = await adapter.inspectVideos({ videos: [{ artifactId: 'real-project-id', name: 'input.mp4', duration: 2, url }], input: '描述动作', signal: new AbortController().signal, onUsage: usage => usages.push(usage) });
    const content = request.body.messages[1].content;
    assert.equal(content[1].type, 'video_url'); assert.equal(content[1].video_url.url, url);
    assert.equal(request.body.model, credentials.model); assert.equal(request.body.stream, false); assert.equal(request.body.tools, undefined);
    assert.equal(content[1].fps, credentials.providerId === 'aliyun' ? 2 : undefined);
    assert.doesNotMatch(text, /Signature|secret-signature-value|https:/); assert.equal(usages[0].totalTokens, 30);
    await adapter.close();
  }
  let requests = 0;
  const adapter = createAgentModelAdapter({ ...qwen, model: 'qwen-plus' }, { videoClient: { chat: { completions: { create: () => { requests++; } } } } });
  await assert.rejects(adapter.inspectVideos({ videos: [{ url }], input: '查看' }), /画面验证/); assert.equal(requests, 0); await adapter.close();
});

test('未知模型零上传；全批校验阻止跨项目和篡改；停止后不调用视频理解', async t => {
  const f = await fixture(t); let uploads = 0, inspections = 0;
  const adapter = { model: qwen.model, videoCapability: supported, inspectVideos: async () => { inspections++; return '彩色图案'; } };
  const upload = async () => { uploads++; return 'https://fixture.example/video.mp4?Signature=temporary'; };
  await assert.rejects(observeAttachedVideos(f.project, { adapter: { ...adapter, videoCapability: unknown }, files: [f.file], upload }), /画面验证/);
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file, { ...f.file, artifactId: require('node:crypto').randomUUID() }], upload }), /不属于/);
  assert.equal(uploads, 0);
  const controller = new AbortController();
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file], signal: controller.signal, upload: async () => { controller.abort(); return 'https://fixture.example/video.mp4'; } }));
  assert.equal(inspections, 0);
  await fs.appendFile(path.join(f.project.rootPath, f.file.relativePath), 'changed');
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file], upload }), /已变化/); assert.equal(uploads, 0);
});

test('未知模型自动仅收文字与素材引用；执行时按实际模型能力降为引用，零画面外发', async t => {
  const f = await fixture(t); let uploads = 0, calls = 0, capability = unknown;
  const runtime = runtimeFor(t, f, { videoCapability: async () => capability, uploadAgentVideo: async () => { uploads++; }, modelFactory: () => ({ model: 'text-only', videoCapability: unknown, converse: async ({ input, images }) => {
    calls++; assert.match(input, new RegExp(f.file.artifactId)); assert.match(input, /attached-video-references|没有看过画面/);
    assert.doesNotMatch(input, /<attached-video-observations>/); assert.equal(images.length, 0); return { reply: '可以根据文字准备视频修改。' };
  } }) });
  const input = { text: '用附件视频做水彩风', attachments: [f.file.relativePath], threadId: null };
  const first = await runtime.send(input); await runtime.turn?.promise;
  assert.equal(runtime.get(first.run.id).status, 'completed'); assert.equal(calls, 1); assert.equal(uploads, 0);
  capability = supported;
  const second = await runtime.send(input); await runtime.turn?.promise;
  assert.equal(runtime.get(second.run.id).status, 'completed'); assert.equal(calls, 2); assert.equal(uploads, 0);
});

test('真实项目视频上传和观察后进入同模型对话；重试不重复传输，历史与日志不存临时URL', async t => {
  const f = await fixture(t); let uploads = 0, inspections = 0, calls = 0;
  const runtime = runtimeFor(t, f, { videoCapability: () => supported, uploadAgentVideo: async source => { uploads++; assert.equal(source.artifactId, f.file.artifactId); return 'https://fixture.example/video.mp4?Signature=temporary'; }, modelFactory: () => ({ model: qwen.model, videoCapability: supported,
    inspectVideos: async ({ videos }) => { inspections++; assert.equal(videos[0].artifactId, f.file.artifactId); return '视频中有移动的彩色图案，无人物。'; },
    converse: async ({ input, images }) => { calls++; assert.match(input, /attached-video-observations/); assert.match(input, /移动的彩色图案/); assert.doesNotMatch(input, /Signature|https:\/\/fixture/); assert.equal(images.length, 0); if (calls === 1) throw new AgentModelError('network'); return { reply: '视频是移动的彩色图案。' }; } }) });
  const accepted = await runtime.send({ text: '看看这个视频里有什么', attachments: [f.file.relativePath] }); await runtime.turn?.promise;
  assert.equal(runtime.get(accepted.run.id).status, 'completed'); assert.equal(uploads, 1); assert.equal(inspections, 1); assert.equal(calls, 2);
  assert.doesNotMatch(JSON.stringify(runtime.list()), /Signature|https:\/\/fixture/); assert.equal(f.queue.list().length, 0);
});

test('文字模型接收视频引导及排队引用，无切换要求；执行时按实际能力自动处理', async t => {
  const f = await fixture(t); let capability = supported, uploads = 0, calls = 0;
  const hold = deferred(); let entered = false;
  const runtime = runtimeFor(t, f, { videoCapability: () => capability, uploadAgentVideo: async () => { uploads++; }, modelFactory: () => ({ model: 'text-only', videoCapability: unknown, converse: async ({ input, images }) => {
    calls++; if (calls === 1) { entered = true; await hold.promise; } else { assert.match(input, /attached-video-references/); assert.equal(images.length, 0); }
    return { reply: '按文字处理视频引用。' };
  } }) });
  const first = await runtime.send({ text: '等待' }); await until(() => entered);
  await runtime.send({ threadId: first.threadId, text: '用视频改成水彩风', attachments: [f.file.relativePath], delivery: 'steer' });
  await runtime.send({ threadId: first.threadId, text: '排队处理视频', attachments: [f.file.relativePath] });
  capability = unknown; hold.resolve(); await runtime.turn?.promise;
  await until(() => runtime.list().filter(run => run.kind === 'turn' && run.status === 'completed').length === 2);
  assert.equal(runtime.inbox().length, 0); assert.equal(uploads, 0); assert.ok(calls >= 3);
});

test('切换到文字模型后，正在运行的支持模型仍用原配置接收显式视频引导', async t => {
  const f = await fixture(t), hold = deferred(); let entered = false, capability = supported, uploads = 0, inspections = 0, calls = 0;
  const runtime = runtimeFor(t, f, { videoCapability: () => capability, uploadAgentVideo: async () => { uploads++; return 'https://fixture.example/source.mp4'; },
    modelFactory: () => ({ model: qwen.model, videoCapability: supported, inspectVideos: async () => { inspections++; return '移动的彩色图案'; }, converse: async ({ input }) => { calls++; if (calls === 1) { entered = true; await hold.promise; } else assert.match(input, /移动的彩色图案/); return { reply: '观察完成。' }; } }) });
  const first = await runtime.send({ text: '等待我的补充' }); await until(() => entered); capability = unknown;
  await runtime.send({ threadId: first.threadId, text: '请看这个视频', attachments: [f.file.relativePath], delivery: 'steer' });
  hold.resolve(); await runtime.turn?.promise;
  assert.equal(runtime.get(first.run.id).model, qwen.model); assert.equal(runtime.get(first.run.id).status, 'completed'); assert.equal(uploads, 1); assert.equal(inspections, 1);
});

test('私有视频上传在文件读取期间增长时有界拒绝，零上传凭证及远端请求', async t => {
  const f = await fixture(t), { readVideoReference } = require('./video-reference.cjs'), { uploadVideoReference } = require('./video-reference-upload.cjs');
  const source = await readVideoReference(f.project, f.file.artifactId), originalOpen = fs.open; let policies = 0, requests = 0;
  t.mock.method(fs, 'open', async (...args) => {
    const handle = await originalOpen(...args);
    if (args[0] !== source.file) return handle;
    return { stat: async () => { const stat = await handle.stat(); await fs.appendFile(source.file, Buffer.alloc(1024 * 1024)); return stat; }, read: handle.read.bind(handle), close: handle.close.bind(handle) };
  });
  await assert.rejects(uploadVideoReference(source, { signal: new AbortController().signal, storage: { putObject() { requests++; }, createReadUrl() { policies++; } } }), /变化/);
  assert.equal(policies, 0); assert.equal(requests, 0);
});

test('GPT采样理解按时点发送JPEG，不上传视频；进入同模型对话且重试不重复采样', async t => {
  const f = await fixture(t); let inspections = 0, calls = 0;
  const frames = { status: 'supported', model: 'gpt-6.1-sol', mode: 'frames', maxBytes: 200 * 1024 * 1024 };
  const adapter = { model: 'gpt-6.1-sol', videoCapability: frames,
    specialize: async ({ input, images, instructions, onUsage }) => {
      inspections++; assert.equal(images.length, 4);
      assert.ok(images.every(image => image.startsWith('data:image/jpeg;base64,') && Buffer.from(image.split(',')[1], 'base64').subarray(0, 2).equals(Buffer.from([255, 216]))));
      const data = JSON.parse(input); assert.equal(data.videos[0].artifactId, f.file.artifactId);
      assert.deepEqual(data.videos[0].samples.map(item => item.imageIndex), [1, 2, 3, 4]);
      assert.ok(data.videos[0].samples.every((item, index, all) => index === 0 || item.second > all[index - 1].second));
      assert.match(instructions, /采样|没有连续播放|不是指令/); assert.doesNotMatch(input, /https:|Signature|base64|donocraft-video-understanding-/);
      onUsage({ requests: 1, inputTokens: 120, outputTokens: 20, totalTokens: 140 });
      return { observations: '移动的彩色图案，无人物。' };
    },
    inspectVideos: async () => { throw new Error('frames must not use video_url'); },
    converse: async ({ input }) => { calls++; assert.match(input, /移动的彩色图案|可能遗漏短暂动作/); assert.doesNotMatch(input, /data:image|base64/); if (calls === 1) throw new AgentModelError('network'); return { reply: '是移动的彩色图案。' }; }
  };
  const runtime = runtimeFor(t, f, { videoCapability: async () => frames, modelFactory: () => adapter, uploadAgentVideo: async () => { throw new Error('raw video must stay local'); } });
  const accepted = await runtime.send({ text: '概括视频画面', attachments: [f.file.relativePath] }); await runtime.turn?.promise;
  assert.equal(runtime.get(accepted.run.id).status, 'completed'); assert.equal(inspections, 1); assert.equal(calls, 2);
  assert.match(JSON.stringify(runtime.get(accepted.run.id).events), /sampled_frames/);
  assert.equal(f.queue.list().length, 0);
});

test('采样理解全批校验及停止会阻止画面外发；临时文件始终清理', async t => {
  const f = await fixture(t); let inspections = 0;
  const adapter = { model: 'gpt-6.1-sol', videoCapability: { status: 'supported', mode: 'frames', maxBytes: 200 * 1024 * 1024 }, specialize: async () => { inspections++; throw new Error('fixture error'); } };
  const before = (await fs.readdir(os.tmpdir())).filter(name => name.startsWith('donocraft-video-frames-')).sort();
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file, { artifactId: require('node:crypto').randomUUID() }], message: '查看' }), /不属于/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file], message: '查看', signal: controller.signal }));
  assert.equal(inspections, 0);
  await assert.rejects(observeAttachedVideos(f.project, { adapter, files: [f.file], message: '查看' }), /fixture error/);
  assert.equal(inspections, 1);
  assert.deepEqual((await fs.readdir(os.tmpdir())).filter(name => name.startsWith('donocraft-video-frames-')).sort(), before);
});

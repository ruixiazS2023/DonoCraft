const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { initializeProject, createShot, saveWorkflow, openProject } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { AudioArtifactLibrary, saveVoice, listVoices } = require('./audio-library.cjs');
const { createElevenLabsAudioProvider } = require('./elevenlabs-audio-provider.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { WorkflowRunner } = require('./workflow-runner.cjs');
const { editProduction } = require('./agent-production-store.cjs');
const { createAgentTools } = require('./agent-tools.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');

test('Dono reads voices, configures audio and prepares the canvas without generation until confirmation', async t => {
  const { project, shot, voice, bytes } = await fixture(t);
  const library = new AudioArtifactLibrary(project);
  let posts = 0;
  const queue = new JobQueue(project, { providers: [createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'fixture-key', model: 'eleven_multilingual_v2',
    fetchImpl: async () => { posts++; return new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg' } }); },
    registerArtifact: (file, options) => library.register(file, options), findArtifact: id => library.find(id) })] });
  const workflow = new WorkflowRunner(project, queue, { intervalMs: 10 });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, workflow, prepareJobInput: input => input, modelFactory: () => ({ model: 'fixture',
    async converse({ tools }) {
      const call = async (name, input) => {
        const output = JSON.parse(await tools.find(tool => tool.name === name).execute(input));
        assert.notEqual(output.status, 'failed', output.error); return output;
      };
      const voices = await call('voices_read', {});
      assert.equal(voices.data[0].id, voice.id);
      await call('generation_configure', { shot: shot.shotNumber, kind: 'audio', prompt: '欢迎回家。', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: voice.id });
      await call('canvas_edit', { operations: [{ action: 'add_node', id: 'dono-audio', kind: 'audio', shot: shot.shotNumber, label: '小明配音', meta: '', x: 600, y: 0 }] });
      await call('canvas_prepare', { shot: shot.shotNumber });
      return { reply: '配音方案已准备，请确认。' };
    } }) });
  t.after(() => { runtime.stopAll(); workflow.stop(); queue.stop(); });
  // Only the new audio node participates in this fixture workflow.
  saveWorkflow(project, { nodes: [], edges: [] });
  const sent = await runtime.send({ text: '给小明配音', mode: 'auto' });
  await runtime.turn?.promise;
  assert.equal(runtime.get(sent.run.id).status, 'completed');
  const card = runtime.list(sent.threadId).find(run => run.kind === 'workflow');
  assert.ok(card);
  assert.equal(card.input.workflow.jobs[0].kind, 'audio');
  assert.equal(posts, 0);
  runtime.confirm(card.id);
  assert.throws(() => runtime.confirm(card.id), /已经处理过/);
  await until(() => workflow.list()[0]?.status === 'succeeded');
  assert.equal(posts, 1);
  const job = queue.list()[0];
  assert.equal(queue.input(job.id).voice.id, voice.id);
  assert.equal(queue.input(job.id).prompt, '欢迎回家。');
});

test('未选音色可保存旁白草稿并绑定节点，但不能准备生成', async t => {
  const { project, shot, bytes } = await fixture(t);
  let posts = 0;
  const queue = new JobQueue(project, { providers: [createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'fixture-key', model: 'eleven_multilingual_v2',
    fetchImpl: async () => { posts++; return new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg' } }); } })] });
  const workflow = new WorkflowRunner(project, queue, { intervalMs: 10 });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, workflow, prepareJobInput: input => input, modelFactory: () => ({ model: 'fixture',
    async converse({ tools }) {
      const call = async (name, input) => JSON.parse(await tools.find(tool => tool.name === name).execute(input));
      const fields = { shot: shot.shotNumber, kind: 'audio', prompt: 'An operation off the books.', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: null, audioOffsetSeconds: 0.4, canvasNodeId: null };
      const configured = await call('generation_configure', fields);
      assert.equal(configured.status, 'completed');
      assert.equal(configured.data.node.configuration.audioOffsetSeconds, 0.4);
      const missing = await call('canvas_prepare', { nodeId: configured.data.node.id, shot: null });
      assert.equal(missing.status, 'failed');
      assert.match(missing.error, /请选择项目中的固定音色/);
      const invalid = await call('generation_configure', { ...fields, voiceProfileId: randomUUID() });
      assert.equal(invalid.status, 'failed');
      assert.match(invalid.error, /请选择项目中的固定音色/);
      return { reply: '草稿已保存，等待选声音。' };
    } }) });
  t.after(() => { runtime.stopAll(); workflow.stop(); queue.stop(); });
  saveWorkflow(project, { nodes: [], edges: [] });
  const sent = await runtime.send({ text: '先准备旁白，声音以后再选', mode: 'auto' });
  await runtime.turn?.promise;
  assert.equal(runtime.get(sent.run.id).status, 'completed');
  const { workflowState } = require('./project-store.cjs');
  const node = workflowState(project).nodes.find(item => item.data.kind === 'audio');
  const draft = readWorkspace(project).configs[node.data.configId];
  assert.equal(draft.prompt, 'An operation off the books.');
  assert.equal(draft.audioOffsetSeconds, 0.4);
  assert.equal(draft.voiceProfileId, null);
  assert.equal(runtime.list(sent.threadId).filter(run => run.kind === 'workflow').length, 0);
  assert.equal(queue.list().length, 0);
  assert.equal(posts, 0);
});

test('单次配音可在确认卡调整台词，音色保持冻结且保存不发送请求', async t => {
  const { project, shot, voice, bytes } = await fixture(t);
  const library = new AudioArtifactLibrary(project), requests = [];
  const queue = new JobQueue(project, { providers: [createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'fixture-key', model: 'eleven_multilingual_v2',
    fetchImpl: async (_url, request) => { requests.push(JSON.parse(request.body)); return new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg' } }); },
    registerArtifact: (file, options) => library.register(file, options), findArtifact: id => library.find(id) })] });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, prepareJobInput: input => ({ ...input, voice, assetRefs: [] }), modelFactory: () => ({ model: 'fixture',
    async converse({ tools }) {
      const call = async (name, input) => JSON.parse(await tools.find(tool => tool.name === name).execute(input));
      await call('generation_configure', { shot: shot.shotNumber, kind: 'audio', prompt: '欢迎回家。', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: voice.id });
      const prepared = await call('generation_prepare', { shot: shot.shotNumber, kind: 'audio', parentJobId: null, changeNote: null });
      assert.equal(prepared.status, 'waiting', prepared.error);
      return { reply: '请确认配音。' };
    } }) });
  t.after(() => { runtime.stopAll(); queue.stop(); });
  await runtime.send({ text: '准备配音' });
  await runtime.turn?.promise;
  const card = runtime.list().find(run => run.kind === 'generate');
  for (const changes of [{ seed: 1 }, { durationSeconds: 8 }, { aspectRatio: '9:16' }]) assert.throws(() => runtime.updateGenerationParameters(card.id, 0, changes), /只能调整台词/);
  const saved = runtime.updateGenerationParameters(card.id, 0, { prompt: '欢迎回家，雨停了。' });
  assert.deepEqual(saved.input.jobInput.voice, voice);
  assert.equal(requests.length, 0);
  assert.equal(queue.list().length, 0);
  runtime.confirm(card.id, { expectedRevision: 1 });
  await until(() => runtime.get(card.id).status === 'succeeded');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].text, '欢迎回家，雨停了。');
});

async function until(check) {
  for (let i = 0; i < 300; i++) { const result = check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 10)); }
  assert.fail('audio workflow timeout');
}
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-audio-test-'));
  const project = await initializeProject(path.join(root, 'project'));
  const shot = createShot(project, { title: '欢迎回家' });
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, script: '小明：欢迎回家。', scriptEntities: { ming: { id: 'ming', type: 'character', name: '小明', description: '主人公', sourceQuote: '小明', shotIds: [shot.id], reference: null } } });
  const voice = saveVoice(project, { name: '小明', provider: 'elevenlabs', voiceId: 'voice_ming', characterId: 'ming' });
  const file = path.join(root, 'voice.mp3');
  await fs.copyFile(path.join(__dirname, 'fixtures/dubbing.mp3'), file);
  const bytes = await fs.readFile(file);
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, project, shot, voice, file, bytes };
}

test('fixed character voice freezes in candidates, requires adoption, previews checked audio and survives reopening', async t => {
  const { project, shot, voice, bytes } = await fixture(t);
  assert.throws(() => saveVoice(project, { name: 'duplicate', provider: 'elevenlabs', voiceId: 'other', characterId: 'ming' }), /已有固定音色/);
  assert.throws(() => saveVoice(project, { name: 'wrong', provider: 'elevenlabs', voiceId: 'other', characterId: 'missing' }), /当前项目角色/);
  const library = new AudioArtifactLibrary(project), requests = [];
  const provider = createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'test-secret-key', model: 'eleven_multilingual_v2',
    fetchImpl: async (url, init) => { requests.push({ url, init }); return new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg' } }); },
    registerArtifact: (file, options) => library.register(file, options), findArtifact: id => library.find(id) });
  const queue = new JobQueue(project, { providers: [provider] });
  const runner = new WorkflowRunner(project, queue, { intervalMs: 10 });
  t.after(() => { runner.stop(); queue.stop(); });
  const change = editProduction(project, { action: 'config', shotId: shot.id, kind: 'audio', prompt: '欢迎回家。', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: voice.id, audioOffsetSeconds: 0.1, candidateCount: 2 });
  assert.ok(change);
  const ws = readWorkspace(project), config = Object.values(ws.configs).find(config => config.kind === 'audio');
  saveWorkflow(project, { nodes: [{ id: 'voice-node', type: 'media', shotId: shot.id, position: { x: 0, y: 0 }, data: { kind: 'audio', kindLabel: '台词配音', label: '小明配音', meta: '', status: '待运行', tone: 'amber', configId: config.id } }], edges: [] });
  const quote = runner.preview({ scope: 'node', nodeId: 'voice-node' });
  assert.equal(quote.generations, 2);
  assert.equal(quote.inputs.get('voice-node').voice.voiceId, 'voice_ming');
  const run = runner.create({ scope: 'node', nodeId: 'voice-node', confirmedGenerations: 2, fingerprint: quote.fingerprint });
  saveVoice(project, { ...voice, voiceId: 'new_voice' });
  await until(() => runner.get(run.id).status === 'waiting_review');
  assert.equal(requests.length, 2);
  for (const { url, init } of requests) {
    assert.equal(url, 'https://api.elevenlabs.io/v1/text-to-speech/voice_ming?output_format=mp3_44100_128');
    assert.equal(JSON.parse(init.body).text, '欢迎回家。');
    assert.equal(JSON.parse(init.body).model_id, 'eleven_multilingual_v2');
    assert.equal(init.redirect, 'error');
  }
  const job = queue.list().find(job => job.candidateIndex === 1);
  runner.chooseCandidate(run.id, 'voice-node', job.id);
  await until(() => runner.get(run.id).status === 'succeeded');
  assert.equal(queue.list().filter(job => job.selected).length, 1);
  const file = await library.preview(job.artifactId);
  const reopened = await openProject(project.rootPath);
  assert.equal(listVoices(reopened)[0].voiceId, 'new_voice');
  assert.equal(queue.input(job.id).voice.voiceId, 'voice_ming');
  assert.equal(queue.input(job.id).voice.revision, 1);
  assert.ok(!JSON.stringify(queue.list()).includes('test-secret-key'));
  assert.equal((await provider.reconcile(queue.input(job.id), { job })).artifactId, job.artifactId);
  assert.equal(requests.length, 2, 'reconciliation never resubmits');
  const tools = createAgentTools({ project, jobs: () => queue.list() });
  assert.equal(tools.find(tool => tool.name === 'voices_read').execute({}).data[0].id, voice.id);
  await fs.appendFile(file, 'changed');
  await assert.rejects(library.preview(job.artifactId), /已变化/);
});

test('audio errors redact service bodies and never retry ambiguous or oversized responses', async t => {
  const { voice, project } = await fixture(t);
  let calls = 0;
  const context = { project, job: { id: randomUUID(), model: 'eleven_multilingual_v2' }, signal: new AbortController().signal, report: async () => {} };
  for (const response of [new Response('key=test-secret-key', { status: 401 }), new Response('oops', { headers: { 'Content-Type': 'text/plain' } }),
    new Response('oversized', { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(21 * 1024 * 1024) } })]) {
    const provider = createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'test-secret-key', model: 'eleven_multilingual_v2',
      fetchImpl: async () => { calls++; return response; }, registerArtifact: () => assert.fail('invalid response persisted'), findArtifact: () => null });
    await assert.rejects(provider.run({ voice, prompt: '你好' }, context), error => !error.message.includes('test-secret-key') && !error.retryable);
    await assert.rejects(provider.reconcile({ voice }, context), /不会重新提交生成/);
  }
  assert.equal(calls, 3);
});

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { initializeProject, createShot, openProject } = require('./project-store.cjs');
const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
const { MediaLibrary, runTool, probe, hashFile } = require('./media-library.cjs');
const { VideoExporter } = require('./video-exporter.cjs');
const { AgentRuntime } = require('./agent-runtime.cjs');
const { AudioArtifactLibrary, saveVoice } = require('./audio-library.cjs');
const { JobQueue } = require('./job-queue.cjs');
const { createElevenLabsAudioProvider } = require('./elevenlabs-audio-provider.cjs');

test('新方案输入变化阻止旧采用视频导出，保留媒体且只阻塞对应生成产物', async t => {
  const { project, add } = await fixture(t);
  const old = await add('red', '320x180'), imported = await add('blue', '320x180');
  const { openDatabase } = require('./project-store.cjs');
  const { defineProvider } = require('./generation-provider.cjs');
  const { editProduction } = require('./agent-production-store.cjs');
  const proposal = { action: 'config', shotId: old.shot.id, kind: 'video', prompt: '旧方案', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '' };
  const configId = editProduction(project, proposal).entries.find(entry => entry.field === 'configs').key;
  const queue = new JobQueue(project, { providers: [defineProvider({ id: 'plan-fixture', displayName: 'fixture', model: 'fixture', sourceType: 'generated',
    executionLocation: 'local', realGeneration: true, sendsAssets: false, kinds: ['video'], cost: { mode: 'none' },
    run: async (_input, context) => {
      const db = openDatabase(project.rootPath);
      try { db.prepare("UPDATE generation_artifacts SET job_id = ?, source_type = 'generated' WHERE id = ?").run(context.job.id, old.artifact.id); }
      finally { db.close(); }
      return { state: 'succeeded', artifactId: old.artifact.id };
    } })] });
  t.after(() => queue.stop());
  const jobId = queue.enqueue({ kind: 'video', shotId: old.shot.id, shot: old.shot.shotNumber, script: '旧方案', prompt: '旧方案', durationSeconds: 4, configId });
  for (let i = 0; i < 300 && queue.list().find(job => job.id === jobId)?.status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(queue.list().find(job => job.id === jobId).status, 'succeeded');
  queue.select(jobId);
  let needsUpdate = true;
  const exporter = new VideoExporter(project, { productionState: () => ({ nodes: [{ jobId, needsUpdate }, { jobId: null, needsUpdate: true }] }) });
  t.after(() => exporter.stop());
  const beforeHash = await hashFile(old.source);
  assert.throws(() => exporter.prepare(options([old.shot.id])), /旧视频输入已变化.*旧素材仍保留/);
  assert.equal(exporter.prepare(options([imported.shot.id])).clips.length, 1, '其他导入素材不被无任务编号的过期记录误拦');
  assert.equal(await hashFile(old.source), beforeHash);
  assert.equal(queue.list().find(job => job.id === jobId).selected, true, '只阻止误导出，不删除历史或改变采用记录');
  needsUpdate = false;
  assert.equal(exporter.prepare(options([old.shot.id])).clips.length, 1, '恢复旧配置或采用匹配新输入的结果后可导出');
  const directExporter = new VideoExporter(project);
  editProduction(project, { ...proposal, prompt: '新方案', durationSeconds: 12 });
  assert.throws(() => directExporter.prepare(options([old.shot.id])), /旧视频输入已变化/, '直接生成的旧版本也核对当前配置，不能绕过画布检查');
  editProduction(project, proposal);
  assert.equal(directExporter.prepare(options([old.shot.id])).clips.length, 1, '恢复原输入后不因配置修订计数变化而误拦历史版本');
});

test('adopted fixed-voice dubbing exports with offset, checks stale selection and refuses truncated dialogue', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const first = await add('green', '320x180', true);
  const second = await add('yellow', '320x180');
  const source = path.join(root, 'dubbing.mp3');
  await fs.copyFile(path.join(__dirname, 'fixtures/dubbing.mp3'), source);
  const voice = saveVoice(project, { name: '旁白', provider: 'elevenlabs', voiceId: 'narrator', characterId: null });
  const audio = new AudioArtifactLibrary(project);
  const queue = new JobQueue(project, { providers: [createElevenLabsAudioProvider({ baseUrl: 'https://api.elevenlabs.io/v1', apiKey: 'fixture-key', model: 'eleven_multilingual_v2',
    fetchImpl: async () => new Response(await fs.readFile(source), { headers: { 'Content-Type': 'audio/mpeg' } }), registerArtifact: (file, options) => audio.register(file, options), findArtifact: id => audio.find(id) })] });
  t.after(() => queue.stop());
  const input = { kind: 'audio', shot: first.shot.shotNumber, shotId: first.shot.id, script: '旁白', prompt: '欢迎', voice, audioOffsetSeconds: 0.1 };
  const job = queue.enqueue(input);
  for (let i = 0; i < 300 && queue.list().find(item => item.id === job).status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(queue.list().find(item => item.id === job).status, 'succeeded');
  queue.select(job);
  const config = { ...options([first.shot.id, second.shot.id]), includeAudio: false, includeDubbing: true };
  const snapshot = confirmed(exporter, config);
  const output = path.join(root, 'dubbed.mp4');
  await exporter.export(snapshot, async () => output);
  assert.equal((await probe(output)).hasAudio, true, 'dubbing remains audible when original sound is disabled');
  const manifest = JSON.parse(await fs.readFile(`${output}.json`, 'utf8'));
  assert.equal(manifest.clips[0].dubbing.voice.voiceId, 'narrator');
  assert.equal(manifest.clips[0].dubbing.offsetSeconds, 0.1);
  assert.equal(manifest.clips[1].dubbing, undefined, 'undubbed clips receive silence');
  const mixed = path.join(root, 'mixed.mp4');
  await exporter.export(confirmed(exporter, { ...config, includeAudio: true }), async () => mixed);
  assert.equal((await probe(mixed)).hasAudio, true);
  writeWorkspace(project, { ...readWorkspace(project), cutTrims: { [first.artifact.id]: { shotId: first.shot.id, startSeconds: 0.05, endSeconds: 0.5 } } });
  assert.equal(exporter.prepare(config).clips[0].dubbing.offsetSeconds, 0.05, '保留整句配音并按裁切入点调整偏移');
  const trimmed = path.join(root, 'trimmed-dub.mp4');
  await exporter.export(confirmed(exporter, config), async () => trimmed);
  assert.ok(Math.abs((await probe(trimmed)).duration - 0.95) < 0.1);
  writeWorkspace(project, { ...readWorkspace(project), cutTrims: { [first.artifact.id]: { shotId: first.shot.id, startSeconds: 0.2, endSeconds: 0.5 } } });
  assert.throws(() => exporter.prepare(config), /裁切会截断配音/);
  writeWorkspace(project, { ...readWorkspace(project), cutTrims: {} });
  const other = queue.enqueue({ ...input, prompt: '另一版', audioOffsetSeconds: 0.2 });
  for (let i = 0; i < 300 && queue.list().find(item => item.id === other).status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  queue.select(other);
  await assert.rejects(exporter.export(snapshot, async () => path.join(root, 'stale.mp4')), /已变化/);
  const overflow = queue.enqueue({ ...input, prompt: '太迟', audioOffsetSeconds: 0.4 });
  for (let i = 0; i < 300 && queue.list().find(item => item.id === overflow).status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  queue.select(overflow);
  assert.throws(() => exporter.prepare(config), /配音超过镜头时长/);
});

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-composition-test-'));
  const project = await initializeProject(path.join(root, 'project'));
  const library = new MediaLibrary(project);
  const exporter = new VideoExporter(project);
  t.after(async () => {
    library.stop(); exporter.stop();
    for (let i = 0; i < 200 && library.active; i++) await new Promise(resolve => setTimeout(resolve, 20));
    await fs.rm(root, { recursive: true, force: true });
  });
  const add = async (color, size, audio = false, duration = 0.5) => {
    const shot = createShot(project, { title: color });
    const source = path.join(root, `${color}.mp4`);
    const args = ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${color}:s=${size}:r=30`];
    if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100');
    args.push('-t', String(duration), '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p');
    if (audio) args.push('-c:a', 'aac');
    args.push(source);
    await runTool('ffmpeg', args);
    const artifact = await library.registerArtifact(source, { shotId: shot.id });
    for (let i = 0; i < 300; i++) {
      const item = library.list().find(item => item.id === artifact.id);
      if (item.status === 'failed') assert.fail(item.error);
      if (item.status === 'ready') { library.selectArtifact(artifact.id); return { shot, artifact, source }; }
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail('media proxy timeout');
  };
  return { root, project, library, exporter, add };
}
const options = shotIds => ({ shotIds, aspectRatio: '16:9', resolution: '720p', includeAudio: true });
const confirmed = (exporter, input) => ({ ...input, fingerprint: exporter.prepare(input).fingerprint });

test('生成视频额外帧按请求时长合成，原件与导入视频保持完整', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const long = await add('red', '320x180', true, 2.25);
  const other = await add('blue', '320x180', true, 2.25);
  const imported = await add('green', '320x180');
  const originals = await Promise.all([long, other, imported].map(item => hashFile(item.source)));
  const { defineProvider } = require('./generation-provider.cjs');
  const { openDatabase } = require('./project-store.cjs');
  const queue = new JobQueue(project, { providers: [defineProvider({ id: 'duration-fixture', displayName: '时长夹具', model: 'fixture',
    sourceType: 'generated', executionLocation: 'local', realGeneration: true, sendsAssets: false, kinds: ['video'], cost: { mode: 'none' },
    run: async (input, context) => {
      const item = [long, other].find(item => item.shot.id === input.shotId);
      const db = openDatabase(project.rootPath);
      try { db.prepare("UPDATE generation_artifacts SET job_id = ?, source_type = 'generated' WHERE id = ?").run(context.job.id, item.artifact.id); }
      finally { db.close(); }
      return { state: 'succeeded', artifactId: item.artifact.id };
    } })] });
  t.after(() => queue.stop());
  for (const item of [long, other]) {
    const id = queue.enqueue({ kind: 'video', shotId: item.shot.id, shot: item.shot.shotNumber, script: '两秒镜头', prompt: '两秒镜头', durationSeconds: 2 });
    for (let i = 0; i < 300 && queue.list().find(job => job.id === id)?.status !== 'succeeded'; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(queue.list().find(job => job.id === id).status, 'succeeded');
    queue.select(id);
  }
  const input = options([long.shot.id, other.shot.id, imported.shot.id]);
  const preview = exporter.prepare(input);
  assert.deepEqual(preview.clips.map(clip => clip.playbackDuration), [2, 2, preview.clips[2].duration]);
  assert.ok(preview.clips[0].duration > 2, '原始媒体时长用于完整性核对和清单追踪');
  assert.equal(preview.duration, 4 + preview.clips[2].duration);
  require('./agent-production-store.cjs').editProduction(project, { action: 'config', shotId: long.shot.id,
    kind: 'video', prompt: '尚未重新生成', model: '', aspectRatio: '16:9', durationSeconds: 12, seed: '' });
  let observed = false;
  const { send } = exportAgent(t, project, exporter, async call => {
    const overview = await call('project_overview', {});
    assert.equal(overview.data.shots.find(shot => shot.id === long.shot.id).video.durationSeconds, 12);
    for (const clip of preview.clips) {
      const adopted = overview.data.shots.find(shot => shot.id === clip.shotId).adoptedVideo;
      assert.equal(adopted.duration, clip.duration);
      assert.equal(adopted.playbackDuration, clip.playbackDuration, 'Dono读到的合成时长必须与真实导出一致');
      assert.equal(adopted.requestedDurationSeconds, clip.sourceType === 'generated' ? 2 : null,
        '按采用任务的冻结时长，不读未生成的新配置或给导入视频硬加请求时长');
    }
    observed = true;
  });
  await send();
  assert.equal(observed, true);
  const output = path.join(root, 'timed.mp4');
  await exporter.export({ ...input, fingerprint: preview.fingerprint }, async () => output);
  assert.ok(Math.abs((await probe(output)).duration - preview.duration) < 0.05, '多个 AAC 片段的编码尾部不累加到镜头时间线上');
  assert.deepEqual(await Promise.all([long, other, imported].map(item => hashFile(item.source))), originals);
});

function exportAgent(t, project, exporter, script) {
  const queue = { list: () => [], info: () => { throw new Error('Export must never use a generation provider'); } };
  const modelFactory = () => ({ model: 'local-export-test', async converse({ tools }) {
    const call = async (name, args) => JSON.parse(await tools.find(tool => tool.name === name).execute(args));
    await script(call, tools);
    return { reply: '已准备本地导出。' };
  } });
  const runtime = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, videoExporter: exporter, modelFactory,
    prepareJobInput: () => { throw new Error('No generation allowed'); } });
  t.after(() => runtime.stopAll());
  const send = async (input = {}) => {
    const sent = await runtime.send({ text: '合成导出成片', ...input });
    if (runtime.turn) await runtime.turn.promise;
    return runtime.list(sent.threadId).find(run => run.kind === 'export');
  };
  return { runtime, send, queue, modelFactory };
}

test('Dono prepares without encoding, confirms once, composes adopted imports and retains results after restart', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const red = await add('red', '320x180');
  const blue = await add('blue', '360x640');
  const ws = readWorkspace(project);
  writeWorkspace(project, { ...ws, shotOrder: [blue.shot.id, red.shot.id], currentCut: [blue.shot.id, red.shot.id] });
  const args = { shots: null, aspectRatio: '16:9', resolution: '720p', includeAudio: true };
  const { runtime, send, queue, modelFactory } = exportAgent(t, project, exporter, async call => {
    const overview = await call('project_overview', {});
    assert.equal(overview.data.shots[0].versions, 0);
    assert.equal(overview.data.shots[0].adoptedVideo.id, red.artifact.id);
    const first = await call('video_export_prepare', args);
    assert.equal(first.status, 'waiting');
    assert.deepEqual(first.data.shots, ['S02', 'S01']);
    const replay = await call('video_export_prepare', args);
    assert.equal(replay.data.cardId, first.data.cardId);
    assert.equal(replay.replayed, true);
  });
  const card = await send();
  assert.equal(exporter.status().status, 'idle');
  assert.equal(runtime.list(card.threadId).filter(run => run.kind === 'export').length, 1);
  let dialogs = 0;
  const output = path.join(root, 'Dono.mp4');
  runtime.confirm(card.id, { chooseExportDestination: async () => { dialogs++; return output; } });
  assert.throws(() => runtime.confirm(card.id, { chooseExportDestination: async () => output }), /处理过/);
  await assert.rejects(exporter.export(confirmed(exporter, options([red.shot.id])), async () => output), /已有合成任务/);
  await runtime.exportTasks.get(card.id);
  const completed = runtime.get(card.id);
  assert.equal(completed.status, 'succeeded');
  assert.equal(dialogs, 1);
  assert.equal(completed.output.export.result.videoPath, await fs.realpath(output));
  const manifest = JSON.parse(await fs.readFile(`${output}.json`, 'utf8'));
  assert.deepEqual(manifest.clips.map(clip => clip.number), ['S02', 'S01']);
  assert.equal(manifest.output.sha256, await hashFile(output));
  assert.equal(queue.list().length, 0);
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, videoExporter: new VideoExporter(project), modelFactory, prepareJobInput: input => input });
  t.after(() => restarted.stopAll());
  assert.deepEqual(restarted.get(card.id).output, completed.output);
  assert.ok(completed.events.every(event => !JSON.stringify(event).includes(output)), 'events do not contain destination paths');
});

test('Dono export guards scope and pending changes, plan mode, stale order, cancelled dialogs and restart interruption', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const red = await add('red', '320x180');
  const blue = await add('blue', '320x180');
  const args = { shots: null, aspectRatio: '16:9', resolution: '720p', includeAudio: false };
  writeWorkspace(project, { ...readWorkspace(project), currentCut: [red.shot.id, blue.shot.id] });
  let result;
  let propose = false;
  const { runtime, send, queue, modelFactory } = exportAgent(t, project, exporter, async (call, tools) => {
    if (!tools.some(tool => tool.name === 'video_export_prepare')) { result = 'plan'; return; }
    if (propose) await call('shot_update', { shot: 'S01', title: '待确认标题', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
    result = await call('video_export_prepare', args);
  });
  assert.equal(await send({ mode: 'plan' }), undefined);
  assert.equal(result, 'plan');
  assert.equal(await send({ target: { type: 'shot', id: red.shot.id } }), undefined);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /范围|镜头/);
  propose = true;
  assert.equal(await send({ mode: 'ask' }), undefined);
  assert.equal(result.status, 'failed');
  assert.match(result.error, /尚未应用/);
  propose = false;
  const stale = await send();
  const ws = readWorkspace(project);
  writeWorkspace(project, { ...ws, shotOrder: [blue.shot.id, red.shot.id], currentCut: [blue.shot.id, red.shot.id] });
  let dialogs = 0;
  assert.throws(() => runtime.confirm(stale.id, { chooseExportDestination: async () => { dialogs++; return null; } }), /已变化/);
  assert.equal(dialogs, 0);
  const cancel = await send();
  assert.equal(runtime.get(stale.id).status, 'cancelled');
  runtime.confirm(cancel.id, { chooseExportDestination: async () => null });
  await runtime.exportTasks.get(cancel.id);
  assert.equal(runtime.get(cancel.id).status, 'cancelled');
  const changedDuringDialog = await send();
  runtime.confirm(changedDuringDialog.id, { chooseExportDestination: async () => {
    const ws = readWorkspace(project);
    writeWorkspace(project, { ...ws, shotOrder: [red.shot.id, blue.shot.id], currentCut: [red.shot.id, blue.shot.id] });
    return path.join(root, 'stale.mp4');
  } });
  await runtime.exportTasks.get(changedDuringDialog.id);
  assert.equal(runtime.get(changedDuringDialog.id).status, 'failed');
  assert.match(runtime.get(changedDuringDialog.id).error, /已变化/);
  await assert.rejects(fs.stat(path.join(root, 'stale.mp4')), { code: 'ENOENT' });
  const stopping = await send();
  let release;
  runtime.confirm(stopping.id, { chooseExportDestination: () => new Promise(resolve => { release = resolve; }) });
  const stop = runtime.stop(stopping.id);
  release(path.join(root, 'cancel.mp4'));
  assert.equal((await stop).status, 'cancelled');
  await assert.rejects(fs.stat(path.join(root, 'cancel.mp4')), { code: 'ENOENT' });
  const interrupted = await send();
  runtime.runs.withDb(db => runtime.runs.submitCard(db, interrupted.id, randomUUID(), false));
  const restarted = new AgentRuntime(project, { completionReviewer: require('./fixtures/completion-review.cjs'), queue, videoExporter: new VideoExporter(project), modelFactory, prepareJobInput: input => input });
  t.after(() => restarted.stopAll());
  assert.equal(restarted.get(interrupted.id).status, 'failed');
  assert.equal(restarted.get(interrupted.id).errorCode, 'interrupted');
});

test('composes adopted original videos in project order, normalizes formats and preserves mixed audio', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const red = await add('red', '320x240', true);
  const blue = await add('blue', '360x640');
  const green = await add('green', '640x360');
  const workspace = readWorkspace(project);
  writeWorkspace(project, { ...workspace, shotOrder: [blue.shot.id, red.shot.id, green.shot.id] });
  const input = options([red.shot.id, green.shot.id, blue.shot.id]);
  const preview = exporter.prepare(input);
  assert.deepEqual(preview.clips.map(clip => clip.shotId), [blue.shot.id, red.shot.id, green.shot.id]);
  const destination = path.join(root, '成片 with space.mp4');
  const result = await exporter.export({ ...input, fingerprint: preview.fingerprint }, async () => destination);
  assert.equal(result.shotCount, 3);
  assert.equal(exporter.status().status, 'succeeded');
  const info = await probe(destination);
  assert.equal(info.width, 1280); assert.equal(info.height, 720); assert.equal(info.hasAudio, true);
  assert.ok(Math.abs(info.duration - 1.5) < 0.2);
  const manifest = JSON.parse(await fs.readFile(result.manifestPath, 'utf8'));
  assert.deepEqual(manifest.clips.map(clip => clip.artifactId), [blue.artifact.id, red.artifact.id, green.artifact.id]);
  assert.equal(manifest.output.sha256, await hashFile(destination));
  for (const item of [red, blue, green]) assert.equal(await hashFile(item.source), item.artifact.sha256);
  // Inspect the centre pixel in each section; dimensions alone cannot catch a reversed edit.
  for (const [time, channel] of [[0.2, 2], [0.7, 0], [1.2, 1]]) {
    const pixel = path.join(root, `pixel-${time}.png`);
    await runTool('ffmpeg', ['-v', 'error', '-ss', String(time), '-i', destination, '-frames:v', '1', '-vf', 'crop=2:2:639:359,scale=1:1', pixel]);
    const bytes = await sharp(pixel).removeAlpha().raw().toBuffer();
    assert.ok(bytes[channel] > 80 && bytes[channel] > bytes[(channel + 1) % 3] + 60 && bytes[channel] > bytes[(channel + 2) % 3] + 60);
  }
  const moved = path.join(root, 'moved-project');
  await fs.rename(project.rootPath, moved);
  const reopened = new VideoExporter(await openProject(moved));
  assert.equal(reopened.prepare(input).fingerprint, preview.fingerprint, 'portable snapshot has no absolute source paths');
});

test('rejects stale order, foreign or duplicate shots and tampered sources without publishing outputs', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const first = await add('red', '320x180');
  const second = await add('blue', '320x180');
  const input = options([first.shot.id, second.shot.id]);
  const snapshot = confirmed(exporter, input);
  assert.throws(() => exporter.prepare(options([first.shot.id, first.shot.id])), /参数无效/);
  assert.throws(() => exporter.prepare(options([randomUUID()])), /不属于当前项目/);
  const missing = createShot(project, { title: '缺少版本' });
  assert.throws(() => exporter.prepare(options([missing.id])), /尚未采用/);
  writeWorkspace(project, { ...readWorkspace(project), shotOrder: [second.shot.id, first.shot.id] });
  await assert.rejects(exporter.export(snapshot, async () => assert.fail('stale snapshot must fail before dialog')), /已变化/);
  await fs.appendFile(path.join(project.rootPath, first.artifact.relativePath), 'changed');
  const destination = path.join(root, 'invalid.mp4');
  await assert.rejects(exporter.export(confirmed(exporter, input), async () => destination), /文件已变化/);
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
  await assert.rejects(fs.stat(`${destination}.json`), { code: 'ENOENT' });
  assert.equal(exporter.status().status, 'failed');
});

test('cancel, exclusive destinations and concurrent requests cannot replace existing files', async t => {
  const { root, exporter, add } = await fixture(t);
  const clip = await add('red', '320x180', true);
  const input = { ...options([clip.shot.id]), includeAudio: false, aspectRatio: '1:1' };
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const pending = exporter.export(confirmed(exporter, input), () => gate);
  await assert.rejects(exporter.export(confirmed(exporter, input), async () => null), /已有合成任务/);
  assert.throws(() => exporter.cancel(randomUUID()), /已结束或已变化/);
  exporter.cancel(exporter.status().id);
  release(path.join(root, 'cancelled.mp4'));
  assert.equal(await pending, null);
  assert.equal(exporter.status().status, 'cancelled');
  const destination = path.join(root, 'existing.mp4');
  await fs.writeFile(destination, 'keep');
  await assert.rejects(exporter.export(confirmed(exporter, input), async () => destination), /同名文件/);
  assert.equal(await fs.readFile(destination, 'utf8'), 'keep');
  const linked = path.join(root, 'linked.mp4');
  await fs.symlink(destination, linked);
  await assert.rejects(exporter.export(confirmed(exporter, input), async () => linked), /同名文件/);
  assert.equal(await fs.readFile(destination, 'utf8'), 'keep');
  const sidecar = path.join(root, 'sidecar.mp4');
  await fs.writeFile(`${sidecar}.json`, 'keep manifest');
  await assert.rejects(exporter.export(confirmed(exporter, input), async () => sidecar), /同名文件/);
  assert.equal(await fs.readFile(`${sidecar}.json`, 'utf8'), 'keep manifest');
  const cancelled = exporter.export(confirmed(exporter, input), async () => {
    setImmediate(() => exporter.cancel(exporter.status().id));
    return path.join(root, 'cancel-staging.mp4');
  });
  assert.equal(await cancelled, null);
  const result = await exporter.export(confirmed(exporter, input), async () => path.join(root, 'silent.mp4'));
  assert.equal(result.hasAudio, false); assert.equal(result.width, 720); assert.equal(result.height, 720);
});

test('cancelling the encoder removes incomplete output and allows a new export', async t => {
  const { root, exporter, add } = await fixture(t);
  const clip = await add('blue', '360x640');
  const input = { ...options([clip.shot.id]), resolution: '1080p', aspectRatio: '9:16' };
  const destination = path.join(root, 'cancelled-encoding.mp4');
  const pending = exporter.export(confirmed(exporter, input), async () => destination);
  let cancelled = false;
  for (let index = 0; index < 1000; index++) {
    if (exporter.status().phase === 'encoding') {
      exporter.cancel(exporter.status().id); cancelled = true; break;
    }
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.ok(cancelled);
  assert.equal(await pending, null);
  assert.equal(exporter.status().status, 'cancelled');
  await assert.rejects(fs.stat(destination), { code: 'ENOENT' });
  await assert.rejects(fs.stat(`${destination}.json`), { code: 'ENOENT' });
  const output = await exporter.export(confirmed(exporter, input), async () => destination);
  assert.equal(output.width, 1080); assert.equal(output.height, 1920);
});

test('当前成片导出使用独立清单顺序并阻止过期范围确认，范围外原件保留', async t => {
  const { project, exporter, add } = await fixture(t);
  const first = await add('red', '320x180'), second = await add('blue', '320x180');
  writeWorkspace(project, { ...readWorkspace(project), currentCut: [second.shot.id, first.shot.id], shotOrder: [first.shot.id, second.shot.id] });
  const input = { ...options([second.shot.id, first.shot.id]), scope: 'current' };
  const prepared = exporter.prepare(input);
  assert.deepEqual(prepared.clips.map(clip => clip.shotId), input.shotIds);
  const third = await add('green', '320x180');
  assert.deepEqual(exporter.prepare(input).clips.map(clip => clip.shotId), input.shotIds);
  writeWorkspace(project, { ...readWorkspace(project), currentCut: [first.shot.id] });
  assert.throws(() => exporter.prepare(input), /成片范围或顺序已变化/);
  await assert.rejects(exporter.export({ ...input, fingerprint: prepared.fingerprint }, async () => 'unused'), /成片范围或顺序已变化/);
  assert.equal(exporter.prepare(options([third.shot.id])).clips.length, 1, '用户显式导出单镜仍可访问范围外历史');
});

test('版本裁切保存、精确取入点、原声导出与原件保留，旧确认失效且另一采用版本不继承', async t => {
  const { root, project, exporter, library } = await fixture(t);
  const shot = createShot(project, { title: '变色本地夹具' });
  const source = path.join(root, 'two-colors.mp4');
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=1', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:d=2', '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source]);
  const artifact = await library.registerArtifact(source, { shotId: shot.id });
  for (let i = 0; i < 300 && library.list().find(item => item.id === artifact.id)?.status !== 'ready'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  library.selectArtifact(artifact.id);
  const before = await hashFile(source), input = options([shot.id]);
  const untrimmed = confirmed(exporter, input);
  const trim = { shotId: shot.id, startSeconds: 1.25, endSeconds: 1.75 };
  const base = writeWorkspace(project, { ...readWorkspace(project), currentCut: [shot.id], cutTrims: { [artifact.id]: trim } });
  assert.deepEqual(readWorkspace(await openProject(project.rootPath)).cutTrims[artifact.id], trim);
  assert.throws(() => writeWorkspace(project, { ...base, cutTrims: { [artifact.id]: { ...trim, endSeconds: 10 } } }), /裁切/);
  assert.throws(() => writeWorkspace(project, { ...base, cutTrims: { foreign: trim } }), /裁切视频版本/);
  await assert.rejects(exporter.export(untrimmed, async () => path.join(root, 'old.mp4')), /已变化/);
  const preview = exporter.prepare(input);
  assert.equal(preview.clips[0].startSeconds, 1.25); assert.equal(preview.duration, .5);
  const output = path.join(root, 'trimmed.mp4');
  await exporter.export(confirmed(exporter, input), async () => output);
  assert.ok(Math.abs((await probe(output)).duration - .5) < .06);
  assert.equal((await probe(output)).hasAudio, true);
  const image = path.join(root, 'frame.png');
  await runTool('ffmpeg', ['-v', 'error', '-i', output, '-frames:v', '1', image]);
  const pixel = await sharp(image).resize(1, 1).removeAlpha().raw().toBuffer();
  assert.ok(pixel[2] > 200 && pixel[0] < 30, `应从蓝色段开始，不能只改变总时长: ${pixel}`);
  const manifest = JSON.parse(await fs.readFile(`${output}.json`));
  assert.equal(manifest.clips[0].startSeconds, 1.25); assert.equal(manifest.clips[0].endSeconds, 1.75);
  assert.equal(await hashFile(source), before);
  const alternate = await library.registerArtifact(source, { shotId: shot.id });
  for (let i = 0; i < 300 && library.list().find(item => item.id === alternate.id)?.status !== 'ready'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  library.selectArtifact(alternate.id);
  assert.equal(exporter.prepare(input).duration, 2);
  assert.deepEqual(readWorkspace(project).cutTrims[artifact.id], trim);
  library.selectArtifact(artifact.id);
  assert.equal(exporter.prepare(input).duration, .5);
});

test('配音位置按视频/音频组合持久保存，不改生成输入，裁切变化与超时阻止误导出', async t => {
  const { root, project, exporter, library, add } = await fixture(t);
  const clip = await add('cyan', '320x180', false, 4);
  const { openDatabase } = require('./project-store.cjs');
  const id = randomUUID(), jobId = randomUUID(), relative = `exports/voice-${id}.mp3`;
  const file = path.join(project.rootPath, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await runTool('ffmpeg', ['-v', 'error', '-stream_loop', '7', '-i', path.join(__dirname, 'fixtures/dubbing.mp3'), '-t', '1', '-c:a', 'copy', file]);
  const duration = (await require('./audio-library.cjs').probeAudio(file)).duration;
  const input = { kind: 'audio', shotId: clip.shot.id, shot: clip.shot.shotNumber, script: '测试', prompt: '已存在台词', audioOffsetSeconds: .1 };
  const db = openDatabase(project.rootPath);
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO generation_jobs(id, project_id, shot_id, status, idempotency_key, input_json, source_type, created_at, updated_at) VALUES (?, ?, ?, 'succeeded', ?, ?, 'generated', ?, ?)").run(jobId, project.id, clip.shot.id, jobId, JSON.stringify(input), now, now);
    db.prepare("INSERT INTO generation_artifacts(id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type, width, height, duration, size_bytes, sha256, metadata_json, created_at, selected_at) VALUES (?, ?, ?, ?, 'audio', 'generated', ?, 'audio/mpeg', 0, 0, ?, ?, ?, '{}', ?, ?)").run(id, project.id, clip.shot.id, jobId, relative, duration, (await fs.stat(file)).size, await hashFile(file), now, now);
  } finally { db.close(); }
  const config = { ...options([clip.shot.id]), includeDubbing: true, includeAudio: false };
  const base = writeWorkspace(project, { ...readWorkspace(project), currentCut: [clip.shot.id], cutTrims: { [clip.artifact.id]: { shotId: clip.shot.id, startSeconds: 1, endSeconds: 3.5 } } });
  assert.match(exporter.prepare({ ...config, includeDubbing: false }).clips[0].audio.issue, /截断/);
  assert.throws(() => exporter.prepare(config), /截断/);
  const key = `${clip.artifact.id}:${id}`, placement = { shotId: clip.shot.id, videoArtifactId: clip.artifact.id, audioArtifactId: id, startSeconds: 1, offsetSeconds: .7 };
  const saved = writeWorkspace(project, { ...base, cutAudio: { [key]: placement } });
  assert.deepEqual(readWorkspace(await openProject(project.rootPath)).cutAudio[key], placement);
  const remote = writeWorkspace(project, { ...saved, script: '其他窗口编辑' });
  const merged = require('./workspace-store.cjs').saveWorkspace(project, { ...saved, cutAudio: { [key]: { ...placement, offsetSeconds: .6 } } }, saved).workspace;
  assert.equal(merged.script, remote.script); assert.equal(merged.cutAudio[key].offsetSeconds, .6);
  const snap = confirmed(exporter, config);
  assert.equal(exporter.prepare(config).clips[0].dubbing.offsetSeconds, .6);
  const output = path.join(root, 'aligned.mp4');
  await exporter.export(snap, async () => output);
  const rms = async (start, length, name) => {
    const stats = path.join(root, `${name}.txt`);
    await runTool('ffmpeg', ['-v', 'error', '-ss', String(start), '-i', output, '-t', String(length), '-vn', '-af', `astats=metadata=1,ametadata=print:file='${stats.replace(/\\/g, '/').replace(/:/g, '\\:')}'`, '-c:a', 'aac', '-f', 'null', '-']);
    const levels = [...(await fs.readFile(stats, 'utf8')).matchAll(/lavfi.astats.Overall.RMS_level=([^\n]+)/g)].map(match => match[1] === '-inf' ? -Infinity : Number(match[1]));
    assert.ok(levels.length); return Math.max(...levels);
  };
  assert.ok(await rms(.1, .3, 'quiet') < -70, '移位前静音'); assert.ok(await rms(.8, .3, 'speech') > -40, '镜头内0.6秒后出现配音');

  writeWorkspace(project, { ...readWorkspace(project), cutAudio: { [key]: { ...placement, offsetSeconds: .8 } } });
  await assert.rejects(exporter.export(snap, async () => path.join(root, 'stale-audio.mp4')), /已变化/);
  writeWorkspace(project, { ...readWorkspace(project), cutTrims: { [clip.artifact.id]: { shotId: clip.shot.id, startSeconds: 1.2, endSeconds: 3.5 } } });
  assert.throws(() => exporter.prepare(config), /裁切入点已变化/);
  for (const cutAudio of [[], { bogus: placement }, { [key]: { ...placement, offsetSeconds: -1 } }, { [key]: { ...placement, videoArtifactId: randomUUID() } }, { [key]: { ...placement, audioArtifactId: clip.artifact.id } }, { [key]: { ...placement, shotId: randomUUID() } }]) assert.throws(() => writeWorkspace(project, { ...readWorkspace(project), cutAudio }));
  const alternate = await library.registerArtifact(clip.source, { shotId: clip.shot.id });
  for (let i = 0; i < 300 && library.list().find(item => item.id === alternate.id)?.status !== 'ready'; i++) await new Promise(resolve => setTimeout(resolve, 10));
  library.selectArtifact(alternate.id);
  assert.equal(exporter.prepare(config).clips[0].dubbing.offsetSeconds, .1, '新采用视频不继承其他组合的人工偏移');
  library.selectArtifact(clip.artifact.id);
  assert.equal(readWorkspace(project).cutAudio[key].offsetSeconds, .8, '历史组合保留');
  const verify = openDatabase(project.rootPath); try { assert.deepEqual(JSON.parse(verify.prepare('SELECT input_json FROM generation_jobs WHERE id = ?').get(jobId).input_json), input); } finally { verify.close(); }
});

test('交付整理冻结当前采用原件与裁切，CSV防公式、同名保护，取消回滚且不含范围外素材', async t => {
  const { root, project, exporter, add } = await fixture(t);
  const first = await add('white', '320x180'), second = await add('black', '320x180');
  const input = { ...options([first.shot.id]), scope: 'current', includeDelivery: true };
  writeWorkspace(project, { ...readWorkspace(project), currentCut: [first.shot.id], reviewNotes: { [first.shot.id]: '=1+2' }, storyboardNotes: { [first.shot.id]: { framing: '特写', camera: '', action: '', dialogue: '', connection: '' } } });
  const preview = exporter.prepare(input), target = path.join(root, 'archive.mp4'), folder = `${target}.delivery`;
  await fs.mkdir(folder); await fs.writeFile(path.join(folder, 'keep.txt'), 'keep');
  await assert.rejects(exporter.export({ ...input, fingerprint: preview.fingerprint }, async () => target), /同名文件/);
  assert.equal(await fs.readFile(path.join(folder, 'keep.txt'), 'utf8'), 'keep'); await assert.rejects(fs.stat(target), { code: 'ENOENT' }); await fs.rm(folder, { recursive: true });
  const result = await exporter.export({ ...input, fingerprint: preview.fingerprint }, async () => target);
  assert.equal(result.deliveryPath, await fs.realpath(folder));
  const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8'));
  assert.equal(manifest.clips[0].delivery.storyboardNotes.framing, '特写');
  assert.equal(manifest.clips.length, 1); assert.equal(manifest.clips[0].artifactId, first.artifact.id);
  assert.equal(manifest.files.length, 1); assert.equal(manifest.files[0].sha256, first.artifact.sha256);
  assert.equal(await hashFile(path.join(folder, manifest.files[0].file)), first.artifact.sha256);
  const csv = await fs.readFile(path.join(folder, 'shots.csv'), 'utf8'); assert.ok(csv.includes("'=1+2")); assert.ok(!csv.includes(second.artifact.id));
  await assert.rejects(fs.stat(path.join(folder, 'subtitles-draft.srt')), { code: 'ENOENT' });
  const standard = JSON.parse(await fs.readFile(`${target}.json`, 'utf8')); assert.equal(standard.delivery.directory, path.basename(folder));
  const documents = require('./delivery-files.cjs').deliveryDocuments({ clips: [
    { ...preview.clips[0], playbackDuration: 2 },
    { ...preview.clips[0], playbackDuration: 1, dubbing: { artifactId: 'voice', offsetSeconds: .25, duration: .5, text: '<hello>\n\n已有文本' } },
  ] }, { file: 'movie.mp4' });
  assert.match(documents['subtitles-draft.srt'], /00:00:02,250 --> 00:00:02,750/); assert.match(documents['subtitles-draft.srt'], /＜hello＞ 已有文本/);
  const cancelled = path.join(root, 'cancelled.mp4');
  const originalWrite = fs.writeFile;
  try {
    fs.writeFile = async (file, ...args) => { if (String(file).endsWith('/cancelled.mp4.delivery/shots.csv')) exporter.cancel(exporter.status().id); return originalWrite(file, ...args); };
    assert.equal(await exporter.export(confirmed(exporter, input), async () => cancelled), null);
  } finally { fs.writeFile = originalWrite; }
  for (const file of [cancelled, `${cancelled}.json`, `${cancelled}.delivery`]) await assert.rejects(fs.stat(file), { code: 'ENOENT' });
  assert.equal(exporter.status().status, 'cancelled');
  assert.equal(await hashFile(path.join(project.rootPath, first.artifact.relativePath)), first.artifact.sha256);
});

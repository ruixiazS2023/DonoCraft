const { operationError } = require('./operation-error.cjs');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const { createReadStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');
const { openDatabase } = require('./project-store.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
const { safePath, runTool, probe, inputArgs, hashFile } = require('./media-library.cjs');
const { audioPlacement } = require('../shared/audio-placement.cjs');
const { clipRange } = require('../shared/clip-range.cjs');
const { probeAudio } = require('./audio-library.cjs');

const exportInput = z.object({
  scope: z.literal('current').optional(),
  shotIds: z.array(z.string().uuid()).min(1).max(100),
  aspectRatio: z.enum(['16:9', '9:16', '1:1']),
  resolution: z.enum(['720p', '1080p']),
  includeAudio: z.boolean(),
  includeDubbing: z.boolean().optional(),
  includeDelivery: z.boolean().optional(),
}).strict();
const confirmedInput = exportInput.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const sizes = { '720p': { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [720, 720] },
  '1080p': { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080] } };

async function assertAvailable(file) {
  try { await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('导出位置已有同名文件，请选择新的文件名');
}

class VideoExporter {
  constructor(project, { productionState = () => ({ nodes: [] }) } = {}) {
    this.project = project;
    this.productionState = productionState;
    this.controller = null;
    this.stopped = false;
    this.state = { id: null, status: 'idle', phase: null, currentClip: 0, clipCount: 0, result: null, error: null };
  }

  status() { return structuredClone(this.state); }
  cancel(id) {
    if (!this.controller || id !== this.state.id) throw new Error('合成任务已结束或已变化');
    this.controller.abort();
  }
  stop() { this.stopped = true; this.controller?.abort(); }

  prepare(input) {
    const parsed = exportInput.safeParse(input);
    if (!parsed.success || new Set(parsed.data.shotIds).size !== parsed.data.shotIds.length) throw new Error('合成导出参数无效');
    const options = parsed.data;
    const outdated = new Map(this.productionState().nodes.filter(node => node.needsUpdate).map(node => [node.jobId, node]));
    const workspace = readWorkspace(this.project);
    if (options.scope === 'current' && JSON.stringify(options.shotIds) !== JSON.stringify(workspace.currentCut)) throw new Error('当前成片范围或顺序已变化，请重新核对');
    const order = new Map((options.scope === 'current' ? workspace.currentCut : workspace.shotOrder).map((id, index) => [id, index]));
    const configChanged = input => {
      const config = workspace.configs[input?.configId];
      return Boolean(config && (['prompt', 'aspectRatio', 'durationSeconds'].some(key => config[key] !== input[key])
        || (config.model && config.model !== input.model) || (config.kind === 'audio' && ((config.voiceProfileId ?? null) !== (input.voice?.id ?? null)
          || (config.audioOffsetSeconds ?? 0) !== (input.audioOffsetSeconds ?? 0)))));
    };
    const db = openDatabase(this.project.rootPath);
    let clips;
    try {
      const shot = db.prepare('SELECT id, shot_number AS number, title, status FROM shots WHERE project_id = ? AND id = ?');
      const adopted = db.prepare(`SELECT a.id AS artifactId, a.relative_path AS relativePath, a.source_type AS sourceType,
        a.job_id AS jobId, a.width, a.height, a.duration, a.size_bytes AS sizeBytes, a.sha256, m.status AS mediaStatus, j.status AS jobStatus, j.input_json AS inputJson
        FROM generation_artifacts a LEFT JOIN media_items m ON m.artifact_id = a.id AND m.project_id = a.project_id
        LEFT JOIN generation_jobs j ON j.id = a.job_id AND j.project_id = a.project_id
        WHERE a.project_id = ? AND a.shot_id = ? AND a.kind = 'video' AND a.selected_at IS NOT NULL`);
      clips = options.shotIds.map(id => {
        const item = shot.get(this.project.id, id);
        if (!item) throw new Error('合成镜头不存在或不属于当前项目');
        const artifacts = adopted.all(this.project.id, id);
        if (artifacts.length !== 1) throw new Error(`${item.number} 尚未采用唯一视频版本`);
        const artifact = artifacts[0];
        if (artifact.jobId && (outdated.has(artifact.jobId) || configChanged(JSON.parse(artifact.inputJson || '{}')))) throw new Error(`「${item.title}」的旧视频输入已变化，请按新方案生成并采用后再导出；旧素材仍保留在历史版本中`);
        if (artifact.mediaStatus !== 'ready' || (artifact.jobId && artifact.jobStatus !== 'succeeded')) {
          throw new Error(`${item.number} 的采用视频尚未就绪`);
        }
        if (!Number.isFinite(artifact.duration) || artifact.duration <= 0 || !Number.isSafeInteger(artifact.sizeBytes) || artifact.sizeBytes <= 0 ||
            !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw new Error(`${item.number} 的视频记录无效`);
        const { mediaStatus, jobStatus, inputJson: _inputJson, ...source } = artifact;
        const generatedInput = JSON.parse(_inputJson || '{}');
        // Providers can return a few extra frames. Keep the source intact and
        // respect the requested shot duration in the assembled timeline.
        const range = clipRange(source.duration, source.sourceType === 'generated' ? generatedInput.durationSeconds : null, workspace.cutTrims[source.artifactId]);
        const { playbackDuration, startSeconds, endSeconds } = range;
        const audios = db.prepare(`SELECT a.id AS artifactId, a.relative_path AS relativePath, a.job_id AS jobId,
          a.duration, a.size_bytes AS sizeBytes, a.sha256, j.status, j.input_json AS inputJson FROM generation_artifacts a
          JOIN generation_jobs j ON j.id = a.job_id AND j.project_id = a.project_id
          WHERE a.project_id = ? AND a.shot_id = ? AND a.kind = 'audio' AND a.selected_at IS NOT NULL`).all(this.project.id, id);
        let audio;
        if (audios.length > 1) audio = { issue: `${item.number} 存在多个采用配音` };
        else if (audios.length) {
          const { status, inputJson, ...record } = audios[0];
          const input = JSON.parse(inputJson || '{}');
          const originalOffset = input.audioOffsetSeconds ?? 0;
          const placement = workspace.cutAudio[`${source.artifactId}:${record.artifactId}`];
          const position = audioPlacement(record.duration, range, originalOffset, placement);
          let sourceIssue = '';
          if (status !== 'succeeded' || !Number.isFinite(record.duration) || record.duration <= 0 ||
              !Number.isFinite(originalOffset) || originalOffset < 0 || originalOffset > 20 || !Number.isSafeInteger(record.sizeBytes) || record.sizeBytes <= 0 ||
              !/^[a-f0-9]{64}$/.test(record.sha256)) sourceIssue = '配音未就绪';
          if (outdated.has(record.jobId) || configChanged(input)) sourceIssue = '旧配音输入已变化，请更新并采用后再导出';
          audio = { ...record, ...position, issue: sourceIssue || position.issue, sourceIssue, originalOffset, voice: input.voice ? Object.fromEntries(['id', 'name', 'provider', 'voiceId', 'characterId', 'revision'].map(key => [key, input.voice[key]])) : undefined, text: input.prompt || '' };
        }
        if (options.includeDubbing && audio?.issue) throw new Error(`${item.number} 的${audio.issue}`);
        const parameters = Object.fromEntries(['kind', 'prompt', 'model', 'aspectRatio', 'durationSeconds', 'seed', 'videoInputMode', 'audioOffsetSeconds'].filter(key => ['string', 'number', 'boolean'].includes(typeof generatedInput[key])).map(key => [key, generatedInput[key]]));
        return { ...(options.includeDelivery ? { delivery: { storyboardNotes: workspace.storyboardNotes[item.id] || null, reviewStatus: item.status, reviewNote: workspace.reviewNotes[item.id] || '', description: workspace.descriptions[item.id] || '', parameters } } : {}), shotId: item.id, number: item.number, title: item.title, ...source, ...range,
          ...(audio ? { audio } : {}), ...(options.includeDubbing && audio ? { dubbing: audio } : {}) };

      }).sort((a, b) => (order.get(a.shotId) ?? Infinity) - (order.get(b.shotId) ?? Infinity) || a.number.localeCompare(b.number, undefined, { numeric: true }));
    } finally { db.close(); }
    const duration = clips.reduce((total, clip) => total + clip.playbackDuration, 0);
    if (duration > 21600) throw new Error('合成视频总时长不能超过六小时');
    const [width, height] = sizes[options.resolution][options.aspectRatio];
    const snapshot = { version: 1, projectId: this.project.id, options: { ...options, shotIds: clips.map(clip => clip.shotId) },
      width, height, fps: 24, duration, clips };
    const fingerprint = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
    return { ...snapshot, fingerprint };
  }

  async export(input, chooseDestination) {
    if (this.controller || this.stopped) throw new Error('已有合成任务在运行或应用正在退出');
    const parsed = confirmedInput.safeParse(input);
    if (!parsed.success) throw new Error('合成导出参数无效');
    const { fingerprint, ...options } = parsed.data;
    const snapshot = this.prepare(options);
    const hasAudio = options.includeAudio || Boolean(options.includeDubbing && snapshot.clips.some(clip => clip.dubbing));
    if (snapshot.fingerprint !== fingerprint) throw new Error('采用版本或镜头顺序已变化，请重新准备合成');
    const controller = this.controller = new AbortController();
    const { signal } = controller;
    this.state = { id: randomUUID(), status: 'running', phase: 'choosing', currentClip: 0, clipCount: snapshot.clips.length, result: null, error: null };
    let temporary;
    const published = [];
    let publishedDelivery;
    try {
      const requested = await chooseDestination();
      if (!requested || signal.aborted) { this.state.status = 'cancelled'; return null; }
      if (this.prepare(options).fingerprint !== fingerprint) throw new Error('采用版本或镜头顺序已变化，请重新准备合成');
      if (typeof requested !== 'string' || !path.isAbsolute(requested) || path.extname(requested).toLowerCase() !== '.mp4') throw new Error('成片导出路径必须为 MP4');
      const parent = await fs.realpath(path.dirname(requested));
      const videoPath = path.join(parent, path.basename(requested));
      const manifestPath = `${videoPath}.json`;
      const deliveryPath = options.includeDelivery ? `${videoPath}.delivery` : null;
      await assertAvailable(videoPath); await assertAvailable(manifestPath); if (deliveryPath) await assertAvailable(deliveryPath);
      // Freeze private copies before encoding so later adoption edits cannot change this export.
      temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-video-export-'));
      this.state.phase = 'staging';
      const sources = [];
      for (const [index, clip] of snapshot.clips.entries()) {
        signal.throwIfAborted();
        const source = await safePath(this.project.rootPath, clip.relativePath);
        const staged = path.join(temporary, `source-${index}${path.extname(source)}`);
        await fs.copyFile(source, staged, constants.COPYFILE_EXCL);
        if ((await fs.stat(staged)).size !== clip.sizeBytes || await hashFile(staged, signal) !== clip.sha256) throw new Error(`${clip.number} 的视频文件已变化，请重新登记`);
        const info = await probe(staged, signal);
        if (info.width !== clip.width || info.height !== clip.height || Math.abs(info.duration - clip.duration) > 0.1) throw new Error(`${clip.number} 的视频规格与记录不匹配`);
        let audioFile;
        if (clip.dubbing) {
          audioFile = path.join(temporary, `voice-${index}.mp3`);
          await fs.copyFile(await safePath(this.project.rootPath, clip.dubbing.relativePath), audioFile, constants.COPYFILE_EXCL);
          if ((await fs.stat(audioFile)).size !== clip.dubbing.sizeBytes || await hashFile(audioFile, signal) !== clip.dubbing.sha256) throw new Error(`${clip.number} 的配音文件已变化`);
          const audio = await probeAudio(audioFile, signal);
          if (Math.abs(audio.duration - clip.dubbing.duration) > 0.05) throw new Error(`${clip.number} 的配音时长已变化`);
        }
        sources.push({ file: staged, info, audioFile, duration: clip.playbackDuration, startSeconds: clip.startSeconds, offsetSeconds: clip.dubbing?.offsetSeconds || 0 });
      }
      const segments = [];
      for (const [index, source] of sources.entries()) {
        signal.throwIfAborted();
        this.state.phase = 'encoding'; this.state.currentClip = index + 1;
        const segment = `segment-${index}.mp4`;
        const args = ['-hide_banner', '-v', 'error', '-nostdin', '-n', '-ss', String(source.startSeconds), ...inputArgs(source.file)];
        if (source.audioFile) args.push('-protocol_whitelist', 'file', '-f', 'mp3', '-i', source.audioFile);
        else if (hasAudio && (!options.includeAudio || !source.info.hasAudio)) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
        args.push('-map', '0:v:0', '-sn', '-dn', '-map_metadata', '-1', '-map_chapters', '-1',
          '-vf', `scale=${snapshot.width}:${snapshot.height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${snapshot.width}:${snapshot.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,setpts=PTS-STARTPTS`,
          '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-threads', '2');
        if (hasAudio) {
          if (source.audioFile) {
            const speech = `[1:a:0]aresample=48000,aformat=channel_layouts=stereo,adelay=${Math.round(source.offsetSeconds * 1000)}:all=1,apad`;
            const filter = options.includeAudio && source.info.hasAudio
              ? `${speech}[voice];[0:a:0]aresample=48000,aformat=channel_layouts=stereo,apad[original];[original][voice]amix=inputs=2:duration=longest:normalize=0[out]`
              : `${speech}[out]`;
            args.push('-filter_complex', filter, '-map', '[out]');
          } else args.push('-map', options.includeAudio && source.info.hasAudio ? '0:a:0' : '1:a:0', '-af', 'aresample=48000,apad');
          args.push('-ac', '2', '-ar', '48000', '-c:a', 'aac', '-b:a', '128k');
        }
        else args.push('-an');
        args.push('-t', String(source.duration), '-movflags', '+faststart', path.join(temporary, segment));
        await runTool('ffmpeg', args, { signal, timeout: 30 * 60 * 1000 });
        segments.push(segment);
      }
      signal.throwIfAborted();
      this.state.phase = 'assembling';
      const list = path.join(temporary, 'segments.txt');
      await fs.writeFile(list, segments.map((file, index) => `file '${file}'\nduration ${sources[index].duration}`).join('\n'), { flag: 'wx', mode: 0o600 });
      const encoded = path.join(temporary, 'movie.mp4');
      await runTool('ffmpeg', ['-hide_banner', '-v', 'error', '-nostdin', '-n', '-protocol_whitelist', 'file', '-f', 'concat', '-safe', '1', '-i', list,
        '-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy', '-t', String(snapshot.duration), '-map_metadata', '-1', '-movflags', '+faststart', encoded], { signal, timeout: 30 * 60 * 1000 });
      const info = await probe(encoded, signal);
      if (info.width !== snapshot.width || info.height !== snapshot.height || info.hasAudio !== hasAudio ||
          Math.abs(info.duration - snapshot.duration) > snapshot.clips.length * 0.15) throw new Error('合成视频规格检查未通过');
      const output = { file: path.basename(videoPath), mimeType: 'video/mp4', ...info, fps: 24,
        sizeBytes: (await fs.stat(encoded)).size, sha256: await hashFile(encoded, signal) };
      signal.throwIfAborted();
      this.state.phase = 'publishing';
      const videoHandle = await fs.open(videoPath, 'wx', 0o600);
      published.push(videoPath);
      try {
        await pipeline(createReadStream(encoded), videoHandle.createWriteStream(), { signal });
      } finally { await videoHandle.close(); }
      const manifest = { ...snapshot, generatedAt: new Date().toISOString(), output };
      if (deliveryPath) {
        signal.throwIfAborted();
        // Own this directory exclusively before writing; never remove a pre-existing destination.
        await fs.mkdir(deliveryPath, { mode: 0o700 }); publishedDelivery = deliveryPath;
        await fs.mkdir(path.join(deliveryPath, 'sources'), { mode: 0o700 });
        const files = [];
        for (const [index, clip] of snapshot.clips.entries()) {
          for (const [kind, source, record] of [['video', sources[index].file, clip], ['audio', sources[index].audioFile, clip.dubbing]]) {
            if (!source || !record) continue;
            signal.throwIfAborted();
            const file = `sources/${String(index + 1).padStart(3, '0')}-${kind}-${record.artifactId}${path.extname(source).toLowerCase()}`;
            const handle = await fs.open(path.join(deliveryPath, file), 'wx', 0o600);
            try { await pipeline(createReadStream(source), handle.createWriteStream(), { signal }); } finally { await handle.close(); }
            files.push({ file, shotId: clip.shotId, artifactId: record.artifactId, kind, sizeBytes: record.sizeBytes, sha256: record.sha256 });
          }
        }
        const documents = require('./delivery-files.cjs').deliveryDocuments(snapshot, output);
        documents['manifest.json'] = `${JSON.stringify({ ...manifest, files }, null, 2)}\n`;
        for (const [name, text] of Object.entries(documents)) { signal.throwIfAborted(); await fs.writeFile(path.join(deliveryPath, name), text, { flag: 'wx', mode: 0o600 }); }
        manifest.delivery = { directory: path.basename(deliveryPath), files, documents: Object.keys(documents), subtitles: documents['subtitles-draft.srt'] ? 'draft_from_dubbing_text' : 'none' };
      }

      // Exclusive creation never truncates an existing file, even if it appeared during rendering.
      const handle = await fs.open(manifestPath, 'wx', 0o600);
      published.push(manifestPath);
      try { await handle.writeFile(`${JSON.stringify(manifest, null, 2)}\n`); } finally { await handle.close(); }
      signal.throwIfAborted();
      this.state.result = { videoPath, manifestPath, ...(deliveryPath ? { deliveryPath } : {}), shotCount: snapshot.clips.length, ...info };
      this.state.status = 'succeeded';
      return this.state.result;
    } catch (error) {
      if (publishedDelivery) await fs.rm(publishedDelivery, { recursive: true, force: true }).catch(() => {});
      await Promise.all(published.map(file => fs.unlink(file).catch(() => {})));
      this.state.status = signal.aborted ? 'cancelled' : 'failed';
      this.state.error = signal.aborted ? null : error.code ? operationError(error, '合成导出失败') : error.message;
      if (signal.aborted) return null;
      throw new Error(this.state.error);
    } finally {
      if (temporary) await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
      this.controller = null;
    }
  }
}

module.exports = { VideoExporter };

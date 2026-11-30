const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { z } = require('zod');
const { openDatabase } = require('./project-store.cjs');
const { readWorkspace } = require('./workspace-store.cjs');
const { safePath, hashFile, runTool } = require('./media-library.cjs');

const voiceFields = z.object({ id: z.string().uuid(), name: z.string().min(1).max(80), provider: z.enum(['elevenlabs', 'minimax', 'custom']),
  voiceId: z.string().regex(/^[a-zA-Z0-9_(). -]{1,120}$/), characterId: z.string().regex(/^[\w:-]{1,128}$/).nullable(), revision: z.number().int().min(1) });
const validVoiceId = value => value.voiceId.trim() === value.voiceId && (value.provider !== 'elevenlabs' || /^[a-zA-Z0-9_-]+$/.test(value.voiceId));
const voiceSnapshotSchema = voiceFields.refine(validVoiceId, '音色 ID 格式无效');
const voiceInput = voiceFields.omit({ id: true, revision: true }).extend({ id: z.string().uuid().optional(), revision: z.number().int().min(1).optional() }).strict().refine(validVoiceId, '音色 ID 格式无效');
const audioReferenceSchema = z.object({ jobId: z.string().uuid().nullable(), artifactId: z.string().uuid(), name: z.string().min(1).max(80),
  mimeType: z.enum(['audio/mpeg', 'audio/wav']), duration: z.number().min(2).max(30), sizeBytes: z.number().int().positive().max(15 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict();

function withDb(project, operation) {
  const db = openDatabase(project.rootPath);
  try { return operation(db); } finally { db.close(); }
}
function listVoices(project) {
  return withDb(project, db => db.prepare('SELECT id, name, provider, voice_id AS voiceId, character_id AS characterId, revision FROM voice_profiles WHERE project_id = ? ORDER BY name').all(project.id));
}
function voiceSnapshot(project, id) {
  const voice = listVoices(project).find(voice => voice.id === id);
  if (!voice) throw new Error('请选择项目中的固定音色');
  return voiceSnapshotSchema.parse(voice);
}
function audioReferenceSnapshot(project, artifactId) {
  if (!z.string().uuid().safeParse(artifactId).success) throw new Error('声音参考素材编号无效');
  const row = withDb(project, db => db.prepare(`SELECT a.id AS artifactId, a.job_id AS jobId, a.duration, a.size_bytes AS sizeBytes,
    a.sha256, a.mime_type AS mimeType, j.input_json AS inputJson, a.metadata_json AS metadata FROM generation_artifacts a
    LEFT JOIN generation_jobs j ON j.id = a.job_id AND j.project_id = a.project_id
    WHERE a.project_id = ? AND a.id = ? AND a.kind = 'audio' AND
      (a.source_type = 'imported' OR (a.source_type = 'generated' AND j.status = 'succeeded'))`).get(project.id, artifactId));
  if (!row) throw new Error('声音参考需要当前项目中已导入的音频或已完成的真实配音');
  const { inputJson, metadata, ...snapshot } = row;
  const input = inputJson ? JSON.parse(inputJson) : {}, details = JSON.parse(metadata);
  const checked = audioReferenceSchema.safeParse({ ...snapshot, name: (details.originalName || input.voice?.name || '配音参考').slice(0, 80) });
  if (!checked.success) throw new Error('声音参考需为 2–30 秒、不超过 15 MB 的项目 MP3/WAV');
  return checked.data;
}
function listAudioReferences(project) {
  const ids = withDb(project, db => db.prepare("SELECT id FROM generation_artifacts WHERE project_id = ? AND kind = 'audio' AND source_type IN ('generated','imported') ORDER BY created_at DESC LIMIT 300").all(project.id));
  return ids.flatMap(({ id }) => { try { return [audioReferenceSnapshot(project, id)]; } catch { return []; } });
}
function saveVoice(project, input) {
  const value = voiceInput.parse(input);
  if (!value.name.trim()) throw new Error('音色名称不能为空');
  if (/[\u0000-\u001f\u007f]/.test(value.name)) throw new Error('音色名称无效');
  if (value.characterId && readWorkspace(project).scriptEntities[value.characterId]?.type !== 'character') throw new Error('音色只能绑定当前项目角色');
  return withDb(project, db => db.transaction(() => {
    const previous = value.id ? db.prepare('SELECT revision FROM voice_profiles WHERE id = ? AND project_id = ?').get(value.id, project.id) : null;
    if (value.id && (!previous || previous.revision !== value.revision)) throw new Error('音色已变化，请重新读取');
    const id = value.id || randomUUID();
    const occupied = value.characterId && db.prepare('SELECT id FROM voice_profiles WHERE project_id = ? AND character_id = ? AND id != ?').get(project.id, value.characterId, id);
    if (occupied) throw new Error('该角色已有固定音色，请编辑原音色');
    const revision = (previous?.revision || 0) + 1;
    db.prepare(`INSERT INTO voice_profiles (id, project_id, name, provider, voice_id, character_id, revision, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, provider = excluded.provider, voice_id = excluded.voice_id, character_id = excluded.character_id, revision = excluded.revision, updated_at = excluded.updated_at`)
      .run(id, project.id, value.name.trim(), value.provider, value.voiceId, value.characterId, revision, new Date().toISOString());
    return { id, name: value.name.trim(), provider: value.provider, voiceId: value.voiceId, characterId: value.characterId, revision };
  })());
}
async function probeAudio(file, signal) {
  const data = JSON.parse(await runTool('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mp3', '-i', file,
    '-show_entries', 'format=duration:stream=codec_type', '-of', 'json'], { signal }));
  const duration = Number(data.format?.duration);
  if (!data.streams?.some(stream => stream.codec_type === 'audio') || data.streams.some(stream => stream.codec_type === 'video') ||
      !Number.isFinite(duration) || duration <= 0 || duration > 600) throw new Error('配音文件无效或超过十分钟');
  return { duration };
}

class AudioArtifactLibrary {
  constructor(project) { this.project = project; }
  find(jobId) { return withDb(this.project, db => db.prepare("SELECT id, relative_path AS relativePath, duration, size_bytes AS sizeBytes, sha256 FROM generation_artifacts WHERE project_id = ? AND job_id = ? AND kind = 'audio' AND source_type = 'generated'").get(this.project.id, jobId)); }
  async importReference(source, signal, assertCurrent = () => {}) {
    const extension = path.extname(source).toLowerCase();
    if (!['.mp3', '.wav'].includes(extension)) throw new Error('声音参考只支持 MP3/WAV');
    let handle, destination;
    try {
      handle = await fs.open(source, require('node:fs').constants.O_RDONLY | (require('node:fs').constants.O_NOFOLLOW || 0));
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || stat.size > 15 * 1024 * 1024) throw new Error('音频需为不超过15MB的独立文件');
      const bounded = Buffer.alloc(stat.size + 1); let length = 0;
      while (length < bounded.length) { const part = await handle.read(bounded, length, bounded.length - length, length); if (!part.bytesRead) break; length += part.bytesRead; signal?.throwIfAborted(); }
      if (length !== stat.size) throw new Error('音频源文件已变化');
      const bytes = bounded.subarray(0, length);
      const id = randomUUID(), relative = `assets/audio/${id}${extension}`;
      destination = await safePath(this.project.rootPath, relative, true);
      await fs.writeFile(destination, bytes, { flag: 'wx', mode: 0o600 });
      const info = JSON.parse(await runTool('ffprobe', ['-v','error','-protocol_whitelist','file','-f',extension === '.mp3' ? 'mp3' : 'wav','-i',destination,'-show_entries','format=duration:stream=codec_type,codec_name','-of','json'], { signal }));
      const duration = Number(info.format?.duration), mimeType = extension === '.mp3' ? 'audio/mpeg' : 'audio/wav';
      if (!info.streams?.some(stream => stream.codec_type === 'audio') || info.streams.some(stream => stream.codec_type !== 'audio') || !Number.isFinite(duration)) throw new Error('音频内容无效');
      const snapshot = audioReferenceSchema.parse({ artifactId: id, jobId: null, name: path.basename(source).slice(0,80), mimeType, duration, sizeBytes: bytes.length,
        sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex') });
      signal?.throwIfAborted(); assertCurrent();
      withDb(this.project, db => db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type,
        width, height, duration, size_bytes, sha256, metadata_json, created_at) VALUES (?, ?, NULL, NULL, 'audio', 'imported', ?, ?, 0, 0, ?, ?, ?, ?, ?)`)
        .run(id, this.project.id, relative, mimeType, duration, bytes.length, snapshot.sha256, JSON.stringify({originalName:snapshot.name}), new Date().toISOString()));
      return snapshot;
    } catch (error) { if (destination) await fs.rm(destination, { force: true }); throw error; }
    finally { await handle?.close(); }
  }
  async register(source, { shotId, jobId, signal }) {
    if (!z.string().uuid().safeParse(shotId).success || !z.string().uuid().safeParse(jobId).success) throw new Error('配音归属编号无效');
    const existing = this.find(jobId);
    if (existing) return existing;
    const stat = await fs.lstat(source);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > 20 * 1024 * 1024) throw new Error('配音文件需为不超过 20 MB 的独立文件');
    const id = randomUUID(), relative = `exports/audio/${shotId}/${id}.mp3`;
    const destination = await safePath(this.project.rootPath, relative, true);
    try {
      await fs.copyFile(source, destination, require('node:fs').constants.COPYFILE_EXCL);
      const { duration } = await probeAudio(destination, signal);
      const sizeBytes = (await fs.stat(destination)).size, sha256 = await hashFile(destination, signal);
      if (sizeBytes !== stat.size || sha256 !== await hashFile(source, signal)) throw new Error('配音源文件已变化');
      return withDb(this.project, db => db.transaction(() => {
        const job = db.prepare('SELECT status, provider_status AS providerStatus, shot_id AS shotId, input_json AS input FROM generation_jobs WHERE id = ? AND project_id = ?').get(jobId, this.project.id);
        if (!job || job.providerStatus === 'stopped_unknown' || !['running', 'reconciling'].includes(job.status) || job.shotId !== shotId || JSON.parse(job.input).kind !== 'audio') throw new Error('配音任务已结束或归属无效');
        db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type,
          width, height, duration, size_bytes, sha256, metadata_json, created_at) VALUES (?, ?, ?, ?, 'audio', 'generated', ?, 'audio/mpeg', 0, 0, ?, ?, ?, '{}', ?)`)
          .run(id, this.project.id, shotId, jobId, relative, duration, sizeBytes, sha256, new Date().toISOString());
        return { id, relativePath: relative, duration, sizeBytes, sha256 };
      })());
    } catch (error) { await fs.rm(destination, { force: true }); throw error; }
  }
  async preview(id) {
    if (!z.string().uuid().safeParse(id).success) throw new Error('配音编号无效');
    const item = withDb(this.project, db => db.prepare("SELECT relative_path AS relativePath, size_bytes AS sizeBytes, sha256 FROM generation_artifacts WHERE project_id = ? AND id = ? AND kind = 'audio'").get(this.project.id, id));
    if (!item) throw new Error('配音不存在');
    const file = await safePath(this.project.rootPath, item.relativePath);
    if ((await fs.stat(file)).size !== item.sizeBytes || await hashFile(file) !== item.sha256) throw new Error('配音文件已变化');
    return file;
  }
}
module.exports = { listVoices, saveVoice, voiceSnapshot, voiceSnapshotSchema, AudioArtifactLibrary, probeAudio, audioReferenceSchema, audioReferenceSnapshot, listAudioReferences };

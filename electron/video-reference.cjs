const fs = require('node:fs/promises');
const { z } = require('zod');
const { openDatabase } = require('./project-store.cjs');
const { safePath, hashFile, probe, runTool, inputArgs } = require('./media-library.cjs');
const videoReferenceSchema = z.object({ artifactId: z.string().uuid(), mimeType: z.enum(['video/mp4', 'video/quicktime']),
  width: z.number().int().min(300).max(6000), height: z.number().int().min(300).max(6000),
  duration: z.number().min(2).max(30), sizeBytes: z.number().int().positive().max(200 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/) }).strict().refine(item => item.width / item.height >= .4 && item.width / item.height <= 2.5 && item.width * item.height >= 407696 && item.width * item.height <= 8295044);
function videoReferenceRow(project, artifactId) {
  z.string().uuid().parse(artifactId);
  const db = openDatabase(project.rootPath);
  try { return db.prepare(`SELECT id AS artifactId, mime_type AS mimeType, width, height, duration,
    size_bytes AS sizeBytes, sha256, relative_path AS relativePath FROM generation_artifacts
    WHERE project_id = ? AND id = ? AND kind = 'video' AND source_type IN ('imported','generated')`).get(project.id, artifactId); }
  finally { db.close(); }
}
function videoReferenceSnapshot(project, artifactId) {
  const row = videoReferenceRow(project, artifactId);
  if (!row) throw new Error('输入视频不属于当前项目或已失效');
  const { relativePath, ...snapshot } = row;
  const checked = videoReferenceSchema.safeParse(snapshot);
  if (!checked.success) throw new Error('输入视频需为 2–30 秒、300–6000 像素、不超过 200 MB 的 MP4/MOV');
  return checked.data;
}
async function readVideoReference(project, artifactId, signal) {
  const snapshot = videoReferenceSnapshot(project, artifactId), row = videoReferenceRow(project, artifactId);
  const file = await safePath(project.rootPath, row.relativePath);
  return validateVideoFile(snapshot, file, signal);
}
async function validateVideoFile(snapshot, file, signal) {
  const info = await probe(file, signal), stat = await fs.stat(file);
  if (stat.size !== snapshot.sizeBytes || await hashFile(file, signal) !== snapshot.sha256 || info.width !== snapshot.width || info.height !== snapshot.height || Math.abs(info.duration - snapshot.duration) > .01) throw new Error('输入视频已变化，请重新准备');
  const decoded=JSON.parse(await runTool('ffprobe',['-v','error',...inputArgs(file),'-show_entries','stream=codec_type,codec_name,avg_frame_rate:format=format_name','-of','json'],{signal}));
  if(!decoded.format?.format_name?.split(',').some(name=>['mov','mp4'].includes(name)))throw new Error('输入视频内容需为MP4/MOV容器');
  const streams=decoded.streams;
  const video=streams.find(stream=>stream.codec_type==='video'),parts=video?.avg_frame_rate?.split('/').map(Number),fps=parts?.length===2?parts[0]/parts[1]:NaN;
  if(!['h264','hevc'].includes(video?.codec_name)||!Number.isFinite(fps)||fps<24||fps>60||streams.some(stream=>stream.codec_type==='audio'&&!['aac','mp3'].includes(stream.codec_name)))throw new Error('输入视频需为 H.264/H.265、24–60 fps，音轨需为 AAC/MP3');
  return { ...snapshot, file };
}
async function uploadFrozenVideoReference(input, read, upload, context) {
  if(typeof read!=='function'||typeof upload!=='function')throw new Error('输入视频上传不可用');
  const source=await read(input.videoReference.artifactId,context.signal),{file,...snapshot}=source;
  if(JSON.stringify(snapshot)!==JSON.stringify(input.videoReference))throw new Error('输入视频已变化，请重新准备');
  await context.report({progress:.02,providerStatus:'uploading_video'});
  return upload(source,context.signal);
}
module.exports = { validateVideoFile, uploadFrozenVideoReference, videoReferenceSchema, videoReferenceSnapshot, readVideoReference };

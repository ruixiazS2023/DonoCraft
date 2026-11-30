const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = process.env.DONOCRAFT_SMOKE_ROOT;
if (!root) throw new Error('DONOCRAFT_SMOKE_ROOT is required');
fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
app.setPath('userData', path.join(root, 'profile'));
app.setPath('documents', path.join(root, 'Documents'));
let nextProject = 0;
let nextVideo = 0;
dialog.showSaveDialog = async (_window, options) => ({ canceled: options.title === '合成导出成片' && process.env.DONOCRAFT_CANCEL_EXPORT === '1',
  filePath: options.title === '合成导出成片' ? path.join(root, 'delivery', 'movie.mp4') : options.title.includes('交付')
    ? path.join(root, 'delivery', 'S01.json') : path.join(path.dirname(options.defaultPath), `project-${++nextProject}`) });
dialog.showOpenDialog = async (_window, options) => ({ canceled: process.env.DONOCRAFT_CANCEL_IMPORT === '1', filePaths: options.title.includes('批量导入')
  ? [path.join(root, '场景一.png'), path.join(root, '场景二.png')]
  : options.title === '导入文件夹' ? [path.join(root, '自定义资料')]
  : [options.title.includes('参考图') ? path.join(__dirname, 'fixtures', 'reference.png') : path.join(root, `take-${++nextVideo}.mp4`)] });
dialog.showMessageBox = async (_window, options) => { throw new Error(`${options.title}: ${options.message}`); };
app.on('browser-window-created', (_event, window) => window.setMinimumSize(320, 600));
if (process.env.DONOCRAFT_SMOKE_VIDEO_ONLY === '1') {
  const providers = require('./generation-provider.cjs');
  const createDemo = providers.createDemoProvider;
  providers.createDemoProvider = () => providers.defineProvider({ ...createDemo(), kinds: ['video'] });
}
if (process.env.DONOCRAFT_ASSET_SMOKE === '1') {
  app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
  const { randomUUID, createHash } = require('node:crypto');
  const providers = require('./generation-provider.cjs');
  providers.createDemoProvider = () => providers.defineProvider({ id: 'asset-fixture', displayName: '本地素材测试', model: 'fixture',
    kinds: ['image'], sourceType: 'generated', executionLocation: 'local', realGeneration: true, sendsAssets: false, cost: { mode: 'none' },
    run: async (input, context) => {
      const { openDatabase } = require('./project-store.cjs');
      const project = context.project, artifactId = randomUUID();
      const bytes = fs.readFileSync(path.join(__dirname, 'fixtures/reference.png'));
      const relativePath = `exports/images/${artifactId}.png`;
      fs.mkdirSync(path.join(project.rootPath, 'exports/images'), { recursive: true });
      fs.writeFileSync(path.join(project.rootPath, relativePath), bytes);
      const db = openDatabase(project.rootPath);
      try {
        const image = require('./asset-reference-library.cjs').inspectImageBuffer(bytes, '.png');
        db.prepare(`INSERT INTO generation_artifacts (id, project_id, job_id, kind, source_type, relative_path,
          mime_type, width, height, size_bytes, sha256, metadata_json, created_at) VALUES (?, ?, ?, 'image', 'generated', ?, ?, ?, ?, ?, ?, '{}', ?)`)
          .run(artifactId, project.id, context.job.id, relativePath, image.mimeType, image.width, image.height, bytes.length,
            createHash('sha256').update(bytes).digest('hex'), new Date().toISOString());
      } finally { db.close(); }
      return { state: 'succeeded', artifactId };
    } });
}
if (process.env.DONOCRAFT_CREATION_SMOKE === '1') {
  app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
  const audio = require('./elevenlabs-audio-provider.cjs');
  const create = audio.createElevenLabsAudioProvider;
  audio.createElevenLabsAudioProvider = options => create({ ...options,
    fetchImpl: async () => new Response(fs.readFileSync(path.join(__dirname, 'fixtures/dubbing.mp3')), { headers: { 'Content-Type': 'audio/mpeg' } }) });
}
if (process.env.DONOCRAFT_MINIMAX_SMOKE === '1') {
  app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
  const audio = require('./minimax-audio-provider.cjs');
  const create = audio.createMiniMaxAudioProvider;
  audio.createMiniMaxAudioProvider = options => create({ ...options, fetchImpl: async () => Response.json({
    base_resp: { status_code: 0 }, data: { status: 2, audio: fs.readFileSync(path.join(root, 'h3-voice.mp3')).toString('hex') },
  }) });
  const video = require('./minimax-video-provider.cjs'), createVideo = video.createMiniMaxVideoProvider;
  video.createMiniMaxVideoProvider = options => createVideo({ ...options,
    resolveHost: async () => [{ address: '8.8.8.8' }],
    fetchImpl: async (url, init) => {
      if (url.endsWith('/v2/video_generation') && init.method === 'POST') {
        const body = JSON.parse(init.body);
        if (body.model !== 'MiniMax-H3' || !body.content.some(item => item.role === 'reference_audio')) throw new Error('Missing H3 voice reference');
        return Response.json({ task_id: '987654321012345678' });
      }
      if (url.includes('/v2/query/video_generation/')) return Response.json({ task: { id: '987654321012345678', status: 'succeeded', content: { url: 'https://media.minimax.example/h3.mp4' } } });
      if (url === 'https://media.minimax.example/h3.mp4') return new Response(fs.readFileSync(path.join(root, 'h3-video.mp4')), { headers: { 'Content-Type': 'video/mp4' } });
      throw new Error('Unexpected MiniMax request');
    } });
}
if (process.env.DONOCRAFT_CLOUD_VIDEO_SMOKE === '1') {
  app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
  const video = require('./cloud-video-providers.cjs'), create = video.createCloudVideoProvider;
  video.createCloudVideoProvider = options => create({ ...options, sleep: async () => {},
    resolveHost: async () => [{ address: '8.8.8.8' }],
    fetchImpl: async (url, init) => {
      const kling = options.providerId === 'kling', taskId = kling ? 'kling-fixture' : 'wan-fixture';
      if (url === 'https://media.example/cloud-fixture.mp4') return new Response(fs.readFileSync(path.join(root, 'cloud-video.mp4')), { headers: { 'Content-Type': 'video/mp4' } });
      fs.appendFileSync(path.join(root, 'cloud-requests.jsonl'), JSON.stringify({ providerId: options.providerId, method: init.method,
        route: new URL(url).pathname, ...(init.body ? { body: JSON.parse(init.body) } : {}) }) + '\n');
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        if (kling && (body.model_name !== 'kling-v3' || body.sound !== 'on')) throw new Error('Unexpected Kling model');
        if (!kling && (body.model !== 'wan2.6-i2v' || !body.input.img_url?.startsWith('data:image/png;base64,'))) throw new Error('Missing Wan first frame');
        return Response.json(kling ? { code: 0, data: { task_id: taskId, task_status: 'submitted' } } : { output: { task_id: taskId, task_status: 'PENDING' } });
      }
      if (!url.endsWith(`/${taskId}`)) throw new Error('Wrong task route');
      return Response.json(kling ? { code: 0, data: { task_id: taskId, task_status: 'succeed', task_result: { videos: [{ url: 'https://media.example/cloud-fixture.mp4' }] } } }
        : { output: { task_id: taskId, task_status: 'SUCCEEDED', video_url: 'https://media.example/cloud-fixture.mp4' } });
    } });
}
if (process.env.DONOCRAFT_EXPORT_AGENT === '1') {
  require('./agent-model.cjs').createAgentModelAdapter = () => ({ model: 'local-export-fixture', specialize: require('./fixtures/completion-review.cjs'), async converse({ tools }) {
    const tool = tools.find(item => item.name === 'video_export_prepare');
    const result = JSON.parse(await tool.execute({ shots: null, aspectRatio: '16:9', resolution: '720p', includeAudio: true }));
    if (result.status === 'failed') throw new Error(result.error);
    return { reply: '已准备采用版本的本地成片导出，确认后选择保存位置。' };
  } });
}
require('./main.cjs');

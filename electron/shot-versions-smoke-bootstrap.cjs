const fs = require('node:fs'), path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { openDatabase } = require('./project-store.cjs');
require('electron').app.once('ready', () => {
  const session = require('electron').session.defaultSession;
  for (const method of ['setPermissionRequestHandler', 'setPermissionCheckHandler']) {
    const install = session[method].bind(session);
    session[method] = handler => { globalThis[method] = handler; install(handler); };
  }
});

globalThis.shotVersionsSmoke = {
  seed(project, shot) {
    require('./smoke-project-root.cjs').assertIsolatedProject(project.rootPath);
    const voice = require('./audio-library.cjs').saveVoice(project, { name: '本地配音夹具', provider: 'elevenlabs', voiceId: 'fixture', characterId: null });
    const ids = { first: randomUUID(), revision: randomUUID(), audio: randomUUID(), failed: randomUUID(), demo: randomUUID() };
    const db = openDatabase(project.rootPath);
    try {
      for (const [index, name] of Object.keys(ids).entries()) {
        const id = ids[name], kind = name === 'audio' ? 'audio' : index < 2 ? 'image' : 'video';
        const now = new Date(Date.now() - (6 - index) * 1000).toISOString();
        const input = { kind, shot: shot.shotNumber, script: '雨夜站台', prompt: kind === 'audio' ? '欢迎回家。' : '雨夜站台，人物回望', model: 'fixture', aspectRatio: '16:9', durationSeconds: 6,
          parentJobId: name === 'revision' ? ids.first : null, changeNote: name === 'revision' ? '雨势减弱，保留人物姿态' : '', ...(kind === 'audio' ? { voice } : {}) };
        db.prepare(`INSERT INTO generation_jobs (id, project_id, shot_id, status, provider, model, source_type, execution_location, idempotency_key,
          input_json, input_hash, selected_at, error_message, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'fixture', ?, 'local', ?, ?, ?, ?, ?, ?, ?)`)
          .run(id, project.id, shot.id, name === 'failed' ? 'failed' : 'succeeded', index < 2 ? 'asset-fixture' : 'display-fixture', name === 'demo' ? 'demo' : 'generated', id, JSON.stringify(input), id,
            name === 'first' ? now : null, name === 'failed' ? '服务暂不可用，请稍后重试。' : null, now, now);
        if (index < 3) {
          const artifact = randomUUID(), extension = kind === 'audio' ? 'mp3' : 'png';
          const bytes = fs.readFileSync(path.join(__dirname, 'fixtures', kind === 'audio' ? 'dubbing.mp3' : 'reference.png'));
          const relative = `exports/${kind === 'audio' ? 'audio' : 'images'}/${artifact}.${extension}`;
          fs.mkdirSync(path.dirname(path.join(project.rootPath, relative)), { recursive: true });
          fs.writeFileSync(path.join(project.rootPath, relative), bytes);
          db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type,
            width, height, duration, size_bytes, sha256, selected_at, created_at) VALUES (?, ?, ?, ?, ?, 'generated', ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(artifact, project.id, shot.id, id, kind, relative, kind === 'audio' ? 'audio/mpeg' : 'image/png', kind === 'audio' ? null : 1920,
              kind === 'audio' ? null : 1080, kind === 'audio' ? 4 : null, bytes.length, createHash('sha256').update(bytes).digest('hex'), name === 'first' ? now : null, now);
        }
      }
    } finally { db.close(); }
    return ids;
  },
};
require('./workspace-smoke-bootstrap.cjs');

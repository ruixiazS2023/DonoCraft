const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { openDatabase } = require('./project-store.cjs');

// Display fixtures only: queue rows are seeded after its empty initialization, never submitted.
globalThis.storyboardSmoke = {
  seed(project, shots) {
    require('./smoke-project-root.cjs').assertIsolatedProject(project.rootPath);
    const db = openDatabase(project.rootPath);
    const ids = [];
    try {
      for (const [index, state] of [[1, 'succeeded'], [2, 'succeeded'], [3, 'failed'], [4, 'queued'], [5, 'running'], [6, 'succeeded']]) {
        const id = randomUUID(), shot = shots[index];
        const demo = index === 6, image = index < 3;
        const now = new Date(Date.now() + index * 100).toISOString();
        const input = { kind: image ? 'image' : 'video', shot: shot.shotNumber, script: '本地分镜展示夹具', model: 'display-fixture', aspectRatio: index === 1 ? '9:16' : '16:9', durationSeconds: 6 };
        db.prepare(`INSERT INTO generation_jobs (id, project_id, shot_id, status, provider, model, source_type, execution_location,
          idempotency_key, input_json, input_hash, selected_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'display-fixture', 'display-fixture', ?, 'local', ?, ?, ?, ?, ?, ?)`)
          .run(id, project.id, shot.id, state, demo ? 'demo' : 'generated', id, JSON.stringify(input), id,
            index === 1 || demo ? now : null, now, now);
        ids.push(id);
        if (image) {
          const artifactId = randomUUID(), relative = `exports/images/${artifactId}.png`;
          const bytes = fs.readFileSync(path.join(__dirname, 'fixtures/reference.png'));
          fs.mkdirSync(path.dirname(path.join(project.rootPath, relative)), { recursive: true });
          fs.writeFileSync(path.join(project.rootPath, relative), bytes);
          db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path, mime_type,
            width, height, size_bytes, sha256, selected_at, created_at) VALUES (?, ?, ?, ?, 'image', 'generated', ?, 'image/png', 1920, 1080, ?, ?, ?, ?)`)
            .run(artifactId, project.id, shot.id, id, relative, bytes.length, createHash('sha256').update(bytes).digest('hex'), index === 1 ? now : null, now);
        }
      }
    } finally { db.close(); }
    return ids;
  },
  reconcile(project, id) {
    const db = openDatabase(project.rootPath);
    try { db.prepare("UPDATE generation_jobs SET status = 'reconciling', provider_status = 'unknown', execution_location = 'remote' WHERE id = ?").run(id); }
    finally { db.close(); }
  },
};
require('./workspace-smoke-bootstrap.cjs');

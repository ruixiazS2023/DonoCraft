const { recordAdoption } = require('./memory-store.cjs');

function adoptArtifact(db, projectId, artifactId) {
  const artifact = db.prepare('SELECT * FROM generation_artifacts WHERE id = ? AND project_id = ?').get(artifactId, projectId);
  if (!artifact?.shot_id) throw new Error('产物未归属有效镜头');
  const media = db.prepare('SELECT status FROM media_items WHERE artifact_id = ? AND project_id = ?').get(artifactId, projectId);
  if (media?.status !== 'ready') throw new Error('产物代理尚未就绪');
  if (artifact.job_id) {
    const job = db.prepare('SELECT status FROM generation_jobs WHERE id = ? AND project_id = ?').get(artifact.job_id, projectId);
    if (job?.status !== 'succeeded') throw new Error('生成任务尚未完成');
  }
  const shot = db.prepare('SELECT shot_number FROM shots WHERE id = ? AND project_id = ?').get(artifact.shot_id, projectId);
  if (!shot) throw new Error('产物镜头不存在');
  const prior = db.prepare('SELECT id FROM generation_artifacts WHERE project_id = ? AND shot_id = ? AND kind = ? AND selected_at IS NOT NULL').all(projectId, artifact.shot_id, artifact.kind);
  const changed = prior.length !== 1 || prior[0].id !== artifactId;
  const now = new Date().toISOString();
  db.prepare('UPDATE generation_artifacts SET selected_at = NULL WHERE project_id = ? AND shot_id = ? AND kind = ?').run(projectId, artifact.shot_id, artifact.kind);
  db.prepare('UPDATE generation_artifacts SET selected_at = ? WHERE id = ?').run(now, artifactId);
  db.prepare(`UPDATE generation_jobs SET selected_at = NULL WHERE project_id = ?
    AND json_extract(input_json, '$.kind') = ? AND json_extract(input_json, '$.shot') = ?`).run(projectId, artifact.kind, shot.shot_number);
  if (artifact.job_id) db.prepare('UPDATE generation_jobs SET selected_at = ? WHERE id = ? AND project_id = ?').run(now, artifact.job_id, projectId);
  if (changed) db.prepare("UPDATE shots SET status = 'review', updated_at = ? WHERE id = ? AND project_id = ?").run(now, artifact.shot_id, projectId);
  // The adoption decision is remembered in the same transaction, so it never outlives or predates the selection.
  recordAdoption(db, projectId, { shotId: artifact.shot_id, kind: artifact.kind, jobId: artifact.job_id, artifactId });
}
module.exports = { adoptArtifact };

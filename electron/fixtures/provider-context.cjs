// Provider tests use the same project and job ownership required by durable receipts.
// This creates no queue and never submits a remote request.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { after } = require('node:test');
const { initializeProject, openDatabase } = require('../project-store.cjs');

async function providerContext({ project, rootPath, job: fields = {}, ...options } = {}, t) {
  if (!project) {
    const root = rootPath || await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-provider-'));
    (t ? t.after.bind(t) : after)(() => fs.rm(root, { recursive: true, force: true }));
    project = await initializeProject(root, { useExistingFolder: true });
  }
  const job = { id: randomUUID(), model: 'fixture', attempt: 1, ...fields };
  const db = openDatabase(project.rootPath), now = new Date().toISOString();
  try {
    db.prepare(`INSERT OR IGNORE INTO generation_jobs (id,project_id,status,provider,model,source_type,execution_location,idempotency_key,input_json,created_at,updated_at)
      VALUES (?,?,'running','fixture',?,'generated','remote',?,'{}',?,?)`).run(job.id, project.id, job.model, job.id, now, now);
  } finally { db.close(); }
  return { signal: new AbortController().signal, report: async () => {}, ...options, project, job };
}
module.exports = { providerContext };

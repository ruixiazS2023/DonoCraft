// A bounded local completion hook. Only pure P0 tools can subscribe; it cannot enqueue jobs or call models.
const { openDatabase } = require('./project-store.cjs');
const { writeContent } = require('./plugin-content.cjs');
const { createHash } = require('node:crypto');
class PluginEvents {
  constructor({ host, nodes }) {
    this.host = host;
    this.nodes = nodes;
    this.active = false;
    this.stopped = false;
    this.timer = setInterval(() => void this.tick(), 1500);
    this.timer.unref();
  }
  withDb(project, fn) {
    const db = openDatabase(project.rootPath);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }
  catalog(sessionId) {
    const project = this.host.assertSession(sessionId);
    this.host.refresh();
    return this.host.registry
      .list('trigger')
      .map((e) => ({
        ...e.trigger,
        id: e.id,
        version: e.version,
        enabled: this.withDb(project, (db) =>
          Boolean(
            db
              .prepare('SELECT enabled FROM plugin_trigger_settings WHERE project_id=? AND contribution_id=?')
              .get(project.id, e.id)?.enabled,
          ),
        ),
        receipts: this.withDb(project, (db) =>
          db
            .prepare(
              'SELECT event_id AS eventId,status,result_json AS result,updated_at AS updatedAt FROM plugin_event_receipts WHERE project_id=? AND contribution_id=? ORDER BY updated_at DESC LIMIT 20',
            )
            .all(project.id, e.id),
        ),
      }));
  }
  enable(sessionId, id, enabled) {
    const project = this.host.assertSession(sessionId);
    if (typeof enabled !== 'boolean' || !this.catalog(sessionId).some((t) => t.id === id))
      throw new Error('触发器无效');
    this.withDb(project, (db) =>
      db
        .prepare(
          'INSERT INTO plugin_trigger_settings(project_id,contribution_id,enabled_at,enabled) VALUES(?,?,?,?) ON CONFLICT(project_id,contribution_id) DO UPDATE SET enabled=excluded.enabled,enabled_at=excluded.enabled_at',
        )
        .run(project.id, id, new Date().toISOString(), enabled ? 1 : 0),
    );
    return this.catalog(sessionId);
  }
  async tick() {
    if (this.stopped || this.active || !this.host.project) return;
    this.active = true;
    const project = this.host.project;
    try {
      for (const trigger of this.catalog(project.sessionId).filter((t) => t.enabled)) {
        const jobs = this.withDb(project, (db) => {
          const settings = db
            .prepare('SELECT enabled_at FROM plugin_trigger_settings WHERE project_id=? AND contribution_id=?')
            .get(project.id, trigger.id);
          const used = db
            .prepare(
              "SELECT count(*) AS count FROM plugin_event_receipts WHERE project_id=? AND contribution_id=? AND updated_at>=? AND status IN ('running','completed','failed')",
            )
            .get(project.id, trigger.id, settings.enabled_at).count;
          if (used >= trigger.limit) return [];
          return db
            .prepare(
              `SELECT id,shot_id AS shotId,completed_at AS completedAt,input_json AS input FROM generation_jobs WHERE project_id=? AND status='succeeded' AND completed_at>=? AND NOT EXISTS(SELECT 1 FROM plugin_event_receipts r WHERE r.project_id=? AND r.contribution_id=? AND r.event_id=generation_jobs.id AND r.status IN ('completed','failed')) ORDER BY completed_at LIMIT ?`,
            )
            .all(project.id, settings.enabled_at, project.id, trigger.id, Math.min(3, trigger.limit - used));
        });
        for (const job of jobs) {
          this.host.assertSession(project.sessionId);
          const declaration = this.host.registry
            .list('trigger')
            .find((e) => e.id === trigger.id && e.version === trigger.version);
          if (!declaration) break;
          const input = JSON.parse(job.input),
            cause = {
              eventId: job.id,
              type: 'job.completed',
              source: 'generation_job',
              depth: 1,
              shotId: job.shotId,
              kind: input.kind,
            };
          this.withDb(project, (db) =>
            db
              .prepare(
                "INSERT INTO plugin_event_receipts(project_id,event_id,contribution_id,status,updated_at) VALUES(?,?,?,'running',?) ON CONFLICT(project_id,event_id,contribution_id) DO UPDATE SET status='running',updated_at=excluded.updated_at",
              )
              .run(project.id, job.id, trigger.id, new Date().toISOString()),
          );
          try {
            const node = this.nodes
              .catalog(project.sessionId)
              .find((n) => n.extension.pluginId === declaration.pluginId && n.extension.name === trigger.node);
            if (!node || node.extension.execution.kind !== 'tool') throw new Error('触发器纯计算节点缺失');
            const signal = this.host.instances.get(declaration.pluginId).controller.signal;
            const value = await this.nodes.execute(
              node.extension,
              node.extension.defaults,
              [{ kind: 'text', text: JSON.stringify(cause) }],
              {
                signal,
                recordOperation() {
                  throw new Error('事件不能创建 Agent');
                },
              },
            );
            this.host.assertSession(project.sessionId);
            if (!this.catalog(project.sessionId).find((t) => t.id === trigger.id)?.enabled)
              throw new Error('触发器已停用');
            const id = 'event-' + createHash('sha256').update(`${job.id}/${trigger.id}`).digest('hex');
            writeContent(project, {
              id,
              pluginId: declaration.pluginId,
              typeId: `${declaration.pluginId}/event/${trigger.name}`,
              typeVersion: 1,
              title: `${trigger.title} · ${job.id.slice(0, 8)}`,
              payload: { cause, value },
              preview: JSON.stringify(value),
            });
            this.withDb(project, (db) =>
              db
                .prepare(
                  "UPDATE plugin_event_receipts SET status='completed',result_json=?,updated_at=? WHERE project_id=? AND event_id=? AND contribution_id=?",
                )
                .run(
                  JSON.stringify({ contentId: id, cause }),
                  new Date().toISOString(),
                  project.id,
                  job.id,
                  trigger.id,
                ),
            );
          } catch (error) {
            this.withDb(project, (db) =>
              db
                .prepare(
                  "UPDATE plugin_event_receipts SET status='failed',result_json=?,updated_at=? WHERE project_id=? AND event_id=? AND contribution_id=?",
                )
                .run(
                  JSON.stringify({ error: error.message, cause }),
                  new Date().toISOString(),
                  project.id,
                  job.id,
                  trigger.id,
                ),
            );
          }
        }
      }
    } catch (error) {
      this.error = error.message;
    } finally {
      this.active = false;
    }
  }
  stop() {
    this.stopped = true;
    clearInterval(this.timer);
  }
}
module.exports = { PluginEvents };

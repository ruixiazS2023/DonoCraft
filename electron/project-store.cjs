const fs = require("node:fs");
const fsp = fs.promises;
const path = require("node:path");
const crypto = require("node:crypto");
const Database = require("better-sqlite3");
const { z } = require('zod');
const { definitions, definitionFor, validateGraph, validateExtension } = require('../shared/workflow-definitions.cjs');

const PROJECT_FILE = "donocraft.project.json";
const DATABASE_FILE = "donocraft.db";
const PROJECT_SCHEMA_VERSION = 2;

const workflowKinds = Object.keys(definitions);
const workflowTones = Object.fromEntries(workflowKinds.map(kind => [kind, definitions[kind].tone]));
const workflowLabels = Object.fromEntries(workflowKinds.map(kind => [kind, definitions[kind].label]));
const generationDraftSchema = z.object({
  prompt: z.string().max(4000).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/),
  model: z.string().max(120).regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f]*$/),
  aspectRatio: z.enum(['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'adaptive']),
  durationSeconds: z.number().int().min(2).max(30),
  assetTarget: require('../shared/production-assets.cjs').assetTargetSchema.optional(),
}).extend(require('../shared/creation-options.cjs').creationOptions.shape);

function defaultWorkflow(projectId) {
  const now = new Date().toISOString();
  const definitions = [
    { id: "image-1", kind: "image", x: 60, y: 110, meta: "首帧和参考资产" },
    { id: "video-1", kind: "video", x: 460, y: 110, meta: "镜头动作和时长" },
    { id: "review-1", kind: "review", x: 860, y: 110, meta: "连续性、版本和交付" },
  ];
  const nodes = definitions.map(({ id, kind, x, y, meta }) => ({
    id,
    projectId,
    shotId: null,
    nodeType: kind,
    status: "draft",
    config: {
      kind,
      kindLabel: workflowLabels[kind],
      label: workflowLabels[kind],
      meta,
      status: "待配置",
      tone: workflowTones[kind],
      position: { x, y },
    },
    createdAt: now,
    updatedAt: now,
  }));
  const edges = [
    ["e-image-video", "image-1", "video-1"],
    ["e-video-review", "video-1", "review-1"],
  ].map(([id, sourceNodeId, targetNodeId]) => ({ id, projectId, sourceNodeId, targetNodeId,
    sourcePort: definitionFor({ kind: definitions.find(node => node.id === sourceNodeId).kind }).output.id,
    targetPort: definitionFor({ kind: definitions.find(node => node.id === targetNodeId).kind }).input.id, createdAt: now }));
  return { nodes, edges };
}

function seedDefaultWorkflow(db, projectId) {
  const initialized = db.prepare("SELECT project_id FROM workflow_meta WHERE project_id = ?").get(projectId);
  if (initialized) return false;
  const existing = db.prepare("SELECT count(*) AS n FROM workflow_nodes WHERE project_id = ?").get(projectId).n;
  if (existing > 0) {
    db.prepare("INSERT INTO workflow_meta (project_id, initialized_at) VALUES (?, ?)").run(projectId, new Date().toISOString());
    return false;
  }
  const workflow = defaultWorkflow(projectId);
  const addNode = db.prepare(`INSERT INTO workflow_nodes
    (id, project_id, shot_id, node_type, status, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const addEdge = db.prepare(`INSERT INTO workflow_edges
    (id, project_id, source_node_id, target_node_id, source_port, target_port, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const node of workflow.nodes) addNode.run(node.id, node.projectId, node.shotId, node.nodeType, node.status, JSON.stringify(node.config), node.createdAt, node.updatedAt);
  for (const edge of workflow.edges) addEdge.run(edge.id, edge.projectId, edge.sourceNodeId, edge.targetNodeId, edge.sourcePort, edge.targetPort, edge.createdAt);
  db.prepare("INSERT INTO workflow_meta (project_id, initialized_at) VALUES (?, ?)").run(projectId, workflow.nodes[0]?.createdAt || new Date().toISOString());
  return true;
}

function normalizeRoot(rootPath) {
  if (typeof rootPath !== "string" || !rootPath.trim()) throw new Error("项目路径不能为空");
  const resolved = path.resolve(rootPath);
  if (resolved === path.parse(resolved).root) throw new Error("不能把磁盘根目录作为项目目录");
  return resolved;
}

function displayName(rootPath) {
  return path.basename(rootPath) || "DonoCraft 项目";
}

async function exists(targetPath) {
  try {
    await fsp.access(targetPath, fs.constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function createSchema(db) {
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      project_type TEXT NOT NULL DEFAULT 'short_drama',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_queue_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_budget_entries (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL,
      attempt INTEGER NOT NULL CHECK(attempt > 0),
      budget_window TEXT,
      state TEXT NOT NULL CHECK(state IN ('reserved', 'charged', 'released')),
      quote_mode TEXT NOT NULL,
      currency TEXT,
      amount_micros INTEGER NOT NULL CHECK(amount_micros >= 0),
      billing_unknown INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(project_id, job_id, attempt)
    );
    CREATE TABLE IF NOT EXISTS generation_provider_cooldowns (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      provider TEXT NOT NULL,
      until_ms INTEGER NOT NULL,
      PRIMARY KEY (project_id, provider)
    );
    CREATE TABLE IF NOT EXISTS chapters (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shots (
      id TEXT PRIMARY KEY,
      chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      shot_number TEXT NOT NULL,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      asset_type TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS asset_versions (
      id TEXT PRIMARY KEY,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      relative_path TEXT NOT NULL,
      prompt TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      is_locked INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(asset_id, version)
    );
    CREATE TABLE IF NOT EXISTS shot_asset_refs (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
      asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
      asset_version_id TEXT NOT NULL REFERENCES asset_versions(id) ON DELETE CASCADE,
      usage TEXT NOT NULL DEFAULT 'general',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (shot_id, asset_id)
    );
    CREATE TABLE IF NOT EXISTS project_settings (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS shot_settings (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      shot_id TEXT NOT NULL REFERENCES shots(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, shot_id)
    );
    CREATE TABLE IF NOT EXISTS playbook_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      payload_json TEXT NOT NULL,
      source_job_id TEXT,
      source_artifact_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS plugin_trigger_settings (
      project_id TEXT NOT NULL REFERENCES projects(id), contribution_id TEXT NOT NULL,
      enabled_at TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY(project_id,contribution_id)
    );
    CREATE TABLE IF NOT EXISTS plugin_event_receipts (
      project_id TEXT NOT NULL REFERENCES projects(id), event_id TEXT NOT NULL, contribution_id TEXT NOT NULL,
      status TEXT NOT NULL, result_json TEXT, updated_at TEXT NOT NULL, PRIMARY KEY(project_id,event_id,contribution_id)
    );
    CREATE TABLE IF NOT EXISTS plugin_content (
      project_id TEXT NOT NULL REFERENCES projects(id), id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      type_id TEXT NOT NULL, type_version INTEGER NOT NULL, title TEXT NOT NULL,
      payload_json TEXT NOT NULL, preview TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (project_id, id)
    );
    CREATE TABLE IF NOT EXISTS workflow_nodes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      shot_id TEXT REFERENCES shots(id) ON DELETE CASCADE,
      node_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      config_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workflow_edges (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      source_node_id TEXT NOT NULL REFERENCES workflow_nodes(id) ON DELETE CASCADE,
      target_node_id TEXT NOT NULL REFERENCES workflow_nodes(id) ON DELETE CASCADE,
      source_port TEXT,
      target_port TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(source_node_id, target_node_id, source_port, target_port)
    );
    CREATE TABLE IF NOT EXISTS workflow_meta (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      initialized_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS studio_drafts (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS agent_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      parent_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      goal TEXT NOT NULL,
      model TEXT,
      base_workspace_revision INTEGER NOT NULL,
      input_json TEXT NOT NULL DEFAULT '{}',
      output_json TEXT,
      generation_limit INTEGER NOT NULL DEFAULT 0,
      generation_count INTEGER NOT NULL DEFAULT 0,
      linked_job_id TEXT,
      error_code TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS agent_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      node_id TEXT REFERENCES workflow_nodes(id) ON DELETE SET NULL,
      workflow_run_id TEXT,
      agent_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
      shot_id TEXT REFERENCES shots(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      provider TEXT,
      model TEXT,
      source_type TEXT NOT NULL DEFAULT 'demo',
      execution_location TEXT NOT NULL DEFAULT 'local',
      provider_job_id TEXT,
      provider_status TEXT,
      progress REAL NOT NULL DEFAULT 0,
      submitted_at TEXT,
      completed_at TEXT,
      error_code TEXT,
      retryable INTEGER NOT NULL DEFAULT 1,
      idempotency_key TEXT NOT NULL UNIQUE,
      input_json TEXT,
      input_hash TEXT,
      result_json TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      selected_at TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS generation_job_diagnostics (
      id INTEGER PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
      attempt INTEGER NOT NULL,
      code TEXT NOT NULL,
      message TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_job_diagnostics ON generation_job_diagnostics(project_id, job_id, id DESC);
    CREATE TABLE IF NOT EXISTS generation_result_receipts (
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE CASCADE,
      payload BLOB NOT NULL,
      PRIMARY KEY (project_id, job_id)
    );
    CREATE TABLE IF NOT EXISTS generation_artifacts (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      shot_id TEXT REFERENCES shots(id) ON DELETE SET NULL,
      job_id TEXT REFERENCES generation_jobs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      source_type TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      width INTEGER,
      height INTEGER,
      duration REAL,
      size_bytes INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      selected_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(project_id, relative_path)
    );
    CREATE TABLE IF NOT EXISTS voice_profiles (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      provider TEXT NOT NULL,
      voice_id TEXT NOT NULL,
      character_id TEXT,
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      UNIQUE(project_id, character_id)
    );
    CREATE TABLE IF NOT EXISTS media_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id),
      name TEXT NOT NULL,
      original_path TEXT NOT NULL,
      proxy_path TEXT,
      artifact_id TEXT,
      width INTEGER NOT NULL,
      height INTEGER NOT NULL,
      duration REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      status TEXT NOT NULL,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chapters_project ON chapters(project_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_shots_project ON shots(project_id, shot_number);
    CREATE INDEX IF NOT EXISTS idx_assets_project ON assets(project_id, asset_type);
    CREATE INDEX IF NOT EXISTS idx_shot_asset_refs_project_shot ON shot_asset_refs(project_id, shot_id);
    CREATE INDEX IF NOT EXISTS idx_shot_asset_refs_version ON shot_asset_refs(asset_version_id);
    CREATE INDEX IF NOT EXISTS idx_nodes_project ON workflow_nodes(project_id, status);
    CREATE INDEX IF NOT EXISTS idx_jobs_project ON generation_jobs(project_id, status);
    CREATE INDEX IF NOT EXISTS idx_jobs_project_provider ON generation_jobs(project_id, provider, status);
    CREATE INDEX IF NOT EXISTS idx_agent_runs_project ON agent_runs(project_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_agent_events_run ON agent_events(project_id, run_id, id);
    CREATE INDEX IF NOT EXISTS idx_generation_artifacts_job ON generation_artifacts(project_id, job_id);
    CREATE INDEX IF NOT EXISTS idx_generation_artifacts_shot ON generation_artifacts(project_id, shot_id);
    CREATE TABLE IF NOT EXISTS workflow_runs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      shot_id TEXT REFERENCES shots(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'queued',
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      workspace_revision INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS workflow_run_nodes (
      run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
      node_id TEXT NOT NULL,
      node_snapshot_json TEXT NOT NULL DEFAULT '{}',
      input_snapshot_json TEXT,
      output_artifact_id TEXT,
      output_json TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      job_id TEXT REFERENCES generation_jobs(id) ON DELETE SET NULL,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      review_decision TEXT,
      review_note TEXT,
      error_message TEXT,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (run_id, node_id)
    );
    CREATE INDEX IF NOT EXISTS idx_workflow_runs_project ON workflow_runs(project_id, updated_at);
    CREATE INDEX IF NOT EXISTS idx_workflow_run_nodes_status ON workflow_run_nodes(run_id, status);
  `);
  // Existing projects created before workflow execution support need the same additive tables/column.
  try { db.exec(`ALTER TABLE generation_jobs ADD COLUMN workflow_run_id TEXT`); } catch (error) {
    if (!String(error?.message || error).includes("duplicate column name")) throw error;
  }
  try { db.exec(`ALTER TABLE generation_jobs ADD COLUMN agent_run_id TEXT`); } catch (error) {
    if (!String(error?.message || error).includes("duplicate column name")) throw error;
  }
  migrateWorkflowRunSchema(db);
  addColumn(db, "shot_asset_refs", "usage TEXT NOT NULL DEFAULT 'general'");
  db.exec('CREATE INDEX IF NOT EXISTS idx_playbook_items_project_kind ON playbook_items(project_id, kind, updated_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_jobs_agent_run ON generation_jobs(project_id, agent_run_id)');
  // Project memory: every item keeps its source and time; a new item under the same key supersedes the old one.
  db.exec(`
    CREATE TABLE IF NOT EXISTS memory_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      type TEXT NOT NULL CHECK (type IN ('fact', 'decision', 'experience')),
      status TEXT NOT NULL CHECK (status IN ('active', 'superseded')),
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('agent_run', 'adoption', 'job_failure')),
      source_id TEXT,
      confidence REAL NOT NULL DEFAULT 1,
      supersedes_id TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory_links (
      memory_id TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      relation TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (memory_id, entity_type, entity_id, relation)
    );
    CREATE INDEX IF NOT EXISTS idx_memory_items_status ON memory_items(project_id, status, type);
    CREATE INDEX IF NOT EXISTS idx_memory_items_key ON memory_items(project_id, key);
    -- Short-term memory: the project's conversation with the Agent; older messages fold into one summary.
    CREATE TABLE IF NOT EXISTS agent_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      run_id TEXT,
      role TEXT NOT NULL CHECK (role IN ('user', 'agent')),
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_messages_project ON agent_messages(project_id, id);
    -- Conversations with the Agent: each thread is one continuous chat, like a chat app's history.
    CREATE TABLE IF NOT EXISTS agent_threads (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_threads_project ON agent_threads(project_id, updated_at);
    CREATE TABLE IF NOT EXISTS agent_inbox (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
      input_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued', 'dispatching', 'paused')),
      error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_agent_inbox_project ON agent_inbox(project_id, created_at);

    CREATE TABLE IF NOT EXISTS agent_thread_summaries (
      thread_id TEXT PRIMARY KEY REFERENCES agent_threads(id) ON DELETE CASCADE,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      through_id INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    DROP TABLE IF EXISTS agent_conversation_summary;
  `);
  addColumn(db, "agent_runs", "thread_id TEXT");
  addColumn(db, "agent_messages", "thread_id TEXT");
  // What a thread summary covers: how many messages were folded into it and the time they span.
  addColumn(db, "agent_thread_summaries", "message_count INTEGER NOT NULL DEFAULT 0");
  addColumn(db, "agent_thread_summaries", "from_at TEXT");
  addColumn(db, "agent_thread_summaries", "through_at TEXT");
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_runs_thread ON agent_runs(project_id, thread_id, created_at)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_agent_messages_thread ON agent_messages(project_id, thread_id, id)');
}

function addColumn(db, table, definition) {
  try { db.exec(`ALTER TABLE ${table} ADD COLUMN ${definition}`); } catch (error) {
    if (!String(error?.message || error).includes("duplicate column name")) throw error;
  }
}

function migrateWorkflowRunSchema(db) {
  addColumn(db, "workflow_runs", "snapshot_json TEXT NOT NULL DEFAULT '{}'");
  addColumn(db, "workflow_runs", "workspace_revision INTEGER NOT NULL DEFAULT 0");
  const columns = new Set(db.prepare("PRAGMA table_info(workflow_run_nodes)").all().map((row) => row.name));
  const hasLiveNodeForeignKey = db.prepare("PRAGMA foreign_key_list(workflow_run_nodes)").all()
    .some((row) => row.table === "workflow_nodes" && row.from === "node_id");
  const required = ["node_snapshot_json", "input_snapshot_json", "output_artifact_id", "output_json", "attempt_count", "review_decision", "review_note"];
  if (!hasLiveNodeForeignKey && required.every((name) => columns.has(name))) return;

  const source = (name, fallback) => columns.has(name) ? name : fallback;
  db.pragma("foreign_keys = OFF");
  try {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE workflow_run_nodes_next (
          run_id TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
          node_id TEXT NOT NULL,
          node_snapshot_json TEXT NOT NULL DEFAULT '{}',
          input_snapshot_json TEXT,
          output_artifact_id TEXT,
          output_json TEXT,
          status TEXT NOT NULL DEFAULT 'pending',
          job_id TEXT REFERENCES generation_jobs(id) ON DELETE SET NULL,
          attempt_count INTEGER NOT NULL DEFAULT 0,
          review_decision TEXT,
          review_note TEXT,
          error_message TEXT,
          started_at TEXT,
          completed_at TEXT,
          updated_at TEXT NOT NULL,
          PRIMARY KEY (run_id, node_id)
        );
      `);
      db.exec(`INSERT INTO workflow_run_nodes_next
        (run_id, node_id, node_snapshot_json, input_snapshot_json, output_artifact_id, output_json,
          status, job_id, attempt_count, review_decision, review_note, error_message, started_at, completed_at, updated_at)
        SELECT run_id, node_id, ${source("node_snapshot_json", "'{}'")}, ${source("input_snapshot_json", "NULL")},
          ${source("output_artifact_id", "NULL")}, ${source("output_json", "NULL")}, status, job_id,
          ${source("attempt_count", "0")}, ${source("review_decision", "NULL")}, ${source("review_note", "NULL")},
          error_message, started_at, completed_at, updated_at FROM workflow_run_nodes`);
      db.exec("DROP TABLE workflow_run_nodes");
      db.exec("ALTER TABLE workflow_run_nodes_next RENAME TO workflow_run_nodes");
      db.exec("CREATE INDEX idx_workflow_run_nodes_status ON workflow_run_nodes(run_id, status)");
    })();
    const violation = db.prepare("PRAGMA foreign_key_check").get();
    if (violation) throw new Error("项目数据关联校验失败");
  } finally {
    db.pragma("foreign_keys = ON");
  }
  const timestamp = new Date().toISOString();
  db.prepare(`UPDATE workflow_runs SET status = 'failed', error_message = ?, completed_at = ?, updated_at = ?
    WHERE status IN ('queued', 'running') AND snapshot_json = '{}'`)
    .run("历史流程缺少冻结输入，请新建一次运行", timestamp, timestamp);
}

function openDatabase(rootPath, create = false) {
  for (const name of [DATABASE_FILE, `${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`, `${DATABASE_FILE}-journal`]) {
    try {
      const info = fs.lstatSync(path.join(rootPath, name));
      if (!info.isFile() || info.nlink !== 1) throw new Error("项目数据库必须是项目内的独立文件，不能使用链接");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      if (name === DATABASE_FILE && !create) throw new Error("项目数据库缺失，请从备份恢复；不会自动重建");
    }
  }
  const db = new Database(path.join(rootPath, DATABASE_FILE), { fileMustExist: !create });
  try {
    if (create) createSchema(db);
    else { db.pragma("foreign_keys = ON"); createSchema(db); }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function summaryFrom(project, rootPath) {
  return {
    id: project.id,
    name: project.name,
    projectType: project.projectType,
    rootPath,
    databasePath: path.join(rootPath, DATABASE_FILE),
    updatedAt: project.updatedAt,
  };
}

async function initializeProject(rootPath, options = {}) {
  let resolvedRoot = normalizeRoot(rootPath);
  const alreadyExists = await exists(resolvedRoot);
  if (alreadyExists) {
    const entries = await fsp.readdir(resolvedRoot);
    if (entries.length > 0 && !options.useExistingFolder) throw new Error("目标文件夹已有内容，请选择一个新文件夹");
    if (entries.some((entry) => [PROJECT_FILE, DATABASE_FILE, `${DATABASE_FILE}-wal`, `${DATABASE_FILE}-shm`].includes(entry))) {
      throw new Error("文件夹中已存在项目数据，请直接打开项目");
    }
  } else {
    await fsp.mkdir(resolvedRoot, { recursive: true });
  }
  resolvedRoot = await fsp.realpath(resolvedRoot);

  const now = new Date().toISOString();
  const project = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: crypto.randomUUID(),
    name: typeof options.name === "string" && options.name.trim() ? options.name.trim() : displayName(resolvedRoot),
    projectType: typeof options.projectType === "string" ? options.projectType : "short_drama",
    createdAt: now,
    updatedAt: now,
  };

  await fsp.writeFile(path.join(resolvedRoot, PROJECT_FILE), `${JSON.stringify(project, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  const db = openDatabase(resolvedRoot, true);
  try {
    db.transaction(() => {
      db.prepare(`INSERT INTO projects (id, name, project_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`)
        .run(project.id, project.name, project.projectType, project.createdAt, project.updatedAt);
      seedDefaultWorkflow(db, project.id);
    })();
  } finally {
    db.close();
  }
  return summaryFrom(project, resolvedRoot);
}

async function openProject(rootPath, { initialize = false } = {}) {
  const resolvedRoot = await fsp.realpath(normalizeRoot(rootPath));
  const projectFilePath = path.join(resolvedRoot, PROJECT_FILE);
  if (!(await exists(projectFilePath))) {
    if (initialize) return initializeProject(resolvedRoot, { useExistingFolder: true });
    throw new Error("这里不是 DonoCraft 项目目录（缺少项目描述文件）");
  }
  const manifestInfo = await fsp.lstat(projectFilePath);
  if (!manifestInfo.isFile() || manifestInfo.nlink !== 1 || manifestInfo.size > 64 * 1024) {
    throw new Error("项目描述文件必须是项目内的独立文件且小于 64KB");
  }

  let project;
  try {
    project = JSON.parse(await fsp.readFile(projectFilePath, "utf8"));
  } catch {
    throw new Error("项目描述文件无法读取，请检查项目文件");
  }
  if (!project || project.schemaVersion !== PROJECT_SCHEMA_VERSION || typeof project.id !== "string" || !project.id || typeof project.name !== "string" || !project.name.trim()) {
    throw new Error("项目描述文件格式无效或版本已过期，请新建项目");
  }

  const db = openDatabase(resolvedRoot);
  try {
    const row = db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id);
    if (!row) {
      throw new Error("项目描述与数据库不匹配，请检查备份");
    }
  } finally {
    db.close();
  }

  return summaryFrom({
    id: project.id,
    name: project.name,
    projectType: project.projectType || "short_drama",
    updatedAt: project.updatedAt || new Date().toISOString(),
  }, resolvedRoot);
}

async function renameProject(project, inputName) {
  const name = typeof inputName === "string" ? inputName.trim() : "";
  if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error("项目名称需要为 1—80 个可见字符");
  const current = await openProject(project.rootPath);
  if (current.id !== project.id) throw new Error("项目身份不匹配");
  const manifestPath = path.join(project.rootPath, PROJECT_FILE);
  const manifest = JSON.parse(await fsp.readFile(manifestPath, "utf8"));
  const now = new Date().toISOString();
  const tempPath = path.join(project.rootPath, `.donocraft-project-${crypto.randomUUID()}.tmp`);
  await fsp.writeFile(tempPath, `${JSON.stringify({ ...manifest, name, updatedAt: now }, null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  const db = openDatabase(project.rootPath);
  try {
    db.prepare("UPDATE projects SET name = ?, updated_at = ? WHERE id = ?").run(name, now, project.id);
    await fsp.rename(tempPath, manifestPath);
  } catch (error) {
    try { db.prepare("UPDATE projects SET name = ? WHERE id = ?").run(current.name, project.id); } catch {}
    await fsp.rm(tempPath, { force: true });
    throw error;
  } finally { db.close(); }
  return summaryFrom({ ...manifest, name, updatedAt: now, projectType: current.projectType }, project.rootPath);
}

function validateDraft(draft) {
  if (draft === null) return null;
  const brief = draft?.brief;
  const validBrief = brief === null || (
    brief && typeof brief === "object" && !Array.isArray(brief) &&
    ["product", "story", "character"].includes(brief.intent) &&
    typeof brief.subject === "string" && brief.subject.length <= 120 &&
    typeof brief.action === "string" && brief.action.length <= 180 &&
    typeof brief.visualFocus === "string" && brief.visualFocus.length <= 180 &&
    typeof brief.referenceNotes === "string" && brief.referenceNotes.length <= 240 &&
    ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "adaptive"].includes(brief.aspectRatio) &&
    [4, 6, 8, 10, 12, 16].includes(brief.durationSeconds)
  );
  if (!draft || draft.version !== 1 ||
      typeof draft.script !== "string" || draft.script.length > 200000 ||
      typeof draft.fileName !== "string" || draft.fileName.length > 255 ||
      typeof draft.showSample !== "boolean" ||
      !["script", "assets", "image", "video", "review"].includes(draft.step) ||
      typeof draft.selectedShot !== "string" || !/^S\d{1,6}$/.test(draft.selectedShot) ||
      !["idle", "running", "ready"].includes(draft.generation) || !validBrief) {
    throw new Error("草稿格式无效或剧本超过 200000 字符");
  }
  return {
    version: 1, script: draft.script, fileName: draft.fileName,
    showSample: draft.showSample, step: draft.step, selectedShot: draft.selectedShot,
    generation: draft.generation,
    brief: brief ? {
      intent: brief.intent, subject: brief.subject, action: brief.action,
      visualFocus: brief.visualFocus, referenceNotes: brief.referenceNotes,
      aspectRatio: brief.aspectRatio, durationSeconds: brief.durationSeconds,
    } : null,
    savedAt: new Date().toISOString(),
  };
}

function withDraftDatabase(project, operation) {
  const db = openDatabase(project.rootPath);
  try {
    if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id)) {
      throw new Error("项目描述与数据库不匹配");
    }
    return operation(db);
  } finally {
    db.close();
  }
}

function readDraftInDb(db, project) {
  const row = db.prepare("SELECT payload_json FROM studio_drafts WHERE project_id = ?").get(project.id);
  return row ? validateDraft(JSON.parse(row.payload_json)) : null;
}

function readDraft(project) {
  return withDraftDatabase(project, db => readDraftInDb(db, project));
}

function writeDraft(project, input) {
  const draft = validateDraft(input);
  return withDraftDatabase(project, (db) => db.transaction(() => {
    const now = new Date().toISOString();
    if (draft === null) db.prepare("DELETE FROM studio_drafts WHERE project_id = ?").run(project.id);
    else db.prepare(`INSERT INTO studio_drafts (project_id, payload_json, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(project_id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
      .run(project.id, JSON.stringify(draft), now);
    db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
    return draft;
  })());
}

function listShotsInDb(db, project) {
  return db.prepare("SELECT id, shot_number AS shotNumber, title, status, created_at AS createdAt FROM shots WHERE project_id = ? ORDER BY shot_number").all(project.id);
}

function listShots(project) {
  const db = openDatabase(project.rootPath);
  try { return listShotsInDb(db, project); }
  finally { db.close(); }
}

function createShot(project, input) {
  const title = typeof input?.title === "string" ? input.title.trim() : "";
  if (!title || title.length > 120 || /[\u0000-\u001f\u007f]/.test(title)) throw new Error("镜头标题需要为 1—120 个可见字符");
  const db = openDatabase(project.rootPath);
  try { return db.transaction(() => {
    const next = db.prepare("SELECT count(*) AS n FROM shots WHERE project_id = ?").get(project.id).n + 1;
    if (next > 999) throw new Error("单个项目最多 999 个镜头");
    const id = crypto.randomUUID(); const now = new Date().toISOString(); const shotNumber = `S${String(next).padStart(2, "0")}`;
    db.prepare("INSERT INTO shots (id, project_id, shot_number, title, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?)").run(id, project.id, shotNumber, title, now, now);
    return { id, shotNumber, title, status: "draft", createdAt: now };
  })(); } finally { db.close(); }
}

function setShotStatus(project, shotId, status) {
  if (typeof shotId !== "string" || !/^[\da-f-]{36}$/i.test(shotId)) throw new Error("无效镜头编号");
  if (!["draft", "review", "approved", "changes_requested"].includes(status)) throw new Error("无效审核状态");
  const db = openDatabase(project.rootPath);
  try {
    const now = new Date().toISOString();
    const result = db.prepare("UPDATE shots SET status = ?, updated_at = ? WHERE id = ? AND project_id = ?")
      .run(status, now, shotId, project.id);
    if (result.changes !== 1) throw new Error("镜头不存在或不属于当前项目");
    return db.prepare("SELECT id, shot_number AS shotNumber, title, status, created_at AS createdAt FROM shots WHERE id = ? AND project_id = ?")
      .get(shotId, project.id);
  } finally { db.close(); }
}

function assertProjectRow(db, project) {
  if (!db.prepare("SELECT id FROM projects WHERE id = ?").get(project.id)) throw new Error("项目描述与数据库不匹配");
}

function parseWorkflowConfig(value) {
  try {
    const parsed = JSON.parse(value || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function validWorkflowId(value, label) {
  if (typeof value !== "string" || !value.trim() || value.length > 128 || !/^[\w:-]+$/.test(value)) throw new Error(`${label}无效`);
  return value;
}

function finitePosition(value, fallback) {
  return Number.isFinite(value) && Math.abs(value) <= 1000000 ? value : fallback;
}

function normalizeWorkflowInput(input) {
  if (!input || !Array.isArray(input.nodes) || !Array.isArray(input.edges) || input.nodes.length > 100 || input.edges.length > 300) {
    throw new Error("工作流数据格式无效");
  }
  const seenNodes = new Set();
  const nodes = input.nodes.map((node, index) => {
    const id = validWorkflowId(node?.id, "节点编号");
    if (seenNodes.has(id)) throw new Error("节点编号重复");
    seenNodes.add(id);
    const data = node?.data && typeof node.data === "object" && !Array.isArray(node.data) ? node.data : {};
    const kind = typeof data.kind === "string" ? data.kind : node?.type === "media" ? "script" : null;
    if (!kind || !workflowKinds.includes(kind)) throw new Error("节点类型无效");
    if (data.referenceVersionId !== undefined && (kind !== "image" || typeof data.referenceVersionId !== "string" || !/^[\da-f-]{36}$/i.test(data.referenceVersionId))) throw new Error("图片素材引用无效");
    if (data.mediaArtifactId !== undefined && (kind !== 'video' || typeof data.mediaArtifactId !== 'string' || !/^[\da-f-]{36}$/i.test(data.mediaArtifactId))) throw new Error('视频素材引用无效');
    if (data.generationDraft !== undefined && (!['image', 'video', 'audio'].includes(kind) || data.referenceVersionId || data.mediaArtifactId)) throw new Error('该节点不支持生成草稿');
    if(data.extension !== undefined && kind !== 'extension')throw new Error('扩展定义只能保存在扩展节点');
    const extension=data.extension===undefined?undefined:JSON.parse(JSON.stringify(validateExtension(data.extension)));
    if(data.extensionConfig!==undefined&&JSON.stringify(data.extensionConfig).length>32000)throw new Error('扩展节点配置过长');
    const draft = data.generationDraft === undefined ? undefined : generationDraftSchema.parse(data.generationDraft);
    const text = (value, max, fallback) => typeof value === "string" ? value.slice(0, max) : fallback;
    const position = node?.position && typeof node.position === "object" ? node.position : {};
    let shotId = null;
    if (node.shotId !== undefined && node.shotId !== null) {
      if (typeof node.shotId !== "string" || !/^[\da-f]{8}-[\da-f]{4}-[1-5][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(node.shotId)) throw new Error("节点镜头编号无效");
      shotId = node.shotId;
    }
    if (draft?.assetTarget && (kind !== 'image' || shotId || data.configId)) throw new Error('项目资产只能使用独立图片节点');
    return {
      id,
      kind,
      position: { x: finitePosition(position.x, index * 260), y: finitePosition(position.y, 100) },
      data: {
        kind,
        ...(extension?{extension,extensionConfig:data.extensionConfig ?? extension.defaults}:{}),
        ...(data.unknownType?{unknownType:String(data.unknownType).slice(0,128),unknownPayload:data.unknownPayload}:{}),
        kindLabel: text(data.kindLabel, 80, workflowLabels[kind]),
        label: text(data.label, 160, workflowLabels[kind]),
        meta: text(data.meta, 400, ""),
        configId: data.configId ? validWorkflowId(data.configId, "配置编号") : null,
        ...(draft ? { generationDraft: draft } : {}),
        ...(data.referenceVersionId ? { referenceVersionId: data.referenceVersionId } : {}),
        ...(data.mediaArtifactId ? { mediaArtifactId: data.mediaArtifactId } : {}),
        status: text(data.status, 80, "待配置"),
        tone: workflowTones[kind],
      },
      shotId,
    };
  });
  const seenEdges = new Set();
  const edges = input.edges.map((edge) => {
    const id = validWorkflowId(edge?.id, "连接编号");
    const source = validWorkflowId(edge?.source, "连接来源");
    const target = validWorkflowId(edge?.target, "连接目标");
    if (source === target || !seenNodes.has(source) || !seenNodes.has(target)) throw new Error("连接节点无效");
    if (seenEdges.has(id)) throw new Error("连接编号重复");
    seenEdges.add(id);
    return { id, source, target, sourceHandle: edge.sourceHandle ?? null, targetHandle: edge.targetHandle ?? null };
  });
  validateGraph(nodes, edges);
  return { nodes, edges: edges.map(edge => ({ id: edge.id, source: edge.source, target: edge.target,
    sourcePort: definitionFor(nodes.find(node => node.id === edge.source).data)?.output?.id || edge.sourceHandle,
    targetPort: definitionFor(nodes.find(node => node.id === edge.target).data)?.input?.id || edge.targetHandle })) };
}

function workflowStateInDb(db, projectId) {
  const nodes = db.prepare(`SELECT id, shot_id AS shotId, node_type AS nodeType, status, config_json AS configJson
    FROM workflow_nodes WHERE project_id = ? ORDER BY rowid`).all(projectId).map((row) => {
    const config = parseWorkflowConfig(row.configJson);
    const kind = workflowKinds.includes(row.nodeType) ? row.nodeType : "extension";
    return {
      id: row.id,
      type: "media",
      position: { x: finitePosition(config.position?.x, 0), y: finitePosition(config.position?.y, 100) },
      shotId: row.shotId || null,
      data: {
        kind,
        ...(config.extension?{extension:config.extension,extensionConfig:config.extensionConfig}:{}),
        ...(!workflowKinds.includes(row.nodeType)?{unknownType:row.nodeType,unknownPayload:config}:config.unknownType?{unknownType:config.unknownType,unknownPayload:config.unknownPayload}:{}),
        kindLabel: typeof config.kindLabel === "string" ? config.kindLabel : workflowLabels[kind],
        label: typeof config.label === "string" ? config.label : workflowLabels[kind],
        meta: typeof config.meta === "string" ? config.meta : "",
        configId: typeof config.configId === "string" ? config.configId : null,
        ...(config.generationDraft ? { generationDraft: generationDraftSchema.parse(config.generationDraft) } : {}),
        ...(typeof config.referenceVersionId === "string" ? { referenceVersionId: config.referenceVersionId } : {}),
        ...(typeof config.mediaArtifactId === 'string' ? { mediaArtifactId: config.mediaArtifactId } : {}),
        status: typeof config.status === "string" ? config.status : "待配置",
        tone: workflowTones[kind],
      },
    };
  });
  const edges = db.prepare(`SELECT id, source_node_id AS source, target_node_id AS target,
    source_port AS sourceHandle, target_port AS targetHandle FROM workflow_edges WHERE project_id = ? ORDER BY rowid`).all(projectId);
  return { nodes, edges };
}

function workflowState(project) {
  const db = openDatabase(project.rootPath);
  try {
    assertProjectRow(db, project);
    seedDefaultWorkflow(db, project.id);
    return workflowStateInDb(db, project.id);
  } finally { db.close(); }
}

function saveWorkflowInDb(db, project, input, base = null) {
  const workflow = normalizeWorkflowInput(input);
  assertProjectRow(db, project);
  if (base && JSON.stringify(workflowStateInDb(db, project.id)) !== JSON.stringify(base)) {
    throw new Error("画布已在其他地方修改，请刷新后再保存");
  }
  for (const node of workflow.nodes) {
    if (node.data.referenceVersionId && (node.data.configId || !db.prepare("SELECT v.id FROM asset_versions v JOIN assets a ON a.id = v.asset_id WHERE v.id = ? AND a.project_id = ? AND json_extract(v.metadata_json, '$.referenceImage') IS NOT NULL").get(node.data.referenceVersionId, project.id))) throw new Error("图片素材不属于当前项目或已失效");
    if (node.data.mediaArtifactId && (node.data.configId || !db.prepare("SELECT id FROM generation_artifacts WHERE id = ? AND project_id = ? AND kind = 'video' AND source_type = 'imported'").get(node.data.mediaArtifactId, project.id))) throw new Error('视频素材不属于当前项目或已失效');
    if (node.shotId && !db.prepare("SELECT id FROM shots WHERE id = ? AND project_id = ?").get(node.shotId, project.id)) {
      throw new Error("节点镜头不属于当前项目");
    }
  }
  const now = new Date().toISOString();
  const nodeIds = new Set(workflow.nodes.map((node) => node.id));
  const edgeIds = new Set(workflow.edges.map((edge) => edge.id));
  const existingNodes = db.prepare("SELECT id FROM workflow_nodes WHERE project_id = ?").all(project.id);
  const existingEdges = db.prepare("SELECT id FROM workflow_edges WHERE project_id = ?").all(project.id);
  for (const node of workflow.nodes) {
    const owner = db.prepare("SELECT project_id AS projectId FROM workflow_nodes WHERE id = ?").get(node.id);
    if (owner && owner.projectId !== project.id) throw new Error("节点不属于当前项目");
  }
  for (const edge of workflow.edges) {
    const owner = db.prepare("SELECT project_id AS projectId FROM workflow_edges WHERE id = ?").get(edge.id);
    if (owner && owner.projectId !== project.id) throw new Error("连接不属于当前项目");
  }
  for (const row of existingEdges) if (!edgeIds.has(row.id)) db.prepare("DELETE FROM workflow_edges WHERE id = ? AND project_id = ?").run(row.id, project.id);
  for (const row of existingNodes) if (!nodeIds.has(row.id)) db.prepare("DELETE FROM workflow_nodes WHERE id = ? AND project_id = ?").run(row.id, project.id);
  const upsertNode = db.prepare(`INSERT INTO workflow_nodes (id, project_id, shot_id, node_type, status, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'draft', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET shot_id = excluded.shot_id, node_type = excluded.node_type,
      config_json = excluded.config_json, updated_at = excluded.updated_at WHERE workflow_nodes.project_id = excluded.project_id`);
  for (const node of workflow.nodes) upsertNode.run(node.id, project.id, node.shotId, node.kind, JSON.stringify({ ...node.data, position: node.position }), now, now);
  const upsertEdge = db.prepare(`INSERT INTO workflow_edges (id, project_id, source_node_id, target_node_id, source_port, target_port, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET source_node_id = excluded.source_node_id, target_node_id = excluded.target_node_id,
    source_port = excluded.source_port, target_port = excluded.target_port WHERE workflow_edges.project_id = excluded.project_id`);
  for (const edge of workflow.edges) upsertEdge.run(edge.id, project.id, edge.source, edge.target, edge.sourcePort, edge.targetPort, now);
  db.prepare("INSERT INTO workflow_meta (project_id, initialized_at) VALUES (?, ?) ON CONFLICT(project_id) DO NOTHING").run(project.id, now);
  db.prepare("UPDATE projects SET updated_at = ? WHERE id = ?").run(now, project.id);
  return workflowStateInDb(db, project.id);
}

function saveWorkflow(project, input, base = null) {
  const db = openDatabase(project.rootPath);
  try {
    assertProjectRow(db, project);
    return db.transaction(() => saveWorkflowInDb(db, project, input, base))();
  } finally { db.close(); }
}

module.exports = { initializeProject, openProject, renameProject, openDatabase, readDraft, readDraftInDb, writeDraft, listShots, listShotsInDb, createShot, setShotStatus, workflowState, workflowStateInDb, saveWorkflow, saveWorkflowInDb, validateDraft, generationDraftSchema, PROJECT_FILE, DATABASE_FILE };

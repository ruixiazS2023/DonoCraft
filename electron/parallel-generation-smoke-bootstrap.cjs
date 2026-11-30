const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const generation = require('./generation-provider.cjs');
const { openDatabase } = require('./project-store.cjs');

const root = process.env.DONOCRAFT_SMOKE_ROOT;
if (!root) throw new Error('DONOCRAFT_SMOKE_ROOT is required');
fs.mkdirSync(root, { recursive: true });
const recordsFile = path.join(root, 'requests.ndjson');
const pending = new Map();
globalThis.parallelSmoke = {
  records: [],
  release: id => pending.get(id)?.(),
  seed: project => {
    const { readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
    const { saveWorkflow } = require('./project-store.cjs');
    const current = readWorkspace(project);
    const names = ['莎拉', '陈国栋', '凯瑟琳'];
    writeWorkspace(project, { ...current, script: names.join('、'), scriptEntities: Object.fromEntries(names.map((name, i) =>
      [`character-${i}`, { id: `character-${i}`, type: 'character', name, description: `${name}角色造型`, sourceQuote: name, shotIds: [], reference: null }])) });
    saveWorkflow(project, { nodes: names.map((name, i) => ({ id: `portrait-${i}`, shotId: null, type: 'media', position: { x: i * 350, y: 100 },
      data: { kind: 'image', kindLabel: '角色图片', label: name, meta: '', status: '待配置', tone: 'amber',
        generationDraft: { prompt: `${name}的角色正面像`, model: '', aspectRatio: '9:16', durationSeconds: 8, assetTarget: { entityId: `character-${i}`, view: 'front' } } } })), edges: [] });
  },
};

async function execute(input, context, recovering) {
  const providerJobId = recovering ? context.job.providerJobId : `smoke-${context.job.id}`;
  const record = { jobId: context.job.id, providerJobId, nodeId: input.nodeId, projectId: context.project.id,
    operation: recovering ? 'reconcile' : 'create', attempt: context.job.attempt };
  fs.appendFileSync(recordsFile, `${JSON.stringify(record)}\n`);
  globalThis.parallelSmoke.records.push(record);
  await context.report({ providerJobId, providerStatus: 'processing', progress: 0.2 });
  await new Promise((resolve, reject) => {
    const abort = () => { pending.delete(context.job.id); reject(new generation.GenerationProviderError('cancelled', '模拟请求已停止')); };
    pending.set(context.job.id, () => { context.signal.removeEventListener('abort', abort); pending.delete(context.job.id); resolve(); });
    if (context.signal.aborted) abort(); else context.signal.addEventListener('abort', abort, { once: true });
  });
  const bytes = fs.readFileSync(path.join(__dirname, 'fixtures/reference.png'));
  const image = require('./asset-reference-library.cjs').inspectImageBuffer(bytes, '.png');
  const artifactId = randomUUID(), relative = `exports/images/project/${artifactId}.png`;
  fs.mkdirSync(path.dirname(path.join(context.project.rootPath, relative)), { recursive: true });
  fs.writeFileSync(path.join(context.project.rootPath, relative), bytes, { flag: 'wx' });
  const db = openDatabase(context.project.rootPath);
  try {
    db.prepare(`INSERT INTO generation_artifacts (id, project_id, shot_id, job_id, kind, source_type, relative_path,
      mime_type, width, height, size_bytes, sha256, metadata_json, created_at)
      VALUES (?, ?, NULL, ?, 'image', 'generated', ?, ?, ?, ?, ?, ?, '{}', ?)`)
      .run(artifactId, context.project.id, context.job.id, relative, image.mimeType, image.width, image.height,
        bytes.length, createHash('sha256').update(bytes).digest('hex'), new Date().toISOString());
  } finally { db.close(); }
  return { artifactId, providerJobId };
}

generation.createDemoProvider = () => generation.defineProvider({ id: 'parallel-fixture', displayName: '模拟角色图片服务', model: 'fixture-image',
  kinds: ['image', 'video', 'audio'], sourceType: 'generated', executionLocation: 'remote', realGeneration: true,
  maxConcurrency: 2, cost: { mode: 'estimated', amount: 2, currency: 'CNY' },
  run: (input, context) => execute(input, context, false), reconcile: (input, context) => execute(input, context, true),
  cancel: async () => {},
});
require('./workspace-smoke-bootstrap.cjs');

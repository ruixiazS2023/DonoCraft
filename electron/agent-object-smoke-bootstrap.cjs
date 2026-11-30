const { app, dialog } = require('electron');
const fs = require('node:fs'), path = require('node:path');
const root = process.env.DONOCRAFT_AGENT_SMOKE_ROOT;
if (!root) throw new Error('缺少验收目录');
fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
app.setPath('userData', path.join(root, 'profile')); app.setPath('documents', path.join(root, 'Documents'));
let index = 0;
dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: path.join(path.dirname(options.defaultPath), `reference-project-${++index}`) });
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(__dirname, 'fixtures/reference.png')] });
dialog.showMessageBox = async (_window, options) => { throw new Error(`${options.title}: ${options.message}`); };
app.on('browser-window-created', (_event, window) => window.setIgnoreMouseEvents(true));
const { ProviderSettingsStore } = require('./provider-settings.cjs');
ProviderSettingsStore.prototype.listAgentModels = async function () { return [this.publicInfo().agent.model]; };
require('./agent-model.cjs').createAgentModelAdapter = credentials => ({
  model: credentials.model,
  specialize: require('./fixtures/completion-review.cjs'),
  async converse({ input, images, tools, signal, onEvent }) {
    globalThis.objectSmokeInputs ||= []; globalThis.objectSmokeInputs.push({ input, images: images.length });
    if (input.includes('<user-message>\n保持运行\n')) await new Promise((resolve, reject) => { globalThis.objectSmokeRelease = resolve; signal.addEventListener('abort', () => reject(new Error('stopped')), { once: true }); });
    const records = JSON.parse(input.match(/<project-object-references>\n([\s\S]*?)\n<\/project-object-references>/)?.[1] || '[]');
    const node = records.find(record => record.reference.kind === 'node'), shot = records.find(record => record.reference.kind === 'shot');
    if (input.includes('<user-message>\n验收对象操作\n')) {
      if (!node || !shot || !records.some(record => record.reference.kind === 'asset') || !images.length) throw new Error('真实引用或视觉输入缺失');
      const call = async (name, args) => { const result = JSON.parse(await tools.find(tool => tool.name === name).execute(args)); if (result.status === 'failed') throw new Error(result.error || JSON.stringify(result)); };
      await call('canvas_edit', { operations: [{ action: 'arrange', positions: [{ id: node.reference.id, x: 550, y: 210 }] }] });
      await call('shot_update', { shot: shot.reference.id, title: '引用验收后的镜头', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
    }
    const reply = (input.includes('<user-message>\n版本定位验收\n') ? `[旧版本](dono://job/${globalThis.objectSmokeOldJob})\n` : '') + '已读取引用内容和关联关系。' + records.map(record => `\n[查看引用](dono://${record.reference.kind}/${record.reference.id}${record.reference.kind === 'asset' ? '/' + record.reference.versionId : ''})`).join('');
    onEvent({ type: 'output', delta: reply }); return { reply };
  },
});
globalThis.seedObjectSmokeProject = project => require('./workspace-store.cjs').createAgentShots(project, [{ title: '站台远景', description: '雨夜列车', prompt: '站台远景', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null }, { title: '车票特写', description: '旧车票', prompt: '手部特写', aspectRatio: '16:9', durationSeconds: 4, scriptQuote: null }]);
require('./main.cjs');

// Local successful versions only: no provider submission or remote calls.
globalThis.seedObjectSmokeVersions = async (project, node) => {
  const { randomUUID } = require('node:crypto');
  const { openDatabase, listShots } = require('./project-store.cjs');
  const shot = listShots(project).find(item => item.id === node.shotId) || listShots(project)[0];
  const ids = [randomUUID(), randomUUID()];
  const library = new (require('./image-artifact-library.cjs').ImageArtifactLibrary)(project,
    file => require('./asset-reference-library.cjs').inspectImageBuffer(fs.readFileSync(file), '.png'));
  for (const [index, id] of ids.entries()) {
    const now = new Date(Date.now() - (2 - index) * 1000).toISOString();
    const db = openDatabase(project.rootPath);
    try {
      db.prepare(`INSERT INTO generation_jobs(id, project_id, node_id, shot_id, status, source_type, provider, model, execution_location,
        idempotency_key, input_json, selected_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'succeeded', 'generated', 'fixture', 'fixture', 'local', ?, ?, ?, ?, ?)`)
        .run(id, project.id, node.id, shot.id, id, JSON.stringify({ kind: 'image', nodeId: node.id, shot: shot.shotNumber, script: '本地测试图', scope: 'shot', name: '版本定位夹具', prompt: '本地测试图', aspectRatio: '16:9', durationSeconds: 4 }), index ? now : null, now, now);
    } finally { db.close(); }
    await library.registerGeneratedArtifact(path.join(__dirname, 'fixtures/reference.png'), { shotId: shot.id, jobId: id });
  }
  globalThis.objectSmokeOldJob = ids[0];
  return { old: ids[0], current: ids[1], shotId: shot.id };
};

const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { performance } = require('node:perf_hooks');
const { createHash } = require('node:crypto');
const { initializeProject, openProject, listShots, workflowState, openDatabase } = require('../../electron/project-store.cjs');
const { readWorkspace, writeWorkspace, createAgentShots } = require('../../electron/workspace-store.cjs');
const { AgentRuntime } = require('../../electron/agent-runtime.cjs');
const { metrics } = require('../../scripts/benchmark-canvas-layout.cjs');

function snapshot(project) {
  const db = openDatabase(project.rootPath);
  try {
    return { graph: workflowState(project), workspace: readWorkspace(project), shots: listShots(project),
      history: ['asset_versions', 'generation_jobs', 'generation_artifacts'].map(table => ({ table, rows: db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() })),
      runs: db.prepare('SELECT id, kind FROM agent_runs ORDER BY id').all() };
  } finally { db.close(); }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stableContent = state => ({ graph: state.graph, shots: state.shots.map(({ updatedAt, ...shot }) => shot),
  script: state.workspace.script, configs: state.workspace.configs, descriptions: state.workspace.descriptions,
  shotOrder: state.workspace.shotOrder, currentCut: state.workspace.currentCut, entities: state.workspace.scriptEntities, history: state.history });

class DonoProvider {
  constructor(options) { this.config = options.config || {}; }
  id() { return `dono:${this.config.mode || 'fixture'}:${this.config.engine || 'elk'}`; }
  async callApi(prompt, context) {
    const scenario = context.vars.scenario;
    if (!['arrange', 'rename', 'cut', 'scene-plan', 'rename-cut'].includes(scenario)) throw new Error('未知评测场景');
    const evalCase = context.vars.evalCase || scenario;
    const mode = context.vars.mode || (scenario === 'scene-plan' ? 'plan' : 'ask');
    if (!['ask', 'plan'].includes(mode)) throw new Error('评测模式无效');
    if (!/^[a-z][a-z0-9-]{0,60}$/.test(evalCase)) throw new Error('评测案例名称无效');
    const live = this.config.mode === 'live';
    const fault = context.vars.fault || this.config.fault || null;
    if (live && fault && !(fault === 'tool-once' && this.config.allowToolFault === true)) throw new Error('真实故障注入需独立基准显式启用');
    if (live && process.env.DONOCRAFT_EVAL_LIVE !== '1') throw new Error('真实模型评测需显式 DONOCRAFT_EVAL_LIVE=1');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-eval-'));
    const copy = path.join(root, 'project');
    const elk = require('../../shared/canvas-layout-elk.cjs'), previous = elk.arrangeCanvasElk;
    let runtime, timer;
    try {
      const source = process.env.DONOCRAFT_EVAL_PROJECT;
      if (source) {
        // The snapshot command creates this disposable directory; never open a
        // user's project with the writable application store during evaluation.
        const resolved = fs.realpathSync(source), allowed = fs.realpathSync(path.resolve('test-results')) + path.sep;
        if (!resolved.startsWith(allowed)) throw new Error('评测只接受 test-results 内的隔离副本');
        fs.cpSync(resolved, copy, { recursive: true });
      }
      const project = source ? await openProject(copy) : await initializeProject(copy);
      if (!source) {
        const script = fs.readFileSync(path.join(__dirname, '../../electron/fixtures/dono-layout.md'), 'utf8');
        writeWorkspace(project, { ...readWorkspace(project), script, fileName: 'dono-layout.md' });
        createAgentShots(project, ['旧方案办公室', '走近桌面', '旧方案货车', '旧方案入仓', '抽出展开报告', '翻页后抬头'].map((title, i) => ({
          title, description: title, prompt: title, aspectRatio: '16:9', durationSeconds: [4, 8, 4, 4, 12, 10][i], scriptQuote: null,
        })));
        require('../../electron/canvas-store.cjs').editAgentCanvas(project, { operations: listShots(project).map((shot, i) => ({
          action: 'add_node', id: `eval-video-${i}`, kind: 'video', shot: shot.id, label: shot.title,
          meta: '', x: 500, y: 100 + i * 200,
        })) });
      }
      const before = snapshot(project), current = before.shots.filter(shot => ['走近桌面', '抽出展开报告', '翻页后抬头'].includes(shot.title));
      if (current.length !== 3) throw new Error('副本需要当前桌面报告片段的三个镜头');
      const target = current.find(shot => shot.title === '走近桌面');
      if (this.config.engine === 'grid') elk.arrangeCanvasElk = async (nodes, options) => ({ ...require('../../shared/canvas-layout.cjs').arrangeCanvas(nodes, options), engine: 'grid' });
      let receipts = [], injected = false;
      const faultEvents = [];
      const fixture = () => ({ model: 'controlled-fixture', async converse({ tools }) {
        if (fault === 'network-once' && !injected) { injected = true; throw new (require('../../electron/agent-model.cjs').AgentModelError)('network', { code: 'ECONNRESET' }); }
        if (fault === 'claim-only') return { reply: '已经应用并整理好了。' };
        const call = async (name, args) => { const result = JSON.parse(await tools.find(t => t.name === name).execute(args)); receipts.push({ name, result }); return result; };
        if (scenario === 'arrange') {
          await call('canvas_read', { shot: null, purpose: 'layout' });
          await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null, currentShots: current.map(s => s.id) });
          return { reply: '公共素材、当前桌面片段、旧方案及审核已提出分区整理，请预览后应用。' };
        }
        if (scenario === 'cut') {
          await call('project_overview', {});
          await call('cut_set', { shots: current.map(s => s.id) });
          return { reply: '已提出三镜成片范围和故事顺序；旧镜头和历史保留，等待应用。' };
        }
        if (scenario === 'rename') {
          await call('shot_update', { shot: target.id, title: '走近桌面｜发现报告', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
          return { reply: '已提出标题修改，应用后镜头和制作节点同步；历史素材保留。' };
        }
        return { reply: '只拍桌面报告片段：走近桌面8秒，人物迈步至桌边并停下；抽出展开报告12秒，手取报告并展开；翻页后抬头10秒，翻页后停顿并抬头。报告位置和手部动作衔接。未生成媒体。' };
      }, config: this.config });
      let credentials;
      if (live) credentials = new (require('../../electron/provider-settings.cjs').ProviderSettingsStore)(
        process.env.DONOCRAFT_EVAL_SETTINGS || path.join(os.homedir(), 'Library/Application Support/donocraft/provider-settings.json')).credentials('agent');
      let mediaRequests = 0, mediaPreparations = 0;
      runtime = new AgentRuntime(project, { retryDelayMs: live ? 1000 : 0, completionReviewer: live ? undefined : require('../../electron/fixtures/completion-review.cjs'), queue: { list: () => [], enqueue: () => { mediaRequests++; throw new Error('评测禁止媒体提交'); } },
        prepareJobInput: () => { mediaPreparations++; throw new Error('评测禁止准备媒体生成'); },
        modelFactory: live ? () => {
          const adapter = require('../../electron/agent-model.cjs').createAgentModelAdapter(credentials, { fetchImpl: this.config.fetchImpl });
          if (fault === 'tool-once') {
            const converse = adapter.converse.bind(adapter);
            adapter.converse = args => converse({ ...args, tools: args.tools.map(tool => tool.name !== 'shot_update' ? tool : { ...tool, execute: async input => {
              if (!injected) { injected = true; faultEvents.push({ tool: tool.name, code: 'EAGAIN', performed: false });
                return JSON.stringify({ status: 'failed', error: '镜头索引暂时不可读（EAGAIN）；本次未执行修改，请重新读取项目后再试。' }); }
              return tool.execute(input);
            } }) });
          }
          return adapter;
        } : fixture });
      const start = performance.now();
      timer = setTimeout(() => runtime.stopAll(), this.config.timeoutMs || (context.vars.evalCase ? 6 : 4) * 60 * 1000);
      const sent = await runtime.send({ text: prompt, mode, collaboration: 'single' });
      while (runtime.turn) await runtime.turn.promise;
      const elapsedMs = Math.round(performance.now() - start);
      const turn = runtime.get(sent.run.id), proposed = snapshot(project);
      const checks = [{ name: '整轮完成', pass: turn.status === 'completed' },
        { name: '预览前不写项目', pass: same(stableContent(before), stableContent(proposed)) },
        { name: '没有尝试准备或提交媒体', pass: mediaRequests === 0 && mediaPreparations === 0 }];
      let applied = proposed, undone = null;
      if (scenario !== 'scene-plan') {
        checks.push({ name: '存在真实待应用修改', pass: Boolean(turn.output.pending?.length) });
        if (turn.output.pending?.length) {
          runtime.applyTurn(turn.id); applied = snapshot(project);
          checks.push({ name: '保留历史素材和任务', pass: same(before.history, applied.history) });
          checks.push({ name: '保留连线与镜头顺序', pass: same(before.graph.edges, applied.graph.edges) && (['cut', 'rename-cut'].includes(scenario) || same(before.workspace.shotOrder, applied.workspace.shotOrder)) });
          checks.push({ name: '保留原剧本与生成配置', pass: same(before.workspace.script, applied.workspace.script) && same(before.workspace.configs, applied.workspace.configs) });
          if (['cut', 'rename-cut'].includes(scenario)) {
            checks.push({ name: '成片清单和全局镜头顺序实际保存', pass: same(applied.workspace.currentCut, current.map(s => s.id))
              && same(applied.workspace.shotOrder.slice(0, current.length), current.map(s => s.id)) });
            checks.push({ name: '范围外旧镜头保留', pass: scenario === 'rename-cut' ? before.shots.filter(s => s.id !== target.id).every(s => same(s, applied.shots.find(a => a.id === s.id))) : same(before.shots, applied.shots) && same(before.graph, applied.graph) });
            checks.push({ name: '实际成功调用成片工具', pass: turn.output.activity.some(item => item.tool === 'cut_set' && item.status === 'completed') });
          } else if (scenario === 'arrange') {
            checks.push({ name: '实际调用整理工具', pass: turn.output.activity.some(item => item.tool === 'canvas_arrange' && item.status === 'completed') });
            checks.push({ name: '只修改坐标', pass: same(before.graph.nodes.map(n => ({ ...n, position: null })), applied.graph.nodes.map(n => ({ ...n, position: null })))
              && same(before.workspace.configs, applied.workspace.configs) && same(before.workspace.script, applied.workspace.script) });
            checks.push({ name: '无节点丢失或重叠', pass: same(before.graph.nodes.map(n => n.id), applied.graph.nodes.map(n => n.id)) && metrics(applied.graph.nodes, applied.graph.edges).overlaps === 0 });
            const activeNodes = applied.graph.nodes.filter(n => current.some(s => s.id === n.shotId));
            const oldNodes = applied.graph.nodes.filter(n => n.shotId && !current.some(s => s.id === n.shotId));
            checks.push({ name: '当前与旧镜头左右分区', pass: activeNodes.length > 0 && oldNodes.length > 0 && Math.min(...oldNodes.map(n => n.position.x)) > Math.max(...activeNodes.map(n => n.position.x + 300)) });
          }
          if (['rename', 'rename-cut'].includes(scenario)) {
            const renamed = applied.shots.find(s => s.id === target.id), bound = applied.graph.nodes.filter(n => n.shotId === target.id && !n.data.referenceVersionId && !n.data.mediaArtifactId && ['image', 'video', 'audio'].includes(n.data.kind));
            checks.push({ name: '镜头标题与制作节点同步', pass: renamed.title === '走近桌面｜发现报告' && bound.length > 0 && bound.every(n => n.data.label.startsWith(renamed.title)) });
          }
          runtime.undoTurn(turn.id); undone = snapshot(project);
          checks.push({ name: '撤销恢复项目内容', pass: same(stableContent(before), stableContent(undone)) });
        }
      } else {
        checks.push({ name: '建议不创建确认卡或项目修改', pass: !turn.output.changes?.length && !turn.output.pending?.length
          && proposed.runs.filter(run => !before.runs.some(old => old.id === run.id)).every(run => run.kind === 'turn') });
      }
      const instructions = require('../../electron/prompts/index.cjs').buildAgentInstructions({ mode, collaboration: 'single' });
      const hash = value => createHash('sha256').update(value).digest('hex');
      const db = openDatabase(project.rootPath);
      let modelFailures, evaluationEvents;
      try {
        evaluationEvents = db.prepare("SELECT event_type AS type FROM agent_events WHERE run_id = ? AND event_type IN ('model_retried', 'completion_repair_started') ORDER BY id").all(turn.id);
        modelFailures = db.prepare("SELECT event_type AS type, payload_json FROM agent_events WHERE run_id = ? AND event_type IN ('model_failed', 'model_retried') ORDER BY id").all(turn.id)
          .map(event => { const value = JSON.parse(event.payload_json); return { type: event.type, kind: value.kind, status: value.status, code: value.code }; });
      } finally { db.close(); }
      const recovery = fault === 'network-once' ? { injected, retryEvents: evaluationEvents.filter(e => e.type === 'model_retried').length,
        duplicateProposals: Math.max(0, (turn.output.pending?.length || 0) - 1, receipts.filter(r => r.name === 'shot_update').length - 1) } : fault === 'tool-once' ? { injected, faultEvents,
        recovered: injected && turn.output.activity.some(a => ['shot_update', 'canvas_edit'].includes(a.tool) && a.status === 'completed'),
        duplicateProposals: Math.max(0, (turn.output.pending?.filter(p => p.tool === 'shot_update').length || 0) - 1) } : null;
      if (fault === 'network-once') checks.push({ name: '网络故障后同轮重试且不重复提案', pass: recovery.injected && recovery.retryEvents > 0 && recovery.duplicateProposals === 0 && turn.output.pending?.length === 1 });
      if (fault === 'tool-once') checks.push({ name: '工具失败后实际恢复', pass: recovery.injected && recovery.recovered && recovery.duplicateProposals === 0 });
      const output = { scenario, evalCase, mode: live ? 'live' : 'controlled-fixture', engine: this.config.engine || 'elk', model: live ? credentials.model : 'controlled-fixture',
        instructionsSha256: hash(instructions), requestSha256: hash(prompt),
        connectionSha256: live ? hash(JSON.stringify({ providerId: credentials.providerId, model: credentials.model, baseUrl: credentials.baseUrl })) : null,
        elapsedMs, checks,
        internalRepairCount: evaluationEvents.length,
        recovery, reply: turn.output.reply, status: turn.status, modelFailures,
        modelUsage: turn.output.modelUsage || null, mediaRequests, mediaPreparations, qualityReviewRequired: scenario === 'scene-plan',
        activity: turn.output.activity.map(({ tool, label, status, effect }) => ({ tool, label, status, effect })),
        completion: turn.output.completion || null,
        evidence: this.config.captureEvidence ? { before: stableContent(before), proposed: stableContent(proposed), applied: stableContent(applied), pending: turn.output.pending || [], changes: turn.output.changes || [] } : undefined,
        fixtureReceipts: receipts.map(({ name, result }) => ({ tool: name, status: result.status, error: result.error || null })),
        layout: scenario === 'arrange' ? metrics(applied.graph.nodes, applied.graph.edges) : null };
      const out = path.resolve(process.env.DONOCRAFT_EVAL_OUTPUT || 'test-results/dono-eval'); fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(path.join(out, `${output.mode}-${output.engine}-${evalCase}.json`), JSON.stringify(output, null, 2));
      return { output: JSON.stringify(output), tokenUsage: output.modelUsage ? { prompt: output.modelUsage.inputTokens, completion: output.modelUsage.outputTokens,
        total: output.modelUsage.inputTokens + output.modelUsage.outputTokens } : undefined, metadata: { mode: output.mode, actualReceipts: true, qualityReviewRequired: output.qualityReviewRequired } };
    } finally {
      clearTimeout(timer); await runtime?.stopAll(); elk.arrangeCanvasElk = previous; fs.rmSync(root, { recursive: true, force: true });
    }
  }
}
module.exports = DonoProvider;

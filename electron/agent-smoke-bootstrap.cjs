const { app, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = process.env.DONOCRAFT_AGENT_SMOKE_ROOT;
if (!root) throw new Error('DONOCRAFT_AGENT_SMOKE_ROOT is required');
fs.mkdirSync(path.join(root, 'Documents'), { recursive: true });
app.setPath('userData', path.join(root, 'profile'));
app.setPath('documents', path.join(root, 'Documents'));
let projectNumber = 0;
dialog.showSaveDialog = async (_window, options) => ({ canceled: false, filePath: path.join(path.dirname(options.defaultPath), `agent-project-${++projectNumber}`) });
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [process.env.DONOCRAFT_AGENT_IMPORT_VIDEO ? path.join(root, 'preview.mp4') : path.join(__dirname, 'fixtures', 'reference.png')] });
dialog.showMessageBox = async (_window, options) => { throw new Error(`${options.title}: ${options.message}`); };
if (process.env.DONOCRAFT_AGENT_VIDEO_UNDERSTANDING === '1') {
  require('./video-reference-upload.cjs').uploadVideoReference = async reference => {
    globalThis.agentSmokeVideoUploads = (globalThis.agentSmokeVideoUploads || 0) + 1;
    return `https://fixture.example/${reference.artifactId}.mp4?Signature=temporary`;
  };
}
// The smoke drives the window through Playwright; the desktop's own mouse passing over it would otherwise cut
// a synthetic drag short (Chromium drops the pointer capture on a real move with no button pressed).
app.on('browser-window-created', (_event, window) => { window.setMinimumSize(320, 600); window.setIgnoreMouseEvents(true); });
globalThis.agentSmokeSeedProduction = project => {
  const { createAgentShots, readWorkspace, writeWorkspace } = require('./workspace-store.cjs');
  createAgentShots(project, ['站台远景', '车票特写'].map(title => ({ title, description: '雨夜重逢', prompt: '雨夜站台', aspectRatio: '16:9', durationSeconds: 4, scriptQuote: null })));
  writeWorkspace(project, { ...readWorkspace(project), script: '# 第一集 · 重逢\n\n## 雨夜站台\n\n林夏手持旧车票，站在雨夜的站台。' });
};

const agentTools = require('./agent-tools.cjs');
const executeTool = agentTools.runTool;
agentTools.runTool = async (tool, ...args) => {
  if (tool.name === 'canvas_prepare' && process.env.DONOCRAFT_AGENT_HOLD_PREPARATION) {
    await new Promise(resolve => { globalThis.agentSmokePreparation = { release: resolve }; });
  }
  if (tool.name === 'canvas_prepare' && process.env.DONOCRAFT_AGENT_FAIL_PREPARATION) throw new Error('测试准备失败');
  return executeTool(tool, ...args);
};

const agentModel = require('./agent-model.cjs');
const { ProviderSettingsStore } = require('./provider-settings.cjs');
const listAgentModels = ProviderSettingsStore.prototype.listAgentModels;
ProviderSettingsStore.prototype.listAgentModels = async function (...args) {
  if (process.env.DONOCRAFT_AGENT_REAL_MODEL_LIST === '1') return listAgentModels.apply(this, args);
  if (process.env.DONOCRAFT_AGENT_MODEL_LIST_FAIL === '1') throw new Error('接口未提供模型列表，可以手动输入模型 ID');
  return [this.publicInfo().agent.model, 'smoke-planner-v2'];
};
const { dialoguePlugin, canvasLayoutPlugin } = require('./plugin-smoke-fixtures.cjs');
const smokeShots = [
  { title: '站台远景', description: '雨夜车站建立空间', prompt: '雨夜车站远景，镜头缓慢推进', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null },
  { title: '人物中景', description: '人物等候并望向列车', prompt: '人物中景，雨水反光', aspectRatio: '16:9', durationSeconds: 6, scriptQuote: null },
  { title: '车票特写', description: '手握旧车票', prompt: '手部与旧车票特写', aspectRatio: '16:9', durationSeconds: 4, scriptQuote: null },
];
// The conversation model stand-in: it picks tools by keyword, like a model would for these phrases, and streams
// its reply. Every tool still checks its own input; nothing here can submit a generation.
// DONOCRAFT_AGENT_HOLD_TURN pauses a storyboard turn after it looked at the project, until agentSmokeTurn.release().
agentModel.createAgentModelAdapter = (credentials, options = {}) => ({
  model: credentials.model,
  videoCapability: options.videoCapability || require('../shared/agent-video-capabilities.cjs').agentVideoCapability(credentials),
  async inspectVideos({ videos }) {
    require('../shared/agent-video-capabilities.cjs').assertAgentVideoCapability(this.videoCapability);
    globalThis.agentSmokeVideoInspections = (globalThis.agentSmokeVideoInspections || 0) + 1;
    return '视频中有移动的彩色图案，无人物。';
  },
  async converse({ instructions, input, images = [], tools, signal, onEvent }) {
    if (input.startsWith('{') && JSON.parse(input).task) {
      const source = JSON.parse(input);
      const edit = tools.find(tool => tool.name === 'script_edit');
      if (edit) await edit.execute({ edits: [{ find: source.project.script, replace: source.project.script + '\n林夏：我要打开这封信。' }] });
      return { reply: edit ? '剧本已实际修订' : '建议增强人物动机' };
    }
    const message = input.match(/<user-message>\n([\s\S]*?)\n<\/user-message>/)?.[1] || '';
    const call = async (name, args) => JSON.parse(await tools.find((item) => item.name === name).execute(args));
    const say = (text) => { for (let index = 0; index < text.length; index += 6) onEvent({ type: 'output', delta: text.slice(index, index + 6) }); return text; };
    if (message === '做一个角色关系面板和编剧布局' || message === '把角色关系工作室改成蓝色') {
      const modify = message.includes('改成蓝色');
      const id = modify ? 'local.character-room' : 'template:screenwriter';
      const version = modify ? '0.2.0' : null;
      const metadata = await call('plugin_read', { id, version, file: null });
      const files = {};
      for (const file of metadata.data.files) files[file] = (await call('plugin_read', { id, version, file })).data.text;
      const manifest = { ...metadata.data.manifest, id: 'local.character-room', name: '角色关系工作室', version: modify ? '0.3.0' : '0.1.0' };
      if (!modify) {
        const broken = await call('plugin_draft', { manifest: JSON.stringify(manifest), files: JSON.stringify({ ...files, 'characters.js': 'const = broken;' }) });
        if (broken.data.status !== 'test_failed') throw new Error('故意错误没有被识别');
        const diagnostic = await call('plugin_read', { id: manifest.id, version: manifest.version, file: null });
        if (!diagnostic.data.test.results.some(item => !item.passed)) throw new Error('诊断没有返回模型');
        manifest.version = '0.2.0';
        files['characters.html'] = files['characters.html'].replace('<footer', '<button id="relationship">查看人物关系</button><p id="relation-state"></p><footer');
        files['characters.js'] += "\ndocument.querySelector('#relationship').addEventListener('click', () => { document.querySelector('#relation-state').textContent = '林夏 ↔ 老周：旧信牵连'; });";
      } else files['studio.css'] += '\n:root { --accent:#286cc0; }';
      await call('plugin_draft', { manifest: JSON.stringify(manifest), files: JSON.stringify(files) });
      return { reply: say(modify ? '已另存蓝色版本，原版本保留。请先隔离预览，再安装。' : '已读取模板、修复语法错误并起草角色关系工作室。请先隔离预览，再安装。') };
    }
    if (input.includes('<applied-continuation>')) {
      const source = JSON.parse(input.match(/<applied-continuation>\n([\s\S]*?)\n<\/applied-continuation>/)[1]);
      if (source.originalRequest === '拆好分镜后，直接生成第一段视频') {
        const overview = await call('project_overview', {});
        if (overview.data.shotCount !== 3) throw new Error('应用后的镜头不存在');
        await call('generation_prepare', { shot: 'S01', kind: 'video', parentJobId: null, changeNote: null });
        return { reply: say('修改已应用，第一段生成确认卡已准备。没有提交生成。') };
      }
      return { reply: say('修改已应用，原请求已完成。') };
    }
    if (message === '拆好分镜后，直接生成第一段视频') {
      await call('storyboard_create', { summary: '测试三镜', shots: smokeShots });
      return { reply: say('分镜修改已提出，应用并继续后准备生成确认卡。') };
    }
    if (/<user-steering>[\s\S]*?你好[\s\S]*?<\/user-steering>/.test(input)) return { reply: say('你好，我是 Dono，你的创作搭档。想做点什么？') };
    if (message.startsWith('对话控制验收')) {
      if (!input.includes('<user-steering>')) await new Promise((resolve, reject) => {
        globalThis.agentSmokeControl = { release: resolve };
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      return { reply: say(input.includes('<user-steering>') ? '已经按新的需求继续。' : '原任务完成。') };
    }
    if (message.startsWith('可视化验收')) return { reply: say(globalThis.agentSmokeVisualReply || '可视化内容尚未准备。') };
    if (message.startsWith('核验验收：')) {
      if (input.includes('<completion-review>')) {
        await call('script_edit', { edits: [{ find: '甲', replace: '甲乙' }] });
        return { reply: say('已补齐乙。') };
      }
      await call('script_edit', { edits: [{ find: '', replace: '甲' }] });
      return { reply: say('甲乙全部完成。') };
    }
    if (message.startsWith('异常验收：')) {
      globalThis.agentSmokeFaultAttempts ||= {};
      const attempt = globalThis.agentSmokeFaultAttempts[message] = (globalThis.agentSmokeFaultAttempts[message] || 0) + 1;
      if (message.includes('权限拒绝')) throw Object.assign(new Error('secret-key upstream'), { status: 401 });
      if (message.includes('额度不足')) throw Object.assign(new Error('secret-key upstream'), { status: 429 });
      if (message.includes('服务失败')) throw Object.assign(new Error('secret-key upstream'), { status: 503 });
      if (message.includes('后续改稿')) {
        await call('script_edit', { edits: [{ find: '故障测试草稿', replace: '后续改稿' }] });
        return { reply: say('已修改测试草稿。') };
      }
      if (message.includes('写入后断流')) {
        await call('script_edit', { edits: [{ find: '', replace: '故障测试草稿' }] });
        throw new TypeError('secret-key upstream');
      }
      if (message.includes('参数错误')) {
        const result = await call('storyboard_create', { summary: '', shots: [] });
        if (result.status !== 'failed') throw new Error('无效输入未被拒绝');
        await call('project_overview', {});
        return { reply: say('输入参数被拒绝，项目没有改动；请补充有效镜头。') };
      }
      if (attempt === 1) { say('损坏的半句回复'); throw new TypeError('secret-key upstream'); }
      await new Promise((resolve, reject) => {
        const abort = () => reject(new Error('stopped'));
        signal.addEventListener('abort', abort, { once: true });
        globalThis.agentSmokeRecovery = { release: () => { signal.removeEventListener('abort', abort); resolve(); } };
      });
      onEvent({ type: 'responding' });
      return { reply: say('连接已恢复，项目没有改动。') };
    }
    onEvent({ type: 'responding' });
    if (message.startsWith('独立图片验收：')) {
      const id = 'image:echo-signal-animation-first';
      const draft = { prompt: '国漫动画电影风格，非写实，2D 手绘质感。深夜的圆顶天文台控制室，年轻女研究员林遥坐在发光的信号屏前，冷蓝屏光照亮她的侧脸，琥珀色设备指示灯，穹顶缝隙外是满天星空，电影级构图与光影，画面安静而紧张。',
        model: 'wan2.7-image', aspectRatio: '16:9', durationSeconds: 8, candidateCount: 1 };
      const must = async (name, args) => { const result = await call(name, args); if (result.status === 'failed') throw new Error(result.error); return result; };
      await must('canvas_edit', { operations: [{ action: 'add_node', id, kind: 'image', shot: null, label: '回声信号｜动画首帧', meta: '', x: 1400, y: 100 }] });
      const wrong = { operations: [{ action: 'configure_asset', id, draft: { ...draft, assetTarget: { entityId: 'missing', view: 'front' } } }] };
      const first = await call('canvas_edit', wrong);
      await must('canvas_read', {});
      await must('canvas_edit', { operations: [{ action: 'arrange', positions: [{ id, x: 1600, y: 200 }] }] });
      const repeated = await call('canvas_edit', wrong);
      globalThis.agentSmokeImageRecovery = [first.code, repeated.code];
      await must('canvas_edit', { operations: [{ action: 'configure_asset', id, draft }] });
      await must('canvas_prepare', { shot: null, nodeId: id });
      return { reply: say('已改用普通项目图片配置，单张费用确认卡已准备，尚未提交生成。') };
    }
    if (message.startsWith('画布可视化验收：')) {
      const graph = (await call('canvas_read', {})).data;
      const image = graph.nodes.find(node => node.kind === 'image'), video = graph.nodes.find(node => node.kind === 'video');
      let operations;
      if (message.includes('连接')) operations = [{ action: 'connect', source: image.id, target: video.id }];
      else if (message.includes('断开')) operations = [{ action: 'disconnect', source: image.id, target: video.id }];
      else if (message.includes('删除')) operations = [{ action: 'remove_node', id: image.id }];
      else operations = [
        { action: 'add_node', id: 'visual-review', kind: 'review', shot: null, label: '拟议审核', meta: '', x: 950, y: 100 },
        { action: 'connect', source: video.id, target: 'visual-review' },
        { action: 'update_node', id: video.id, shot: null, unbindShot: false, label: '修改后的视频', meta: null, x: null, y: null },
      ];
      const result = await call('canvas_edit', { operations });
      if (result.status === 'failed') throw new Error(result.error);
      return { reply: say('方案已准备，请在画布上核对。') };
    }
    if (/^按制作关系整理画布/.test(message)) {
      await call('canvas_read', {});
      const result = await call('canvas_arrange', { shots: null, nodeIds: null, storyOrder: null });
      if (result.status === 'failed') throw new Error(result.error);
      return { reply: say('已提出整理方案，请在画布中预览后应用。') };
    }
    if (process.env.DONOCRAFT_AGENT_HOLD_THINKING) await new Promise((resolve, reject) => {
      const abort = () => reject(new Error('stopped'));
      signal.addEventListener('abort', abort, { once: true });
      globalThis.agentSmokeThinking = { release: () => { signal.removeEventListener('abort', abort); resolve(); } };
    });
    if (/^展示 Markdown/.test(message)) {
      const start = '## 制作建议\n\n- **拆分镜**：先整理镜头。\n- **编辑剧本';
      say(start);
      await new Promise((resolve, reject) => {
        const abort = () => reject(new Error('stopped'));
        signal.addEventListener('abort', abort, { once: true });
        globalThis.agentSmokeMarkdown = { release: () => { signal.removeEventListener('abort', abort); resolve(); } };
      });
      const end = '**：保留人物动机。\n  - 参考 *雨夜重逢* 的氛围。\n\n1. 确认镜头\n2. 准备生成\n\n> 付费生成需要确认。\n\n使用 `S02`，~~旧方案~~已替换。\n\n| 镜头 | 时长 | 制作说明 | 状态 |\n| --- | --- | --- | --- |\n| S01 | 4 秒 | 先确认人物与场景，再准备首帧参考图和视频提示词 | 待确认 |\n\n```txt\n<script>alert("code stays text")</script>\n' + 'long-code-line-'.repeat(50) + '\n```\n\n[参考链接](https://example.com) · [危险链接](javascript:alert(1)) · [本地链接](file:///etc/passwd)\n\n![参考图](https://tracking.invalid/pixel.png)\n\n<img src="https://tracking.invalid/html.png" onerror="alert(1)"><script>alert(1)</script>\n\n- [x] 已整理\n- [ ] 待确认';
      const audit = message.includes('全面') ? '\n\n' + fs.readFileSync(path.join(__dirname, 'fixtures/agent-markdown.md'), 'utf8') : '';
      return { reply: start + say(end + audit) };
    }
    if (/^整理制作资料/.test(message)) {
      await call('script_entities_write', { entities: [
        { id: 'linxia', type: 'character', name: '林夏', description: '手持旧车票，等待末班车。', sourceQuote: '林夏手持旧车票', shots: ['S01'] },
        { id: 'platform', type: 'scene', name: '雨夜站台', description: '雨夜，灯光映在地面。', sourceQuote: '雨夜的站台', shots: ['S01'] },
        { id: 'ticket', type: 'prop', name: '旧车票', description: '林夏手中的旧车票。', sourceQuote: '手持旧车票', shots: ['S01'] },
      ] });
      return { reply: say('已整理角色、场景、道具，并关联第一镜。') };
    }
    if (/^准备图片到视频/.test(message)) {
      const must = async (name, args) => { const result = await call(name, args); if (result.status === 'failed') throw new Error(result.error); return result; };
      const fields = { shot: 'S01', prompt: '林夏手持旧车票，雨夜站台，镜头缓慢推进', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '' };
      await must('generation_configure', { ...fields, kind: 'image' });
      await must('generation_configure', { ...fields, kind: 'video' });
      const graph = (await call('canvas_read', {})).data;
      await must('canvas_edit', { operations: [
        ...graph.nodes.map(node => ({ action: 'remove_node', id: node.id })),
        ...['script', 'image', 'video', 'review'].map((kind, index) => ({ action: 'add_node', id: `chain-${kind}`, kind, shot: 'S01', label: { script: '剧本输入', image: '首帧图片', video: '视频制作', review: '镜头审核' }[kind], meta: '', x: index * 260, y: 100 })),
        { action: 'connect', source: 'chain-script', target: 'chain-image' },
        { action: 'connect', source: 'chain-image', target: 'chain-video' },
        { action: 'connect', source: 'chain-video', target: 'chain-review' },
      ] });
      await must('canvas_prepare', { shot: 'S01' });
      return { reply: say('已准备图片到视频的制作流程，确认后运行。') };
    }
    if (/^准备当前图片节点/.test(message)) {
      const graph = (await call('canvas_read', {})).data;
      const node = graph.nodes.find(node => node.kind === 'image');
      const result = await call('canvas_prepare', { shot: null, nodeId: node.id });
      return { reply: say(result.status === 'failed' ? '节点准备失败。' : '已准备当前图片节点。') };
    }
    if (/^准备图片候选/.test(message)) {
      await call('generation_configure', { shot: 'S01', kind: 'image', prompt: '新的雨夜图片候选', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', candidateCount: 2 });
      const graph = (await call('canvas_read', {})).data;
      await call('canvas_edit', { operations: [
        ...graph.nodes.map(node => ({ action: 'remove_node', id: node.id })),
        { action: 'add_node', id: 'chain-image', kind: 'image', shot: 'S01', label: '新图片候选', meta: '', x: 0, y: 100 },
      ] });
      await call('canvas_prepare', { shot: 'S01' });
      return { reply: say('已准备两个新图片候选。') };
    }
    if (/^准备配音/.test(message)) {
      const voices = (await call('voices_read', {})).data;
      await call('generation_configure', { shot: 'S01', kind: 'audio', prompt: '林夏，欢迎回家。', model: '', aspectRatio: '16:9', durationSeconds: 4, seed: '', voiceProfileId: voices[0].id });
      await call('generation_prepare', { shot: 'S01', kind: 'audio', parentJobId: null, changeNote: null });
      return { reply: say('配音确认卡已准备。') };
    }
    if (/^越界检查/.test(message)) {
      const result = await call('shot_update', { shot: 'S02', title: '越界标题', description: null, prompt: null, aspectRatio: null, durationSeconds: null, scriptQuote: null });
      return { reply: say(result.status === 'failed' ? '范围限制已拒绝第二镜修改。' : '错误：发生了越界修改。') };
    }
    if (message === '检查视频附件') {
      const overview = (await call('project_overview', {})).data;
      if (!input.includes('video/mp4') || !input.includes('artifactId') || images.length || overview.videoInputs.length < 1) throw new Error('视频附件未进入模型输入或项目素材');
      globalThis.agentSmokeVideoContext = { input, imageCount: images.length, videoInputs: overview.videoInputs };
      return { reply: say(input.includes('<attached-video-observations>') ? '已经查看视频画面：移动的彩色图案，无人物。' : '视频附件已登记，可以按文字准备视频编辑；尚未上传或生成。') };
    }
    if (/^检查附件/.test(message)) {
      if (!input.includes('附件原文：红色车票') || images.length !== 1 || !images[0].startsWith('data:image/jpeg;base64,')) throw new Error('附件未进入真实模型输入');
      return { reply: say('已读取剧本文本和参考图：红色车票。') };
    }
    if (/^编剧和分镜协作/.test(message)) {
      if (!tools.some(tool => tool.name === 'screenwriter_consult')) return { reply: say('当前由主 Agent 独立处理。') };
      const args = { task: '写一场重逢', scriptStart: 0, scriptLength: 12000, shots: null, includeAttachments: false };
      const writer = await call('screenwriter_consult', args);
      if (writer.status !== 'completed') throw new Error('编剧没有返回提案');
      await call('script_edit', { edits: writer.data.proposal.edits });
      const board = await call('storyboard_consult', { ...args, task: '按最新剧本拆镜' });
      if (board.status !== 'completed') throw new Error('分镜没有返回提案');
      await call('storyboard_create', { summary: board.data.proposal.summary, shots: board.data.proposal.shots });
      return { reply: say('编剧与分镜提案已核对，由主 Agent 统一应用。') };
    }
    if (/^记住/.test(message)) {
      const text = message.replace(/^记住[：:]?/, '');
      await call('memory_remember', { scope: /我(习惯|喜欢)/.test(text) ? 'user' : 'project', text, replaces: null });
      return { reply: say('好的，记下了。') };
    }
    if (/你好/.test(message)) return { reply: say('你好，我是 Dono，你的创作搭档。想做点什么？') };
    // Plugins: drafting writes a tested draft only; the check runs the installed plugin's tool when it is offered.
    if (/做一个整理画布的插件/.test(message)) {
      const { manifest, code } = canvasLayoutPlugin();
      await call('plugin_draft', { manifest: JSON.stringify(manifest), files: JSON.stringify({ 'index.js': code }) });
      return { reply: '画布插件已测试，等你安装。' };
    }
    if (/做一个检查对白长度的插件/.test(message)) {
      const { manifest, code } = dialoguePlugin(message.match(/\d+\.\d+\.\d+/)?.[0]);
      await call('plugin_draft', { manifest: JSON.stringify(manifest), files: JSON.stringify({ 'index.js': code }) });
      return { reply: say('插件写好并测过了，在下面的卡片上点「安装并启用」后才会用。') };
    }
    if (/检查对白长度/.test(message)) {
      if (!tools.some((tool) => tool.name === 'plugin_3757cb4eabd20fd5_dialogue_length_check')) return { reply: say('现在没有可用的对白长度检查插件。') };
      const result = await call('plugin_3757cb4eabd20fd5_dialogue_length_check', { maxCharacters: 10 });
      return { reply: say(`查了 ${result.data.checked} 句对白，${result.data.long.length} 句超过 ${result.data.limit} 字。`) };
    }
    if (/又要检查格式/.test(message)) {
      const noted = await call('need_note', { category: '检查格式' });
      return { reply: say(`好的，这类需求已经是第 ${noted.data.count} 次了。`) };
    }
    // 只出方案: only the reading tools are offered, so the turn answers with a plan.
    if (!tools.some((tool) => tool.name === 'storyboard_create')) {
      await call('project_overview', {});
      return { reply: say(`方案（还没有改动项目）：\n${smokeShots.map((shot, index) => `${index + 1}. 新建 S0${index + 1} ${shot.title}，${shot.durationSeconds} 秒`).join('\n')}`) };
    }
    if (input.includes('<approved-plan>')) {
      await call('storyboard_create', { summary: '雨夜车站的三镜递进', shots: smokeShots });
      return { reply: say('按方案拆好了三个镜头，已经写进项目。') };
    }
    // Splitting the script: each shot quotes the passage it films, which links it there.
    if (/按剧本拆/.test(message)) {
      const script = (await call('script_read', { start: 0, length: 2000 })).data.text;
      const [scene, wait] = script.split(/(?<=。)/);
      await call('storyboard_create', { summary: '按剧本两镜', shots: [{ ...smokeShots[0], scriptQuote: scene }, { ...smokeShots[1], scriptQuote: wait }] });
      return { reply: say('按剧本拆好了两个镜头，各自关联了对应的段落。') };
    }
    if (/画布加一个审核节点/.test(message)) {
      const graph = (await call('canvas_read', {})).data;
      await call('canvas_edit', { operations: [
        { action: 'add_node', id: 'agent-review-smoke', kind: 'review', shot: null, label: '补充审核', meta: '', x: 900, y: 300 },
        { action: 'connect', source: graph.nodes.find((node) => node.kind === 'video').id, target: 'agent-review-smoke' },
      ] });
      return { reply: say('画布已增加审核节点。') };
    }
    if (/剧本/.test(message)) {
      const overview = await call('project_overview', {});
      await call('script_edit', { edits: [overview.data.scriptCharacters ? { find: '迟到的车', replace: '末班车' } : { find: '', replace: '雨夜，车站。她在等一列迟到的车。' }] });
      // 改之前问我: the same edit is only proposed, and the reply says it waits for 应用.
      return { reply: say(instructions.includes('「改之前问我」模式') ? '改动已列好，点「应用」后写入。' : '剧本改好了。') };
    }
    if (/生成/.test(message)) {
      await call('project_overview', {});
      await call('generation_prepare', { shot: 'S01', parentJobId: null, changeNote: null });
      return { reply: say('第一镜的确认卡在下面，点确认后才会提交。') };
    }
    if (/慢|改/.test(message)) {
      const selected = input.match(/用户指定修改来源版本 ([\da-f-]{36})/)?.[1];
      const status = await call('generation_status', { jobId: selected || null, shot: 'S01' });
      await call('generation_prepare', { shot: 'S01', kind: selected ? status.data.kind : 'video', parentJobId: selected || status.data.versions[0].id, changeNote: message });
      return { reply: say('按你的意见准备了修改版，确认后提交。') };
    }
    if (/拆|分镜|镜头/.test(message)) {
      await call('project_overview', {});
      say('我先看了项目，');
      if (process.env.DONOCRAFT_AGENT_HOLD_TURN) await new Promise((resolve, reject) => {
        globalThis.agentSmokeTurn = { release: resolve };
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      await call('storyboard_create', { summary: '雨夜车站的三镜递进', shots: smokeShots });
      return { reply: `我先看了项目，${say('拆好了三个镜头，已经写进项目。')}` };
    }
    return { reply: say('收到。') };
  },
  summarize: async () => '演示摘要：用户在做雨夜重逢。',
  async specialize({ name, role, input, images, signal, onUsage = () => {} }) {
    if (role === 'completion') {
      const data = JSON.parse(input);
      if (data.request.startsWith('核验验收：')) {
        const first = data.receipts.find(item => item.args.edits?.some(edit => edit.replace === '甲'));
        const second = data.receipts.find(item => item.args.edits?.some(edit => edit.replace === '甲乙'));
        return { replyConsistent: true, requirements: [
          { requirement: '写入甲', kind: 'operation', status: 'completed', evidence: [first.callId], detail: '甲已有实际写入' },
          { requirement: '补齐乙', kind: 'operation', status: second ? 'completed' : 'missing', evidence: second ? [second.callId] : [], detail: second ? '乙已有实际写入' : '仍需把甲补齐为甲乙' },
        ] };
      }
      return require('./fixtures/completion-review.cjs')({ input });
    }
    if (name === "视觉输入验证") return { code: "" };
    if (name === "视频画面观察") {
      globalThis.agentSmokeFrameInspections = (globalThis.agentSmokeFrameInspections || 0) + 1;
      if (!images.length || !images.every(image => image.startsWith("data:image/jpeg;base64,"))) throw new Error("missing sampled frames");
      return { observations: "视频中有移动的彩色图案，无人物。" };
    }
    if (process.env.DONOCRAFT_AGENT_HOLD_SPECIALIST) await new Promise((resolve, reject) => {
      globalThis.agentSmokeSpecialist = { release: resolve };
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
    onUsage({ requests: 1, inputTokens: 100, outputTokens: 80, totalTokens: 180 });
    if (role === 'screenwriter') return { summary: '为重逢补齐章节和场景', issues: [], edits: [{ find: '', replace: '# 重逢\n\n## 雨夜车站\n\n她握着红色车票，走向站台。' }] };
    if (!input.includes('她握着红色车票')) throw new Error('分镜没有看到编剧更新的剧本');
    return { summary: '按新稿拆一镜', issues: [], shots: [{ ...smokeShots[0], scriptQuote: '她握着红色车票，走向站台。' }] };
  },
  close: async () => {},
});

if (process.env.DONOCRAFT_AGENT_VIDEO_UNDERSTANDING === '1') {
  require('./agent-video-capability-store.cjs').AgentVideoCapabilityStore.prototype.verify = async function (credentials) {
    return credentials.model === 'gpt-6.1-sol';
  };
}

// Job holds keep a local demo job in a chosen state so the smoke can assert queued, running,
// unknown-remote, failed and stopped feedback. They must be installed before main.cjs loads JobQueue.
const { openDatabase } = require('./project-store.cjs');
const generation = require('./generation-provider.cjs');
const createDemoProvider = generation.createDemoProvider;
generation.createDemoProvider = (run) => {
  const base = createDemoProvider(run);
  return createDemoProvider(async (input, context) => {
    if (!process.env.DONOCRAFT_AGENT_HOLD_JOB) return base.run(input, context);
    await context.report({ providerStatus: 'running', progress: 0.5 });
    const outcome = await new Promise((resolve, reject) => {
      context.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      globalThis.agentSmokeJob = {
        settle: resolve,
        // Same transition JobQueue applies to remote jobs after an app restart.
        reconcile: () => {
          const db = openDatabase(context.project.rootPath);
          try {
            db.prepare(`UPDATE generation_jobs SET status = 'reconciling', provider_status = 'unknown', error_code = 'unknown',
              retryable = 0, error_message = ?, updated_at = ? WHERE id = ? AND project_id = ? AND status = 'running'`)
              .run('远端任务状态待核对，当前不会自动重复提交', new Date().toISOString(), context.job.id, context.project.id);
          } finally { db.close(); }
        },
      };
    });
    if (outcome === 'fail') throw new generation.GenerationProviderError('service', '演示服务按测试要求返回失败', { retryable: true });
    return { demo: true, message: '演示流程已完成，未生成或上传媒体文件' };
  });
};
const { JobQueue } = require('./job-queue.cjs');
const kick = JobQueue.prototype.kick;
JobQueue.prototype.kick = function () {
  if (!process.env.DONOCRAFT_AGENT_HOLD_QUEUE) return kick.call(this);
  globalThis.releaseAgentQueue = () => { delete process.env.DONOCRAFT_AGENT_HOLD_QUEUE; kick.call(this); };
};

// Exercise the real adapters and artifact libraries with local recorded responses only.
const imageProvider = require('./openai-image-provider.cjs');
const createImage = imageProvider.createOpenAIImageProvider;
imageProvider.createOpenAIImageProvider = options => process.env.DONOCRAFT_AGENT_MEDIA_FIXTURE ? createImage({ ...options,
  fetchImpl: async (_url, init) => {
    globalThis.agentSmokeRequests ||= [];
    globalThis.agentSmokeRequests.push({ kind: 'image', method: init.method });
    if (process.env.DONOCRAFT_AGENT_HOLD_IMAGE) await new Promise(resolve => { globalThis.agentSmokeImage = { release: resolve }; });
    return new Response(JSON.stringify({ data: [{ b64_json: fs.readFileSync(path.join(__dirname, 'fixtures/reference.png')).toString('base64') }] }), { headers: { 'content-type': 'application/json' } });
  },
}) : createImage(options);
const audioProvider = require('./elevenlabs-audio-provider.cjs');
const createAudio = audioProvider.createElevenLabsAudioProvider;
audioProvider.createElevenLabsAudioProvider = options => process.env.DONOCRAFT_AGENT_MEDIA_FIXTURE ? createAudio({ ...options,
  fetchImpl: async () => new Response(fs.readFileSync(path.join(__dirname, 'fixtures/dubbing.mp3')), { headers: { 'Content-Type': 'audio/mpeg' } }),
}) : createAudio(options);
const videoProvider = require('./ark-video-provider.cjs');
const createVideo = videoProvider.createArkVideoProvider;
videoProvider.createArkVideoProvider = options => process.env.DONOCRAFT_AGENT_MEDIA_FIXTURE ? createVideo({ ...options,
  pollIntervalMs: 10, resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
  fetchImpl: async (url, init) => {
    if (url === 'https://fixture.invalid/result.mp4') return new Response(fs.readFileSync(path.join(root, 'preview.mp4')), { headers: { 'content-type': 'video/mp4' } });
    globalThis.agentSmokeRequests ||= [];
    if (init.method === 'POST') {
      const body = JSON.parse(init.body);
      globalThis.agentSmokeRequests.push({ kind: 'video', method: 'POST', imageInputs: body.content.filter(item => item.type === 'image_url').length });
      if (process.env.DONOCRAFT_AGENT_REJECT_ARK_REFERENCE === '1') return Response.json({ error: { code: 'InputImageSensitiveContentDetected.PrivacyInformation', message: 'fixture-private-provider-error' } }, { status: 400, headers: { 'x-tt-logid': '20261017013500123456789abcdef0123456789' } });
      if (process.env.DONOCRAFT_AGENT_FAIL_VIDEO) return new Response('{}', { status: 503 });
      return new Response(JSON.stringify({ id: 'local-recording', status: 'queued' }));
    }
    return new Response(JSON.stringify({ id: 'local-recording', status: 'succeeded', usage: { completion_tokens: 90000 }, content: { video_url: 'https://fixture.invalid/result.mp4' } }));
  },
}) : createVideo(options);

// The app's own plugin sandbox, kept so the smoke can run plugins that try to get out of it:
// agentSmokeProbe(tool) resolves with what the probe reached, or the error the sandbox stopped it with.
const pluginSandbox = require('./plugin-sandbox.cjs');
const createElectronSandbox = pluginSandbox.createElectronSandbox;
pluginSandbox.createElectronSandbox = (options) => {
  const sandbox = createElectronSandbox(options);
  const { parseManifest } = require('./plugin-manifest.cjs');
  const { probePlugin } = require('./plugin-smoke-fixtures.cjs');
  const { manifest, code } = probePlugin();
  const tools = parseManifest(manifest).tools;
  globalThis.agentSmokeProbe = (name) => sandbox.run({ tool: tools.find((tool) => tool.name === name), code }, {}, null)
    .then((output) => ({ output }), (error) => ({ error: error.message }));
  return sandbox;
};

require('./main.cjs');

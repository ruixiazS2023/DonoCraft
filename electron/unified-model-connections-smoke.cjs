const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { runTool } = require('./media-library.cjs');
const kinds = ['agent', 'image', 'video', 'audio'];
const models = { agent: ['deepseek/chat', 'qwen/chat'], image: ['vendor-a/image', 'vendor-b/image'], video: ['vendor-a/video', 'vendor-b/video'], audio: ['vendor-a/speech', 'vendor-b/speech'] };
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-unified-config-'));
  const screenshots = path.resolve('test-results/unified-model-connections'); await fs.mkdir(screenshots, { recursive: true });
  await runTool('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=c=green:size=1280x720:rate=24', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(root, 'video.mp4')]);
  const requests = [], failures = []; const png = await fs.readFile(path.join(__dirname, 'fixtures/reference.png')), audio = await fs.readFile(path.join(__dirname, 'fixtures/dubbing.mp3')), video = await fs.readFile(path.join(root, 'video.mp4'));
  let catalogsFail = false;
  const server = http.createServer(async (request, response) => {
    try {
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const bytes = Buffer.concat(chunks); const body = request.headers['content-type']?.startsWith('application/json') ? JSON.parse(bytes) : bytes.toString();
      requests.push({ url: request.url, method: request.method, key: request.headers.authorization, body });
      if (request.url.endsWith('/models')) { response.writeHead(catalogsFail ? 404 : 200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: Object.values(models).flat().map(id => ({ id })) })); }
      else if (request.url.endsWith('/images/generations')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })); }
      else if (request.url.endsWith('/audio/speech')) { response.writeHead(200, { 'content-type': 'audio/mpeg' }); response.end(audio); }
      else if (request.url.endsWith('/videos')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ id: 'fixture-task' })); }
      else if (request.url.endsWith('/videos/fixture-task/content')) { response.writeHead(200, { 'content-type': 'video/mp4' }); response.end(video); }
      else if (request.url.endsWith('/videos/fixture-task')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ id: 'fixture-task', status: 'completed' })); }
      else if (request.url.endsWith('/chat/completions')) {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        for (const item of [ { id: 'chat-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: '统一配置连接正常。' }, finish_reason: null }] }, { id: 'chat-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] } ]) response.write(`data: ${JSON.stringify(item)}\n\n`);
        response.end('data: [DONE]\n\n');
      } else { response.writeHead(404); response.end(); }
    } catch (error) { failures.push(error.message); response.writeHead(500); response.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  let stage = 'create project'; let page;
  try {
    page = await app.firstWindow(); page.setDefaultTimeout(10000); const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop)); const project = await bridge('createProject');
    await page.goto('donocraft://app/agent'); await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true }); await modal.getByRole('tab', { name: '模型服务' }).click();
    stage = 'built-in provider keeps common fields visible and reveals invalid optional fields';
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-openai').click();
    const addressDetails = modal.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^API 地址$/ }) });
    const profileDetails = modal.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^名称与启用状态/ }) });
    await expect(addressDetails).toHaveJSProperty('open', false);
    await expect(profileDetails).toHaveJSProperty('open', false);
    await expect(modal.locator('#connection-api-key')).toBeVisible();
    await expect(modal.locator('.model-capability-scope input:checked')).toHaveCount(1);
    await page.screenshot({ path: path.join(screenshots, 'built-in-common-fields.png') });
    await profileDetails.locator('summary').click(); await modal.locator('#provider-profile-name').fill('');
    await profileDetails.locator('summary').click(); await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect(profileDetails).toHaveJSProperty('open', true);
    await expect(modal.locator('#provider-profile-name')).toBeFocused();
    await modal.getByRole('button', { name: '返回供应商列表', exact: true }).click();
    for (const name of ['团队网关', '个人网关']) {
      stage = `configure ${name}`;
      await modal.getByRole('button', { name: '添加供应商', exact: true }).click(); await modal.locator('details > summary').filter({ hasText: /^名称与启用状态/ }).click(); await modal.locator('#provider-profile-name').fill(name); await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + 'custom').click();
      await expect(modal.locator('#connection-base-url')).toBeVisible();
      await expect(modal.locator('#connection-base-url')).toHaveValue(''); await modal.locator('#connection-base-url').fill(baseUrl); await modal.locator('#connection-api-key').fill(name === '团队网关' ? 'fixture-team-key' : 'fixture-personal-key');
      for (const kind of ['image', 'video', 'audio']) await modal.locator('.model-capability-scope label').filter({ hasText: { image: '图片生成', video: '视频生成', audio: '音频生成' }[kind] }).locator('input').check();
      for (const kind of kinds) {
        const section = modal.locator(`section.model-capability:has(#${kind}-model)`);
        await expect(section.getByRole('status')).toContainText('列表已更新');
        for (const model of models[kind]) { await section.locator(`#${kind}-model`).fill(model); await section.getByRole('button', { name: '添加', exact: true }).click(); }
        await expect(section.locator('.model-curated-fields details.model-optional-fields')).toHaveJSProperty('open', true);
        await section.locator('.model-selected-list > div').filter({ hasText: models[kind][1] }).getByRole('button', { name: '设为默认', exact: true }).click();
      }
      if (name === '团队网关') {
        const billing = modal.locator('details').filter({ has: page.locator('summary').filter({ hasText: /^视频计价与预算/ }) });
        await expect(billing).toHaveJSProperty('open', false); await billing.locator('summary').click();
        await modal.locator('#video-budget').fill('-1'); await billing.locator('summary').click();
        await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
        await expect(billing).toHaveJSProperty('open', true); await expect(modal.locator('#video-budget')).toBeFocused();
        await modal.locator('#video-budget').fill(''); await billing.locator('summary').click();
      }
      await page.screenshot({ path: path.join(screenshots, `${name}-editor.png`) });
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click(); await expect(modal.locator('.model-provider-card').filter({ hasText: name })).toBeVisible();
    }
    const settings = await bridge('getProviderSettings'), team = settings.profiles.find(item => item.name === '团队网关'), personal = settings.profiles.find(item => item.name === '个人网关');
    for (const kind of kinds) { assert.equal(settings.connections[kind][personal.id].model, models[kind][1]); assert.deepEqual(settings.connections[kind][team.id].models, models[kind]); }
    await page.screenshot({ path: path.join(screenshots, 'connections-dark.png') });
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();
    stage = 'Dono real SDK request';
    await bridge('setAgentModel', models.agent[0], personal.id);
    await page.reload(); await page.getByLabel('消息', { exact: true }).fill('你好，检查模型连接'); await page.getByRole('button', { name: '发送', exact: true }).click();
    await expect(page.getByText('统一配置连接正常。', { exact: true })).toBeVisible();
    const agentRequest = requests.find(item => item.url.endsWith('/chat/completions')); assert.equal(agentRequest.key, 'Bearer fixture-personal-key'); assert.equal(agentRequest.body.model, models.agent[0]);
    stage = 'seed canvas';
    const shot = await bridge('createShot', project.sessionId, { title: '配置路由验收' });
    const voice = await bridge('saveVoice', project.sessionId, { name: '自定义旁白', provider: 'custom', voiceId: 'alloy', characterId: null });
    let ws = await bridge('readWorkspace', project.sessionId);
    const configs = Object.fromEntries(['image', 'video', 'audio'].map(kind => [`${shot.id}:${kind}`, { id: `${shot.id}:${kind}`, shotId: shot.id, kind, name: `${kind} 配置`, prompt: '统一配置测试', model: '', connectionId: team.id, aspectRatio: '16:9', durationSeconds: 4, seed: '', parentJobId: null, changeNote: '', revision: 0, ...(kind === 'audio' ? { voiceProfileId: voice.id } : {}) }]));
    await bridge('writeWorkspace', project.sessionId, { ...ws, script: '配置验收剧本', configs }, ws);
    const graph = await bridge('getWorkflow', project.sessionId);
    const prototype = graph.nodes.find(node => node.data.kind === 'image') || graph.nodes[0];
    const nodes = ['image', 'video', 'audio'].map((kind, index) => ({ ...prototype, id: `test-${kind}`, shotId: shot.id, position: { x: index * 340, y: 100 }, data: { kind, kindLabel: kind, label: `${kind} 验收`, meta: '', configId: `${shot.id}:${kind}` } }));
    await bridge('writeWorkflow', project.sessionId, { nodes, edges: [] }); await page.reload();
    for (const kind of ['image', 'video', 'audio']) {
      stage = `${kind} configuration picker and real generation`;
      await page.locator('.react-flow__controls-fitview').click();
      const node = page.locator(`.react-flow__node[data-id="test-${kind}"]`); await node.locator('.node-caption').click(); const editor = node.locator('.canvas-node-editor');
      await editor.getByLabel('选择节点模型', { exact: true }).click(); await editor.getByLabel('节点模型配置', { exact: true }).selectOption(personal.id); await editor.getByLabel('节点模型', { exact: true }).selectOption(models[kind][0]);
      const menu = editor.locator('.canvas-generation-model-menu');
      await expect(menu).toBeVisible();
      await expect.poll(() => menu.evaluate(element => { const box = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)); })).toBe(true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const bounds = await editor.locator('.canvas-generation-model-menu').boundingBox(); assert.ok(bounds.y >= 0 && bounds.x >= 0 && bounds.y + bounds.height <= await page.evaluate(() => innerHeight) && bounds.x + bounds.width <= await page.evaluate(() => innerWidth));
      await page.screenshot({ path: path.join(screenshots, `${kind}-picker.png`), animations: 'disabled' }); await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
      if (kind === 'audio') await editor.getByLabel('固定音色', { exact: true }).selectOption(voice.id);
      await expect.poll(async () => {
        const config = (await bridge('readWorkspace', project.sessionId)).configs[`${shot.id}:${kind}`];
        return { connectionId: config.connectionId, model: config.model, ...(kind === 'audio' ? { voiceProfileId: config.voiceProfileId } : {}) };
      }).toEqual({ connectionId: personal.id, model: models[kind][0], ...(kind === 'audio' ? { voiceProfileId: voice.id } : {}) });
      const saved = await bridge('readWorkspace', project.sessionId); assert.equal(saved.configs[`${shot.id}:${kind}`].connectionId, personal.id); assert.equal(saved.configs[`${shot.id}:${kind}`].model, models[kind][0]);
      const quote = await bridge('quoteWorkflowRun', project.sessionId, { scope: 'node', nodeId: `test-${kind}` }); assert.equal(quote.jobs[0].provider.connectionId, personal.id);
      await bridge('createWorkflowRun', project.sessionId, { scope: 'node', nodeId: `test-${kind}`, fingerprint: quote.fingerprint, confirmedGenerations: quote.generations });
      await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.kind === kind)?.status, { timeout: 20000 }).toBe('succeeded');
      await page.locator('.react-flow__pane').click({ position: { x: 10, y: 10 } });
    }
    for (const [kind, route] of [['image', '/images/generations'], ['video', '/videos'], ['audio', '/audio/speech']]) {
      const request = requests.find(item => item.url.endsWith(route) && item.method === 'POST'); assert.equal(request.key, 'Bearer fixture-personal-key');
      if (kind === 'video') assert.ok(request.body.includes(models[kind][0])); else assert.equal(request.body.model, models[kind][0]);
    }
    stage = 'restart, fallback and desktop layout'; await page.reload();
    const restored = await bridge('readWorkspace', project.sessionId); for (const kind of ['image', 'video', 'audio']) assert.equal(restored.configs[`${shot.id}:${kind}`].connectionId, personal.id);
    await page.getByRole('button', { name: '全局设置', exact: true }).click(); await modal.getByRole('tab', { name: '模型服务' }).click(); catalogsFail = true;
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click(); await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + 'custom').click(); await modal.locator('#connection-base-url').fill(baseUrl); await modal.locator('#connection-api-key').fill('fixture-manual-key');
    await expect(modal.getByRole('status').filter({ hasText: '手动添加' })).toBeVisible(); await modal.locator('#agent-model').fill('manual/chat'); await modal.getByRole('button', { name: '添加', exact: true }).click();
    await modal.getByRole('button', { name: '返回供应商列表', exact: true }).click();
    await modal.getByRole('tab', { name: '外观', exact: true }).click(); await modal.getByRole('radio', { name: /明亮/ }).check(); await modal.getByRole('tab', { name: '模型服务', exact: true }).click();
    for (const [width, height] of [[1440, 900], [1024, 768]]) { await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]); await page.setViewportSize({ width, height }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); await page.screenshot({ path: path.join(screenshots, `connections-light-${width}.png`) }); }
    assert.deepEqual(errors, []); assert.deepEqual(failures, []);
    console.log('Unified model connections Electron passed: four curated capabilities, shared custom gateway, two keys, actual SDK/media requests, persisted selection, catalog fallback and desktop layouts.');
  } catch (error) { if (page) await page.screenshot({ path: path.join(screenshots, 'failure.png') }); throw new Error(`${stage}: ${error.stack}`); }
  finally { await app.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

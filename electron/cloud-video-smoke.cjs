const { selectDefaultModel, revealModelField, selectModelCapabilities } = require('./smoke-model-fields.cjs');
const { openProduction } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { runTool } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-cloud-ui-'));
  await runTool('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(root, 'cloud-video.mp4')]);
  await sharp({ create: { width: 1280, height: 720, channels: 3, background: '#65988a' } }).png().toFile(path.join(root, 'first-frame.png'));
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root, DONOCRAFT_CLOUD_VIDEO_SMOKE: '1' } });
  let stage = 'open';
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const settings = await bridge('getProviderSettings');
    await bridge('saveProviderSettings', { agent: settings.agent, image: { providerId: 'local-demo' },
      video: { providerId: 'volcengine-ark', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'doubao-seedance-2-0-260128', apiKey: 'fixture-ark-key' } });
    await bridge('saveProviderSettings', { agent: settings.agent, image: { providerId: 'local-demo' }, defaultVideoProviderId: 'volcengine-ark',
      video: { providerId: 'minimax', baseUrl: 'https://api.minimax.cn/v1', model: 'MiniMax-H3', apiKey: 'fixture-minimax-key', billing: { resolution: '768p', unit: 'task' } } });
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('button', { name: '配置自定义模型', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    stage = 'configure cloud services';
    for (const [id, model] of [['kling', 'kling-v3'], ['aliyun-wan', 'wan2.6-i2v']]) {
      await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
      await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-' + id).click();
      await selectModelCapabilities(modal, ['video']);
      await revealModelField(modal, '#connection-base-url'); await modal.locator('#connection-base-url').fill(id === 'kling' ? 'https://api-beijing.klingai.com/v1' : 'https://dashscope.aliyuncs.com/api/v1');
      await selectDefaultModel(modal, 'video', model);
      await modal.locator('#connection-api-key').fill(`fixture-${id}-key`);
      await modal.getByLabel('设为默认视频服务', { exact: true }).uncheck();
      await revealModelField(modal, '#video-pricing-mode'); await modal.locator('#video-pricing-mode').selectOption('manual');
      await expect(modal.locator('#video-price-unit')).toHaveValue('second');
      await revealModelField(modal, '#video-unit-price'); await modal.locator('#video-unit-price').fill('0.1');
      await revealModelField(modal, '#video-budget'); await modal.locator('#video-budget').fill('3');
      if (id === 'kling') {
        await expect(modal.locator('#video-resolution')).toHaveValue('1080p');
        assert.deepEqual(await modal.locator('#video-resolution option').evaluateAll(options => options.map(option => option.value)), ['1080p','720p','4k']);
      }
      await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
      await expect.poll(async () => (await bridge('getProviderSettings')).videoServices[id]?.configured).toBe(true);
    }
    const saved = await bridge('getProviderSettings');
    assert.equal(saved.video.providerId, 'volcengine-ark');
    assert.equal(Object.keys(saved.videoServices).length, 4);
    for (const service of Object.values(saved.videoServices)) assert.equal(service.hasApiKey, true);
    await modal.locator('.model-provider-card').filter({ hasText: '可灵' }).getByRole('button', { name: /^编辑/ }).click();
    await expect(modal.locator('#connection-api-key')).toHaveValue('');
    await expect(modal.locator('#connection-api-key')).toHaveAttribute('placeholder', /留空保留/);
    await expect(modal.locator('.model-selected-list')).toContainText('kling-v3');
    await modal.getByRole('button', { name: '保存已选能力', exact: true }).click();
    await expect(modal.locator('.model-provider-card').filter({ hasText: '可灵' }).getByRole('button', { name: /^编辑/ })).toBeVisible();
    await page.screenshot({ path: '/tmp/donocraft-cloud-settings.png' });
    await modal.getByRole('button', { name: '关闭设置', exact: true }).click();

    const shot = await bridge('createShot', project.sessionId, { title: '雨夜街道' });
    await fs.copyFile(path.join(root, 'first-frame.png'), path.join(project.rootPath, 'first-frame.png'));
    const reference = await bridge('importCanvasImage', project.sessionId, 'first-frame.png');
    const base = await bridge('readWorkspace', project.sessionId);
    const configs = Object.fromEntries(['kling-node', 'wan-node'].map(id => [id, { id, shotId: shot.id, kind: 'video', name: id, prompt: '雨夜的街道，镜头缓慢推进，远处传来雨声。', model: '', aspectRatio: '16:9', durationSeconds: 5, seed: '', parentJobId: null, changeNote: '', revision: 0 }]));
    await bridge('writeWorkspace', project.sessionId, { ...base, configs }, base);
    const graph = { nodes: [
      { id: 'frame', type: 'media', shotId: null, position: { x: 0, y: 400 }, data: { kind: 'image', kindLabel: '首帧', label: '街道首帧', meta: '', referenceVersionId: reference.versionId, status: '素材', tone: 'blue' } },
      ...['kling-node', 'wan-node'].map((id, i) => ({ id, type: 'media', shotId: shot.id, position: { x: i * 540, y: 0 }, data: { kind: 'video', kindLabel: '视频', label: i ? '万相镜头' : '可灵镜头', meta: '', configId: id, status: '待配置', tone: 'blue' } })),
    ], edges: [{ id: 'frame-wan', source: 'frame', target: 'wan-node' }] };
    await bridge('writeWorkflow', project.sessionId, graph);
    await page.goto('donocraft://app/agent'); await openProduction(page, 'canvas');
    stage = 'choose node providers';
    for (const [nodeId, providerId] of [['kling-node', 'kling'], ['wan-node', 'aliyun-wan']]) {
      await page.locator('.react-flow__controls-fitview').click();
      const node = page.locator(`.react-flow__node[data-id="${nodeId}"]`);
      await node.locator('.node-caption').click();
      const editor = node.locator('.canvas-node-editor');
      await editor.getByLabel('选择节点模型', { exact: true }).click();
      await editor.getByLabel('节点模型配置', { exact: true }).selectOption(saved.videoServices[providerId].profileId);
      await expect(editor.getByLabel('节点模型', { exact: true })).toHaveValue('');
      await editor.getByRole('button', { name: '关闭模型选择', exact: true }).click();
      if (providerId === 'aliyun-wan') await editor.getByLabel('frame参考用途', { exact: true }).selectOption('first_frame');
      await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).configs[nodeId].connectionId).toBe(saved.videoServices[providerId].profileId);
      await page.screenshot({ path: `/tmp/donocraft-${providerId}-node.png` });
      stage = `confirm ${providerId}`;
      await editor.getByRole('button', { name: '运行当前节点', exact: true }).click();
      const confirm = page.getByRole('region', { name: providerId === 'kling' ? '确认运行可灵镜头' : '确认运行万相镜头', exact: true });
      await expect(confirm).toContainText(providerId === 'kling' ? '可灵' : '阿里云万相');
      await expect(confirm).toContainText(providerId === 'kling' ? 'kling-v3' : 'wan2.6-i2v');
      await expect(confirm).toContainText('0.5');
      await confirm.getByRole('button', { name: /确认提交\s*1 个任务/ }).click();
      await expect.poll(async () => (await bridge('listJobs', project.sessionId)).jobs.find(job => job.nodeId === nodeId)?.status, { timeout: 15000 }).toBe('succeeded');
      await page.getByRole('button', { name: '适配画布', exact: true }).click();
      await expect.poll(() => node.locator('video').evaluateAll(elements => elements.length > 0 && elements.every(video => video.duration > 0 && !video.error)),
        { timeout: 15000, message: 'the visible result loads after the workspace refresh and preview preparation' }).toBe(true);
    }
    const jobs = (await bridge('listJobs', project.sessionId)).jobs;
    assert.equal(jobs.length, 2);
    assert.equal(new Set(jobs.map(job => job.provider)).size, 2);
    assert.ok(jobs.every(job => job.provider.startsWith('video-connection-')));
    assert.deepEqual(new Set(jobs.map(job => job.model)), new Set(['kling-v3', 'wan2.6-i2v']));
    const requests = (await fs.readFile(path.join(root, 'cloud-requests.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(requests.filter(request => request.method === 'POST').length, 2);
    assert.equal(requests.find(request => request.providerId === 'aliyun-wan' && request.method === 'POST').body.input.img_url,
      `data:image/png;base64,${(await fs.readFile(path.join(root, 'first-frame.png'))).toString('base64')}`);
    assert.deepEqual(errors, []);
    await page.screenshot({ path: '/tmp/donocraft-cloud-canvas.png' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(860, 720));
    await page.screenshot({ path: '/tmp/donocraft-cloud-narrow.png' });
    console.log(JSON.stringify({ passed: true, services: 4, mockVideoTasks: 2, paidCalls: 0, project: project.rootPath }));
  } catch (error) {
    console.error(`cloud smoke failed at ${stage}`);
    const page = (await app.windows())[0];
    if (page) { await page.screenshot({ path: '/tmp/donocraft-cloud-failure.png' }); console.error((await page.locator('body').innerText()).slice(-5000)); }
    throw error;
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

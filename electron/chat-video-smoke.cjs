// Real Electron import/preview/draft/history with the existing local model fixture; no remote requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { runTool } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-chat-video-'));
  const screenshots = path.resolve('test-results/video-to-video/chat-attachments');
  await fs.mkdir(screenshots, { recursive: true });
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=1280x720:r=24', '-t', '2', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, 'preview.mp4')]);
  // A valid ISO BMFF free box exercises the >20MB video path without lengthening the clip.
  const padding = Buffer.alloc(21 * 1024 * 1024); padding.writeUInt32BE(padding.length); padding.write('free', 4);
  await fs.appendFile(path.join(root, 'preview.mp4'), padding);
  let app, stage = 'launch';
  try {
    app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root, DONOCRAFT_AGENT_IMPORT_VIDEO: '1', DONOCRAFT_AGENT_VIDEO_UNDERSTANDING: '1' } });
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const resize = async width => {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
      await page.setViewportSize({ width, height: 900 });
    };
    await page.waitForFunction(() => Boolean(window.donocraftDesktop)); await resize(1440);
    const project = await bridge('createProject');
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-dono', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload();
    const input = page.getByRole('textbox', { name: '消息', exact: true }); await expect(input).toBeEnabled();
    stage = 'native attachment import and playback';
    await page.getByRole('button', { name: '添加附件', exact: true }).click();
    const draft = page.getByRole('list', { name: '待发送附件', exact: true });
    await expect(draft).toContainText('preview.mp4'); await expect(draft).toContainText('2.0s · 1280×720');
    const video = draft.locator('video');
    await expect.poll(() => video.evaluate(item => item.videoWidth)).toBe(1280);
    await video.evaluate(item => item.play()); await expect.poll(() => video.evaluate(item => item.currentTime)).toBeGreaterThan(.5); await video.evaluate(item => item.pause());
    const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), `donocraft:agent-workspace:${project.id}`);
    const attachment = stored.attachments.new[0]; assert.equal(attachment.kind, 'video'); assert.ok(attachment.artifactId);
    assert.ok(attachment.size > 20 * 1024 * 1024);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await input.fill('检查视频附件'); await page.reload();
    await expect(draft.locator('video')).toHaveCount(1); await expect(input).toHaveValue('检查视频附件');
    for (const width of [1440, 980]) {
      await resize(width);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await draft.locator('li').evaluate(item => item.scrollWidth > item.clientWidth), false);
      await page.screenshot({ path: path.join(screenshots, `draft-${width}.png`), animations: 'disabled' });
    }
    await resize(1440);
    stage = 'automatic text-model references without purpose selection';
    await expect(page.getByRole('combobox', { name: '视频用途', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '切换模型', exact: true })).toHaveCount(0);
    await input.press('Enter'); await expect(input).toHaveValue('');
    await expect(page.locator('.agent-markdown').last()).toContainText('视频附件已登记');
    const history = page.getByRole('list', { name: '消息附件', exact: true }); await expect(history.locator('video')).toHaveCount(1);
    const context = await app.evaluate(() => globalThis.agentSmokeVideoContext);
    assert.equal(context.imageCount, 0); assert.equal(context.videoInputs[0].artifactId, attachment.artifactId);
    assert.ok(context.input.includes(attachment.artifactId)); assert.ok(!context.input.includes(root));
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await page.reload(); await expect(history.locator('video')).toHaveCount(1);
    await expect.poll(() => history.locator('video').evaluate(item => item.videoWidth)).toBe(1280);
    await page.screenshot({ path: path.join(screenshots, 'history-1440.png'), animations: 'disabled' });
    stage = 'reuse owned project file and remove attachment';
    await page.getByRole('button', { name: '新对话', exact: true }).last().click();
    const reused = await bridge('attachAgentProjectFiles', project.sessionId, [attachment.relativePath]);
    assert.equal(reused.attachments[0].artifactId, attachment.artifactId);
    await page.evaluate(() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'chat-video-drop'; input.hidden = true; document.body.appendChild(input); });
    await page.locator('#chat-video-drop').setInputFiles(path.join(project.rootPath, attachment.relativePath));
    await page.evaluate(() => {
      const input = document.querySelector('#chat-video-drop'), transfer = new DataTransfer();
      for (const file of input.files) transfer.items.add(file);
      document.querySelector('.agent-composer').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer })); input.remove();
    });
    await expect(draft.locator('video')).toHaveCount(1);
    assert.equal((await bridge('listMedia', project.sessionId)).items.length, 1);
    stage = 'supported model video understanding and switch picker';
    await bridge('saveProviderSettings', { profile: { name: '百炼视频理解验收', connection: { providerId: 'aliyun', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'fixture-key' } }, profileCapabilities: ['agent'], agent: { providerId: 'aliyun', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-plus', models: ['qwen3-vl-plus', 'qwen-plus'] }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload();
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('region', { name: 'Dono 模型选择', exact: true }).getByRole('button', { name: 'qwen-plus', exact: true }).click();
    await page.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await page.getByRole('region', { name: 'Dono 模型选择', exact: true }).getByRole('button', { name: 'qwen3-vl-plus', exact: true }).click();
    await input.fill('检查视频附件'); await input.press('Enter'); await expect(input).toHaveValue('');
    await expect(page.locator('.agent-markdown').last()).toContainText('已经查看视频画面');
    assert.equal(await app.evaluate(() => globalThis.agentSmokeVideoUploads), 1);
    assert.equal(await app.evaluate(() => globalThis.agentSmokeVideoInspections), 1);
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    await page.screenshot({ path: path.join(screenshots, 'native-understanding-1440.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '新对话', exact: true }).last().click();
    await page.getByRole('button', { name: '添加附件', exact: true }).click();
    await expect(draft.locator('video')).toHaveCount(1);
    stage = 'GPT sampled frames, compact controls and proof reuse';
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'gpt-6.1-sol', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload();
    const purpose = page.locator('.agent-video-purpose');
    await expect(purpose).toHaveCount(0);
    for (const width of [1440, 980]) {
      await resize(width);
      await expect(purpose).toHaveCount(0);
      await expect(page.getByRole('button', { name: '切换模型', exact: true })).toHaveCount(0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(screenshots, `compact-purpose-${width}.png`), animations: 'disabled' });
    }
    await input.fill('检查视频附件'); await input.press('Enter');
    await expect(page.locator('.agent-markdown').last()).toContainText('已经查看视频画面');
    assert.equal(await app.evaluate(() => globalThis.agentSmokeFrameInspections), 1);
    assert.equal(await app.evaluate(() => globalThis.agentSmokeVideoUploads), 1, 'frame route never uploads raw video');
    assert.equal((await bridge('getProviderSettings')).agent.videoCapability.mode, 'frames');
    await page.getByRole('button', { name: '新对话', exact: true }).last().click();
    await page.getByRole('button', { name: '添加附件', exact: true }).click();
    await expect(draft.locator('video')).toHaveCount(1);
    await page.reload();
    await expect(purpose).toHaveCount(0);
    await expect(draft.locator('video')).toHaveCount(1);
    await page.screenshot({ path: path.join(screenshots, 'gpt-verified-purpose-980.png'), animations: 'disabled' });
    await page.evaluate(() => { localStorage.setItem('donocraft:theme', 'light'); localStorage.setItem('donocraft:ui-language', 'en'); });
    await page.reload();
    await expect(page.getByRole('combobox', { name: 'Video use', exact: true })).toHaveCount(0);
    await expect(page.locator('.agent-video-purpose')).toHaveCount(0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(screenshots, 'gpt-light-english-980.png'), animations: 'disabled' });
    await page.evaluate(() => { localStorage.setItem('donocraft:theme', 'dark'); localStorage.setItem('donocraft:ui-language', 'zh-CN'); });
    await page.reload();
    await page.getByRole('button', { name: '移除附件 preview.mp4', exact: true }).click(); await expect(draft).toHaveCount(0);
    assert.ok(await fs.stat(path.join(project.rootPath, attachment.relativePath)), 'removing a draft preserves its project video');
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ status: 'passed', desktopWidths: [1440, 980], playback: true, draftAndHistoryReload: true, ownedReuse: true, remoteJobs: 0, screenshots }));
  } catch (error) {
    if (app) { const page = await app.firstWindow(); await page.screenshot({ path: path.join(screenshots, 'failed.png') }); console.error(await page.locator('.agent-model-picker').innerText().catch(() => '')); }
    console.error(`Chat video smoke failed at ${stage}: ${error.stack}`); process.exitCode = 1;
  }
  finally { if (app) await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

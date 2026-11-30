// Isolated visual/motion acceptance. Existing local model fixture; no paid requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const preview = process.argv.includes('--preview');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-visual-motion-'));
  const out = path.resolve('test-results/visual-motion'); await fs.mkdir(out, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root }, ...(preview ? {} : { recordVideo: { dir: path.join(out, 'recording'), size: { width: 1440, height: 900 } } }) });
  let appClosed = false; app.on('close', () => { appClosed = true; });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /flushSync|view.transition|duplicate.*transition/i.test(message.text())) errors.push(message.text()); });
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const workspace = page.locator('.agent-workspace');
  const waitMotion = () => page.evaluate(async () => { await window.visualLastTransition?.finished; });
  const resize = async width => {
    await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
    await page.setViewportSize({ width, height: 900 });
  };
  const snapshot = async name => { await waitMotion(); await page.screenshot({ path: path.join(out, `${name}.png`), animations: 'disabled' }); };
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    let project = await call('createProject'); project = await call('renameProject', project.sessionId, '雨夜重逢 · 动效预览');

    const state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, script: '# 雨夜重逢\n\n## 车站 · 夜\n\n雨落在站台边缘。林夏攥着旧车票，在最后一班列车到站前回头。\n\n林夏：你还是来了。\n\n陈默收起伞，停在她身边。', currentCut: [] });
    const shots = [];
    for (const title of ['雨夜站台 · 建立空间', '旧车票 · 情绪细节', '列车抵达 · 人物重逢']) shots.push(await call('createShot', project.sessionId, { title }));
    await call('writeWorkspace', project.sessionId, { ...await call('readWorkspace', project.sessionId), currentCut: shots.map(shot => shot.id) });
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: '视觉预览', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload(); await expect(input).toBeEnabled(); await resize(1440);
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.setBackgroundThrottling(false); w.showInactive(); });
    if (preview) {
      for (const title of ['故事与人物', '雨夜站台的镜头语言', '雨夜重逢 · 制作讨论']) {
        const fresh = page.locator('.agent-conversation-heading').getByRole('button', { name: '新对话', exact: true });
        if (await fresh.count()) await fresh.click();
        await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown').last()).toContainText('你好');
        const [thread] = await call('listAgentThreads', project.sessionId);
        await call('renameAgentThread', project.sessionId, thread.id, title);
      }
      await page.getByRole('button', { name: '项目剧本', exact: true }).click();
      await page.getByRole('button', { name: '分镜板', exact: true }).click();
      await page.getByRole('tab', { name: '项目剧本', exact: true }).click();
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setIgnoreMouseEvents(false); w.setTitle('DonoCraft · 视觉动效预览（隔离演示项目）'); w.show(); w.focus(); });
      console.log(JSON.stringify({ preview: true, root, branch: 'codex/dono-visual-motion', note: '隔离演示项目与本地模型夹具，不读取真实项目或调用付费模型；关闭窗口结束预览。' }));
      await new Promise(resolve => app.on('close', resolve));
      return;
    }
    await page.evaluate(() => {
      window.visualTransitions = [];
      const start = document.startViewTransition.bind(document);
      document.startViewTransition = (...args) => {
        const record = { ready: false, finished: false }; window.visualTransitions.push(record);
        const transition = start(...args); window.visualLastTransition = transition;
        void transition.ready.then(() => { record.ready = true; }, () => { record.skipped = true; });
        void transition.finished.then(() => { record.finished = true; });
        return transition;
      };
    });
    assert.equal(await page.evaluate(() => document.hidden), false, 'exercise real visible-window transitions');
    await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown').last()).toContainText('你好');
    await input.fill('请保留这份未发送的草稿'); await input.evaluate(el => { el.dataset.visualMarker = 'same-input'; });
    stage = 'native fullscreen and navigation transitions';
    await page.getByRole('button', { name: '对话全屏', exact: true }).click(); await waitMotion();
    await expect(workspace).toHaveClass(/conversation-fullscreen/);
    assert.ok(await page.evaluate(() => window.visualTransitions.some(item => item.ready && item.finished)), 'native snapshot transition really ran');
    await snapshot('conversation-dark');
    await page.locator('.agent-sidebar-toggle').click(); await waitMotion(); await expect(page.locator('#agent-task-navigation')).toBeHidden();
    await page.locator('.agent-sidebar-toggle').click(); await waitMotion(); await expect(page.locator('#agent-task-navigation')).toBeVisible();
    stage = 'rapid interrupted toggles keep latest state';
    await page.locator('.agent-sidebar-toggle').evaluate(el => { for (let i = 0; i < 6; i++) el.click(); }); await waitMotion();
    await expect(page.locator('#agent-task-navigation')).toBeVisible();
    await expect(input).toHaveValue('请保留这份未发送的草稿'); await expect(input).toHaveAttribute('data-visual-marker', 'same-input');
    await input.press('Escape'); await waitMotion(); await expect(workspace).not.toHaveClass(/conversation-fullscreen/);
    stage = 'canvas and document scenes';
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await expect(page.locator('.production-canvas')).toBeVisible(); await page.locator('.react-flow__controls-fitview:visible').click(); await snapshot('canvas-dark');
    await page.getByRole('button', { name: '打开项目文件', exact: true }).click(); await waitMotion(); await expect(page.locator('.resource-panel')).toBeVisible();
    await snapshot('resources-dark');
    await page.getByRole('button', { name: '打开项目文件', exact: true }).click(); await waitMotion(); await expect(page.locator('.resource-panel')).toHaveCount(0);
    await page.getByRole('button', { name: '画布专注', exact: true }).click(); await waitMotion(); await expect(page.locator('.dono-floating-launcher')).toBeVisible();
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click(); await waitMotion(); await expect(input).toHaveValue('请保留这份未发送的草稿');
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await expect(page.locator('.script-document-body')).toBeVisible(); await snapshot('script-dark');
    await page.getByRole('button', { name: '分镜板', exact: true }).click();
    await expect(page.locator('.storyboard-document-body')).toBeVisible(); await snapshot('storyboard-dark');
    stage = 'retained tabs and moving selection';
    const tabs = page.getByRole('tablist', { name: '工作区标签', exact: true });
    const scriptTab = tabs.getByRole('tab', { name: '项目剧本', exact: true });
    await scriptTab.click();
    const editor = page.locator('#structured-script-body');
    await editor.evaluate(el => { window.visualRetainedEditor = el; el.setSelectionRange(2, 5); });
    await tabs.getByRole('tab', { name: '制作画布', exact: true }).click();
    await expect(page.locator('#work-panel-script')).toBeHidden();
    assert.equal(await page.locator('#work-panel-canvas').evaluate(el => el.getAnimations({ subtree: true }).some(a => a.playState === 'running')), true, 'the visible canvas enters');
    await scriptTab.click();
    assert.equal(await editor.evaluate(el => el === window.visualRetainedEditor), true);
    assert.deepEqual(await editor.evaluate(el => [el.selectionStart, el.selectionEnd]), [2, 5]);
    await expect.poll(() => tabs.evaluate(el => {
      const pill = el.querySelector('.workspace-tab-indicator').getBoundingClientRect();
      const selected = el.querySelector('.workspace-tab.is-active').getBoundingClientRect();
      return Math.max(Math.abs(pill.x - selected.x), Math.abs(pill.width - selected.width));
    })).toBeLessThan(1);
    await snapshot('tabs-dark');
    await tabs.getByRole('button', { name: '打开工作内容', exact: true }).click();
    await expect(page.getByRole('menu', { name: '选择工作内容', exact: true })).toBeVisible();
    await snapshot('tabs-menu-dark'); await page.keyboard.press('Escape');
    stage = 'native dialog and focus';
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
    await expect(settings).toBeVisible(); await settings.getByRole('tab', { name: '外观', exact: true }).click(); await snapshot('settings-dark');
    await settings.getByRole('radio', { name: /明亮/ }).check(); await snapshot('settings-light');
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click(); await expect(settings).toBeHidden();
    await snapshot('tabs-light');
    stage = 'desktop light, sizing and reduced motion';
    await page.getByRole('button', { name: '对话全屏', exact: true }).click(); await waitMotion();
    for (const width of [980, 1440, 1920]) {
      await resize(width); await snapshot(`conversation-light-${width}`);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    }
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(item => item.getType() === 'window').setZoomFactor(1.25));
    await snapshot('conversation-light-125-percent');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const before = await page.evaluate(() => window.visualTransitions.length);
    await page.locator('.agent-sidebar-toggle').click(); await expect(page.locator('#agent-task-navigation')).toBeHidden();
    await page.locator('.agent-sidebar-toggle').click(); await expect(page.locator('#agent-task-navigation')).toBeVisible();
    assert.equal(await page.evaluate(() => window.visualTransitions.length), before, 'reduced motion skips snapshots entirely');
    assert.deepEqual(errors, []);
    const report = { passed: true, checks: ['visible native transitions', 'six rapid interruptions', 'same input and draft', 'canvas/script/storyboard and resource drawer', 'moving tab indicator and retained editor', 'dialog/theme/focus', '980/1440/1920', '125% scaling', 'reduced motion bypass'], transitions: await page.evaluate(() => window.visualTransitions), paidRequests: 0 };
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2)); console.log(JSON.stringify(report));
  } catch (error) { console.error('Visual motion failure at:', stage); await snapshot('failure').catch(() => {}); throw error; }
  finally { if (!appClosed) await app.close(); await page.video()?.saveAs(path.join(out, 'preview.webm')); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

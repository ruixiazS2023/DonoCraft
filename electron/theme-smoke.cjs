const { revealModelField } = require('./smoke-model-fields.cjs');
const { selectCanvasOption } = require('./unified-smoke-navigation.cjs');
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-theme-'));
  const screenshots = path.resolve('test-results/themes');
  await fs.mkdir(screenshots, { recursive: true });
  let app;
  let page;
  const errors = [];
  const launch = async () => {
    app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
      env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root }, timeout: 20000 });
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (/hydration|hydrated/i.test(message.text())) errors.push(message.text()); });
    await page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.body && !window.firstBodyTheme) window.firstBodyTheme = document.documentElement.dataset.theme;
      }).observe(document, { childList: true, subtree: true });
    });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
  };
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const modal = () => page.getByRole('dialog', { name: '全局设置', exact: true });
  const open = async () => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    await modal().getByRole('tab', { name: '外观', exact: true }).click();
  };
  const close = () => modal().getByRole('button', { name: '关闭设置', exact: true }).click();
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
  };
  const assertFits = async () => {
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no horizontal overflow');
    await expect(modal()).toBeVisible();
    assert.ok(await modal().evaluate(element => {
      const box = element.getBoundingClientRect();
      const options = [...element.querySelectorAll('.appearance-option')].map(item => item.getBoundingClientRect());
      return box.left >= 0 && box.right <= innerWidth + 1 && box.top >= 0 && box.bottom <= innerHeight + 1
        && options.every(item => item.left >= box.left && item.right <= box.right && item.bottom <= box.bottom);
    }), 'dialog and theme options fit the desktop window');
  };
  const assertPalette = async (theme = 'light') => {
    const failures = await page.evaluate(theme => {
      const pairs = [
        ['--wb-text', '--wb-bg'], ['--wb-muted', '--wb-panel'], ['--wb-dim', '--wb-raised'],
        ['--wb-accent', '--wb-panel'], ['--wb-error', '--wb-panel'], ['--wb-warning', '--wb-panel'],
        ['--wb-processing', '--wb-canvas'],
      ];
      if (theme === 'light') pairs.push(
        ['--theme-on-accent', '--wb-accent'],
        ['--theme-on-accent', '--amber-bright'], ['--theme-text', '--theme-selected-tab'],
        ['--theme-muted', '--theme-preview'], ['--theme-error', '--theme-error-soft'],
        ['--theme-warning', '--theme-warning-soft'], ['--theme-accent', '--theme-selected'],
        ['--theme-review', '--wb-canvas'],
        ['--wb-dim', '--wb-hover'],
      );
      const probe = document.createElement('span');
      document.body.append(probe);
      const luminance = token => {
        probe.style.color = `var(${token})`;
        const channels = getComputedStyle(probe).color.match(/[\d.]+/g).slice(0, 3).map(Number).map(value => {
          const channel = value / 255;
          return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
        });
        return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
      };
      const result = pairs.flatMap(([text, background]) => {
        const a = luminance(text), b = luminance(background);
        const contrast = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        return contrast >= 4.5 ? [] : [{ text, background, contrast }];
      });
      probe.remove();
      return result;
    }, theme);
    assert.deepEqual(failures, [], `${theme} theme text and status colors meet 4.5:1 contrast`);
  };
  try {
    await launch();
    await page.goto('donocraft://app/projects');
    await resize(1440, 900);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await open();
    let light = modal().getByRole('radio', { name: /明亮/ });
    let dark = modal().getByRole('radio', { name: /暗色/ });
    await expect(dark).toBeChecked();
    await assertPalette('dark');
    await light.check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(page.locator('.workbench')).toHaveCSS('color-scheme', 'light');
    await assertPalette();
    await assertFits();
    await page.screenshot({ path: path.join(screenshots, 'appearance-light.png'), animations: 'disabled' });
    await light.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dark).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.screenshot({ path: path.join(screenshots, 'appearance-dark.png'), animations: 'disabled' });
    await light.check();
    await close();
    assert.equal(await page.evaluate(() => localStorage.getItem('donocraft:theme')), 'light');
    const project = await bridge('createProject');
    await bridge('createShot', project.sessionId, { title: '明亮主题验收镜头' });
    const graph = await bridge('getWorkflow', project.sessionId);
    await bridge('writeWorkflow', project.sessionId, { ...graph, edges: [{ id: 'theme-edge',
      source: graph.nodes.find(node => node.data.kind === 'image').id,
      target: graph.nodes.find(node => node.data.kind === 'video').id, sourceHandle: 'image:out', targetHandle: 'video:in' }] });

    for (const theme of ['light', 'dark']) {
      await open();
      await modal().getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await close();
      for (const route of ['agent', 'projects']) {
        await page.goto(`donocraft://app/${route}`);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await expect.poll(() => page.evaluate(() => window.firstBodyTheme)).toBe(theme);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        if (route === 'agent') {
          await expect(page.locator('.react-flow__node').first()).toBeVisible();
          await selectCanvasOption(page, '连线显示', 'all');
        }
        if (theme === 'light' && route === 'agent') await expect(page.locator('.react-flow__edge-path').first()).toHaveCSS('stroke', 'rgb(112, 133, 120)');
        await page.screenshot({ path: path.join(screenshots, `${route}-${theme}.png`), animations: 'disabled' });
      }
    }

    await open();
    await light.check();
    await modal().getByRole('tab', { name: '模型服务', exact: true }).click();
    await expect(modal().locator('.model-provider-card').first()).toBeVisible();
    await modal().locator('.model-provider-card').first().getByRole('button', { name: '编辑OpenAI', exact: true }).click();
    await revealModelField(modal(), '#agent-model');
    await modal().locator('#agent-model').fill('');
    const suggestions = modal().getByRole('listbox', { name: '模型建议', exact: true });
    await expect(suggestions).toBeVisible();
    await expect(suggestions).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.screenshot({ path: path.join(screenshots, 'models-light.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await modal().getByRole('tab', { name: '个人偏好', exact: true }).click();
    await expect(modal().getByLabel('陪伴文案语气')).toBeVisible();
    await modal().getByRole('tab', { name: '生成队列', exact: true }).click();
    await expect(modal().locator('.queue-settings-panel')).toBeVisible();
    await modal().getByRole('tab', { name: '生成队列', exact: true }).click();
    await expect(modal().getByRole('tabpanel', { name: '生成队列' })).toBeVisible();
    await modal().getByRole('tab', { name: '外观', exact: true }).click();
    for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) {
      await resize(width, height);
      await assertFits();
      await page.screenshot({ path: path.join(screenshots, `appearance-light-${width}.png`), animations: 'disabled' });
    }
    await resize(1280, 800);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await assertFits();
    await page.screenshot({ path: path.join(screenshots, 'appearance-light-scale-125.png'), animations: 'disabled' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await dark.check();
    await light.check();
    await close();

    await page.goto('donocraft://app/agent');
    const videoNode = page.locator('.react-flow__node').filter({ has: page.locator('.kind-video') }).first();
    await videoNode.locator('.node-media').click();
    const editor = videoNode.locator('.canvas-node-editor');
    await expect(editor).toBeVisible();
    const prompt = editor.getByRole('textbox', { name: '节点提示词', exact: true });
    await prompt.fill('明暗切换保留节点编辑内容');
    const aspect = editor.getByLabel('节点画幅', { exact: true });
    await editor.getByRole('button', { name: '生成设置', exact: true }).click();
    await aspect.click();
    assert.equal(await aspect.evaluate(element => getComputedStyle(element, '::picker(select)').backgroundColor), 'rgb(255, 255, 255)');
    await page.screenshot({ path: path.join(screenshots, 'node-picker-light.png'), animations: 'disabled' });
    await page.keyboard.press('Escape');
    await open();
    await dark.check();
    await close();
    // Opening settings clicks outside the node and dismisses its existing inline editor.
    await videoNode.locator('.node-media').click();
    await expect(prompt).toHaveValue('明暗切换保留节点编辑内容');
    await page.screenshot({ path: path.join(screenshots, 'node-editor-dark.png'), animations: 'disabled' });
    await open();
    await light.check();
    await close();
    await videoNode.locator('.node-media').click();
    await expect(prompt).toHaveValue('明暗切换保留节点编辑内容');
    await page.screenshot({ path: path.join(screenshots, 'node-editor-light.png'), animations: 'disabled' });

    await app.close();
    app = null;
    await launch();
    light = modal().getByRole('radio', { name: /明亮/ });
    dark = modal().getByRole('radio', { name: /暗色/ });
    await page.goto('donocraft://app/agent');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => page.evaluate(() => window.firstBodyTheme)).toBe('light');
    await open();
    await expect(light).toBeChecked();
    await page.evaluate(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'donocraft:theme') throw new DOMException('Fixture storage failure', 'QuotaExceededError');
        return original.call(this, key, value);
      };
      window.restoreThemeStorage = () => { Storage.prototype.setItem = original; };
    });
    await dark.check();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(modal().getByRole('alert')).toContainText('未能保存到本机');
    await page.evaluate(() => window.restoreThemeStorage());
    await light.check();
    await expect(modal().getByRole('alert')).toHaveCount(0);
    await close();
    await page.evaluate(() => localStorage.setItem('donocraft:theme', 'invalid-fixture'));
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(() => page.evaluate(() => window.firstBodyTheme)).toBe('dark');
    assert.deepEqual(errors, []);
    console.log('Theme smoke passed: immediate light/dark selection, keyboard radios, 4.5:1 palettes, current project/workspace routes, canvas edges, node editing/picker, model popover, existing settings, desktop resizing/125% scale, reduced motion, cold restart, pre-paint restore, invalid preference and storage failure. No paid calls.');
  } finally {
    if (app) await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

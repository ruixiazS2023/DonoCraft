// Exercise a populated plugin list, not just the bundled single-plugin case.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PluginStore } = require('./plugin-store.cjs');
const { dialoguePlugin } = require('./plugin-smoke-fixtures.cjs');

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-plugin-manager-'));
  const store = new PluginStore(path.join(root, 'profile', 'plugin-packages'));
  for (let index = 0; index < 12; index++) {
    const { manifest, code } = dialoguePlugin();
    manifest.id = `local.list-${index}`;
    manifest.name = index === 0 ? '对白检查' : `创作辅助 ${index}`;
    manifest.description = '辅助检查当前项目的剧本内容，帮助整理创作思路。';
    store.saveDraft(manifest, { 'index.js': code });
    store.recordTest(manifest.id, manifest.version, [{ tool: 'dialogue_length_check', passed: true }], store.load(manifest.id, manifest.version).hashes);
    store.install(manifest.id, manifest.version);
  }
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await bridge('createProject');
    await page.getByRole('button', { name: '插件', exact: true }).click();
    const manager = page.locator('#plugin-manager-panel');
    const search = manager.getByRole('searchbox', { name: '搜索插件' });
    await expect(manager.locator('.agent-plugin-item')).toHaveCount(12);
    await expect(manager.locator('.plugin-entry[open]')).toHaveCount(0);
    await expect(manager.getByRole('button', { name: '源码与预览', exact: true }).first()).toBeHidden();
    await expect(manager.getByRole('button', { name: '安装并启用编剧工作室' })).toBeHidden();
    await search.fill('对白');
    await expect(manager.locator('.agent-plugin-item')).toHaveCount(1);
    await manager.locator('.plugin-entry > summary').click();
    assert.doesNotMatch(await manager.innerText(), /高级选项|触发器|源码|处理记录|需求计数|版本|local\.list|v0\.1\.0/);
    await manager.getByRole('button', { name: '启用', exact: true }).click();
    await expect(manager.locator('.agent-plugin-state')).toHaveText('已启用');
    assert.equal((await bridge('listPlugins', project.sessionId)).find(item => item.id === 'local.list-0').enabledVersion, '0.1.0');
    await manager.getByRole('button', { name: '停用', exact: true }).click();
    await expect(manager.locator('.agent-plugin-state')).toHaveText('未启用');
    await search.fill('no-such-plugin');
    await expect(manager.getByText('没有找到匹配的插件', { exact: true })).toBeVisible();
    await search.fill('');
    await manager.locator('.plugin-entry > summary').nth(1).click();
    await manager.locator('.plugin-entry > summary').nth(2).click();
    await expect(manager.locator('.plugin-entry[open]')).toHaveCount(1);
    // Native disclosure remains keyboard operable.
    await manager.locator('.plugin-entry > summary').nth(2).press('Enter');
    await expect(manager.locator('.plugin-entry[open]')).toHaveCount(0);
    await fs.mkdir('test-results/plugin-manager', { recursive: true });
    for (const theme of ['dark', 'light']) {
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /深色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      for (const [width, height] of [[980, 720], [1440, 900], [1920, 1080]]) {
        await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
        await expect.poll(() => manager.evaluate(element => {
          const bounds = element.getBoundingClientRect();
          return bounds.right <= innerWidth && bounds.bottom <= innerHeight && element.scrollWidth <= element.clientWidth;
        })).toBe(true);
        await page.screenshot({ path: `test-results/plugin-manager/${theme}-${width}.png` });
      }
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await expect(search).toBeVisible();
    await search.fill('对白');
    await expect(manager.locator('.agent-plugin-item')).toHaveCount(1);
    const before = await bridge('readWorkspace', project.sessionId);
    await manager.locator('.plugin-entry > summary').click();
    await manager.getByRole('button', { name: '卸载', exact: true }).click();
    await manager.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal((await bridge('listPlugins', project.sessionId)).length, 12);
    await manager.getByRole('button', { name: '卸载', exact: true }).click();
    await manager.getByRole('button', { name: '确认卸载', exact: true }).click();
    await expect(manager.locator('.agent-plugin-item')).toHaveCount(0);
    assert.deepEqual(await bridge('readWorkspace', project.sessionId), before);
    await page.keyboard.press('Escape');
    await expect(manager).toHaveCount(0);
    await expect(page.getByRole('button', { name: '插件', exact: true })).toBeFocused();
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, installedPlugins: 12, search: true, enableDisable: true, uninstallPreservesProject: true, noDeveloperControls: true, disclosureKeyboard: true, desktopThemesAndResize: true, zoom125: true, paidCalls: 0 }));
  } finally {
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

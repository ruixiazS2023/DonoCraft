// Real renderer/preload/project stores. Model/file-picker fixtures are local; no paid calls.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-commands-'));
  const screenshots = path.resolve('test-results/agent-commands'); await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const menu = page.getByRole('listbox', { name: 'Dono 命令', exact: true });
  const enter = async command => { await input.fill(command); await input.press('Enter'); };
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.setViewportSize({ width, height });
  };
  const screenshot = name => page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' });
  let stage = 'launch';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await resize(1440, 900); const project = await bridge('createProject');
    await bridge('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture-agent', apiKey: 'fixture-agent-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload(); await expect(input).toBeEnabled();
    await input.evaluate(element => { window.commandSmokeInput = element; });
    stage = 'menu and keyboard';
    await input.fill('/'); await expect(menu.getByRole('option')).toHaveCount(19);
    await expect(input).toHaveAttribute('aria-activedescendant', 'agent-command-write');
    await input.press('ArrowDown'); await expect(input).toHaveAttribute('aria-activedescendant', 'agent-command-shots');
    await input.press('End'); await expect(input).toHaveAttribute('aria-activedescendant', 'agent-command-plugins');
    await input.press('ArrowDown'); await expect(input).toHaveAttribute('aria-activedescendant', 'agent-command-write');
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    await screenshot('dark-intro');
    await input.fill('/review'); await expect(menu.getByRole('option')).toBeDisabled();
    await input.press('Enter'); await expect(input).toHaveValue('/review');
    assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    await input.fill('/not-a-command'); await expect(menu).toContainText('没有匹配');
    await input.press('Enter'); assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    await input.press('Tab'); await expect(input).not.toBeFocused();
    stage = 'Chinese filtering, draft preparation and IME';
    await input.fill('/剧本'); await menu.getByRole('option', { name: /写剧本/ }).click();
    await expect(input).toHaveValue('帮我写一段剧本，先一起确定题材和人物。'); await expect(input).toBeFocused();
    await enter('/write 雨夜车站'); await expect(input).toHaveValue('帮我写一段剧本，先一起确定题材和人物。\n雨夜车站');
    await expect(menu).toHaveCount(0); assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    await page.getByRole('button', { name: '添加附件', exact: true }).click();
    await expect(page.getByRole('list', { name: '待发送附件', exact: true }).locator('li')).toHaveCount(1);
    await enter('/check');
    await expect(page.getByRole('list', { name: '待发送附件', exact: true }).locator('li')).toHaveCount(1);
    await page.getByRole('button', { name: '移除附件 reference.png', exact: true }).click();
    await input.fill('/剧本');
    await input.dispatchEvent('compositionstart'); await expect(menu).toHaveCount(0);
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await expect(input).toHaveValue('/剧本'); assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    await input.dispatchEvent('compositionend'); await expect(menu).toBeVisible();
    await input.press('Escape'); await expect(menu).toHaveCount(0); await expect(input).toHaveValue('/剧本');
    await expect(input).toBeFocused();
    const longCommand = '/write ' + 'a'.repeat(3993);
    await input.fill(longCommand); await input.press('Enter');
    await expect(page.locator('.workbench-error')).toContainText('超过 4000 字'); await expect(input).toHaveValue(longCommand);
    await page.getByRole('button', { name: '关闭消息', exact: true }).click();
    for (const text of ['https://example.com/a/b', '/Users/local/story.md', '雨夜 / 车站', '_', '两行\n/canvas']) {
      await input.fill(text); await expect(menu).toHaveCount(0);
    }
    await input.fill('/'); await input.press('Shift+Enter'); await expect(input).toHaveValue('/\n'); await expect(menu).toHaveCount(0);
    await input.fill('/canvas'); await page.locator('.workbench-header').click({ position: { x: 300, y: 10 } }); await expect(menu).toHaveCount(0);
    await expect(page.getByRole('button', { name: '发送', exact: true })).toBeDisabled();
    stage = 'workspace operations and modal focus';
    await enter('/canvas'); await expect(page.locator('.production-canvas')).toBeVisible();
    assert.equal(await input.evaluate(element => element === window.commandSmokeInput), true);
    await enter('/files'); await expect(page.getByRole('region', { name: '项目文件', exact: true })).toBeVisible();
    await enter('/script'); await expect(page.locator('#structured-script-body')).toBeVisible();
    await enter('/new-shot');
    const dialog = page.getByRole('dialog', { name: '新建镜头', exact: true });
    await expect(dialog).toBeVisible(); await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toBeFocused();
    await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('命令创建的镜头');
    await dialog.getByRole('button', { name: '创建镜头', exact: true }).click();
    await expect(page.getByRole('tab', { name: '生成', exact: true })).toHaveAttribute('aria-selected', 'true');
    await enter('/config'); await expect(page.getByLabel('生成提示词', { exact: true })).toBeVisible();
    await enter('/review'); await expect(page.getByRole('tab', { name: '审核', exact: true })).toHaveAttribute('aria-selected', 'true');
    await enter('/export'); await expect(page.getByRole('heading', { name: '成片导出', exact: true })).toBeVisible();
    await enter('/plan 雨夜题材'); await expect(page.getByLabel('权限模式', { exact: true })).toHaveValue('plan'); await expect(input).toHaveValue('雨夜题材');
    await enter('/ask'); await expect(page.getByLabel('权限模式', { exact: true })).toHaveValue('ask');
    await enter('/auto'); await expect(page.getByLabel('权限模式', { exact: true })).toHaveValue('auto');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0); assert.equal((await bridge('listAgentRuns', project.sessionId)).length, 0);
    stage = 'theme and desktop bounds';
    await enter('/canvas');
    for (const theme of ['dark', 'light']) {
      await enter('/settings');
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await expect(settings).toBeVisible();
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      for (const [width, height] of [[980, 680], [1440, 900], [1920, 1080]]) {
        await resize(width, height); await input.fill(''); await input.fill('/'); await expect(menu).toBeVisible();
        const bounds = await page.locator('.agent-command-menu').boundingBox();
        assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= width + 1 && bounds.y + bounds.height <= height + 1);
        await input.press('End'); await expect(menu.getByRole('option', { name: /打开插件设置/ })).toBeInViewport();
        await screenshot(`${theme}-${width}`); await input.press('Escape');
      }
    }
    await resize(1440, 900);
    await page.getByRole('separator', { name: '对话栏宽度', exact: true }).press('Home');
    await expect(input).toBeHidden();
    await page.getByRole('button', { name: 'Dono 对话', exact: true }).click();
    await input.fill(''); await input.fill('/');
    await expect(menu).toBeVisible(); await screenshot('light-column-320'); await input.press('Escape');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await input.fill(''); await input.fill('/');
    const scaled = await page.locator('.agent-command-menu').boundingBox();
    const viewport = await page.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(scaled.x >= 0 && scaled.y >= 0 && scaled.x + scaled.width <= viewport[0] + 1 && scaled.y + scaled.height <= viewport[1] + 1);
    await screenshot('light-scale-125'); await input.press('Escape');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await resize(1440, 900); await page.emulateMedia({ reducedMotion: 'reduce' }); await input.fill(''); await input.fill('/');
    await expect(page.locator('.agent-command-menu')).toHaveCSS('animation-name', 'none');
    await input.press('Escape');
    stage = 'draft persistence, normal send and new conversation';
    await enter('/write 保留这个创作要求'); const draft = await input.inputValue();
    await page.reload(); await expect(input).toHaveValue(draft);
    await input.fill('你好'); await input.press('Enter');
    await expect.poll(async () => (await bridge('listAgentThreads', project.sessionId)).length).toBe(1);
    await expect.poll(async () => (await bridge('listAgentRuns', project.sessionId)).some(run => run.kind === 'turn' && run.status === 'completed')).toBe(true);
    await enter('/new'); await expect(input).toHaveValue('');
    assert.equal((await bridge('listAgentThreads', project.sessionId)).length, 1);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, commands: 19, paidRequests: 0, checks: ['keyboard', 'Chinese search', 'IME', 'no accidental submit', 'URLs/paths/multiline', 'disabled commands', 'workspace/modal focus', 'mode/arguments', 'new chat/history', 'draft persistence', 'dark/light desktop 980–1920', 'reduced motion'], screenshots }));
  } catch (error) { console.error('Command smoke failure at:', stage); await screenshot('failure').catch(() => {}); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

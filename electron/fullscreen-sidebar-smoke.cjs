// Isolated desktop project and existing local model fixtures; no paid requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-fullscreen-sidebar-'));
  const screenshots = path.resolve('test-results/fullscreen-sidebar'); await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const sidebar = page.locator('#agent-task-navigation'), workspace = page.locator('.agent-workspace');
  const toggle = page.locator('.agent-sidebar-toggle');
  const resize = async (width, height = 900) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.setViewportSize({ width, height });
  };
  const snapshot = async name => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    try { await page.screenshot({ path: path.join(screenshots, `${name}.png`), animations: 'disabled' }); }
    finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); }
  };
  const assertLayout = async () => {
    await expect(sidebar).toBeVisible();
    await expect(page.locator('.agent-sidebar-backdrop')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => {
      const nav = document.querySelector('#agent-task-navigation').getBoundingClientRect();
      const panel = document.querySelector('#dono-conversation').getBoundingClientRect();
      const input = document.querySelector('#agent-input').getBoundingClientRect();
      return nav.left === 0 && nav.top === 0 && Math.abs(nav.right - panel.left) < 1 && panel.right <= innerWidth + 1 && input.right <= innerWidth + 1 && document.documentElement.scrollWidth <= innerWidth;
    })).toBe(true);
  };
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop)); await resize(1440);
    const project = await call('createProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.reload(); await expect(input).toBeEnabled();
    await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown').last()).toContainText('你好');
    await input.fill('全屏保留草稿');
    await page.getByRole('button', { name: '对话全屏', exact: true }).click();
    stage = 'docked navigation and draft';
    await expect(workspace).toHaveClass(/conversation-fullscreen/); await assertLayout();
    await expect(input).toHaveValue('全屏保留草稿');
    await input.evaluate(el => { el.dataset.sidebarMarker = 'same-input'; });
    await sidebar.getByRole('button', { name: '新对话', exact: true }).click();
    await expect(input).toHaveValue(''); await assertLayout();
    await input.fill('新会话草稿');
    await sidebar.locator('.agent-thread-row > button').first().click();
    await expect(input).toHaveValue('全屏保留草稿'); await assertLayout();
    await expect(input).toHaveAttribute('data-sidebar-marker', 'same-input');
    stage = 'collapse, restore, keyboard and width';
    await sidebar.getByRole('button', { name: '关闭对话列表', exact: true }).click();
    await expect(sidebar).toBeHidden(); await expect(toggle).toBeFocused(); await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.press('Enter'); await assertLayout();
    const divider = sidebar.getByRole('separator', { name: '侧栏宽度', exact: true });
    await divider.focus(); await divider.press('End'); await expect(divider).toHaveAttribute('aria-valuenow', '360'); await assertLayout();
    await divider.press('Home'); await expect(divider).toHaveAttribute('aria-valuenow', '260'); await assertLayout();
    await divider.press('Tab'); await expect(toggle).toBeFocused();
    await divider.focus(); await divider.press('Shift+ArrowRight'); await expect(divider).toHaveAttribute('aria-valuenow', '292');
    stage = 'thread menu and rename in fullscreen';
    await page.mouse.move(800, 600);
    await expect(sidebar.locator('.agent-thread-actions').first()).toHaveCSS('opacity', '0');
    await sidebar.locator('.agent-thread-actions').first().focus();
    await expect(sidebar.locator('.agent-thread-actions').first()).toHaveCSS('opacity', '1');
    await input.focus();
    await sidebar.locator('.agent-thread-row').first().hover();
    await expect(sidebar.locator('.agent-thread-actions').first()).toHaveCSS('opacity', '1');
    await sidebar.locator('.agent-thread-actions').first().click();
    await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '重命名对话', exact: true });
    const title = '雨夜重逢：整理独立制作区与镜头规格检查的长会话标题';
    await dialog.getByRole('textbox', { name: '对话名称', exact: true }).fill(title);
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(sidebar.locator('.agent-thread-title strong').first()).toHaveText(title); await assertLayout();
    stage = 'compact list with several conversations';
    await expect(sidebar.locator('.agent-thread-row > button[aria-current]').first()).toHaveCSS('box-shadow', 'none');
    for (const text of ['讨论雨夜站台的开场氛围', '整理角色与场景参考', '讨论第二场的人物动机', '梳理本集制作进度', '讨论下一集的故事方向']) {
      await sidebar.getByRole('button', { name: '新对话', exact: true }).click();
      await input.fill(text); await input.press('Enter');
      await expect(sidebar.locator('.agent-thread-row > button[aria-current]')).toContainText(text);
      await expect(input).toBeEnabled();
      await expect(page.locator('.agent-presence-label')).toContainText('就绪');
    }
    await sidebar.locator('.agent-thread-row > button:first-child').filter({ hasText: title }).click();
    await expect.poll(() => sidebar.locator('.agent-thread-row').first().evaluate(el => el.getBoundingClientRect().height)).toBeLessThanOrEqual(46);
    await divider.focus(); await divider.press('Home');
    stage = 'desktop sizes, themes and scale';
    for (const theme of ['dark', 'light']) {
      await input.fill('/settings'); await input.press('Enter');
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      for (const width of [980, 1440, 1920]) { await resize(width); await assertLayout(); await snapshot(`${theme}-${width}`); }
    }
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find(item => item.getType() === 'window').setZoomFactor(1.25));
    await page.emulateMedia({ reducedMotion: 'reduce' }); await assertLayout(); await snapshot('light-125-percent');
    stage = 'return to ordinary workspace';
    await input.press('Escape'); await expect(workspace).not.toHaveClass(/conversation-fullscreen/); await expect(sidebar).toBeHidden();
    await page.getByRole('button', { name: '打开对话列表', exact: true }).click();
    await expect(sidebar).toBeVisible(); await expect(page.locator('.agent-sidebar-backdrop')).toBeVisible();
    await sidebar.getByRole('separator', { name: '侧栏宽度', exact: true }).press('Home'); await expect(sidebar).toBeHidden();
    await page.getByRole('button', { name: '对话全屏', exact: true }).click(); await assertLayout();
    await expect(sidebar.getByRole('separator')).toHaveAttribute('aria-valuenow', '260');
    assert.equal((await call('listAgentThreads', project.sessionId)).length, 6);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['six-thread visibility and compact rows', 'quiet selection and hover/keyboard actions', 'docked navigation', 'thread and new-chat switching', 'per-thread drafts', 'same input mounted', 'collapse/restore and focus', 'keyboard width and Tab exit', 'fullscreen rename', 'dark/light 980/1440/1920', '125% reduced motion', 'Escape and ordinary overlay', 'zero-width preference fallback'], screenshots }));
  } catch (error) { console.error('Fullscreen sidebar failure at:', stage); await snapshot('failure').catch(() => {}); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { providerResources } = require('../shared/provider-resources.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-onboarding-'));
  const screenshots = path.resolve('test-results/onboarding-2026-10-15');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'onboarding-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  let page;
  try {
    page = await app.firstWindow(); page.setDefaultTimeout(10000);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await page.goto('donocraft://app/projects');
    const guide = page.getByRole('main').getByRole('region', { name: '新手指引', exact: true });
    await expect(guide).toBeVisible();
    await expect(guide.getByRole('listitem')).toHaveCount(3);
    const before = await bridge('getProviderSettings');
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'projects-first-run.png') });
    await guide.getByRole('button', { name: '收起新手指引' }).click();
    await page.reload(); await expect(page.locator('.projects-empty')).toBeVisible();
    await expect(guide).toHaveCount(0);
    await page.getByRole('button', { name: '新手指引', exact: true }).click();
    await guide.getByRole('button', { name: '配置模型', exact: true }).click();
    const modal = page.getByRole('dialog', { name: '全局设置', exact: true });
    await expect(modal.getByRole('tab', { name: '模型服务' })).toHaveAttribute('aria-selected', 'true');
    await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
    await expect(modal.locator('.model-provider-help')).toContainText('向服务提供方获取');
    await expect(modal.locator('.model-provider-help a')).toHaveCount(0);
    for (const [id, resource] of Object.entries(providerResources)) {
      await modal.locator('#connection-provider').click(); await modal.locator(`#provider-option-${id}`).click();
      const help = modal.getByRole('complementary', { name: '官方接入帮助', exact: true });
      await expect(help).toContainText(resource.note);
      for (const [kind, name] of [['website', '官方网站'], ['keyGuide', '获取 API Key'], ...(resource.regions ? [['regions', '地域与地址说明']] : [])]) {
        const link = help.getByRole('link', { name, exact: true });
        await expect(link).toHaveAttribute('href', resource[kind]);
        await link.click();
        assert.equal(await app.evaluate(() => globalThis.onboardingOpened.at(-1)), resource[kind]);
        await expect(modal).toBeVisible();
      }
    }
    // Saved/unsaved credentials and custom hosts never become an external URL.
    await modal.locator('#connection-api-key').fill('fixture-never-in-link');
    await app.evaluate(() => { globalThis.onboardingFailOpen = true; });
    await modal.getByRole('link', { name: '获取 API Key', exact: true }).click();
    await expect(modal.getByRole('alert')).toContainText(providerResources.elevenlabs.keyGuide);
    const count = await app.evaluate(() => globalThis.onboardingOpened.length);
    for (const args of [['__proto__', 'website'], ['openai', 'note'], ['custom', 'https://evil.example']]) {
      await assert.rejects(bridge('openProviderResource', ...args), /官方入口/);
    }
    assert.equal(await app.evaluate(() => globalThis.onboardingOpened.length), count);
    assert.equal(await app.evaluate(() => globalThis.onboardingOpened.some(url => url.includes('fixture-never-in-link'))), false);
    await modal.getByRole('tab', { name: '帮助与反馈', exact: true }).click();
    await expect(modal.getByRole('region', { name: '新手指引' })).toBeVisible();
    await modal.getByRole('button', { name: '关闭设置' }).click();
    await expect(guide).toBeVisible();
    // Check the guide and connection help at desktop sizes, both themes and enlarged text.
    for (const [width, height, theme, zoom] of [[980, 720, 'light', 1], [1440, 900, 'dark', 1], [1280, 800, 'light', 1.25]]) {
      await app.evaluate(({ BrowserWindow }, { width, height, zoom }) => { const win = BrowserWindow.getAllWindows()[0]; win.setContentSize(width, height); win.webContents.setZoomFactor(zoom); }, { width, height, zoom });
      await guide.getByRole('button', { name: '配置模型', exact: true }).click();
      await modal.getByRole('tab', { name: '外观', exact: true }).click();
      await modal.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await modal.getByRole('button', { name: '关闭设置' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(guide).toBeVisible();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `guide-${width}-${theme}-${zoom}.png`) });
      await guide.screenshot({ animations: 'disabled', path: path.join(screenshots, `guide-card-${width}-${theme}-${zoom}.png`) });
      await guide.getByRole('button', { name: '配置模型', exact: true }).click();
      await modal.getByRole('button', { name: '添加供应商', exact: true }).click();
      await modal.locator('#connection-provider').click(); await modal.locator('#provider-option-volcengine-ark').click();
      assert.equal(await modal.locator('.global-settings-content').evaluate(el => el.scrollWidth <= el.clientWidth), true);
      await modal.locator('.model-provider-help').scrollIntoViewIfNeeded();
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `provider-${width}-${theme}-${zoom}.png`) });
      await modal.getByRole('button', { name: '关闭设置' }).click();
    }
    // Change language through the existing appearance UI so its real storage key and provider update are exercised.
    await guide.getByRole('button', { name: '配置模型', exact: true }).click();
    await modal.getByRole('tab', { name: '外观', exact: true }).click();
    await modal.getByLabel('界面语言', { exact: true }).selectOption('en');
    const englishModal = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(englishModal.getByRole('tab', { name: 'Help & feedback', exact: true })).toBeVisible();
    await englishModal.getByRole('tab', { name: 'Help & feedback', exact: true }).click();
    await expect(englishModal.getByRole('region', { name: 'Getting started', exact: true })).toContainText('Connect your models');
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'help-english.png') });
    assert.deepEqual(await bridge('getProviderSettings'), before, 'guidance and external links do not save model settings');
    assert.deepEqual(errors, []);
    console.log('Onboarding passed: first-run/dismiss/reload/reopen, help/model navigation, all official links through actual IPC, rejected caller URLs, browser failure, no key leakage, desktop themes/zoom and English. No paid calls.');
  } catch (error) {
    await page?.screenshot({ path: path.join(screenshots, 'failure.png') }).catch(() => {}); throw error;
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

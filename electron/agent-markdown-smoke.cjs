// Focused, offline integration test of the real Dono renderer and history path.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-markdown-'));
  const screenshots = path.resolve('test-results/agent-markdown');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  await page.route(/^https?:/, route => route.abort());
  page.setDefaultTimeout(15000);
  const errors = [], externalRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) externalRequests.push(request.url()); });
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const markdown = page.locator('.agent-turn:not(.is-user) .agent-markdown').last();
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await bridge('createProject');
    await bridge('saveProviderSettings', {
      agent: { providerId: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'smoke-markdown', models: ['smoke-markdown'], apiKey: 'smoke-agent-key' },
      image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
      video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' },
    });
    await page.goto('donocraft://app/agent');
    for (let turn = 0; turn < 2; turn++) {
      await page.getByLabel('消息', { exact: true }).fill('展示 Markdown 全面：**原始输入保留**');
      await page.getByRole('button', { name: '发送', exact: true }).click();
      await expect(markdown).toContainText('**编辑剧本');
      await expect(markdown.locator('strong').first()).toHaveText('拆分镜');
      await app.evaluate(() => globalThis.agentSmokeMarkdown.release());
      await expect(markdown.getByRole('heading', { name: '中文格式验收' })).toBeVisible();
      await expect(page.locator('.agent-running')).toHaveCount(0);
    }
    const verify = async () => {
      await expect(markdown.locator('strong').filter({ hasText: '仅移动这三个节点' })).toHaveText('仅移动这三个节点，新增一个审核节点和两条连线。');
      await expect(markdown.locator('em > strong')).toHaveText('重点。');
      await expect(markdown.locator('del')).toHaveText(['旧方案', '旧方案。']);
      await expect(markdown.locator('strong > code')).toHaveText('S02');
      await expect(markdown.locator('strong > a')).toHaveText('文档');
      await expect(markdown.locator('blockquote strong')).toHaveText('引用。');
      await expect(markdown.locator('ol[start="3"] ul em')).toHaveText('细节。');
      await expect(markdown.locator('table strong')).toHaveText('表格。');
      await expect(markdown.locator('hr')).toHaveCount(1);
      await expect(markdown.locator('br')).toHaveCount(1);
      await expect(markdown.locator('pre code').last()).toHaveText('**代码。**后文\n~~代码。~~后文\n');
      await expect(markdown.getByRole('checkbox')).toHaveCount(2);
      assert.equal(await markdown.getByRole('checkbox').first().isEnabled(), false);
      await expect(markdown.locator('img, script, a[href^="javascript:"], a[href^="file:"], a[href^="data:"]')).toHaveCount(0);
      await expect(markdown).toContainText('[图片：参考图]');
      await expect(page.locator('.is-user > p').last()).toHaveText('展示 Markdown 全面：**原始输入保留**');
      const footnotes = markdown.locator('sup a');
      await expect(footnotes).toHaveCount(2);
      assert.equal(await page.locator('.agent-markdown [id]').evaluateAll(nodes => new Set(nodes.map(n => n.id)).size === nodes.length), true, 'footnote ids are unique across replies');
      for (const link of await footnotes.all()) {
        const href = await link.getAttribute('href');
        const targetId = href.slice(1);
        const target = markdown.locator(`[id="${targetId}"]`);
        await expect(target).toHaveCount(1);
        await link.press('Enter');
        await expect(target).toBeInViewport();
        await expect(target).toBeFocused();
        const back = target.locator('a[href^="#"]');
        await back.click();
        await expect(link).toBeInViewport();
        await expect(link).toBeFocused();
        assert.equal(page.url(), 'donocraft://app/agent', 'footnotes stay in the conversation');
      }
    };
    await verify();
    await page.reload();
    await expect(markdown.getByRole('heading', { name: '中文格式验收' })).toBeVisible();
    await verify();
    for (const [width, zoom] of [[1440, 1], [980, 1], [1440, 1.25]]) {
      await app.evaluate(({ BrowserWindow }, { width, zoom }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setContentSize(width, 1000); window.webContents.setZoomFactor(zoom);
      }, { width, zoom });
      // Resizing can remount the split-pane content; wait for its final render.
      await expect(async () => {
        await markdown.getByRole('heading', { name: '中文格式验收' }).scrollIntoViewIfNeeded();
        await expect(markdown.getByRole('heading', { name: '中文格式验收' })).toBeInViewport();
      }).toPass({ timeout: 10000 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const code = markdown.locator('pre').first();
      assert.equal(await code.evaluate(el => el.scrollWidth > el.clientWidth), true, 'long code scrolls inside reply');
      await page.screenshot({ path: path.join(screenshots, `markdown-${width}-${zoom}.png`) });
    }
    assert.deepEqual(errors, []);
    // The app's existing global stylesheet requests Google Fonts; block them
    // above, while still rejecting any request from Markdown links or images.
    const contentRequests = externalRequests.filter(url => !url.startsWith('https://fonts.googleapis.com/'));
    assert.deepEqual(contentRequests, []);
    console.log(JSON.stringify({ passed: true, turns: 2, streaming: true, history: true, footnotes: true, contentRequests, screenshots }));
  } finally {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
    await app.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

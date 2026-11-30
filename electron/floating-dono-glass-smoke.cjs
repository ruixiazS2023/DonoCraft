// Desktop glass composer presentation; isolated local model, no paid requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-floating-glass-'));
  const shots = path.resolve('test-results/floating-agent/glass'); await fs.mkdir(shots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const panel = page.locator('#dono-conversation'), ball = page.locator('.dono-floating-launcher');
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const inside = locator => locator.evaluate(el => { const r = el.getBoundingClientRect(), p = document.getElementById('dono-conversation').getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom && r.left >= p.left && r.right <= p.right; });
  const snapshot = async name => { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive()); try { await input.focus(); await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }); await panel.screenshot({ path: path.join(shots, `${name}-panel.png`), animations: 'disabled' }); } finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); } };
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setContentSize(1440, 900); w.webContents.setBackgroundThrottling(false); w.hide(); });
    await page.setViewportSize({ width: 1440, height: 900 }); await page.emulateMedia({ reducedMotion: 'reduce' });
    const project = await call('createProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.goto('donocraft://app/agent'); await input.fill('让这个镜头的光线更柔和一点');
    await panel.evaluate(el => { el.dataset.glassMarker = 'same-conversation'; });
    await page.getByRole('button', { name: '制作画布', exact: true }).click(); await page.getByRole('button', { name: '画布专注', exact: true }).click(); await ball.click();
    stage = 'compact glass, light/dark and model menu';
    await expect(panel).toHaveAttribute('data-floating-empty', 'true');
    let box = await panel.boundingBox(); assert.equal(box.width, 560); assert.equal(box.height, 200);
    await expect(panel.locator('.agent-start-state')).toBeHidden(); await expect(input).toHaveValue('让这个镜头的光线更柔和一点'); assert.ok(await inside(input)); assert.ok(await inside(panel.locator('.agent-composer-footer')));
    const glass = await panel.evaluate(el => { const p = getComputedStyle(el), c = getComputedStyle(el.querySelector('.agent-composer')); return { blur: p.backdropFilter, surface: p.backgroundColor, border: c.borderTopWidth, fill: c.backgroundColor }; });
    assert.match(glass.blur, /blur\(10px\)/); assert.match(glass.surface, /0\.28\)/); assert.equal(glass.border, '0px'); assert.equal(glass.fill, 'rgba(0, 0, 0, 0)');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme); await input.focus(); await snapshot(`${theme}-compact`);
      // Change only the isolated fixture's canvas behind the real surface, then inspect composed pixels.
      const pane = page.locator('.react-flow__pane'), originalStyle = await pane.getAttribute('style');
      const b = await panel.boundingBox(), point = { x: Math.round(b.x + b.width - 80), y: Math.round(b.y + 86), width: 8, height: 8 };
      const samples = [];
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
      try {
        for (const color of ['rgb(200, 50, 40)', 'rgb(40, 70, 200)']) {
          await pane.evaluate((el, color) => { el.style.background = color; }, color);
          const png = await page.screenshot({ clip: point, animations: 'disabled' });
          samples.push((await sharp(png).stats()).channels.slice(0, 3).map(channel => channel.mean));
        }
        const transmitted = (Math.abs(samples[0][0] - samples[1][0]) + Math.abs(samples[0][2] - samples[1][2])) / 2;
        assert.ok(transmitted > 80, `${theme}: changing the canvas must visibly change the surface pixels, got ${transmitted}`);
        console.log(`Glass ${theme} composed color delta: ${transmitted.toFixed(1)}`);
        await pane.evaluate(el => { el.style.background = 'linear-gradient(115deg, #65a389 0%, #c7aa72 45%, #638eaf 100%)'; });
        await snapshot(`${theme}-transmission`);
      } finally {
        await pane.evaluate((el, style) => { if (style === null) el.removeAttribute('style'); else el.setAttribute('style', style); }, originalStyle);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      }
    }
    const heading = panel.getByRole('group', { name: '移动 Dono 浮窗', exact: true });
    await heading.focus();
    for (let i = 0; i < 7; i++) await heading.press('Shift+ArrowUp');
    for (let i = 0; i < 2; i++) await heading.press('Shift+ArrowRight');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme); await snapshot(`${theme}-over-nodes`);
    }
    await panel.getByRole('button', { name: '选择 Dono 模型', exact: true }).click(); await expect(page.locator('#agent-model-panel')).toBeVisible();
    assert.equal(await page.locator('#agent-model-panel').evaluate(el => el.matches(':popover-open')), true); await page.keyboard.press('Escape'); await expect(ball).toBeHidden();
    stage = 'node reference preserves compact draft';
    await page.getByRole('button', { name: '交给 Dono：图片生成', exact: true }).press('Enter');
    await expect(panel.locator('.agent-composer .agent-object-card')).toHaveCount(1); box = await panel.boundingBox(); assert.equal(box.height, 260); assert.ok(await inside(input)); await expect(input).toHaveValue('让这个镜头的光线更柔和一点'); await snapshot('dark-reference');
    await panel.getByRole('button', { name: '移除引用：图片生成', exact: true }).click();
    stage = 'local reply expands, new conversation returns to strip';
    await input.fill('你好'); await input.press('Enter'); await expect(panel.locator('.agent-markdown')).toContainText('你好');
    await expect(panel).toHaveAttribute('data-floating-empty', 'false'); box = await panel.boundingBox(); assert.equal(box.height, 560); await snapshot('dark-conversation');
    await panel.getByRole('button', { name: '新对话', exact: true }).click(); await expect(panel).toHaveAttribute('data-floating-empty', 'true'); box = await panel.boundingBox(); assert.equal(box.height, 200);
    stage = 'desktop resize, zoom and original docked conversation';
    await input.fill('保留紧凑浮层草稿');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(980, 680)); await page.setViewportSize({ width: 980, height: 680 });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await expect.poll(() => inside(input)).toBe(true); assert.ok(await inside(panel.locator('.agent-composer-footer'))); await snapshot('dark-980-scaled');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible(); await ball.click(); await expect(input).toHaveValue('保留紧凑浮层草稿');
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible(); await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    await expect(panel.locator('.agent-start-state')).toBeVisible(); await expect(panel).toHaveAttribute('data-glass-marker', 'same-conversation'); await expect(input).toHaveValue('保留紧凑浮层草稿');
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['200px compact glass surface', 'light/dark and single-layer composer', 'actual backdrop color changes transmit through surface', 'unclipped model popover', 'node reference and draft preservation', 'reply expands and new chat returns to compact', '980 desktop and 125% zoom', 'same mounted conversation and unchanged docked UI'], screenshots: shots }));
  } catch (error) { await snapshot('failure').catch(() => {}); console.error('Glass stage:', stage); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exitCode = 1; });

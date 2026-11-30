// Isolated desktop UI and local model fixture; never sends paid requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-floating-'));
  const shots = path.resolve('test-results/floating-agent'); await fs.mkdir(shots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const ball = page.locator('.dono-floating-launcher');
  const panel = page.locator('#dono-conversation');
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  // Keep CDP gestures separate from real desktop input while the interactive preview is open.
  const screenshot = async name => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    try { await page.screenshot({ path: path.join(shots, name), animations: 'disabled' }); }
    finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); }
  };
  const inside = locator => locator.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; });
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.setBackgroundThrottling(false); w.hide(); });
    await resize(1440, 900);
    const project = await call('createProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.goto('donocraft://app/agent');
    await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown').last()).toContainText('你好');
    const [thread] = await call('listAgentThreads', project.sessionId);
    await input.fill('进入全屏前的草稿');
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    // Detect remounts independently of the draft state owned by the parent hook.
    await panel.evaluate(el => { el.dataset.mountMarker = 'same-panel'; });
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(ball).toBeVisible(); await expect(panel).toBeHidden();
    const initial = await ball.boundingBox(); assert.ok(initial.x < 50 && initial.y > 700);
    stage = 'expand, draft and Escape';
    await ball.click(); await expect(panel).toBeVisible(); await expect(panel).toHaveAttribute('role', 'dialog'); await expect(ball).toBeHidden();
    await expect(input).toHaveValue('进入全屏前的草稿'); await expect(input).toBeFocused();
    await input.press('Escape'); await expect(panel).toBeHidden(); await expect(ball).toBeFocused();
    await expect(page.locator('.agent-workspace')).toHaveClass(/work-expanded/);
    await ball.press('Enter'); await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible(); await expect(panel).toBeHidden();
    stage = 'morph geometry, interruption and reduced motion';
    // Freeze the actual WAAPI animation so geometry assertions do not depend on wall-clock timing.
    await ball.evaluate(el => el.click());
    const morph = await panel.evaluate(el => {
      const animation = el.getAnimations().find(a => a.id === 'dono-surface-morph');
      if (!animation) throw new Error('Missing opening morph');
      animation.pause(); animation.currentTime = 0;
      const b = el.getBoundingClientRect(), orb = document.querySelector('.dono-floating-launcher').getBoundingClientRect();
      const result = { width: b.width, height: b.height, dx: b.x - orb.x, dy: b.y - orb.y };
      animation.play(); return result;
    });
    assert.ok(Math.abs(morph.width - 56) < 1 && Math.abs(morph.height - 56) < 1 && Math.abs(morph.dx) < 1 && Math.abs(morph.dy) < 1, 'surface begins at the exact orb bounds');
    await expect(ball).toBeHidden(); await expect(ball).toHaveAttribute('data-phase', 'open');
    for (let i = 0; i < 3; i++) {
      await panel.getByRole('button', { name: '收起 Dono', exact: true }).evaluate(el => el.click());
      await expect(ball).toHaveAttribute('data-phase', 'closing');
      await expect(ball).toBeVisible(); await ball.evaluate(el => el.click());
      // Close during expansion, before a stable header would be clickable.
      await panel.getByRole('button', { name: '收起 Dono', exact: true }).evaluate(el => el.click());
      await expect(ball).toBeVisible(); await expect(panel).toBeHidden();
      await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open');
    }
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open');
    assert.equal(await panel.evaluate(el => el.getAnimations().some(a => a.id === 'dono-surface-morph')), false);
    await input.press('Escape'); await expect(ball).toBeVisible();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    stage = 'resize during opening and closing';
    await ball.evaluate(el => el.click());
    await panel.evaluate(el => { const animation = el.getAnimations().find(a => a.id === 'dono-surface-morph'); animation.pause(); animation.currentTime = 160; });
    await resize(980, 680); await expect(ball).toHaveAttribute('data-phase', 'open'); assert.ok(await inside(panel));
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).evaluate(el => el.click());
    await panel.evaluate(el => { const animation = el.getAnimations().find(a => a.id === 'dono-surface-morph'); animation.pause(); animation.currentTime = 100; });
    await resize(1440, 900); await expect(ball).toBeVisible(); await expect(panel).toBeHidden();
    if (process.argv.includes('--motion-only')) {
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ passed: true, checks: ['morph origin and hidden orb', 'rapid close during opening', 'reduced motion', 'resize during opening/closing'], paidRequests: 0 }));
      return;
    }
    stage = 'drag does not open, keyboard movement and edges';
    let b = await ball.boundingBox();
    await page.mouse.move(b.x + 28, b.y + 28); await page.mouse.down(); await page.mouse.move(1100, 380, { steps: 16 });
    await expect(ball).toHaveAttribute('data-dragging', 'true');
    assert.notEqual(await ball.locator('.dono-floating-core').evaluate(el => getComputedStyle(el).transform), 'none');
    await page.mouse.up(); await expect(ball).toHaveAttribute('data-dragging', 'false');
    await expect(panel).toBeHidden(); await expect.poll(async () => (await ball.boundingBox()).x).toBeGreaterThan(1000); b = await ball.boundingBox();
    await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open'); await expect(panel).toBeVisible(); assert.ok(await inside(panel));
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
    await ball.focus(); await ball.press('ArrowLeft'); await expect.poll(async () => Math.round(b.x - (await ball.boundingBox()).x)).toBe(24);
    await ball.press('Home'); assert.ok((await ball.boundingBox()).x < 50);
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const [width, height] of [[980, 680], [1440, 900], [1920, 1080]]) {
        stage = `${theme}/${width}`; await resize(width, height); await ball.focus(); await ball.press('Home');
        await screenshot(`${theme}-${width}-ball.png`);
        await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open'); assert.ok(await inside(panel)); assert.ok(await inside(input));
        await expect(input).toHaveValue('进入全屏前的草稿');
        assert.ok(await panel.evaluate(el => el.clientWidth >= el.scrollWidth));
        await screenshot(`${theme}-${width}-open.png`);
        await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
        b = await ball.boundingBox(); await page.mouse.move(b.x + 28, b.y + 28); await page.mouse.down(); await page.mouse.move(width - 1, 1, { steps: 16 }); await page.mouse.up();
        await expect(panel).toBeHidden(); assert.ok(await inside(ball));
        await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open'); assert.ok(await inside(panel)); assert.ok(await inside(input));
        await resize(980, 680); assert.ok(await inside(ball)); assert.ok(await inside(panel));
        await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
      }
    }
    stage = 'nested menu, local chat, running turn survives minimize';
    await resize(1440, 900); await ball.focus(); await ball.press('Home'); await ball.click();
    await input.fill('/'); await expect(page.locator('.agent-command-menu')).toBeVisible();
    await input.press('Escape'); await expect(page.locator('.agent-command-menu')).toBeHidden(); await expect(panel).toBeVisible();
    await panel.getByRole('button', { name: '选择 Dono 模型', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Dono 模型选择', exact: true })).toBeVisible();
    await page.keyboard.press('Escape'); await expect(page.getByRole('region', { name: 'Dono 模型选择', exact: true })).toBeHidden(); await expect(panel).toBeVisible();
    await app.evaluate(() => { globalThis.agentSmokeVisualReply = Array.from({ length: 60 }, (_, i) => `段落 ${i + 1}：这是长对话滚动状态的本地验证。`).join('\n\n'); });
    await input.fill('可视化验收：长对话'); await input.press('Enter'); await expect(input).toHaveValue('');
    await expect(page.locator('.agent-markdown').last()).toContainText('段落 60');
    await input.fill('对话控制验收：长任务'); await input.press('Enter'); await expect(ball).toHaveAttribute('data-running', 'true');
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
    await expect(ball).toHaveAttribute('data-running', 'true');
    await app.evaluate(() => globalThis.agentSmokeControl.release());
    await expect(ball).toHaveAttribute('data-running', 'false');
    await ball.click();
    await expect(page.locator('.agent-markdown').last()).toContainText('原任务完成');
    await expect.poll(() => page.locator('.agent-transcript').evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(4);
    await expect(input).toHaveValue('');
    await input.fill('退出全屏后的草稿');
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    await expect(ball).toHaveCount(0); await expect(panel).toBeVisible(); await expect(input).toHaveValue('退出全屏后的草稿');
    await expect(panel).toHaveAttribute('data-mount-marker', 'same-panel');
    assert.equal((await call('listAgentThreads', project.sessionId))[0].id, thread.id);
    stage = 'script focus and request to Dono';
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(ball).toBeVisible(); await expect(panel).toBeHidden(); await ball.click(); await expect(panel).toBeVisible();
    await input.press('Escape'); await expect(panel).toBeHidden(); await expect(page.locator('.agent-workspace')).toHaveClass(/work-expanded/);
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    await page.getByRole('button', { name: '分镜板', exact: true }).click();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await expect(ball).toBeVisible(); await ball.click(); await expect(panel).toBeVisible();
    await input.press('Escape'); await expect(panel).toBeHidden();
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await ball.click(); await expect(panel).toBeVisible();
    await input.press('Escape'); await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await page.getByRole('button', { name: '画布专注', exact: true }).click();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open'); await expect(panel).toBeVisible(); await expect(ball).toHaveAttribute('aria-expanded', 'true'); assert.ok(await inside(ball)); assert.ok(await inside(panel)); assert.ok(await inside(input));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await expect(ball).toHaveAttribute('aria-expanded', 'true'); await input.press('Escape'); await expect(panel).toBeHidden(); await expect(page.locator('.agent-workspace')).toHaveClass(/work-expanded/); await page.getByRole('button', { name: '退出画布专注', exact: true }).click();
    stage = 'conversation fullscreen retains its own mode';
    await page.getByRole('button', { name: '对话全屏', exact: true }).click(); await expect(ball).toHaveCount(0); await expect(input).toBeVisible();
    await input.press('Escape'); await expect(page.locator('.agent-workspace')).not.toHaveClass(/conversation-fullscreen/);
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['orb drag lean, glow and release', 'orb-to-panel geometry and hidden orb', 'interrupted morph and reduced motion', 'same conversation DOM and draft', 'fullscreen ball and floating chat', 'drag threshold and keyboard movement', '6 desktop size/theme pairs and edge clamping', 'resize while open', 'command and model popover Escape', 'local task completes while minimized', 'long transcript follow', 'script and storyboard focus', '125% zoom and reduced motion', 'conversation fullscreen'], screenshots: shots }));
  } catch (e) { await screenshot('failure.png').catch(() => {}); console.error('Floating Dono stage:', stage); throw e; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

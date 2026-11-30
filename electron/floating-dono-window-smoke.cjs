// Desktop floating window manipulation. Isolated project and local model; no paid requests.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-floating-window-'));
  const shots = path.resolve('test-results/floating-agent/window'); await fs.mkdir(shots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const panel = page.locator('#dono-conversation'), ball = page.locator('.dono-floating-launcher');
  const heading = panel.getByRole('group', { name: '移动 Dono 浮窗', exact: true });
  const grip = panel.getByRole('button', { name: '调整 Dono 浮窗大小', exact: true });
  const input = page.getByRole('textbox', { name: '消息', exact: true });
  const box = () => panel.boundingBox();
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]);
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const snapshot = async name => {
    if (process.argv.includes('--no-snapshots')) return;
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].showInactive());
    try { await page.screenshot({ path: path.join(shots, `${name}.png`), animations: 'disabled' }); }
    finally { await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))); }
  };
  const drag = async (locator, dx, dy, offset) => {
    const b = await locator.boundingBox(), p = offset || { x: b.width / 2, y: b.height / 2 };
    await page.mouse.move(b.x + p.x, b.y + p.y); await page.mouse.down();
    if (await locator.evaluate(el => el.classList.contains('dono-floating-resize') || el.classList.contains('agent-conversation-heading'))) await expect(panel).toHaveAttribute('data-floating-manipulating', 'true');
    await page.mouse.move(b.x + p.x + dx, b.y + p.y + dy, { steps: 3 }); await page.mouse.up();
    await expect(panel).toHaveAttribute('data-floating-manipulating', 'false');
  };
  const moveTo = async (x, y) => { const b = await box(); await drag(heading, x - b.x, y - b.y, { x: 100, y: 25 }); };
  const inside = locator => locator.evaluate(el => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1; });
  const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 1.5, `${label}: ${actual} != ${expected}`);
  let stage = 'setup';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.webContents.setBackgroundThrottling(false); w.hide(); });
    await resize(1440, 900); await page.emulateMedia({ reducedMotion: 'reduce' });
    const project = await call('createProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.goto('donocraft://app/agent'); await page.evaluate(() => { window.floatingPointerTrace = []; window.addEventListener('blur', () => window.floatingPointerTrace.push({ type: 'window-blur' })); for (const type of ['pointerdown', 'pointercancel', 'lostpointercapture', 'visibilitychange']) document.addEventListener(type, e => { window.floatingPointerTrace.push({ type, target: e.target.className, x: e.clientX, y: e.clientY }); window.floatingPointerTrace = window.floatingPointerTrace.slice(-12); }, true); }); await input.fill('你好'); await input.press('Enter');
    await expect(page.locator('.agent-markdown')).toContainText('你好');
    const [thread] = await call('listAgentThreads', project.sessionId);
    await input.fill('浮窗拖动与缩放保留这份草稿');
    await panel.evaluate(el => { el.dataset.windowMarker = 'same-panel'; });
    await page.getByRole('button', { name: '制作画布', exact: true }).click();
    await page.getByRole('button', { name: '画布专注', exact: true }).click(); await ball.click();
    await expect(ball).toHaveAttribute('data-phase', 'open'); await expect(ball).toBeHidden();
    stage = 'title drag and controls';
    let before = await box(); await drag(heading, 320, -64, { x: 100, y: 25 });
    let after = await box(); near(after.x, before.x + 320, 'move x'); near(after.y, before.y - 64, 'move y'); near(after.width, before.width, 'move keeps width'); near(after.height, before.height, 'move keeps height');
    before = await box(); await input.fill('选中文字也不会拖动浮窗'); await drag(input, 50, 0, { x: 12, y: 20 });
    assert.deepEqual(await box(), before);
    await drag(panel.getByRole('button', { name: '新对话', exact: true }), -30, 16); assert.deepEqual(await box(), before);
    await expect(panel.getByRole('button', { name: '新对话', exact: true })).toBeVisible();
    stage = 'all eight edges and fixed opposite sides';
    for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
      await grip.focus(); await grip.press('Home'); await moveTo(450, 120); before = await box();
      const dx = edge.includes('e') ? 48 : edge.includes('w') ? -48 : 0;
      const dy = edge.includes('s') ? 32 : edge.includes('n') ? -32 : 0;
      await drag(panel.locator(`.dono-floating-resize.is-${edge}`), dx, dy); after = await box();
      near(after.width, before.width + Math.abs(dx), `${edge} width`); near(after.height, before.height + Math.abs(dy), `${edge} height`);
      near(after.x, before.x + (edge.includes('w') ? dx : 0), `${edge} left`); near(after.y, before.y + (edge.includes('n') ? dy : 0), `${edge} top`);
      console.log(`Resize ${edge}: passed`);
    }
    stage = 'minimum size, maximum size and bounds';
    await grip.focus(); await grip.press('Home'); await moveTo(450, 120);
    await drag(grip, -1000, -1000); after = await box(); near(after.width, 360, 'min width'); near(after.height, 360, 'min height');
    assert.ok(await inside(input)); await snapshot('minimum-dark');
    await drag(grip, 1600, 1400); after = await box(); assert.ok(await inside(panel)); near(after.x + after.width, 1424, 'max right'); near(after.y + after.height, 884, 'max bottom');
    await grip.press('Home'); await moveTo(-500, -500); after = await box(); near(after.x, 16, 'left clamp'); near(after.y, 16, 'top clamp');
    await moveTo(1800, 1200); assert.ok(await inside(panel));
    stage = 'keyboard alternatives and input immunity';
    await moveTo(350, 100); before = await box(); await heading.focus(); await heading.press('ArrowRight'); await heading.press('Shift+ArrowDown'); after = await box(); near(after.x, before.x + 8, 'keyboard x'); near(after.y, before.y + 32, 'keyboard y');
    before = await box(); await grip.focus(); await grip.press('ArrowLeft'); await grip.press('Shift+ArrowUp'); after = await box(); near(after.width, before.width - 8, 'keyboard width'); near(after.height, before.height - 32, 'keyboard height');
    before = await box(); await input.focus(); await input.press('ArrowLeft'); assert.deepEqual(await box(), before);
    stage = 'cancelled gesture';
    const h = await heading.boundingBox(); await page.mouse.move(h.x + 100, h.y + 25); await page.mouse.down(); await page.mouse.move(h.x + 140, h.y + 45, { steps: 3 });
    await heading.dispatchEvent('pointercancel', { pointerId: 1 }); await expect(panel).toHaveAttribute('data-floating-manipulating', 'false');
    before = await box(); await page.mouse.move(h.x + 220, h.y + 100); await page.mouse.up(); assert.deepEqual(await box(), before);
    stage = 'reopen, anchor and draft retention';
    await input.fill('浮窗拖动与缩放保留这份草稿'); const remembered = await box();
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
    const anchor = await ball.boundingBox(); near(anchor.x, remembered.x, 'orb follows window x');
    await ball.click(); await expect(ball).toHaveAttribute('data-phase', 'open'); assert.deepEqual(await box(), remembered); await expect(input).toHaveValue('浮窗拖动与缩放保留这份草稿');
    await expect(panel).toHaveAttribute('data-window-marker', 'same-panel');
    for (const theme of ['dark', 'light']) for (const width of [980, 1440]) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme); await resize(width, 680);
      assert.ok(await inside(panel)); assert.ok(await inside(input)); assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
      await snapshot(`${theme}-${width}`);
    }
    stage = 'zoom and morph after custom positioning';
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    // ResizeObserver clamps the frame on the next layout after Electron changes CSS viewport size.
    await expect.poll(() => inside(panel)).toBe(true); await expect.poll(() => inside(input)).toBe(true);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(ball).toBeVisible();
    await ball.evaluate(el => el.click());
    const geometry = await panel.evaluate(el => { const a = el.getAnimations().find(a => a.id === 'dono-surface-morph'); a.pause(); a.currentTime = 0; const r = el.getBoundingClientRect(), b = document.querySelector('.dono-floating-launcher').getBoundingClientRect(); const result = [r.x - b.x, r.y - b.y, r.width, r.height]; a.play(); return result; });
    near(geometry[0], 0, 'morph x after move'); near(geometry[1], 0, 'morph y after move'); near(geometry[2], 56, 'morph width'); near(geometry[3], 56, 'morph height');
    await expect(ball).toHaveAttribute('data-phase', 'open'); await input.press('Escape'); await expect(ball).toBeVisible();
    await page.getByRole('button', { name: '退出画布专注', exact: true }).click(); await expect(page.locator('.dono-floating-resize')).toHaveCount(0); await expect(input).toHaveValue('浮窗拖动与缩放保留这份草稿');
    assert.equal((await call('listAgentThreads', project.sessionId))[0].id, thread.id); assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, checks: ['title dragging and control immunity', 'all eight resize directions with opposite edges fixed', 'minimum and viewport bounds', 'keyboard move/resize and cancel', 'reopen remembers position/size/draft', 'light/dark 980/1440 and 125% zoom', 'morph from moved anchor', 'same conversation and normal layout'], screenshots: shots }));
  } catch (error) { await snapshot('failure').catch(() => {}); console.error('Floating window stage:', stage, await page.evaluate(() => window.floatingPointerTrace)); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

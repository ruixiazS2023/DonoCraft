// Fullscreen media + the existing conversation. Isolated project and local model; no paid calls.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { execFileSync } = require('node:child_process');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-fullscreen-dono-'));
  let app, page;
  try {
    const clip = path.join(root, 'preview.mp4');
    execFileSync(path.resolve('build/media/ffmpeg'), ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24', '-t', '4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', clip]);
    app = await _electron.launch({ args: [path.join(__dirname, 'agent-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_AGENT_SMOKE_ROOT: root } });
    page = await app.firstWindow(); page.setDefaultTimeout(15000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await app.evaluate(({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; window.setIgnoreMouseEvents(false); window.webContents.setBackgroundThrottling(false); globalThis.fullscreenEntered = false; window.on('enter-full-screen', () => { globalThis.fullscreenEntered = true; }); });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    await call('createProject');
    await call('saveProviderSettings', { agent: { providerId: 'openai', baseUrl: 'https://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture-key' }, image: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' }, video: { providerId: 'local-demo', baseUrl: '', model: 'demo-v1' } });
    await page.goto('donocraft://app/agent');
    const panel = page.locator('#dono-conversation'), input = page.locator('#agent-input');
    await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown')).toContainText('你好');
    await input.fill('全屏前的草稿');
    await panel.evaluate(element => { window.fullscreenDonoPanel = element; });
    await require('./unified-smoke-navigation.cjs').openProduction(page);
    await page.keyboard.press('Control+Shift+d');
    await expect(input).toBeFocused(); await expect(input).toHaveValue('全屏前的草稿');
    await page.evaluate(() => {
      const dialog = document.createElement('dialog'); dialog.id = 'fullscreen-shortcut-guard';
      dialog.innerHTML = '<input aria-label="快捷键保护测试">'; document.body.append(dialog); dialog.showModal();
    });
    await page.keyboard.press('Meta+Shift+d');
    await expect(page.getByRole('textbox', { name: '快捷键保护测试', exact: true })).toBeFocused();
    await page.evaluate(() => document.getElementById('fullscreen-shortcut-guard').remove());
    await require('./unified-smoke-navigation.cjs').openProduction(page);
    const helper = require('typescript').transpileModule((await fs.readFile(path.join(__dirname, '../app/lib/media-fullscreen.ts'), 'utf8')).replace('export async function', 'async function'), { compilerOptions: { target: 99 } }).outputText;
    await page.evaluate(helper + '; window.enterMediaFullscreen = enterMediaFullscreen;');
    const image = (await fs.readFile(path.join(__dirname, 'fixtures/reference.png'))).toString('base64');
    const video = (await fs.readFile(clip)).toString('base64');
    console.log('Setup complete');
    for (const kind of ['image', 'video', 'native-video', 'conversation-image']) {
      console.log('Begin', kind);
      await page.evaluate(({ kind, image, video }) => {
        const target = document.createElement(kind.includes('video') ? 'video' : 'div');
        target.id = 'fullscreen-dono-preview'; target.tabIndex = 0;
        target.style.cssText = 'display:grid;place-items:center';
        if (kind.includes('video')) {
          target.controls = true; target.muted = true; target.loop = true;
          target.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(video), c => c.charCodeAt(0))], { type: 'video/mp4' }));
        } else { const img = document.createElement('img'); img.src = 'data:image/png;base64,' + image; target.append(img); }
        (kind === 'conversation-image' ? document.getElementById('dono-conversation') : document.querySelector('.agent-work-surface')).append(target);
        return kind === 'native-video' ? target.requestFullscreen() : window.enterMediaFullscreen(target);
      }, { kind, image, video });
      await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
      if (kind === 'image' && process.platform === 'darwin') await expect.poll(() => app.evaluate(() => globalThis.fullscreenEntered), { timeout: 15000 }).toBe(true);
      if (kind.includes('video')) await page.locator('#fullscreen-dono-preview').evaluate(video => video.play());
      console.log('Summon', kind);
      await page.keyboard.press('Control+Shift+d');
      await expect(panel).toBeVisible(); await expect(input).toBeFocused();
      assert.ok(await panel.evaluate(element => element === window.fullscreenDonoPanel && element.matches(':popover-open')));
      assert.equal(await page.evaluate(() => document.fullscreenElement?.classList.contains('agent-workspace')), true);
      assert.ok(await panel.evaluate(element => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'Dono is painted above fullscreen media');
      await expect(input).toHaveValue(kind === 'image' ? '全屏前的草稿' : '保留全屏草稿');
      if (kind === 'image') { await input.fill('你好'); await input.press('Enter'); await expect(page.locator('.agent-markdown')).toHaveCount(2); }
      await input.fill('保留全屏草稿');
      if (kind.includes('video')) assert.equal(await page.locator('#fullscreen-dono-preview').evaluate(video => video.paused), false);
      await page.keyboard.press('Meta+Shift+d'); await expect(panel).toBeHidden();
      assert.equal(await page.evaluate(() => document.fullscreenElement?.classList.contains('agent-workspace')), true);
      await page.keyboard.press('Control+Shift+d'); await expect(input).toBeFocused(); await expect(input).toHaveValue('保留全屏草稿');
      await panel.getByRole('button', { name: '收起 Dono', exact: true }).click(); await expect(panel).toBeHidden();
      console.log('Exit fullscreen', kind);
      await page.keyboard.press('Escape');
      await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBe(null);
      await expect(panel).not.toHaveAttribute('popover', 'manual');
      await page.evaluate(() => { const el = document.getElementById('fullscreen-dono-preview'); if (el instanceof HTMLVideoElement) { el.pause(); URL.revokeObjectURL(el.src); } el.remove(); });
      if (kind === 'image') await app.evaluate(async ({ BrowserWindow }) => { const window = BrowserWindow.getAllWindows()[0]; if (process.platform === 'darwin' && !window.isFullScreen()) await new Promise(resolve => { window.once('enter-full-screen', resolve); window.setFullScreen(true); }); });
      console.log(`${kind}: fullscreen retained; same conversation, draft, keyboard, minimize and send passed`);
    }
    await page.keyboard.press('Control+Shift+d'); await expect(input).toBeFocused();
    await expect(input).toHaveValue('保留全屏草稿');
    assert.ok(await panel.evaluate(element => element === window.fullscreenDonoPanel));
    assert.deepEqual(errors, []);
  } catch (error) {
    if (page) {
      console.error('Fullscreen diagnostics:', await page.evaluate(() => ({ active: document.activeElement?.outerHTML.slice(0, 350), manualFocus: (() => { document.getElementById('agent-input')?.focus(); return document.activeElement?.id; })(), inert: document.getElementById('agent-input')?.closest('[inert]')?.tagName, phase: document.querySelector('.dono-floating-launcher')?.getAttribute('data-phase'), focused: document.hasFocus(), fullscreen: document.fullscreenElement?.outerHTML.slice(0, 150), popover: document.getElementById('dono-conversation')?.matches(':popover-open'), workspace: document.querySelector('.agent-workspace')?.outerHTML.slice(0, 700), input: document.getElementById('agent-input')?.getBoundingClientRect().toJSON() })));
      await page.screenshot({ path: '/tmp/donocraft-fullscreen-dono-failure.png' }).catch(() => {});
    }
    throw error;
  } finally { if (app) { const timer = setTimeout(() => app.process().kill('SIGKILL'), 10000); try { await app.close(); } finally { clearTimeout(timer); } } await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

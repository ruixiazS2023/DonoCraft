const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
(async () => {
  const app = await _electron.launch({ args: [path.join(__dirname, 'plugin-view-prototype.cjs')] });
  try {
    const page = await app.firstWindow();
    const input = page.frameLocator('iframe').getByRole('textbox', { name: '剧本' });
    await input.fill('第一场 夜\n林夏：中文输入与 English editing');
    await expect(input).toHaveValue(/中文输入/);
    await input.press('ControlOrMeta+A');
    const selection = await input.evaluate(el => el.selectionEnd - el.selectionStart);
    await expect.poll(() => app.evaluate(() => Boolean(global.prototypeView))).toBe(true);
    const native = await app.evaluate(async () => {
      const contents = global.prototypeView.webContents;
      contents.focus(); await contents.executeJavaScript("document.querySelector('textarea').focus()");
      contents.sendInputEvent({ type: 'char', keyCode: '中' });
      const value = await contents.executeJavaScript("({value:document.querySelector('textarea').value, focused:document.activeElement.tagName, node:typeof require})");
      global.prototypeView.setBounds({ x: 520, y: 100, width: 350, height: 260 });
      return value;
    });
    await page.locator('iframe').evaluate(frame => { frame.style.width = '350px'; frame.style.height = '260px'; });
    const report = await app.evaluate(() => ({
      frames: global.prototypeWindow.webContents.mainFrame.framesInSubtree.map(f => ({ url: f.url.split(',')[0], processId: f.processId })),
      nativeProcessId: global.prototypeView.webContents.mainFrame.processId,
      nativeBounds: global.prototypeView.getBounds(),
    }));
    await fs.mkdir('test-results/plugin-p1', { recursive: true });
    // capturePage captures the renderer only; desktop screenshot includes native child views.
    const screenshot = await app.evaluate(async () => (await global.prototypeWindow.capturePage()).toPNG().toString('base64'));
    await fs.writeFile('test-results/plugin-p1/carrier-comparison.png', Buffer.from(screenshot, 'base64'));
    await fs.writeFile('test-results/plugin-p1/carrier-comparison.json', JSON.stringify({ ...report, native, selection, rendererCaptureExcludesNativeViews: true, realSystemIME: false }, null, 2));
    console.log(JSON.stringify({ ...report, native, selection, rendererCaptureExcludesNativeViews: true, realSystemIME: false }));
  } finally { await app.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });

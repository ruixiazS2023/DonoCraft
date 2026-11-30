const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-script-workspace-'));
  const screenshots = path.resolve('test-results/script-workspace');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (/hydration|hydrated/i.test(message.text())) errors.push(message.text()); });
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const body = page.locator('#structured-script-body');
  const outline = page.getByRole('complementary', { name: '剧本目录', exact: true });
  const scriptView = page.locator('.script-workspace');
  const openOutline = async () => {
    await expect(page.getByRole('button', { name: /^(显示|收起)剧本目录$/ })).toBeVisible();
    if (!await outline.isVisible()) await page.getByRole('button', { name: '显示剧本目录', exact: true }).click();
    await expect(outline).toBeVisible();
  };
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
  };
  const select = async (start, end) => {
    await body.evaluate((element, [start, end]) => { element.focus(); element.setSelectionRange(start, end); }, [start, end]);
    await body.press('Shift');
  };
  const geometry = async () => {
    const bounds = await scriptView.boundingBox();
    for (const item of [page.locator('.script-toolbar'), page.locator('.script-scene'), body]) {
      const b = await item.boundingBox();
      assert.ok(b.x >= bounds.x - 1 && b.x + b.width <= bounds.x + bounds.width + 1, 'script controls stay inside the resized work area');
    }
    assert.equal(await scriptView.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    assert.ok((await body.boundingBox()).height >= 150, 'editing area remains usable');
  };
  let stage = 'setup';
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await resize(1600, 1000);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const saved = expected => expect.poll(() => bridge('readWorkspace', project.sessionId)).toMatchObject(expected);
    const shot = await bridge('createShot', project.sessionId, { title: '雨夜站台' });
    const text = '雨水沿着站台的铁皮屋檐落下。远处的信号灯，在水雾里亮着微弱的绿光。\n\n林夏把车票攥在手心。她听见身后有人叫她的名字，却没有立刻回头。\n\n陈默：你还是来了。\n\n林夏：我只是想把那句话说完。';
    const script = `# 第一章 · 夜行\n\n## 雨夜的站台\n${text}\n\n## 最后一班列车\n列车驶出站台。\n\n# 第二章 · 回程\n\n## 清晨的车站\n晨光穿过玻璃雨棚。`;
    const start = script.indexOf('林夏');
    const workspace = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...workspace, activeShotId: shot.id, script, fileName: '雨夜重逢.md',
      scriptRanges: { [shot.id]: { start, end: start + 2 } }, scriptEntities: {
        lin: { id: 'lin', type: 'character', name: '林夏', description: '带着一张旧车票回到故乡。', sourceQuote: '林夏把车票攥在手心。', shotIds: [shot.id], reference: null, referenceImages: [] },
      } });
    await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await expect(body).toHaveValue(text);
    for (const theme of ['dark', 'light']) {
      stage = `${theme} editing surfaces`;
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      await openOutline();
      await expect(page.locator('.script-selection-actions')).toHaveCount(0);
      await geometry();
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `script-${theme}.png`) });
      await body.evaluate(element => { window.scriptEditorIdentity = element; });
      await page.getByRole('button', { name: '收起剧本目录', exact: true }).click();
      await expect(outline).toBeHidden();
      assert.equal(await body.evaluate(element => element === window.scriptEditorIdentity), true, 'focus writing preserves the editor DOM');
      await expect(body).toHaveValue(text);
      await openOutline();
      await outline.getByRole('button', { name: /最后一班列车/ }).click();
      await expect(body).toHaveValue('列车驶出站台。');
      await outline.getByRole('button', { name: /雨夜的站台/ }).click();
      await expect(body).toHaveValue(text);
      await page.getByRole('button', { name: '角色 / 场景 / 道具', exact: true }).click();
      await expect(page.getByRole('region', { name: '剧本资料', exact: true })).toContainText('林夏');
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `entities-${theme}.png`) });
      await page.getByRole('button', { name: '查看剧本来源', exact: true }).click();
      await expect(body).toHaveValue(text);
      await expect(page.locator('.script-selection-status')).toHaveText('已选择 10 字');
      await select(0, 0);
    }
    stage = 'range association and Dono selection';
    const localStart = text.indexOf('陈默');
    await select(localStart, localStart + 2);
    await page.getByRole('button', { name: new RegExp(`^关联到\\s*${shot.shotNumber}$`) }).click();
    await saved({ scriptRanges: { [shot.id]: { start: script.indexOf('陈默'), end: script.indexOf('陈默') + 2 } } });
    let state = await bridge('readWorkspace', project.sessionId);
    assert.deepEqual(state.scriptRanges[shot.id], { start: script.indexOf('陈默'), end: script.indexOf('陈默') + 2 });
    await page.getByRole('button', { name: '交给 Dono', exact: true }).click();
    await expect(page.getByRole('group', { name: '本轮编辑对象', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '取消局部编辑', exact: true }).click();
    stage = 'title/body saves and new chapter/scene';
    await page.getByRole('textbox', { name: '场景标题', exact: true }).fill('雨中的重逢');
    await body.fill(text + '\n\n列车的灯亮了。');
    await saved({ script: expect.stringContaining('## 雨中的重逢\n' + text) });
    state = await bridge('readWorkspace', project.sessionId);
    assert.ok(state.script.includes('## 雨中的重逢\n' + text));
    assert.equal(state.script.slice(state.scriptRanges[shot.id].start, state.scriptRanges[shot.id].end), '陈默', 'renaming retains the linked source text');
    await openOutline();
    await page.getByRole('button', { name: '新建章节', exact: true }).click();
    await page.getByRole('textbox', { name: '章节标题', exact: true }).fill('第三章 · 归来');
    await page.getByRole('button', { name: '在第三章 · 归来中新增场景', exact: true }).click();
    await page.getByRole('textbox', { name: '场景标题', exact: true }).fill('小镇的清晨');
    await body.fill('她终于抵达。');
    await saved({ script: expect.stringMatching(/## 小镇的清晨\n+她终于抵达。/) });
    await page.reload();
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await openOutline();
    await outline.getByRole('button', { name: /小镇的清晨/ }).click();
    await expect(body).toHaveValue('她终于抵达。');
    stage = 'desktop resizing and display scale';
    for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) { await resize(width, height); await geometry(); }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
    await geometry();
    await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'script-scale-125.png') });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
    stage = 'import a shorter document and empty state';
    await page.locator('input[type="file"][accept=".txt,.md"]').setInputFiles({ name: '新剧本.txt', mimeType: 'text/plain', buffer: Buffer.from('她走进车站。') });
    await expect(body).toHaveValue('她走进车站。');
    await expect(page.locator('.script-scene-context')).toContainText(/第\s*1\s*章\s*\/\s*场景\s*1/);
    await saved({ fileName: '新剧本.txt', script: '她走进车站。' });
    state = await bridge('readWorkspace', project.sessionId);
    assert.equal(state.fileName, '新剧本.txt');
    assert.deepEqual(state.scriptRanges, {});
    await body.fill('');
    await saved({ script: '' });
    await expect(body).toHaveAttribute('placeholder', '写下这个场景的动作、对白与画面。');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, themes: ['dark', 'light'], checks: ['focus writing', 'editing', 'chapter/scene navigation', 'range association', 'Dono selection', 'entity sources', 'import', 'save/reload', 'desktop resize', '125% scale'], screenshots }));
  } catch (error) { console.error(`Script workspace stage: ${stage}`); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

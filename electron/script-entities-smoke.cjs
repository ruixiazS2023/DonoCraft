const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-script-entities-'));
  const screenshots = path.resolve('test-results/script-entities');
  await fs.mkdir(screenshots, { recursive: true });
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')],
    env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const panel = page.getByRole('region', { name: '剧本资料', exact: true });
  const card = page.locator('.script-entity').first();
  const open = async () => {
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    await page.getByRole('button', { name: '角色 / 场景 / 道具', exact: true }).click();
  };
  const resize = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(size.width, size.height), { width, height });
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([width, height]);
  };
  const geometry = async () => {
    // Desktop pane transitions settle after the native window reports its new size.
    await expect.poll(() => panel.evaluate(el => {
      const card = el.querySelector('.script-entity');
      const bounds = card.getBoundingClientRect();
      return el.scrollWidth <= el.clientWidth + 1 &&
        ['.entity-overview', '.script-entity-reference', '.entity-shots'].every(selector => {
          const box = card.querySelector(selector).getBoundingClientRect();
          return box.x >= bounds.x - 1 && box.right <= bounds.right + 1;
        });
    })).toEqual(true);
  };
  let stage = 'setup';
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
    await resize(1600, 1000);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject');
    const first = await bridge('createShot', project.sessionId, { title: '雨夜的站台' });
    const second = await bridge('createShot', project.sessionId, { title: '最后一班列车' });
    const original = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...original, activeShotId: first.id,
      script: '# 第一章 · 夜行\n\n## 雨夜的站台\n林夏把车票攥在手心。雨水沿着站台的铁皮屋檐落下。\n\n## 最后一班列车\n列车驶出站台。',
      scriptEntities: {
        lin: { id: 'lin', type: 'character', name: '林夏', description: '回到故乡的年轻摄影师。灰色长风衣，手里攥着一张旧车票；神情克制，眼神里带着未说出口的话。', sourceQuote: '林夏把车票攥在手心。', shotIds: [first.id], reference: null, referenceImages: [] },
        station: { id: 'station', type: 'scene', name: '雨夜站台', description: '湿润的铁皮屋檐，远处信号灯透过水雾。', sourceQuote: '雨水沿着站台的铁皮屋檐落下。', shotIds: [first.id], reference: null, referenceImages: [] },
        ticket: { id: 'ticket', type: 'prop', name: '旧车票', description: '边缘磨损的纸质车票。', sourceQuote: '林夏把车票攥在手心。', shotIds: [], reference: null, referenceImages: [] },
      } });
    const imported = await bridge('importAssets', project.sessionId, { type: 'reference', name: '林夏角色参考' });
    const asset = imported.assets[0];
    await bridge('editProduction', project.sessionId, { action: 'entity_reference', entityId: 'lin', assetId: asset.id, versionId: asset.latestVersion.id, view: 'front' });
    const latest = await bridge('importAssetReference', project.sessionId, null, asset.id);
    assert.equal(latest.version, 2);
    await bridge('editProduction', project.sessionId, { action: 'entity_reference', entityId: 'lin', assetId: asset.id, versionId: latest.id, view: 'side' });
    await page.goto('donocraft://app/agent');
    await open();
    for (const theme of ['dark', 'light']) {
      stage = `${theme} previews, view switching and desktop layout`;
      await page.getByRole('button', { name: '全局设置', exact: true }).click();
      const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
      await settings.getByRole('tab', { name: '外观', exact: true }).click();
      await settings.getByRole('radio', { name: theme === 'light' ? /明亮/ : /暗色/ }).check();
      await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
      await expect(card.locator('.entity-image-caption')).toHaveText('正面已采用 · V1');
      await expect(card.getByRole('button', { name: '采用最新 V2', exact: true })).toBeVisible();
      const image = card.locator('.entity-reference-preview img');
      await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
      assert.equal(await image.evaluate(el => getComputedStyle(el).objectFit), 'contain');
      await geometry();
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `entities-${theme}.png`) });
      const enlarge = card.getByRole('button', { name: '放大查看林夏正面参考图', exact: true });
      await enlarge.click();
      const preview = page.getByRole('dialog', { name: '林夏参考图预览', exact: true });
      await expect(preview).toBeVisible();
      await expect(preview).toContainText('正面 · 已采用 V1');
      await expect.poll(() => preview.locator('img').evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `preview-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await expect(enlarge).toBeFocused();
      await enlarge.click();
      await preview.getByRole('button', { name: '关闭参考图预览', exact: true }).click();
      await expect(preview).toHaveCount(0);
      const before = await bridge('readWorkspace', project.sessionId);
      await card.getByRole('button', { name: '查看林夏侧面视图', exact: true }).click();
      await expect(card.getByLabel('林夏参考视图', { exact: true })).toHaveValue('side');
      await expect(card.locator('.entity-image-caption')).toHaveText('侧面已采用 · V2');
      await card.getByLabel('林夏参考视图', { exact: true }).selectOption('back');
      await expect(card.locator('.entity-image-placeholder')).toContainText('尚未采用背面参考图');
      await expect(card.getByRole('button', { name: '放大查看林夏背面参考图', exact: true })).toBeDisabled();
      await card.getByRole('button', { name: '查看林夏正面视图', exact: true }).click();
      assert.deepEqual((await bridge('readWorkspace', project.sessionId)).scriptEntities, before.scriptEntities, 'previewing views never rebinds assets');
      await image.evaluate(el => { el.src = 'donocraft-asset://app/unavailable/missing-version'; });
      await expect(card.locator('.entity-reference-preview .entity-image-unavailable')).toHaveText('图片暂时无法显示');
      await card.getByRole('button', { name: '查看林夏侧面视图', exact: true }).click();
      await card.getByRole('button', { name: '查看林夏正面视图', exact: true }).click();
      await expect.poll(() => image.evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
      for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) { await resize(width, height); await geometry(); }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
      await geometry();
      await page.screenshot({ animations: 'disabled', path: path.join(screenshots, `entities-${theme}-scale-125.png`) });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1));
      await resize(1600, 1000);
    }
    stage = 'association management and shot navigation';
    const associations = card.getByRole('region', { name: '林夏关联镜头', exact: true });
    await expect(associations.locator('.entity-shot-links')).toContainText(first.title);
    await card.locator('summary').click();
    const secondCheckbox = card.getByRole('checkbox', { name: `${second.shotNumber} · ${second.title}`, exact: true });
    await secondCheckbox.click();
    await expect(secondCheckbox).toBeChecked();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.shotIds).toEqual([first.id, second.id]);
    await expect(associations.locator('.entity-shots-heading')).toHaveText(/关联镜头\s*2/);
    await secondCheckbox.click();
    await expect(secondCheckbox).not.toBeChecked();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.shotIds).toEqual([first.id]);
    await associations.locator('.entity-shot-links button').first().click();
    await expect(panel).toHaveCount(0);
    await page.getByRole('tab', { name: '生成', exact: true }).click();
    await page.locator('.shot-properties > summary').click();
    await expect(page.getByRole('textbox', { name: '镜头名称', exact: true })).toHaveValue(first.title);
    await open();
    stage = 'source jump, edits and persistence';
    await card.getByRole('button', { name: '查看剧本来源', exact: true }).click();
    await expect(page.locator('.script-selection-status')).toHaveText('已选择 10 字');
    await page.getByRole('button', { name: '角色 / 场景 / 道具', exact: true }).click();
    await card.getByLabel('林夏设定', { exact: true }).fill('灰色长风衣，旧车票，克制的神情。');
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.description).toBe('灰色长风衣，旧车票，克制的神情。');
    await card.getByLabel('林夏名称', { exact: true }).fill('林夏（摄影师）');
    await card.getByLabel('林夏设定', { exact: true }).focus();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.name).toBe('林夏（摄影师）');
    await page.reload();
    await open();
    await expect(card.getByLabel('林夏（摄影师）设定', { exact: true })).toHaveValue('灰色长风衣，旧车票，克制的神情。');
    stage = 'explicit version update and native import';
    await card.getByRole('button', { name: '采用最新 V2', exact: true }).click();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.referenceImages.find(ref => ref.view === 'front').versionId).toEqual(latest.id);
    await expect(card.locator('.entity-image-caption')).toHaveText('正面已采用 · V2');
    await card.getByLabel('林夏（摄影师）参考视图', { exact: true }).selectOption('expression');
    await card.getByRole('button', { name: '为林夏（摄影师）导入参考图', exact: true }).click();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.lin.referenceImages.some(ref => ref.view === 'expression')).toEqual(true);
    await expect(card.getByLabel('林夏（摄影师）参考图', { exact: true })).not.toHaveValue('');
    stage = 'scene and prop default views';
    await panel.getByRole('button', { name: /^场景\s*1$/ }).click();
    await expect(card.getByLabel('雨夜站台参考视图', { exact: true })).toHaveValue('scene');
    await card.getByRole('button', { name: '为雨夜站台导入参考图', exact: true }).click();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.station.referenceImages.some(ref => ref.view === 'scene')).toEqual(true);
    await panel.getByRole('button', { name: /^道具\s*1$/ }).click();
    await expect(card.getByLabel('旧车票参考视图', { exact: true })).toHaveValue('detail');
    await expect(card.locator('.entity-shots-empty').first()).toContainText('尚未关联镜头');
    await card.getByRole('button', { name: '为旧车票导入参考图', exact: true }).click();
    await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).scriptEntities.ticket.referenceImages.some(ref => ref.view === 'detail')).toEqual(true);
    stage = 'asset node creation without running jobs';
    await card.getByRole('button', { name: '为旧车票生成资产', exact: true }).click();
    await expect.poll(async () => (await bridge('getWorkflow', project.sessionId)).nodes.some(node => node.data.generationDraft?.assetTarget?.entityId === 'ticket')).toBe(true);
    const workflow = await bridge('getWorkflow', project.sessionId);
    const assetNode = workflow.nodes.find(node => node.data.generationDraft?.assetTarget?.entityId === 'ticket');
    assert.equal(assetNode.data.generationDraft.assetTarget.view, 'detail');
    assert.ok(assetNode.data.generationDraft.prompt.includes('边缘磨损'));
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, themes: ['dark', 'light'], checks: ['pinned historical reference', 'preview and keyboard focus', 'view switching without mutation', 'shot association save and navigation', 'source jump', 'editing and reload', 'version update', 'native import for three categories', 'asset node creation', 'desktop resize', '125% scale'], paidGeneration: false, screenshots }));
  } catch (error) { console.error(`Script entities stage: ${stage}`); await page.screenshot({ animations: 'disabled', path: path.join(screenshots, 'failure.png') }).catch(() => {}); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

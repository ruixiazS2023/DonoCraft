const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
const { runTool, probe, hashFile } = require('./media-library.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-review-delivery-'));
  await fs.mkdir(path.join(root, 'delivery'));
  const screenshots = path.resolve('test-results/review-delivery'); await fs.mkdir(screenshots, { recursive: true });
  for (const index of [1, 2, 3, 4]) await runTool('ffmpeg', ['-v', 'error', '-loop', '1', '-i', path.join(__dirname, 'fixtures/reference.png'), '-t', '1.2', '-vf', index === 2 ? 'scale=360:640' : 'scale=640:360', '-r', '24', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, `take-${index}.mp4`)]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'review-delivery-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const bridge = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const command = name => require('./unified-smoke-navigation.cjs').workspaceCommand(page, name);
  const review = page.getByRole('region', { name: '镜头审核', exact: true });
  const compose = page.getByRole('region', { name: '合成导出', exact: true });
  const summary = page.getByRole('group', { name: '审核状态筛选', exact: true });
  const row = shot => page.locator(`.delivery-table tr[data-shot-id="${shot.id}"]`);
  const submit = () => compose.getByRole('button', { name: '合成导出', exact: true });
  const screenshot = name => page.screenshot({ animations: 'disabled', path: path.join(screenshots, `${name}.png`) });
  const resize = async (width, height) => { await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height]); await page.setViewportSize({ width, height }); };
  const theme = async name => {
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settings = page.getByRole('dialog', { name: '全局设置', exact: true });
    await settings.getByRole('tab', { name: '外观', exact: true }).click(); await settings.getByRole('radio', { name: name === 'light' ? /明亮/ : /暗色/ }).check();
    await settings.getByRole('button', { name: '关闭设置', exact: true }).click();
  };
  const hold = phases => app.evaluate((_electron, phases) => globalThis.reviewDeliverySmoke.hold(phases), phases);
  const phase = async name => {
    await expect.poll(() => app.evaluate(() => globalThis.reviewDeliverySmoke.phase())).toBe(name);
    await expect(compose.locator(`.delivery-export-phases li[aria-current="step"]`)).toContainText({ choosing: '选择位置', staging: '核对素材', encoding: '合成镜头', assembling: '合并成片', publishing: '保存文件' }[name]);
    await expect(compose.getByRole('progressbar', { name: '成片导出进行中' })).not.toHaveAttribute('value');
  };
  const release = () => app.evaluate(() => globalThis.reviewDeliverySmoke.release());
  let stage = 'setup';
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true)); await resize(1800, 1100);
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await bridge('createProject'), shots = [];
    for (const title of ['雨夜站台的重逢', '车窗中的回望', '尾声的晨光', '尚待制作的镜头']) {
      const shot = await bridge('createShot', project.sessionId, { title }); shots.push(shot);
      if (shots.length < 4) {
        const artifact = await bridge('registerVideoArtifact', project.sessionId, shot.id);
        await expect.poll(async () => (await bridge('listMedia', project.sessionId)).items.find(item => item.id === artifact.id)?.status).toBe('ready');
        await bridge('selectArtifact', project.sessionId, artifact.id); await bridge('updateShotStatus', project.sessionId, shot.id, shots.length === 3 ? 'changes_requested' : 'review');
      }
    }
    const state = await bridge('readWorkspace', project.sessionId);
    await bridge('writeWorkspace', project.sessionId, { ...state, activeShotId: shots[0].id, inspectorOpen: true, shotOrder: shots.map(shot => shot.id).reverse(), currentCut: shots.map(shot => shot.id).reverse() });
    await page.goto('donocraft://app/agent'); await command('审核镜头');
    stage = 'review themes, notes and decisions';
    await expect(review).toContainText('take-1.mp4'); await expect(review.locator('.review-state-banner')).toContainText('待审核');
    const note = '人物站位正确。请保留这一版画面，后续检查环境音衔接。';
    await review.getByLabel('审核意见', { exact: true }).fill(note); await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).reviewNotes[shots[0].id]).toBe(note);
    await expect.poll(() => page.locator('.take-preview video').evaluate(video => video.readyState)).toBeGreaterThan(2);
    for (const name of ['dark', 'light']) { await theme(name); await screenshot(`review-${name}`); }
    await review.getByRole('button', { name: '审核通过', exact: true }).click(); await expect(review.locator('.review-state-banner')).toContainText('已通过');
    await review.getByRole('button', { name: '下一待审核镜头', exact: true }).click(); await expect(review.locator('.review-heading')).toContainText(shots[1].title);
    await review.getByLabel('审核意见', { exact: true }).fill('回望动作需要更自然。'); await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).reviewNotes[shots[1].id]).toBe('回望动作需要更自然。');
    await review.getByRole('button', { name: '退回修改', exact: true }).click(); await expect(review.locator('.review-state-banner')).toContainText('需修改');
    await expect(review.getByRole('button', { name: '下一待审核镜头', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: '项目内查找', exact: true }).click(); await page.getByRole('textbox', { name: '项目内查找', exact: true }).fill(shots[0].title); await page.getByRole('button', { name: `镜头 · ${shots[0].shotNumber} ${shots[0].title}`, exact: true }).click(); await command('审核镜头');
    await expect(review.getByLabel('审核意见', { exact: true })).toHaveValue(note);
    await review.getByRole('button', { name: '重新打开审核', exact: true }).click(); await expect(review.locator('.review-state-banner')).toContainText('待审核');
    await review.getByRole('button', { name: '审核通过', exact: true }).click(); await expect(review.locator('.review-state-banner')).toContainText('已通过');
    await review.getByRole('button', { name: '返回属性', exact: true }).click(); await expect(page.getByRole('tab', { name: '预览', exact: true })).toHaveAttribute('aria-selected', 'true');
    stage = 'delivery summary, filters and selection independence';
    await command('导出清单'); await expect(submit()).toBeDisabled(); await expect(page.locator('.delivery-scope-status')).toContainText('尚未采用');
    await expect(page.locator('.delivery-workspace-heading')).toHaveCSS('height', '40px');
    await expect(page.locator('.delivery-table thead th')).toHaveCount(5);
    assert.equal(await page.locator('.delivery-table-wrap').evaluate(element => Boolean(element.compareDocumentPosition(document.querySelector('.delivery-compose')) & Node.DOCUMENT_POSITION_FOLLOWING)), true);
    await expect(page.locator('.delivery-extra-options')).toHaveJSProperty('open', false);
    await expect(page.locator('.delivery-audio-alignment')).toBeHidden();
    await expect(page.locator('.delivery-audio-alignment')).toHaveJSProperty('open', false);
    await expect(page.getByRole('region', { name: '配音对齐清单', exact: true })).toBeHidden();
    await expect(page.locator('.delivery-page > .page-section-heading, .delivery-cut-summary')).toHaveCount(0);
    await expect(summary.getByRole('button', { name: /^全部镜头/ }).locator('strong')).toHaveText('4');
    await expect(summary.getByRole('button', { name: /^已通过/ }).locator('strong')).toHaveText('1');
    await expect(summary.getByRole('button', { name: /^需修改/ }).locator('strong')).toHaveText('2');
    await expect(page.locator('.delivery-table tbody tr').first()).toContainText('S04');
    await page.getByRole('checkbox', { name: '选择 S04', exact: true }).click(); await expect.poll(async () => (await bridge('readWorkspace', project.sessionId)).currentCut.includes(shots[3].id)).toBe(false); await expect(submit()).toBeEnabled();
    await expect(row(shots[0])).toContainText(note);
    await summary.getByRole('button', { name: /^待审核/ }).click(); await expect(page.locator('.delivery-table tbody tr')).toHaveCount(0); assert.equal((await bridge('readWorkspace', project.sessionId)).currentCut.length, 3);
    await expect(submit()).toBeEnabled(); await page.getByRole('button', { name: '查看全部镜头', exact: true }).click();
    await summary.getByRole('button', { name: /^已通过/ }).click(); await expect(page.locator('.delivery-table tbody tr')).toHaveCount(1);
    await summary.getByRole('button', { name: /^全部镜头/ }).click();
    for (const name of ['dark', 'light']) {
      await theme(name); await screenshot(`delivery-${name}`);
      for (const [width, height] of [[980, 720], [1280, 800], [1920, 1080]]) {
        await resize(width, height);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        await submit().scrollIntoViewIfNeeded(); const button = await submit().boundingBox(), box = await compose.boundingBox();
        assert.ok(button.height >= 44 && button.x >= box.x && button.x + button.width <= box.x + box.width + 1);
        const density = await page.locator('.delivery-page').evaluate(el => ({ beforeTable: el.querySelector('.delivery-table-wrap').getBoundingClientRect().top - el.getBoundingClientRect().top, filters: el.querySelector('.delivery-review-summary').getBoundingClientRect().height }));
        assert.ok(density.beforeTable < 480, `compact export page: ${density.beforeTable}`);
        assert.ok(density.filters < 70, `compact status filters: ${density.filters}`);
      }
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1.25));
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false); await screenshot(`delivery-${name}-scale-125`);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(1)); await resize(1800, 1100);
    }
    stage = 'unadopted review and external video registration';
    await page.getByRole('button', { name: /^添加范围外镜头/ }).click();
    await row(shots[3]).getByRole('button', { name: '制作中', exact: true }).click(); await expect(review.getByRole('button', { name: '审核通过', exact: true })).toBeDisabled();
    await command('导出清单'); await page.getByRole('button', { name: '登记外部视频', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '登记外部视频', exact: true }); await dialog.getByLabel('归属镜头', { exact: true }).selectOption(shots[3].id); await dialog.getByRole('button', { name: '选择视频文件', exact: true }).click();
    await expect(page.getByText('外部视频已登记为候选版本', { exact: true })).toBeVisible();
    assert.equal((await bridge('listMedia', project.sessionId)).items.filter(item => item.artifact_shot_id === shots[3].id && item.artifact_selected_at).length, 0);
    assert.ok(!(await bridge('readWorkspace', project.sessionId)).currentCut.includes(shots[3].id)); await expect(submit()).toBeEnabled();
    await row(shots[0]).getByRole('button', { name: '导出原件', exact: true }).click(); await expect(page.getByText(/已导出 1 个原始视频/)).toBeVisible();
    stage = 'real export options and native dialog cancellation';
    await compose.getByLabel('画幅', { exact: true }).selectOption('9:16'); await expect(compose).toContainText('720 × 1280');
    await compose.getByLabel('分辨率', { exact: true }).selectOption('1080p'); await expect(compose).toContainText('1080 × 1920');
    await compose.getByLabel('画幅', { exact: true }).selectOption('16:9'); await compose.getByLabel('分辨率', { exact: true }).selectOption('720p');
    await compose.getByRole('checkbox', { name: '保留原声', exact: true }).uncheck(); await expect(submit()).toBeEnabled(); await compose.getByRole('checkbox', { name: '保留原声', exact: true }).check();
    await compose.getByRole('checkbox', { name: '合成已采用配音', exact: true }).check(); await expect(submit()).toBeEnabled();
    await app.evaluate(() => { process.env.DONOCRAFT_CANCEL_EXPORT = '1'; }); await hold(['choosing']); await submit().click(); await phase('choosing');
    await expect(compose.getByRole('button', { name: '取消合成', exact: true })).toBeDisabled(); await release(); await expect(compose.getByRole('status')).toContainText('合成已取消');
    await app.evaluate(() => { delete process.env.DONOCRAFT_CANCEL_EXPORT; });
    stage = 'encoder cancellation retains adoption';
    await expect(submit()).toBeEnabled(); await hold(['encoding']); await submit().click(); await phase('encoding');
    await expect(page.getByRole('checkbox', { name: '选择全部镜头', exact: true })).toBeDisabled();
    await expect(compose.getByLabel('画幅', { exact: true })).toBeDisabled();
    await compose.getByRole('button', { name: '取消合成', exact: true }).click(); await expect(compose.getByRole('status')).toContainText('合成已取消');
    assert.equal((await bridge('listMedia', project.sessionId)).items.filter(item => item.artifact_selected_at).length, 3);
    stage = 'all real phases, reload during publishing and final file';
    await expect(submit()).toBeEnabled(); await hold(['staging', 'encoding', 'assembling', 'publishing']); await submit().click();
    for (const name of ['staging', 'encoding', 'assembling', 'publishing']) {
      await phase(name);
      if (name === 'encoding') { await theme('dark'); await screenshot('progress-dark'); await theme('light'); await screenshot('progress-light'); }
      if (name === 'publishing') { await page.reload(); await command('导出清单'); await phase('publishing'); }
      await release();
    }
    await expect(compose.getByRole('status')).toContainText('成片已导出', { timeout: 30000 });
    const output = (await bridge('getVideoExportStatus', project.sessionId)).result; const info = await probe(output.videoPath);
    assert.equal(info.width, 1280); assert.equal(info.height, 720); assert.equal(info.hasAudio, true);
    const manifest = JSON.parse(await fs.readFile(output.manifestPath, 'utf8'));
    assert.deepEqual(manifest.clips.map(clip => clip.number), ['S03', 'S02', 'S01']); assert.equal(manifest.output.sha256, await hashFile(output.videoPath));
    await compose.getByRole('button', { name: '在文件夹中显示成片', exact: true }).click(); await expect.poll(() => app.evaluate(() => globalThis.reviewDeliverySmoke.revealed.length)).toBe(1);
    assert.equal((await app.evaluate(() => globalThis.reviewDeliverySmoke.revealed))[0], output.videoPath);
    await screenshot('export-complete');
    stage = 'same-name guard and persistent error';
    await expect(submit()).toBeEnabled();
    await app.evaluate(() => { process.env.DONOCRAFT_REUSE_EXPORT = '1'; }); await submit().click();
    await expect(compose.getByRole('status')).toContainText('同名文件'); assert.equal(manifest.output.sha256, await hashFile(output.videoPath));
    await page.reload(); await command('导出清单'); await expect(compose.getByRole('status')).toContainText('导出失败'); await expect(compose.getByRole('status')).toContainText('同名文件');
    await page.emulateMedia({ reducedMotion: 'reduce' }); await expect(submit()).toHaveCSS('transition-duration', '0s');
    assert.equal((await bridge('listJobs', project.sessionId)).jobs.length, 0);
    stage = 'empty project';
    await bridge('createProject'); await command('导出清单'); await expect(page.getByText('暂无可交付镜头', { exact: true })).toBeVisible(); await expect(submit()).toBeDisabled();
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, paidRequests: 0, themes: ['dark', 'light'], checks: ['review/return/reopen/next', 'notes persist', 'filtered selection independence', 'actual adopted thumbnails', 'import and originals', 'options', 'five actual export phases', 'cancel dialogue and encoding', 'resume after reload', 'real MP4/manifest/hash', 'reveal file', 'same-name guard and failed status persistence', 'empty project', 'desktop resizing/125%/reduced motion'], screenshots }));
  } catch (error) { await screenshot('failure').catch(() => {}); console.error(`Review/delivery stage: ${stage}`); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

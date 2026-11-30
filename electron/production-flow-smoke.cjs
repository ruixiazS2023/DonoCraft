// Direct current-shot review and export; real isolated local stores, no model or paid generation.
const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { runTool } = require('./media-library.cjs');
const { openProduction } = require('./unified-smoke-navigation.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-review-smoke-'));
  const out = path.resolve('test-results/production-flow'); await fs.mkdir(out, { recursive: true });
  await runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24', '-t', '0.6', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', path.join(root, 'take-1.mp4')]);
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  const page = await app.firstWindow(); page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
  const review = page.getByRole('region', { name: '镜头审核', exact: true });
  const openReview = async title => {
    await page.getByRole('button', { name: '审核当前镜头', exact: true }).click();
    await expect(review).toBeVisible();
    await expect(review.locator('.review-heading strong')).toHaveText(title);
    await expect(page.getByRole('tab', { name: '审核', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.production-next-steps')).toHaveCount(0);
  };
  let stage = 'no current shot';
  try {
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const project = await call('createProject');
    await page.goto('donocraft://app/agent'); await openProduction(page);
    await expect(page.getByRole('button', { name: '审核当前镜头', exact: true })).toBeDisabled();
    await expect(page.locator('.production-toolbar:visible')).toHaveCount(1);
    await expect(page.locator('.merged-canvas-toolbar')).toHaveCSS('height', '48px');
    const first = await call('createShot', project.sessionId, { title: '开场' });
    const second = await call('createShot', project.sessionId, { title: '收尾' });
    let state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, activeShotId: first.id, activeConfigId: state.configSelections[first.id] || '', selectedNodeId: "", currentCut: [first.id] });
    await page.reload(); await openProduction(page);
    stage = 'review current shot outside cut scope';
    await openReview('开场');
    await expect(review.getByRole('button', { name: '审核通过', exact: true })).toBeDisabled();
    await review.getByRole('textbox', { name: '审核意见', exact: true }).fill('开场意见保留');
    await page.getByRole('tab', { name: '制作画布', exact: true }).click();
    const workflow = await call('getWorkflow', project.sessionId);
    const node = workflow.nodes.find(item => item.data.kind === 'video'); assert.ok(node);
    await call('saveWorkflow', project.sessionId, { ...workflow, nodes: workflow.nodes.map(item => item.id === node.id ? { ...item, shotId: second.id } : item) });
    state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, activeShotId: first.id, activeConfigId: state.configSelections[first.id] || '', selectedNodeId: node.id });
    await page.reload(); await openProduction(page);
    await openReview('收尾'); // Selected node wins over the active shot and current cut.
    await review.getByRole('textbox', { name: '审核意见', exact: true }).fill('收尾单独意见');
    await page.getByRole('tab', { name: '制作画布', exact: true }).click();
    await expect.poll(async () => (await call('readWorkspace', project.sessionId)).reviewNotes[second.id]).toBe('收尾单独意见');
    state = await call('readWorkspace', project.sessionId);
    assert.equal(state.reviewNotes[first.id], '开场意见保留');
    assert.equal(state.reviewNotes[second.id], '收尾单独意见');
    stage = 'adopted video approval';
    state = await call('readWorkspace', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...state, activeShotId: first.id, activeConfigId: state.configSelections[first.id] || '', selectedNodeId: "" });
    await page.reload(); await openProduction(page);
    const artifact = await call('registerVideoArtifact', project.sessionId, first.id);
    await expect.poll(async () => (await call('listMedia', project.sessionId)).items.find(item => item.artifact_id === artifact.id)?.status).toBe('ready');
    await call('selectArtifact', project.sessionId, artifact.id);
    await page.reload(); await openProduction(page);
    await openReview('开场');
    await review.getByRole('button', { name: '审核通过', exact: true }).click();
    await expect(review.getByRole('button', { name: '重新打开审核', exact: true })).toBeVisible();
    assert.equal((await call('listShots', project.sessionId)).find(shot => shot.id === first.id).status, 'approved');
    assert.notEqual((await call('listShots', project.sessionId)).find(shot => shot.id === second.id).status, 'approved');
    stage = 'export and responsive canvas';
    await page.getByRole('button', { name: '打开导出清单', exact: true }).click();
    await expect(page.getByRole('heading', { name: '成片导出', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: '制作画布', exact: true }).click();
    for (const theme of ['dark', 'light']) for (const width of [980, 1440, 1920]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setContentSize(width, 900), width);
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await expect(page.locator('.production-next-steps')).toHaveCount(0);
      await expect(page.locator('.production-toolbar:visible')).toHaveCount(1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: path.join(out, `review-toolbar-${theme}-${width}.png`), animations: 'disabled' });
    }
    assert.equal((await call('listJobs', project.sessionId)).jobs.length, 0);
    assert.equal((await call('listAgentRuns', project.sessionId)).length, 0);
    assert.deepEqual((await call('readWorkspace', project.sessionId)).currentCut, [first.id]);
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ passed: true, modelRequests: 0, mediaRequests: 0, errors, stage }, null, 2));
    console.log('Direct shot review smoke passed: no cut inspection, selected/current shot, outside-cut target, isolated notes, approval guard, adopted video approval, export, six desktop theme/width cases. No paid calls.');
  } catch (error) { await page.screenshot({ path: path.join(out, 'failure.png') }).catch(() => {}); console.error(`production-flow: ${stage}`); throw error; }
  finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

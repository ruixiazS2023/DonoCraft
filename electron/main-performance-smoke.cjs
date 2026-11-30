const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises'), os = require('node:os'), path = require('node:path');
async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-main-smoke-'));
  const archiveSource = path.join(root, 'archive-source'), archive = path.join(root, 'fixture.asar');
  for (const file of ['electron/canvas-layout-runner.cjs', 'electron/canvas-layout-worker.cjs', 'shared/canvas-layout.cjs', 'shared/canvas-layout-elk.cjs', 'node_modules/elkjs/lib/elk.bundled.js']) {
    const destination = path.join(archiveSource, file); await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(path.resolve(file), destination);
  }
  await require('@electron/asar').createPackage(archiveSource, archive);
  const app = await _electron.launch({ args: [path.join(__dirname, 'workspace-smoke-bootstrap.cjs')], env: { ...process.env, DONOCRAFT_SMOKE_ROOT: root } });
  try {
    const page = await app.firstWindow(); page.setDefaultTimeout(15000);
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const call = (method, ...args) => page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args });
    const project = await call('createProject'); await page.goto('donocraft://app/agent');
    await page.getByRole('button', { name: '项目剧本', exact: true }).click();
    const body = page.getByRole('textbox', { name: '正文', exact: true }); await expect(body).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      globalThis.syncWorkspaceReads = 0;
      ipcMain.on('workspace:read', () => globalThis.syncWorkspaceReads++);
      const original = ipcMain._invokeHandlers.get('workspace:read-async'); ipcMain.removeHandler('workspace:read-async');
      ipcMain.handle('workspace:read-async', async (...args) => {
        const result = await original(...args);
        if (globalThis.holdWorkspaceRead) {
          globalThis.holdWorkspaceRead = false;
          await new Promise(resolve => { globalThis.releaseWorkspaceRead = resolve; });
        }
        return result;
      });
    });
    const external = await call('readWorkspaceAsync', project.sessionId);
    await call('writeWorkspace', project.sessionId, { ...external, script: '外部旧快照' });
    await app.evaluate(({ BrowserWindow }, projectId) => { globalThis.holdWorkspaceRead = true; BrowserWindow.getAllWindows()[0].webContents.send('workspace:changed', { projectId }); }, project.id);
    await expect.poll(() => app.evaluate(() => Boolean(globalThis.releaseWorkspaceRead))).toBe(true);
    await body.fill('读取途中输入的新正文');
    await app.evaluate(() => { globalThis.releaseWorkspaceRead(); globalThis.releaseWorkspaceRead = null; });
    await expect(body).toHaveValue('读取途中输入的新正文');
    await page.evaluate(() => window.dispatchEvent(new Event('donocraft:flush-draft', { cancelable: true })));
    assert.ok((await call('readWorkspaceAsync', project.sessionId)).script.includes('读取途中输入的新正文'));
    await app.evaluate(({ BrowserWindow }, projectId) => { globalThis.holdWorkspaceRead = true; BrowserWindow.getAllWindows()[0].webContents.send('workspace:changed', { projectId }); }, project.id);
    await expect.poll(() => app.evaluate(() => Boolean(globalThis.releaseWorkspaceRead))).toBe(true);
    const second = await call('createProject');
    await app.evaluate(() => { globalThis.releaseWorkspaceRead(); globalThis.releaseWorkspaceRead = null; });
    assert.equal((await call('readWorkspaceAsync', second.sessionId)).script, '');
    await assert.rejects(call('readWorkspaceAsync', project.sessionId));
    assert.equal(await app.evaluate(() => globalThis.syncWorkspaceReads), 0, 'rendering and refresh do not use synchronous workspace reads');
    const asarResult = await app.evaluate(async (_electron, archive) => {
      const require = process.getBuiltinModule('node:module').createRequire(`${archive}/package.json`);
      const arrange = require(`${archive}/electron/canvas-layout-runner.cjs`).arrangeCanvasElk;
      const nodes = [
        { id: 'a', shotId: 's', position: { x: 0, y: 0 }, data: { kind: 'image' } },
        { id: 'b', shotId: 's', position: { x: 0, y: 0 }, data: { kind: 'video' } },
      ];
      const options = { edges: [{ source: 'a', target: 'b' }] };
      const first = await arrange(nodes, options);
      const other = await arrange(nodes.slice(0, 1), { sizes: { a: { width: 600, height: 450 } } });
      const repeated = await arrange(nodes, options);
      return { engine: first.engine, consistent: JSON.stringify(first) === JSON.stringify(repeated), otherNodes: other.nodes.length };
    }, archive);
    assert.deepEqual(asarResult, { engine: 'elk', consistent: true, otherNodes: 1 });
    const metrics = await app.evaluate(async (_electron, filename) => process.getBuiltinModule('node:module').createRequire(filename)(filename).measure(), path.resolve('scripts/measure-main-performance.cjs'));
    await fs.mkdir('test-results/main-performance', { recursive: true });
    await fs.writeFile('test-results/main-performance/electron.json', JSON.stringify(metrics, null, 2));
    assert.ok(metrics.worker.every(sample => sample.ticks > 0));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ ok: true, asarWorker: asarResult, syncWorkspaceReads: 0, dirtyEditPreserved: true, projectIsolation: true, direct: metrics.direct, worker: metrics.worker }));
  } finally { await app.close(); await fs.rm(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// Rehearse the complete updater against real packages in an isolated installation/profile.
const { _electron, expect } = require('@playwright/test');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { signRelease } = require('../shared/update-signature.cjs');
const assert = require('node:assert/strict');
const run = promisify(execFile);
const windows = process.platform === 'win32';
async function waitFor(check, label, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 250)); }
  throw Error(label + '超时');
}
async function main() {
  const initial = path.resolve(process.argv[2]), update = path.resolve(process.argv[3]);
  const version = process.argv[4];
  if (!version || !initial || !update) throw Error('用法：node electron/app-update-package-smoke.cjs 初始包 更新包 更新版本');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-installed-update-'));
  const installation = path.join(root, 'Applications'), profile = path.join(root, 'profile');
  await fs.mkdir(installation); await fs.mkdir(profile);
  let application, launchedProcess, oldProcessExited = false, stderr = '';
  const target = windows ? path.join(installation, 'DonoCraft.exe') : path.join(installation, 'DonoCraft.app');
  const executable = windows ? target : path.join(target, 'Contents/MacOS/DonoCraft');
  try {
    console.log('安装隔离初始包');
    if (windows) await run(initial, ['/S', '/currentuser', `/D=${installation}`], { timeout: 120000 });
    else await run('/usr/bin/ditto', ['-x', '-k', initial, installation], { timeout: 120000 });
    await fs.writeFile(path.join(windows ? installation : target, 'old-version-sentinel'), 'old');
    const bytes = await fs.readFile(update), format = windows ? 'exe' : 'zip', platform = windows ? 'windows-x64' : 'mac-arm64';
    const fileName = path.basename(update), base = 'https://downloads.example.com/donocraft/';
    const release = { schemaVersion: 1, version, publishedAt: '2026-10-11T00:00:00Z', notes: ['应用内更新实物验收'],
      artifacts: [{ platform, format, fileName, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), url: `${base}releases/${version}/${fileName}` }] };
    const keys = generateKeyPairSync('ed25519'), signingPublicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
    const signature = signRelease(release, keys.privateKey, signingPublicKey);
    // Existing project fixture is seeded before launch to verify that updating preserves it.
    const project = await require('./project-store.cjs').initializeProject(path.join(root, 'DonoCraftProjects/测试项目'));
    new (require('./recent-projects.cjs').RecentProjects)(path.join(profile, 'recent-projects.json')).remember(project);
    application = await _electron.launch({ executablePath: executable, args: [`--user-data-dir=${profile}`, '--use-mock-keychain'], timeout: 60000 });
    launchedProcess = application.process();
    launchedProcess.once('exit', () => { oldProcessExited = true; });
    launchedProcess.stderr?.on('data', bytes => { stderr = (stderr + bytes.toString()).slice(-32768); });
    const page = await application.firstWindow();
    await application.evaluate(({ dialog, app }, params) => {
      const require = process.getBuiltinModule('node:module').createRequire(app.getAppPath() + '/package.json');
      const path = require('node:path'), fs = require('node:fs'), { Readable } = require('node:stream');
      const Module = require(path.join(process.resourcesPath, 'app.asar/electron/app-updates.cjs'));
      const original = Module.AppUpdates.prototype.check;
      Module.AppUpdates.prototype.check = function () {
        this.version = '0.0.0-preview.1'; this.manifestUrl = params.base + 'release.json'; this.lastAttempt = null;
        this.signingPublicKey = params.signingPublicKey;
        this.fetch = async url => url.endsWith('.sig') ? new Response(params.signature) : url.endsWith('.json') ? Response.json(params.release) :
          new Response(Readable.toWeb(fs.createReadStream(params.update)), { headers: { 'content-length': String(params.release.artifacts[0].sizeBytes) } });
        return original.call(this);
      };
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(params.root, 'DonoCraftProjects/测试项目') });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [params.root] });
      app.setPath('documents', params.root);
    }, { base, signingPublicKey, signature, release, update, root });
    await page.evaluate(() => window.donocraftDesktop.checkAppUpdates());
    assert.equal((await page.evaluate(() => window.donocraftDesktop.getActiveProject())).id, project.id);
    await expect(page.getByText('测试项目', { exact: true }).first()).toBeVisible({ timeout: 30000 });
    await page.getByRole('button', { name: `新版本 ${version} 可下载` }).click();
    await page.getByRole('button', { name: '下载更新', exact: true }).click();
    await expect(page.getByRole('button', { name: '重启并更新', exact: true })).toBeVisible({ timeout: 60000 });
    await page.getByRole('button', { name: '重启并更新', exact: true }).click({ noWaitAfter: true });
    await waitFor(async () => oldProcessExited, '旧应用退出', 30000);
    console.log('旧进程已退出，等待安装和新应用启动');
    const context = path.join(profile, 'updates/install-context.json');
    // The new application's did-finish-load cleans this record only after successful installation.
    await waitFor(async () => {
      try { await fs.access(context); return false; } catch (error) { return error.code === 'ENOENT'; }
    }, '新版本启动确认', windows ? 300000 : 60000);
    if (!windows) {
      assert.equal((await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(target, 'Contents/Info.plist')])).stdout.trim(), version);
      await assert.rejects(fs.access(path.join(target, 'old-version-sentinel')));
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', target]);
    }
    const recent = JSON.parse(await fs.readFile(path.join(profile, 'recent-projects.json'), 'utf8'));
    assert.ok(JSON.stringify(recent).includes('测试项目'));
    await fs.access(path.join(root, 'DonoCraftProjects/测试项目/donocraft.db'));
    assert.deepEqual(await fs.readdir(path.join(profile, 'updates')), []);
    console.log('真实安装包应用内更新通过：可信下载、包校验、退出、安装、自动重启、原隔离配置/项目保留、缓存清理');
  } catch (error) {
    const evidence = path.resolve(__dirname, '../test-results/update-package');
    await fs.mkdir(evidence, { recursive: true });
    const report = { message: error.message, oldProcessExited, exitCode: launchedProcess?.exitCode,
      signalCode: launchedProcess?.signalCode, stderr };
    if (application && !oldProcessExited) {
      try {
        const page = await application.firstWindow();
        report.update = await page.evaluate(() => window.donocraftDesktop.getAppUpdateStatus());
        report.ui = await page.locator('body').innerText();
        await page.screenshot({ path: path.join(evidence, 'failure.png') });
      } catch {}
    }
    await fs.writeFile(path.join(evidence, 'failure.json'), JSON.stringify(report, null, 2));
    try { await fs.copyFile(path.join(profile, 'updates/install-helper.log'), path.join(evidence, 'helper.log')); } catch {}
    console.error('安装更新验收失败：', JSON.stringify(report));
    throw error;
  } finally {
    if (application && !oldProcessExited && launchedProcess) await application.close().catch(() => {});
    if (windows) {
      const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      await run(ps, ['-NoProfile', '-NonInteractive', '-Command', "$target=$env:DONOCRAFT_SMOKE_EXE; Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq $target } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }"], { env: { ...process.env, DONOCRAFT_SMOKE_EXE: executable } }).catch(() => {});
      const uninstall = path.join(installation, 'Uninstall DonoCraft.exe');
      await run(uninstall, ['/S'], { timeout: 120000 }).catch(() => {});
    } else {
      const listing = (await run('/bin/ps', ['-axo', 'pid=,command='])).stdout;
      const realExecutable = await fs.realpath(executable).catch(() => executable);
      for (const line of listing.split('\n')) {
        const match = line.trim().match(/^(\d+) (.*)$/);
        if (match && (match[2].startsWith(executable) || match[2].startsWith(realExecutable))) { try { process.kill(Number(match[1]), 'SIGTERM'); } catch {} }
      }
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

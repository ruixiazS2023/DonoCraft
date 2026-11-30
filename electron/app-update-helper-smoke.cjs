// Verify installer startup/quit handshake without running a real installer.
const { app } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const cp = require('node:child_process');
const { prepareUpdate } = require('./app-update-install.cjs');
const root = process.env.DONOCRAFT_DESKTOP_SMOKE_ROOT;
if (!root || process.platform !== 'win32') throw Error('需要隔离 Windows Electron 执行器');
app.setPath('userData', path.join(root, 'profile'));
const children = [];
const original = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function (options) {
  const result = original.call(this, options); children.push(this); return result;
};
app.whenReady().then(async () => {
  const cache = path.join(root, 'updates'), evidence = path.resolve(__dirname, '../test-results/update-helper');
  let exitCode = 0;
  let helperPid;
  try {
    await fs.mkdir(cache, { recursive: true }); await fs.mkdir(evidence, { recursive: true });
    const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    for (const detached of [false, true]) {
      const marker = path.join(root, `probe-${detached}`);
      const source = "[IO.File]::WriteAllText($env:DONOCRAFT_HELPER_PROBE, 'ok'); Write-Output 'probe-ok'";
      const probe = cp.spawn(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(source, 'utf16le').toString('base64')],
        { detached, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, DONOCRAFT_HELPER_PROBE: marker } });
      let stdout = '', stderr = '';
      probe.stdout.on('data', data => { stdout += data; }); probe.stderr.on('data', data => { stderr += data; });
      const result = await new Promise(resolve => {
        const timer = setTimeout(() => { probe.kill(); resolve({ timeout: true }); }, 10000);
        probe.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
        probe.once('error', error => { clearTimeout(timer); resolve({ error: error.message }); });
      });
      console.log('PowerShell primitive', JSON.stringify({ detached, ...result, stdout, stderr, marker: await fs.readFile(marker, 'utf8').catch(() => null) }));
    }
    const bytes = Buffer.from('fake installer, never executed'), file = path.join(root, 'DonoCraft-fixture.exe');
    await fs.writeFile(file, bytes);
    const context = await prepareUpdate({ file, version: '0.1.2', artifact: { format: 'exe', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } },
      { cacheDirectory: cache, userDataDirectory: app.getPath('userData') });
    helperPid = Number(await fs.readFile(context.ready, 'utf8'));
    if (!Number.isSafeInteger(helperPid) || helperPid <= 0) throw Error('安装器 PID 无效');
    if (process.env.DONOCRAFT_HELPER_SURVIVAL) {
      await fs.writeFile(path.join(root, 'helper-pid.json'), JSON.stringify({ pid: helperPid }));
    }
    console.log('Windows 安装器启动并写入 ready；未写 go，未执行假安装包');
  } catch (error) {
    const log = await fs.readFile(path.join(cache, 'install-helper.log'), 'utf8').catch(() => '无安装器日志');
    console.error(error.message, log);
    console.error('Child exits', JSON.stringify(children.map(child => ({ pid: child.pid, exitCode: child.exitCode, signalCode: child.signalCode }))));
    await fs.mkdir(evidence, { recursive: true }); await fs.writeFile(path.join(evidence, 'helper.log'), log);
    exitCode = 1;
  } finally {
    for (const child of children) { try { child.kill(); } catch {} }
    if (helperPid && !process.env.DONOCRAFT_HELPER_SURVIVAL) { try { process.kill(helperPid); } catch {} }
    app.exit(exitCode);
  }
});

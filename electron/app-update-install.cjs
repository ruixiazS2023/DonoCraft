const fs = require('node:fs/promises');
const { createReadStream, constants } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
// Electron's ASAR-aware fs treats app.asar as a virtual directory. Bundle removal must use native fs.
const nativeFs = process.versions.electron ? require('original-fs').promises : fs;

async function verifyFile(file, artifact) {
  const stat = await fs.lstat(file).catch(() => { throw Object.assign(new Error('更新包无法读取，请重新下载'), { code: 'UPDATE_PACKAGE_INVALID' }); });
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== artifact.sizeBytes) throw Object.assign(new Error('更新包已变化，请重新下载'), { code: 'UPDATE_PACKAGE_INVALID' });
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  if (hash.digest('hex') !== artifact.sha256) throw Object.assign(new Error('更新包已变化，请重新下载'), { code: 'UPDATE_PACKAGE_INVALID' });
}

// Called only with main-process-owned paths and signed artifact metadata.
async function prepareUpdate({ file, artifact, version }, { platform = process.platform, executable = process.execPath,
  resourcesPath = process.resourcesPath, cacheDirectory, parentPid = process.pid, userDataDirectory } = {}) {
  await verifyFile(file, artifact);
  const directory = await fs.mkdtemp(path.join(cacheDirectory, 'install-'));
  const go = path.join(directory, 'go'), ready = path.join(directory, 'ready');
  const result = path.join(cacheDirectory, 'install-result');
  let stagedDirectory;
  try {
    let command, args;
    if (platform === 'darwin' && artifact.format === 'zip') {
      const target = path.resolve(resourcesPath, '../..');
      if (!target.endsWith('.app') || target.startsWith('/Volumes/') || (await fs.lstat(target)).isSymbolicLink()) {
        throw new Error('请将 DonoCraft 安装到 Applications 后再更新');
      }
      await fs.access(path.dirname(target), constants.W_OK);
      const plist = path.join(target, 'Contents/Info.plist');
      const identity = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist]);
      if (identity.stdout.trim() !== 'com.donocraft.studio') throw new Error('当前应用标识不匹配');
      // Stage beside the target: the final replacement is an atomic rename on the same volume.
      stagedDirectory = await fs.mkdtemp(path.join(path.dirname(target), '.DonoCraft-update-'));
      const entries = await run('/usr/bin/unzip', ['-Z1', file], { maxBuffer: 8 * 1024 * 1024 });
      if (entries.stdout.split('\n').filter(Boolean).some(entry => entry.startsWith('/') || entry.split('/').includes('..'))) {
        throw new Error('更新包目录无效');
      }
      await run('/usr/bin/ditto', ['-x', '-k', file, stagedDirectory], { timeout: 120000 });
      const source = path.join(stagedDirectory, 'DonoCraft.app');
      if (!(await fs.lstat(source)).isDirectory() || (await fs.lstat(source)).isSymbolicLink()) throw new Error('更新包不包含应用');
      const newPlist = path.join(source, 'Contents/Info.plist');
      const id = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', newPlist]);
      const v = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', newPlist]);
      if (id.stdout.trim() !== 'com.donocraft.studio' || v.stdout.trim() !== version) throw new Error('更新应用标识或版本不匹配');
      await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', source], { timeout: 120000 });
      const script = path.join(directory, 'install.sh');
      await fs.copyFile(path.join(__dirname, 'update-install.sh'), script);
      const backup = path.join(stagedDirectory, 'previous.app');
      command = '/bin/sh'; args = [script, String(parentPid), source, target, backup, result, go, ready, userDataDirectory || ''];
    } else if (platform === 'win32' && artifact.format === 'exe') {
      const script = path.join(directory, 'install.ps1');
      const request = path.join(directory, 'request.json');
      await fs.copyFile(path.join(__dirname, 'update-install.ps1'), script);
      await fs.writeFile(request, JSON.stringify({ parentPid, file, sha256: artifact.sha256, executable, userDataDirectory,
        result, go, ready, target: path.dirname(executable) }), { mode: 0o600 });
      // EncodedCommand executes our fixed script; file paths are passed through an environment variable.
      const ps = await fs.readFile(script, 'utf8');
      const systemRoot = process.env.SystemRoot || 'C:\\Windows';
      const powershell = path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      // The detached dispatcher can run; direct detached PowerShell silently skips its script.
      // Only a system executable and base64 of our fixed script enter this command line.
      const launch = `start "" /min "${powershell}" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ${Buffer.from(ps, 'utf16le').toString('base64')}`;
      command = path.join(systemRoot, 'System32/cmd.exe');
      args = ['/d', '/s', '/c', `"${launch}"`];
      return await startHelper(command, args, { directory, result, go, ready, launcher: true, version, downloadDirectory: path.dirname(file) }, {
        ...process.env, DONOCRAFT_UPDATE_SCRIPT: script, DONOCRAFT_UPDATE_REQUEST: request,
      });
    } else throw new Error('当前平台不支持应用内安装');
    return await startHelper(command, args, { directory, result, go, ready, stagedDirectory, version, downloadDirectory: path.dirname(file) });
  } catch (error) {
    await fs.rm(directory, { recursive: true, force: true });
    if (stagedDirectory) await nativeFs.rm(stagedDirectory, { recursive: true, force: true, maxRetries: 5 });
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new Error('应用目录不可写，请将 DonoCraft 安装到当前用户可写的 Applications 目录');
    if (!/[\u4e00-\u9fff]/.test(error.message)) throw new Error('更新安装准备失败，请重新下载后重试');
    throw error;
  }
}

async function startHelper(command, args, context, env = process.env) {
  const log = await fs.open(path.join(path.dirname(context.result), 'install-helper.log'), 'w', 0o600);
  let child;
  try {
    child = spawn(command, args, { detached: true, windowsVerbatimArguments: !!context.launcher,
      stdio: ['ignore', log.fd, log.fd], windowsHide: true, env });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  } finally { await log.close(); }
  child.unref();
  try {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        await fs.access(context.ready);
        await fs.writeFile(path.join(path.dirname(context.result), 'install-context.json'), JSON.stringify(context), { mode: 0o600 });
        return context;
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (child.exitCode !== null && (!context.launcher || child.exitCode !== 0)) throw new Error('更新安装器无法启动');
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error('更新安装器启动超时');
  } catch (error) { child.kill(); throw error; }
}

function updateBlockReason({ requests = 0, queues = [], agents = [], media = [], references = [], exporters = [], workflows = [] }) {
  if (requests || queues.some(item => item.isBusy()) || agents.some(item => item.isBusy()) ||
      media.some(item => item.importing || item.active || item.list().some(row => ['queued', 'processing'].includes(row.status))) ||
      references.some(item => item.isImporting()) || exporters.some(item => item.status().status === 'running') ||
      workflows.some(item => item.isBusy())) {
    return '制作任务或文件操作仍在进行，请等待结束后再重启更新';
  }
  return null;
}
async function completeUpdate(version, cacheDirectory, resourcesPath = process.resourcesPath) {
  try {
    const record = path.join(cacheDirectory, 'install-context.json');
    const context = JSON.parse(await fs.readFile(record, 'utf8'));
    if (context.version !== version || await fs.readFile(path.join(cacheDirectory, 'install-result'), 'utf8') !== 'success') return;
    for (const [directory, prefix] of [[context.directory, 'install-'], [context.downloadDirectory, 'download-']]) {
      if (typeof directory !== 'string' || path.dirname(directory) !== cacheDirectory || !path.basename(directory).startsWith(prefix)) throw new Error('Invalid update cache');
      await fs.rm(directory, { recursive: true, force: true });
    }
    if (context.stagedDirectory && resourcesPath) {
      const expectedParent = await fs.realpath(path.resolve(resourcesPath, '../../..'));
      if (await fs.realpath(path.dirname(context.stagedDirectory)) !== expectedParent || !path.basename(context.stagedDirectory).startsWith('.DonoCraft-update-')) throw new Error('Invalid staging directory');
      await nativeFs.rm(context.stagedDirectory, { recursive: true, force: true, maxRetries: 5 });
    }
    await fs.rm(record, { force: true });
    await fs.rm(path.join(cacheDirectory, 'install-result'), { force: true });
    await fs.rm(path.join(cacheDirectory, 'cleanup-error.json'), { force: true });
    await fs.rm(path.join(cacheDirectory, 'install-helper.log'), { force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('更新安装缓存清理失败');
      await fs.writeFile(path.join(cacheDirectory, 'cleanup-error.json'), JSON.stringify({ message: error.message, code: error.code, resourcesPath })).catch(() => {});
    }
  }
}
module.exports = { prepareUpdate, verifyFile, updateBlockReason, completeUpdate };

const { _electron, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const asar = require('@electron/asar');
const sharp = require('sharp');
const { inspect } = require('./build-media-tools.cjs');
const { version } = require('../package.json');
const { desktopRelease } = require('../shared/desktop-release.cjs');
const release = desktopRelease();
const windows = process.platform === 'win32';
const tool = name => windows ? `${name}.exe` : name;

const projectRoot = path.resolve(__dirname, '..');
const results = path.join(projectRoot, 'test-results/package');
const digest = (data) => createHash('sha256').update(data).digest('hex');
function stage(message) {
  const line = `${new Date().toISOString()} ${message}`;
  console.log(line);
  require('node:fs').appendFileSync(path.join(results, 'progress.log'), line + '\n');
}
async function bounded(operation, label, timeout = 45000) {
  let timer;
  try { return await Promise.race([operation, new Promise((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${label}超时`)), timeout); })]); }
  finally { clearTimeout(timer); }
}
async function closeApplication(application) {
  try { await bounded(application.close(), '已打包应用正常退出', 15000); }
  catch (error) { application.process().kill('SIGKILL'); throw error; }
}
const cleanEnvironment = windows ? {
  SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, COMSPEC: process.env.COMSPEC,
  PATH: `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}`,
  TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: process.env.USERPROFILE,
  APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA,
} : { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: os.tmpdir(), LANG: 'en_US.UTF-8' };

async function installWindows(artifact, install) {
  const timer = setTimeout(() => {
    const files = require('node:fs').existsSync(install) ? require('node:fs').readdirSync(install) : [];
    stage(`NSIS仍在执行，安装目录顶层文件：${JSON.stringify(files)}`);
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "Get-Process | Where-Object { $_.ProcessName -match 'DonoCraft|powershell|cmd' } | Select-Object Id,ProcessName,MainWindowTitle,CPU | ConvertTo-Json -Compress"],
    { timeout: 15000 }, (error, stdout) => stage(`NSIS进程诊断：${error?.message || stdout.trim()}`));
  }, 60000);
  try {
    // NSIS uses the OS shell, PowerShell and user identity. Only the installed app
    // and its media tools should run with the restricted dependency-check environment.
    await promisify(execFile)(artifact, ['/S', '/currentuser', `/D=${install}`], { timeout: 120000 });
  } finally { clearTimeout(timer); }
}

async function extract(artifact, destination) {
  if (windows && artifact.endsWith('.exe')) {
    const install = path.join(destination, 'installed');
    // NSIS /D must be last and must not contain extra quotes.
    stage('静默安装 NSIS');
    await installWindows(artifact, install);
    await fs.access(path.join(install, 'DonoCraft.exe'));
    await fs.access(path.join(install, 'Uninstall DonoCraft.exe'));
    return install;
  }
  if (artifact.endsWith('.zip')) {
    stage('解压 ZIP');
    if (windows) execFileSync('tar.exe', ['-xf', artifact, '-C', destination], { env: cleanEnvironment, timeout: 120000 });
    else execFileSync('/usr/bin/ditto', ['-x', '-k', artifact, destination], { timeout: 120000 });
  } else if (artifact.endsWith('.dmg')) {
    const mount = path.join(destination, 'mount');
    await fs.mkdir(mount);
    stage('挂载 DMG');
    execFileSync('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, artifact], { stdio: 'inherit', timeout: 90000 });
    try {
      assert.equal(await fs.readlink(path.join(mount, 'Applications')), '/Applications');
      stage('复制 DMG 应用');
      execFileSync('/usr/bin/ditto', [path.join(mount, 'DonoCraft.app'), path.join(destination, 'DonoCraft.app')], { timeout: 120000 });
    } finally {
      stage('卸载 DMG');
      execFileSync('/usr/bin/hdiutil', ['detach', mount], { stdio: 'inherit', timeout: 60000 });
    }
  } else throw new Error('不支持的安装包格式');
  return windows ? destination : path.join(destination, 'DonoCraft.app');
}

async function verifyArchive(appPath) {
  stage('核对签名、打包白名单、原生依赖和媒体工具');
  if (!windows) execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'pipe', timeout: 120000 });
  const resources = windows ? path.join(appPath, 'resources') : path.join(appPath, 'Contents/Resources');
  const archive = path.join(resources, 'app.asar');
  const files = asar.listPackage(archive).map(file => file.replace(/\\/g, '/'));
  const allowedRoots = new Set(['electron', 'shared', 'packaging', 'media-api', 'out', 'node_modules', 'package.json']);
  assert.ok(files.every((file) => allowedRoots.has(file.split('/')[1])), 'only runtime roots are packaged');
  assert.ok(files.filter(file => file.startsWith('/packaging/')).every(file => ['/packaging/update-config.json', '/packaging/update-public-key.pem'].includes(file)), 'only public update config and verification key are packaged');
  assert.ok(files.filter(file => file.startsWith('/media-api/')).every(file => /^\/media-api\/(r2-storage-adapter|storage-adapter|storage-adapter-factory)\.cjs$/.test(file)), 'only storage adapters are packaged');
  assert.ok(files.filter(file => file.startsWith('/shared/')).every(file => (/^\/shared\/[^/]+\.cjs$/.test(file) || ['/shared/ui-english.json', '/shared/community.json'].includes(file))), 'shared contains only runtime modules and public UI/community data');
  assert.deepEqual(JSON.parse(asar.extractFile(archive, 'shared/community.json').toString()), require('../shared/community.json'), 'packaged feedback group matches the public source');
  assert.ok(!files.some((file) => /\/electron\/[^/]*smoke[^/]*\.cjs$|\.test\.cjs$|\/\.env(?:\.|$)|\.map$/.test(file)), 'no test fixtures, bootstrap scripts, environments or source maps');
  assert.ok(!files.some(file => /(?:trial-license|license-service|license-config|license-public-key)/.test(file) || file.includes('signing-private-key') || file.endsWith('/admin.json')), 'no server, owner credentials or signing keys in application');
  for (const dependency of ['next', 'react', 'react-dom', 'typescript', 'electron', '@playwright/test', 'ali-oss']) {
    assert.ok(!files.some((file) => file === `/node_modules/${dependency}`), `${dependency} is build-only`);
  }
  for (const expected of [
    '/shared/desktop-write-policy.cjs', '/media-api/storage-adapter-factory.cjs', '/media-api/r2-storage-adapter.cjs', '/media-api/storage-adapter.cjs', '/electron/main.cjs', '/electron/preload.cjs', '/electron/app-updates.cjs', '/electron/app-update-install.cjs',
    '/electron/update-install.sh', '/electron/update-install.ps1', '/shared/update-signature.cjs', '/packaging/update-public-key.pem',
    '/shared/release-manifest.cjs', '/shared/public-https-url.cjs', '/packaging/update-config.json', '/node_modules/semver/package.json',
    '/electron/prompts/index.cjs', '/electron/prompts/agent.cjs', '/electron/prompts/context.cjs',
    '/electron/prompts/memory.cjs', '/electron/prompts/specialists.cjs', '/electron/prompts/tools.cjs',
    '/out/index.html', '/out/agent.html', '/node_modules/@openai/agents/package.json',
  ]) {
    assert.ok(files.includes(expected), `${expected} is included`);
  }
  assert.deepEqual(files.filter((file) => /\/better-sqlite3\/prebuilds\/.+\.node$/.test(file)), [`/node_modules/better-sqlite3/prebuilds/${release.native}`]);
  await fs.access(path.join(resources, `app.asar.unpacked/node_modules/better-sqlite3/prebuilds/${release.native}`));
  const manifest = JSON.parse(await fs.readFile(path.join(resources, 'media/manifest.json'), 'utf8'));
  for (const name of ['ffmpeg', 'ffprobe']) inspect(path.join(resources, 'media', tool(name)));
  for (const source of Object.values(manifest.sources)) {
    assert.equal(digest(await fs.readFile(path.join(resources, 'media-sources', source.archive))), source.sha256);
  }
  await fs.access(path.join(resources, 'media/COPYING.GPLv2'));
  await fs.access(path.join(resources, 'THIRD_PARTY_NOTICES.md'));
  await fs.access(path.join(resources, 'licenses/Electron-LICENSE'));
  await fs.access(path.join(resources, 'licenses/LICENSES.chromium.html'));
  for (const license of ['react/LICENSE', 'react-dom/LICENSE', 'next/license.md', '@xyflow/react/LICENSE', 'lucide-react/LICENSE']) {
    await fs.access(path.join(resources, 'licenses/javascript', license));
  }
  return resources;
}

async function verifyApplication(appPath, temp, label) {
  const profile = path.join(temp, 'profile');
  const documents = path.join(temp, 'Documents');
  await fs.mkdir(documents);
  const resources = await verifyArchive(appPath);
  stage('生成媒体验收文件');
  const fixture = path.join(temp, '安装验收.mp4');
  execFileSync(path.join(resources, 'media', tool('ffmpeg')), [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100', '-t', '2',
    '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-c:a', 'aac', fixture,
  ], { cwd: temp, env: cleanEnvironment, stdio: 'pipe', timeout: 60000 });
  const launch = () => _electron.launch({
    executablePath: windows ? path.join(appPath, 'DonoCraft.exe') : path.join(appPath, 'Contents/MacOS/DonoCraft'),
    // The isolated smoke profile contains no real credentials; avoid unattended macOS Keychain dialogs.
    args: [`--user-data-dir=${profile}`, '--no-proxy-server', `--host-resolver-rules=MAP * ~NOTFOUND`, ...(!windows ? ['--use-mock-keychain'] : [])], cwd: temp, env: cleanEnvironment, timeout: 60000,
  });
  let application;
  let page;
  let failure;
  const errors = [];
  let projectId;
  let shotId;
  let mediaId;
  // Seed only isolated historical data before launch.
  const store = require('../electron/project-store.cjs');
  const projectFixture = await store.initializeProject(path.join(documents, 'DonoCraftProjects', '安装验收项目'));
  const shotFixture = store.createShot(projectFixture, { title: '安装后保存的镜头' });
  store.writeDraft(projectFixture, { version: 1, script: '安装包持久化验收', fileName: '测试剧本', showSample: false, step: 'script', selectedShot: 'S01', generation: 'idle', brief: null });
  const workspaceStore = require('../electron/workspace-store.cjs');
  const savedWorkspace = workspaceStore.readWorkspace(projectFixture);
  workspaceStore.saveWorkspace(projectFixture, { ...savedWorkspace, script: '安装包持久化验收', currentCut: [shotFixture.id] }, savedWorkspace);
  const mediaFixture = new (require('../electron/media-library.cjs').MediaLibrary)(projectFixture);
  const artifact = await mediaFixture.registerArtifact(fixture, { shotId: shotFixture.id, sourceType: 'imported' });
  await expect.poll(() => mediaFixture.list().find(item => item.artifact_id === artifact.id)?.status, { timeout: 60000 }).toBe('ready');
  mediaFixture.selectArtifact(artifact.id); mediaFixture.stop();
  new (require('../electron/recent-projects.cjs').RecentProjects)(path.join(profile, 'recent-projects.json')).remember(projectFixture);
  try {
    stage('独立启动已打包应用');
    application = await launch();
    page = await application.firstWindow();
    page.on('pageerror', (error) => errors.push(error.message));
    const state = await application.evaluate(({ app }) => ({ packaged: app.isPackaged, profile: app.getPath('userData'), appPath: app.getAppPath() }));
    assert.equal(state.packaged, true);
    assert.equal(path.resolve(state.profile), profile);
    assert.equal(state.appPath, path.join(resources, 'app.asar'));
    await page.waitForFunction(() => Boolean(window.donocraftDesktop));
    const bridge = (method, ...args) => bounded(page.evaluate(({ method, args }) => window.donocraftDesktop[method](...args), { method, args }), method);
    await bridge('copyFeedbackGroup');
    assert.equal(await application.evaluate(({ clipboard }) => clipboard.readText()), require('../shared/community.json').qqGroup, 'packaged app can copy the feedback group on first launch');
    const settings = await bridge('getProviderSettings');
    assert.equal(settings.configured, false, 'fresh installation has no configured services');
    for (const kind of ['agent', 'image', 'video', 'audio']) assert.equal(settings[kind].hasApiKey, false, 'no developer API keys');
    await page.getByRole('button', { name: '全局设置', exact: true }).click();
    const settingsDialog = page.getByRole('dialog', { name: '全局设置', exact: true });
    await expect(settingsDialog.getByRole('tab', { name: '试用授权', exact: true })).toHaveCount(0);
    await settingsDialog.getByRole('tab', { name: '模型服务', exact: true }).click();
    await expect(settingsDialog.locator('.model-provider-card')).toHaveCount(3);
    await expect(settingsDialog.locator('.model-provider-card').filter({ hasText: /本地演示|demo-v1/ })).toHaveCount(0);
    await settingsDialog.getByRole('button', { name: '关闭设置', exact: true }).click();
    assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.process]), ['undefined', 'undefined']);
    await application.evaluate(({ app, dialog }, { documents, fixture, projectPath }) => {
      app.setPath('documents', documents);
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: projectPath });
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
      dialog.showMessageBox = async (_window, options) => { throw new Error(`${options.title}: ${options.message}`); };
    }, { documents, fixture, projectPath: path.join(documents, 'DonoCraftProjects', '安装验收项目') });
    stage('离线首启可新建项目，历史项目可制作并导出');
    const newProjectPath = path.join(documents, 'DonoCraftProjects', '离线新建项目');
    await application.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, newProjectPath);
    const createdProject = await bridge('createProject');
    assert.equal(path.resolve(createdProject.rootPath), newProjectPath);
    await bridge('openRecentProject', projectFixture.id);
    const project = await bridge('getActiveProject');
    assert.ok(project?.sessionId);
    assert.equal(project.id, projectFixture.id);
    projectId = project.id; shotId = shotFixture.id; mediaId = mediaFixture.list().find(item => item.artifact_id === artifact.id).id;
    assert.ok((await bridge('createShot', project.sessionId, { title: '离线新建镜头' })).id);
    const exportPath = path.join(temp, '已有成果-交付.json');
    await application.evaluate(({ dialog }, exportPath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportPath }); }, exportPath);
    const exported = await bridge('exportShotDelivery', project.sessionId, shotId);
    assert.ok(exported.artifactCount > 0); await fs.access(exportPath);
    const media = (await bridge('listMedia', project.sessionId)).items.find(item => item.id === mediaId);
    const probe = JSON.parse(execFileSync(path.join(resources, 'media', tool('ffprobe')), ['-v', 'error', '-show_streams', '-of', 'json', path.join(project.rootPath, media.proxy_path)], { encoding: 'utf8', env: cleanEnvironment }));
    assert.ok(probe.streams.some((stream) => stream.codec_name === 'h264'));
    assert.ok(probe.streams.some((stream) => stream.codec_name === 'aac'));
    stage('检查页面与视频播放');
    for (const route of ['/', '/agent', '/projects', '/overview']) {
      await page.goto(`donocraft://app${route}`);
      await page.waitForFunction(() => Boolean(window.donocraftDesktop) && document.body.innerText.length > 20);
    }
    for (const bounds of [{ width: 980, height: 680 }, { width: 1440, height: 920 }]) {
      await application.evaluate(({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0].setBounds(bounds), bounds);
      await page.goto('donocraft://app/agent');
      await page.getByRole('navigation', { name: '创作快捷入口', exact: true }).getByRole('button', { name: '分镜板', exact: true }).click();
      await expect(page.getByRole('region', { name: '分镜板', exact: true }).getByText('安装后保存的镜头', { exact: true })).toBeVisible();
      await page.getByRole('button', { name: '打开制作 S01', exact: true }).click();
      await page.getByRole('button', { name: '预览 安装验收.mp4', exact: true }).click();
      await expect(page.locator('.workbench').getByRole('alert')).toHaveCount(0);
      assert.equal((await bridge('readWorkspace', project.sessionId)).script, '安装包持久化验收');
      const video = page.locator('.take-preview video');
      await expect.poll(() => video.evaluate((element) => element.readyState >= 2 && element.videoWidth > 0)).toBe(true);
      // The media protocol is intentionally cross-origin; inspect rendered pixels without weakening CORS.
      const pixels = await sharp(await video.screenshot()).resize(32, 18).removeAlpha().raw().toBuffer();
      const colors = new Set();
      for (let index = 0; index < pixels.length; index += 3) colors.add(pixels.subarray(index, index + 3).toString('hex'));
      assert.ok(colors.size > 50, 'decoded video has nonblank varied pixels');
      await video.evaluate((element) => { element.muted = true; return element.play(); });
      await expect.poll(() => video.evaluate((element) => element.currentTime > 0.1)).toBe(true);
      await page.screenshot({ path: path.join(results, `${label}-studio-${bounds.width}.png`) });
    }
    assert.deepEqual(errors, []);
    stage('关闭并重开应用，检查项目恢复');
    await closeApplication(application);
    application = null;
    application = await launch();
    const reopened = await application.firstWindow();
    await reopened.waitForFunction(() => Boolean(window.donocraftDesktop));
    const persisted = await reopened.evaluate(async () => {
      const bridge = window.donocraftDesktop;
      const project = await bridge.getActiveProject();
      return { project, shots: await bridge.listShots(project.sessionId), draft: bridge.readDraft(project.sessionId), media: await bridge.listMedia(project.sessionId) };
    });
    assert.equal(persisted.project.id, projectId);
    assert.ok(persisted.shots.some((shot) => shot.id === shotId));
    assert.equal(persisted.draft.script, '安装包持久化验收');
    assert.equal(persisted.media.items.find((item) => item.id === mediaId)?.status, 'ready');
    return {
      packaged: true,
      archive: 'allowlist verified',
      sqlite: 'isolated historical fixture open/reopen passed',
      offline: 'first launch can create a project and edit, play and export existing work',
      media: 'bundled H.264/AAC transcode, decoded pixels and playback passed',
      routes: 9,
      desktopWindows: ['980×680', '1440×920'],
      rendererErrors: errors,
      signature: release.signature,
    };
  } catch (error) {
    failure = error;
    if (page) {
      await page.screenshot({ path: path.join(results, `${label}-failure.png`) }).catch(() => {});
      const layout = await page.evaluate(() => ({
        viewport: { width: innerWidth, height: innerHeight },
        alerts: [...document.querySelectorAll('[role="alert"]')].map(element => ({ tag: element.tagName, className: element.className, text: element.textContent })),
        panels: [...document.querySelectorAll('.resource-panel, .shot-directory, .shot-directory > button, .production-toolbar')].map(element => {
          const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
          return { className: element.className, rect: rect.toJSON(), overflow: style.overflow, flexShrink: style.flexShrink };
        }),
      })).catch(() => null);
      await fs.writeFile(path.join(results, `${label}-failure-layout.json`), JSON.stringify(layout, null, 2) + '\n');
    }
    stage(`应用实物验收失败：${error.stack || error.message}`);
    throw error;
  } finally {
    if (application) {
      try { await closeApplication(application); }
      catch (error) { stage(`应用退出失败：${error.message}`); if (!failure) throw error; }
    }
  }
}

async function main() {
  await fs.mkdir(results, { recursive: true });
  const artifacts = process.argv.slice(2).length ? process.argv.slice(2) : release.formats.map(format => `dist/DonoCraft-${version}-${release.id}.${format}`);
  for (const input of artifacts) {
    const artifact = path.resolve(input);
    await fs.access(artifact);
    const label = path.extname(artifact).slice(1);
    const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-package-smoke-')));
    try {
      console.log(`拆包并验收 ${path.basename(artifact)}`);
      stage(`开始 ${label} 实物验收`);
      const appPath = await extract(artifact, temp);
      stage(`${label} 提取完成`);
      const report = await verifyApplication(appPath, temp, label);
      await fs.writeFile(path.join(results, `${label}-report.json`), JSON.stringify({ artifact: path.basename(artifact), sha256: digest(await fs.readFile(artifact)), ...report }, null, 2) + '\n');
      console.log(`${label}: 安装包检查、页面、项目重启恢复、媒体处理通过`);
    } finally {
      if (windows && label === 'exe') {
        const uninstaller = path.join(temp, 'installed', 'Uninstall DonoCraft.exe');
        if (await fs.access(uninstaller).then(() => true, () => false)) {
          execFileSync(uninstaller, ['/S', '/currentuser', `_?=${path.dirname(uninstaller)}`], { timeout: 120000 });
          for (let attempt = 0; attempt < 40 && await fs.access(path.join(temp, 'installed/DonoCraft.exe')).then(() => true, () => false); attempt++) {
            await new Promise(resolve => setTimeout(resolve, 250));
          }
          assert.equal(await fs.access(path.join(temp, 'installed/DonoCraft.exe')).then(() => true, () => false), false, 'silent uninstall removes the application');
        }
      }
      stage(`${label} 清理验收目录`);
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

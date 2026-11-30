const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const sources = require('../packaging/media-sources.json');

const root = path.resolve(__dirname, '..');
const cache = path.join(root, 'build/media-sources');
const output = path.join(root, 'build/media');
const hash = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const recipeHash = createHash('sha256').update(fs.readFileSync(__filename))
  .update(JSON.stringify(sources)).digest('hex');

function inspect(file) {
  const version = execFileSync(file, ['-version'], { encoding: 'utf8' });
  if (version.includes('--enable-nonfree')) throw new Error('拒绝打包 nonfree 媒体工具');
  if (process.platform === 'win32') {
    const binary = fs.readFileSync(file);
    const pe = binary.readUInt32LE(0x3c);
    if (binary.toString('ascii', 0, 2) !== 'MZ' || binary.readUInt32LE(pe) !== 0x4550 || binary.readUInt16LE(pe + 4) !== 0x8664) throw new Error('媒体工具必须是 Windows x64 PE');
    // objdump lives in the trusted MSYS2 toolchain; runtime smoke also runs without MSYS2 in PATH.
    const dump = execFileSync(process.env.DONOCRAFT_OBJDUMP || 'C:\\msys64\\mingw64\\bin\\objdump.exe', ['-p', file], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 30000 });
    const dependencies = [...dump.matchAll(/DLL Name:\s*(\S+)/g)].map(match => match[1].toLowerCase());
    const system = /^(?:kernel32|advapi32|avrt|bcrypt|crypt32|gdi32|msvcrt|ole32|oleaut32|psapi|secur32|shell32|shlwapi|user32|winmm|ws2_32|ntdll|ucrtbase)\.dll$|^api-ms-win-[a-z0-9-]+\.dll$/;
    const unexpected = dependencies.filter(name => !system.test(name));
    if (!dependencies.length || unexpected.length) throw new Error(`媒体工具依赖非系统 DLL：${unexpected.join(', ') || '未识别到依赖'}`);
    return { sha256: hash(file), version, dependencies, minimumSystem: 'Windows 10' };
  }
  const linkage = execFileSync('/usr/bin/otool', ['-L', file], { encoding: 'utf8' });
  const dependencies = linkage.trim().split('\n').slice(1).map((line) => line.trim().split(' (')[0]);
  if (dependencies.some((name) => !name.startsWith('/usr/lib/') && !name.startsWith('/System/Library/'))) {
    throw new Error('媒体工具依赖非系统动态库');
  }
  if (!execFileSync('/usr/bin/file', [file], { encoding: 'utf8' }).includes('arm64')) throw new Error('媒体架构不匹配');
  const buildInfo = execFileSync('/usr/bin/xcrun', ['vtool', '-show-build', file], { encoding: 'utf8' });
  const minimumSystem = buildInfo.match(/minos\s+(\d+(?:\.\d+)?)/)?.[1];
  if (!minimumSystem || Number(minimumSystem) > 13) throw new Error('媒体工具的最低系统版本超过 macOS 13');
  return { sha256: hash(file), version, dependencies, minimumSystem };
}

function main() {
  if (process.platform === 'win32' && process.arch === 'x64') {
    fs.mkdirSync(output, { recursive: true });
    const tools = Object.fromEntries(['ffmpeg', 'ffprobe'].map(name => [name, inspect(path.join(output, `${name}.exe`))]));
    for (const source of Object.values(sources)) if (hash(path.join(cache, source.archive)) !== source.sha256) throw new Error('源码校验失败');
    fs.writeFileSync(path.join(output, 'manifest.json'), JSON.stringify({ recipeHash, platform: process.platform, arch: process.arch, sources, tools }, null, 2) + '\n');
    console.log('Windows FFmpeg / ffprobe 构建及 PE/DLL 检查通过');
    return;
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('媒体构建仅支持 macOS ARM64 或 Windows x64');
  fs.mkdirSync(cache, { recursive: true });
  fs.mkdirSync(output, { recursive: true });
  for (const source of Object.values(sources)) {
    const archive = path.join(cache, source.archive);
    if (!fs.existsSync(archive)) execFileSync('/usr/bin/curl', ['--fail', '--location', '--retry', '2', '--max-time', '300', source.url, '--output', archive], { stdio: 'inherit' });
    if (hash(archive) !== source.sha256) throw new Error(`源码校验失败：${source.archive}；请移走损坏文件后重试`);
  }
  const manifestPath = path.join(output, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    const previous = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (previous.recipeHash === recipeHash && ['ffmpeg', 'ffprobe'].every((name) =>
      fs.existsSync(path.join(output, name)) && hash(path.join(output, name)) === previous.tools[name].sha256)) {
      console.log('复用已校验的媒体工具');
      return;
    }
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-media-build-'));
  const logPath = path.join(root, 'build/media-build.log');
  const log = fs.openSync(logPath, 'w');
  const buildEnv = { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' };
  const run = (command, args, cwd, env = buildEnv) => execFileSync(command, args, { cwd, env, stdio: ['ignore', log, log] });
  console.log(`从源码编译媒体工具，日志：${logPath}`);
  try {
    for (const [name, source] of Object.entries(sources)) {
      fs.mkdirSync(path.join(temp, name));
      run('/usr/bin/tar', ['-xf', path.join(cache, source.archive), '--strip-components=1', '-C', path.join(temp, name)], temp);
    }
    const prefix = path.join(temp, 'prefix');
    const jobs = String(Math.min(8, os.availableParallelism()));
    run('./configure', [`--prefix=${prefix}`, '--enable-static', '--enable-pic', '--disable-cli', '--disable-opencl'], path.join(temp, 'x264'));
    run('/usr/bin/make', ['-j', jobs], path.join(temp, 'x264'));
    run('/usr/bin/make', ['install'], path.join(temp, 'x264'));
    run('./configure', [
      `--prefix=${prefix}`, `--extra-cflags=-I${prefix}/include`, `--extra-ldflags=-L${prefix}/lib`,
      '--arch=arm64', '--enable-gpl', '--enable-libx264', '--enable-static', '--disable-shared',
      '--disable-autodetect', '--enable-zlib', '--disable-debug', '--disable-doc', '--disable-ffplay', '--disable-network',
      '--disable-encoders', '--enable-encoder=libx264,aac,png,mjpeg', '--disable-outdevs',
    ], path.join(temp, 'ffmpeg'), { ...buildEnv, PKG_CONFIG_PATH: path.join(prefix, 'lib/pkgconfig') });
    run('/usr/bin/make', ['-j', jobs], path.join(temp, 'ffmpeg'));
    for (const name of ['ffmpeg', 'ffprobe']) {
      fs.copyFileSync(path.join(temp, 'ffmpeg', name), path.join(output, name));
      fs.chmodSync(path.join(output, name), 0o755);
    }
    const tools = Object.fromEntries(['ffmpeg', 'ffprobe'].map((name) => [name, inspect(path.join(output, name))]));
    fs.copyFileSync(path.join(temp, 'ffmpeg/COPYING.GPLv2'), path.join(output, 'COPYING.GPLv2'));
    fs.copyFileSync(path.join(temp, 'ffmpeg/LICENSE.md'), path.join(output, 'FFmpeg-LICENSE.md'));
    fs.copyFileSync(path.join(temp, 'x264/COPYING'), path.join(output, 'x264-COPYING'));
    fs.writeFileSync(manifestPath, JSON.stringify({ recipeHash, platform: process.platform, arch: process.arch, sources, tools }, null, 2) + '\n');
    console.log('FFmpeg / ffprobe 构建及动态依赖检查通过');
  } finally {
    fs.closeSync(log);
    // Only remove the private build directory created above, never a caller-provided path.
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

if (require.main === module) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { inspect };

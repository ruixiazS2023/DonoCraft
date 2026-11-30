const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { build, Platform, Arch } = require('electron-builder');
const { inspect } = require('./build-media-tools.cjs');
const config = require('../packaging/electron-builder.cjs');
const sharp = require('sharp');
const { desktopRelease } = require('../shared/desktop-release.cjs');

async function main() {
  const release = desktopRelease();
  const windows = process.platform === 'win32';
  const root = path.resolve(__dirname, '..');
  process.chdir(root);
  for (const name of ['ffmpeg', 'ffprobe']) inspect(path.join(root, 'build/media', windows ? `${name}.exe` : name));
  if (!fs.existsSync('out/index.html')) throw new Error('缺少静态导出，请先执行 npm run build');
  if (windows) {
    const png = await sharp('logo.png').resize(256, 256).png().toBuffer();
    const header = Buffer.alloc(22);
    header.writeUInt16LE(1, 2); header.writeUInt16LE(1, 4);
    header.writeUInt16LE(1, 10); header.writeUInt16LE(32, 12);
    header.writeUInt32LE(png.length, 14); header.writeUInt32LE(22, 18);
    fs.writeFileSync('build/DonoCraft.ico', Buffer.concat([header, png]));
  } else {
    const iconset = path.join(root, 'build/DonoCraft.iconset');
    fs.mkdirSync(iconset, { recursive: true });
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        execFileSync('/usr/bin/sips', ['-z', String(size * scale), String(size * scale), 'logo.png', '--out', path.join(iconset, `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`)], { stdio: 'ignore' });
      }
    }
    execFileSync('/usr/bin/iconutil', ['-c', 'icns', iconset, '-o', 'build/DonoCraft.icns']);
  }
  // Electron 44 no longer installs its runtime during npm ci; packaging also needs its license files.
  execFileSync(process.execPath, [require.resolve('electron/install.js')], { stdio: 'inherit' });
  for (const name of ['LICENSE', 'LICENSES.chromium.html']) fs.accessSync(path.join(root, 'node_modules/electron/dist', name));
  const artifacts = await build({ config, targets: windows ? Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64) : Platform.MAC.createTarget(['dmg', 'zip'], Arch.arm64), publish: 'never' });
  const checksums = artifacts.filter((file) => release.formats.includes(path.extname(file).slice(1))).map((file) =>
    `${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}  ${path.basename(file)}`);
  fs.writeFileSync('dist/SHA256SUMS.txt', checksums.join('\n') + '\n');
  console.log('安装包和 SHA256SUMS.txt 已生成于 dist/');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });

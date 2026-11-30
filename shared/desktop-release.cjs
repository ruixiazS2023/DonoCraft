function desktopRelease(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin' && arch === 'arm64') return { id: 'mac-arm64', formats: ['dmg', 'zip'], signature: 'ad-hoc; not notarized', native: 'darwin-arm64.node' };
  if (platform === 'win32' && arch === 'x64') return { id: 'windows-x64', formats: ['exe', 'zip'], signature: 'unsigned', native: 'win32-x64.node' };
  throw new Error('仅支持 macOS ARM64 和 Windows x64 发布');
}
module.exports = { desktopRelease };

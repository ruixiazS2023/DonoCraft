// Runtime-only compatibility package; production media binaries/installers still use package-desktop.cjs.
const { build, Platform, Arch } = require('electron-builder');
const config = require('../packaging/electron-builder.cjs');
const windows = process.platform === 'win32';
config.directories = { ...config.directories, output: 'dist/host-preview' };
config.extraResources = config.extraResources.filter(item => !item.to.startsWith('media'));
config.mac = { ...config.mac, icon: undefined, identity: null, binaries: [] };
config.win = { ...config.win, icon: undefined };
if (!windows && process.arch === 'x64') {
  config.files = config.files.map(item => item.replace('darwin-x64', 'darwin-arm64'));
  config.asarUnpack = ['node_modules/better-sqlite3/prebuilds/darwin-x64.node'];
}
build({ config, targets: windows ? Platform.WINDOWS.createTarget('dir', Arch.x64) : Platform.MAC.createTarget('dir', Arch[process.arch]), publish: 'never' })
  .catch(error => { console.error(error); process.exitCode = 1; });

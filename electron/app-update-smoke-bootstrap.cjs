// Isolated update fixture: signs its own manifest, streams bytes, never installs a real app.
const path = require('node:path');
const { createHash, generateKeyPairSync } = require('node:crypto');
const { app, shell } = require('electron');
const { signRelease } = require('../shared/update-signature.cjs');
const root = process.env.DONOCRAFT_UPDATE_SMOKE_ROOT;
if (!root) throw new Error('DONOCRAFT_UPDATE_SMOKE_ROOT is required');
app.setPath('userData', path.join(root, 'profile'));
const { AppUpdates } = require('./app-updates.cjs');
const base = 'https://downloads.example.com/donocraft/';
const platform = process.platform === 'win32' ? 'windows-x64' : 'mac-arm64';
const format = process.platform === 'win32' ? 'exe' : 'zip';
const bytes = Buffer.alloc(1048576, 42);
const keys = generateKeyPairSync('ed25519');
const signingPublicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
const opened = [], installed = [];
shell.openExternal = async url => { opened.push(url); };
globalThis.updateSmokeOpened = opened;
globalThis.updateSmokeInstalled = installed;
require.cache[require.resolve('./app-updates.cjs')].exports.AppUpdates = class extends AppUpdates {
  constructor(options) {
    let now = Date.now();
    const release = () => {
      const version = process.env.DONOCRAFT_UPDATE_SMOKE_CURRENT ? '0.1.0' : '0.2.0';
      return { schemaVersion: 1, version, publishedAt: '2026-10-10T00:00:00Z', notes: ['修复制作体验', '<script>不能执行</script>'],
        artifacts: [{ platform, format, url: `${base}releases/${version}/DonoCraft-${version}-${platform}.${format}`,
          fileName: `DonoCraft-${version}-${platform}.${format}`, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }] };
    };
    super({ ...options, version: '0.1.0', manifestUrl: base + 'release.json', now: () => (now += 61000), signingPublicKey,
      installer: data => { if (globalThis.updateSmokeBlocked) throw Error('制作任务仍在进行，请等待结束后再重启更新'); installed.push(data.version); },
      fetchImpl: async (url, { signal }) => {
        if (process.env.DONOCRAFT_UPDATE_SMOKE_ERROR) throw Error('fixture offline');
        if (url.endsWith('/release.json')) return Response.json(release());
        if (url.endsWith('/release.sig')) return new Response(signRelease(release(), keys.privateKey, signingPublicKey));
        let offset = 0;
        return new Response(new ReadableStream({
          async pull(controller) {
            await new Promise(resolve => setTimeout(resolve, 50));
            if (signal.aborted) { controller.error(Error('cancelled')); return; }
            if (offset >= bytes.length) { controller.close(); return; }
            const chunk = bytes.subarray(offset, offset + 32768); offset += chunk.length;
            controller.enqueue(process.env.DONOCRAFT_UPDATE_SMOKE_CORRUPT ? Buffer.alloc(chunk.length) : chunk);
          },
        }));
      },
    });
    globalThis.updateSmokeService = this;
  }
};
require('./main.cjs');

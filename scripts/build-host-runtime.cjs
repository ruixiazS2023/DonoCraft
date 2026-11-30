const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { build } = require('esbuild');

async function buildHostRuntime(root = path.resolve(__dirname, '..')) {
  for (const name of ['cordis', 'cosmokit']) {
    const upstream = JSON.parse(fs.readFileSync(path.join(root, 'vendor', name, 'upstream.json')));
    for (const file of upstream.files) {
      // Package identity is local; the imported implementation and license stay byte-for-byte upstream.
      if (file.path.endsWith('/package.json')) continue;
      const actual = createHash('sha256').update(fs.readFileSync(path.join(root, file.path))).digest('hex');
      if (actual !== file.sha256) throw new Error(`框架源码与记录不一致：${file.path}`);
    }
  }
  const result = await build({
    absWorkingDir: root,
    entryPoints: ['vendor/cordis/src/index.ts'],
    outfile: 'electron/host-runtime/generated/cordis.mjs',
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    alias: { '@deepseek-ai/cosmokit': path.join(root, 'vendor/cosmokit/src/index.ts') },
    tsconfig: path.join(root, 'vendor/tsconfig.json'),
    metafile: true, legalComments: 'inline',
    banner: { js: '// DonoCraft local Cordis 4.1.0; MIT, copyright Shigma. See packaged licenses.' },
  });
  const external = Object.values(result.metafile.outputs).flatMap(item => item.imports);
  if (external.length) throw new Error('本地框架构建包含未封装依赖');
  return result.metafile;
}
if (require.main === module) buildHostRuntime().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { buildHostRuntime };

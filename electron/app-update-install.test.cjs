const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { verifyFile, updateBlockReason, completeUpdate } = require('./app-update-install.cjs');
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-install-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
test('安装前重新校验缓存文件，拒绝篡改、符号链接和目录', async t => {
  const root = await fixture(t), file = path.join(root, 'package.zip'), bytes = Buffer.from('archive');
  await fs.writeFile(file, bytes);
  const artifact = { sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  await verifyFile(file, artifact);
  await fs.writeFile(file, Buffer.alloc(bytes.length)); await assert.rejects(verifyFile(file, artifact), /变化/);
  await fs.writeFile(file, bytes);
  if (process.platform !== 'win32') {
    const link = path.join(root, 'link.zip'); await fs.symlink(file, link); await assert.rejects(verifyFile(link, artifact), /变化/);
  }
  await assert.rejects(verifyFile(root, artifact), /变化/);
});
test('任务/导入/导出/流程或进行中的 IPC 阻止重启；纯等待审核允许退出', () => {
  assert.equal(updateBlockReason({}), null);
  const busy = [ { requests: 1 }, { queues: [{ isBusy: () => true }] }, { agents: [{ isBusy: () => true }] },
    { media: [{ importing: true }] }, { media: [{ active: true }] }, { media: [{ list: () => [{ status: 'processing' }] }] },
    { references: [{ isImporting: () => true }] }, { exporters: [{ status: () => ({ status: 'running' }) }] },
    { workflows: [{ isBusy: () => true }] } ];
  for (const state of busy) assert.match(updateBlockReason(state), /仍在进行/);
  assert.equal(updateBlockReason({ workflows: [{ isBusy: () => false }], queues: [{ isBusy: () => false }] }), null);
});
test('真实 Mac 安装脚本在启动新应用失败时恢复旧包，含空格路径', { skip: process.platform !== 'darwin' }, async t => {
  const root = await fixture(t), staged = path.join(root, 'staged dir'), target = path.join(root, 'old app.app');
  const source = path.join(staged, 'DonoCraft.app'), backup = path.join(staged, 'previous.app');
  await fs.mkdir(source, { recursive: true }); await fs.mkdir(target);
  await fs.writeFile(path.join(source, 'version'), 'new'); await fs.writeFile(path.join(target, 'version'), 'old');
  const go = path.join(root, 'go'), ready = path.join(root, 'ready'), result = path.join(root, 'result');
  await fs.writeFile(go, 'go');
  await assert.rejects(promisify(execFile)('/bin/sh', [path.join(__dirname, 'update-install.sh'), '99999999', source, target, backup, result, go, ready]));
  assert.equal(await fs.readFile(result, 'utf8'), 'failed'); assert.equal(await fs.readFile(path.join(target, 'version'), 'utf8'), 'old');
});
test('只有新版本成功启动后才清理下载与上一版本备份', async t => {
  const root = await fixture(t), cache = path.join(root, 'updates'), stage = path.join(await fs.realpath(root), '.DonoCraft-update-fixture');
  const install = path.join(cache, 'install-fixture'), download = path.join(cache, 'download-fixture');
  for (const directory of [install, download, stage]) await fs.mkdir(directory, { recursive: true });
  const record = { version: '0.2.0', directory: install, downloadDirectory: download, stagedDirectory: stage };
  await fs.writeFile(path.join(cache, 'install-context.json'), JSON.stringify(record));
  await fs.writeFile(path.join(cache, 'install-result'), 'success');
  await completeUpdate('0.1.0', cache, path.join(root, 'DonoCraft.app/Contents/Resources')); await fs.access(stage);
  await completeUpdate('0.2.0', cache, path.join(root, 'DonoCraft.app/Contents/Resources'));
  await assert.rejects(fs.access(stage)); assert.deepEqual(await fs.readdir(cache), []);
});

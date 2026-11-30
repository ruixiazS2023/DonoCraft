const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');

// Exercise Windows inspection on any host with a PE fixture and a real child
// process whose diagnostic output exceeds Node's default 1 MiB buffer.
test('大型 PE 诊断输出不再溢出，仍拒绝非系统 DLL', t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'donocraft-pe-inspect-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const file = path.join(temp, 'ffmpeg.exe'), bytes = Buffer.alloc(256);
  bytes.write('MZ'); bytes.writeUInt32LE(0x40, 0x3c); bytes.writeUInt32LE(0x4550, 0x40); bytes.writeUInt16LE(0x8664, 0x44);
  fs.writeFileSync(file, bytes);
  const script = path.resolve(__dirname, '../scripts/build-media-tools.cjs');
  const realRequire = createRequire(script);
  let dll = 'KERNEL32.dll';
  const module = { exports: {} };
  const requireFixture = name => name === 'node:child_process' ? { execFileSync: (command, args, options) => {
    if (command === file) return 'ffmpeg version fixture';
    assert.equal(command, 'fixture-objdump');
    return execFileSync(process.execPath, ['-e', `process.stdout.write('diagnostic '.repeat(200000)+'\\nDLL Name: '+process.argv[1]+'\\n')`, dll], options);
  } } : realRequire(name);
  vm.runInNewContext(fs.readFileSync(script, 'utf8'), { require: requireFixture, module, Buffer, console,
    __dirname: path.dirname(script), __filename: script,
    process: { platform: 'win32', arch: 'x64', env: { DONOCRAFT_OBJDUMP: 'fixture-objdump' } } });
  assert.equal(module.exports.inspect(file).dependencies.join(','), 'kernel32.dll');
  dll = 'libgcc_s_seh-1.dll';
  assert.throws(() => module.exports.inspect(file), /非系统 DLL：libgcc_s_seh-1\.dll/);
});

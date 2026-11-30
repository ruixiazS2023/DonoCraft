const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  let descriptor;
  let failure;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, content, { encoding: 'utf8' });
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, file);
  } catch (error) { failure = error; throw error; }
  finally {
    if (descriptor !== undefined) try { fs.closeSync(descriptor); } catch (error) {
      if (!failure) throw error;
      failure.details = { ...failure.details, causes: [...(failure.details?.causes || []), { layer: 'cleanup', systemCode: error.code }] };
    }
    try { fs.rmSync(temporary, { force: true }); } catch {}
  }
}
module.exports = { writeAtomic };

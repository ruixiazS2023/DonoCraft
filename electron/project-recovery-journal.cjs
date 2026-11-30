const fs = require('node:fs');
const path = require('node:path');
const { writeAtomic } = require('./atomic-file.cjs');
const UUID = /^[\da-f-]{36}$/i;

// Independent of the project DB; every caller validates its own payload.
// Private atomic files, bounded reads and project ownership apply to all journals.
function createProjectRecoveryJournal(project, { name, validate, maxBytes = 65536 }) {
  if (!/^[a-z-]+$/.test(name)) throw new Error('恢复目录无效');
  function directory(create = false) {
    let current = fs.realpathSync(project.rootPath);
    for (const part of ['.donocraft', name]) {
      current = path.join(current, part);
      if (create) try { fs.mkdirSync(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!fs.lstatSync(current).isDirectory() || fs.lstatSync(current).isSymbolicLink()) throw new Error('任务恢复目录不能包含链接');
    }
    return current;
  }
  function file(id, create) {
    if (!UUID.test(id || '')) throw new Error('任务恢复编号无效');
    const target = path.join(directory(create), `${id}.json`);
    try {
      const stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('任务恢复记录不是独立文件或超过限制');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    return target;
  }

  const checked = value => {
    if (value.projectId !== project.id || !UUID.test(value.id || '')) throw new Error('恢复记录归属无效');
    validate(value); return value;
  };
  return {
    write(value) { const content = JSON.stringify(checked(value)); if (Buffer.byteLength(content) > maxBytes) throw new Error('恢复记录超过限制'); writeAtomic(file(value.id, true), content); },
    remove(id) { try { fs.unlinkSync(file(id)); } catch (error) { if (error.code !== 'ENOENT') throw error; } },
    readAll() {
      let names;
      try { names = fs.readdirSync(directory()); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      return names.filter(name => name.endsWith('.json')).map(name => {
        const id = name.slice(0, -5), descriptor = fs.openSync(file(id), fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try {
          const stat = fs.fstatSync(descriptor);
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('任务恢复记录无效');
          const buffer = Buffer.alloc(maxBytes + 1);
          let length = 0, count;
          while (length < buffer.length && (count = fs.readSync(descriptor, buffer, length, buffer.length - length, null))) length += count;
          if (length > maxBytes) throw new Error('恢复记录超过限制');
          const value = checked(JSON.parse(buffer.subarray(0, length).toString('utf8')));
          if (value.id !== id) throw new Error('任务恢复文件编号不匹配');
          return value;
        } finally { fs.closeSync(descriptor); }
      });
    },
  };
}
module.exports = { createProjectRecoveryJournal };

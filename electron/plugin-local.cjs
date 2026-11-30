// Explicit normal OS processes. This backend is deliberately separate from the Web sandbox.
const fs = require('node:fs'),
  path = require('node:path'),
  { spawn } = require('node:child_process'),
  { randomUUID, createHash } = require('node:crypto');
const { writeAtomic } = require('./atomic-file.cjs');
const { projectKey } = require('./plugin-host.cjs');
const digest = (value) => createHash('sha256').update(value).digest('hex');
const LIMIT = 64 * 1024;
class PluginLocal {
  constructor({ host, root, assertCreate = () => {} }) {
    this.host = host;
    this.root = root;
    this.assertCreate = assertCreate;
    this.active = new Map();
    this.bindings = {};
    try {
      this.bindings = JSON.parse(fs.readFileSync(path.join(root, 'bindings.json'), 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('本机执行绑定无法读取，原文件已保留');
    }
  }
  key(entry) {
    return `${projectKey(this.host.project)}/${entry.pluginId}/${entry.version}/${entry.localTask.name}`;
  }
  fingerprint(entry) {
    return digest(JSON.stringify(entry.hashes));
  }
  binding(entry) {
    const value = this.bindings[this.key(entry)];
    return value?.fingerprint === this.fingerprint(entry) ? value : null;
  }
  isBusy() {
    return this.active.size > 0;
  }
  catalog(sessionId) {
    this.host.assertSession(sessionId);
    this.host.refresh();
    return this.host.registry
      .list('localTask')
      .map((entry) => ({
        handle: entry.handle,
        id: entry.id,
        pluginId: entry.pluginId,
        version: entry.version,
        ...entry.localTask,
        binding: this.binding(entry)?.executable || null,
      }));
  }
  bind(sessionId, handle, executable) {
    this.assertCreate();
    const entry = this.host.current(handle, sessionId);
    if (!entry.localTask) throw new Error('不是本机任务');
    const bindings = { ...this.bindings };
    if (executable === null) {
      delete bindings[this.key(entry)];
      for (const active of this.active.values())
        if (
          active.run.pluginId === entry.pluginId &&
          active.run.version === entry.version &&
          active.run.task === entry.localTask.name
        )
          active.controller.abort();
    } else {
      if (typeof executable !== 'string' || !path.isAbsolute(executable)) throw new Error('请选择解释器的绝对路径');
      const resolved = fs.realpathSync(executable),
        stat = fs.statSync(resolved);
      if (!stat.isFile()) throw new Error('解释器必须是文件');
      fs.accessSync(resolved, fs.constants.X_OK);
      bindings[this.key(entry)] = { executable: resolved, fingerprint: this.fingerprint(entry) };
    }
    writeAtomic(path.join(this.root, 'bindings.json'), JSON.stringify(bindings));
    this.bindings = bindings;
    return this.catalog(sessionId);
  }
  directory(project) {
    return path.join(project.rootPath, 'exports', 'plugin-experiments');
  }
  list(sessionId) {
    const project = this.host.assertSession(sessionId),
      root = this.directory(project);
    if (!fs.existsSync(root)) return [];
    return fs
      .readdirSync(root)
      .filter((id) => /^[a-f0-9-]{36}$/.test(id))
      .map((id) => {
        const file = path.join(root, id, 'run.json');
        try {
          const run = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (run.status === 'running' && !this.active.has(id)) {
            run.status = 'interrupted';
            run.error = '应用执行已中断，未自动重跑；请核对已写文件';
            writeAtomic(file, JSON.stringify(run));
          }
          run.cwd = path.join(root, id);
          for (const stream of ['stdout', 'stderr']) {
            const log = path.join(root, id, `${stream}.log`);
            if (
              fs.existsSync(log) &&
              fs.lstatSync(log).isFile() &&
              !fs.lstatSync(log).isSymbolicLink() &&
              fs.statSync(log).size <= LIMIT * 4
            )
              run[stream] = fs.readFileSync(log, 'utf8');
          }
          return run;
        } catch {
          return { id, status: 'unreadable', error: '任务记录无法读取，文件保留' };
        }
      })
      .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)))
      .slice(0, 100);
  }
  start(sessionId, handle, input) {
    this.assertCreate();
    const project = this.host.assertSession(sessionId),
      entry = this.host.current(handle, sessionId);
    if (!entry.localTask) throw new Error('不是本机任务');
    const binding = this.binding(entry);
    if (!binding) throw new Error('请先绑定解释器并启用这个版本的本机实验');
    if (this.active.size >= 2) throw new Error('请先结束正在运行的本机实验');
    const data = JSON.stringify(input);
    if (!data || Buffer.byteLength(data) > LIMIT) throw new Error('输入必须是 64KB 以内的 JSON');
    const id = randomUUID(),
      root = this.directory(project),
      dir = path.join(root, id);
    fs.mkdirSync(root, { recursive: true });
    if (fs.realpathSync(root) !== root) throw new Error('任务目录不能经过符号链接');
    fs.mkdirSync(dir);
    for (const [file, text] of Object.entries(entry.files)) {
      const target = path.join(dir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, { flag: 'wx' });
    }
    fs.writeFileSync(path.join(dir, 'input.json'), data, { flag: 'wx' });
    const run = {
      id,
      pluginId: entry.pluginId,
      version: entry.version,
      task: entry.localTask.name,
      title: entry.localTask.title,
      purpose: entry.localTask.purpose,
      interpreter: entry.localTask.interpreter,
      executable: binding.executable,
      cwd: dir,
      scriptHash: this.fingerprint(entry),
      status: 'running',
      startedAt: new Date().toISOString(),
      completedAt: null,
      error: null,
      exitCode: null,
      outputs: [],
    };
    const save = () => writeAtomic(path.join(dir, 'run.json'), JSON.stringify(run));
    save();
    const controller = new AbortController(),
      signal = AbortSignal.any([controller.signal, this.host.instances.get(entry.pluginId).controller.signal]);
    const active = { run, controller, sessionId, signal };
    this.active.set(id, active);
    active.promise = this.execute(active, entry, dir, save)
      .catch((error) => {
        run.status = 'failed';
        run.error = `本机任务记录未能保存：${error.message}`;
        return run;
      })
      .finally(() => this.active.delete(id));
    return { id };
  }
  readSource(sessionId, id) {
    const runs = this.list(sessionId).filter((run) => run.status === 'completed'),
      run = id === 'latest' ? runs[0] : runs.find((run) => run.id === id);
    if (!run) throw new Error('没有已完成的本机产物');
    const project = this.host.assertSession(sessionId),
      dir = path.join(this.directory(project), run.id),
      files = {};
    for (const item of run.outputs) {
      if (!require('../shared/plugin-contract.cjs').FILE_PATH.test(item.file)) throw new Error('产物路径无效');
      const file = path.join(dir, item.file),
        stat = fs.lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile() || fs.realpathSync(file) !== file || stat.size > LIMIT) continue;
      files[item.file] = fs.readFileSync(file, 'utf8');
    }
    return {
      manifest: { id: `local-task:${run.id}`, purpose: run.purpose, pluginId: run.pluginId, version: run.version },
      files,
      changes: [],
    };
  }
  async wait(id) {
    const active = this.active.get(id);
    if (!active) throw new Error('任务不在当前进程中');
    return active.promise;
  }
  stop(sessionId, id) {
    this.host.assertSession(sessionId);
    const active = this.active.get(id);
    if (!active || active.sessionId !== sessionId) throw new Error('任务已经结束');
    active.controller.abort();
    return { id };
  }
  async execute(active, entry, dir, save) {
    const { run, signal } = active,
      task = entry.localTask;
    let child,
      timer,
      force,
      aborted = false,
      stdout = '',
      stderr = '';
    const append = (old, bytes) => {
      const value = old + bytes.toString('utf8');
      return value.length > LIMIT ? value.slice(0, LIMIT) + '\n[日志已截断]' : value;
    };
    const kill = () => {
      if (!child?.pid) return;
      aborted = true;
      try {
        if (process.platform === 'win32')
          spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
        else process.kill(-child.pid, 'SIGTERM');
      } catch {}
      force = setTimeout(() => {
        try {
          if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
          else child.kill('SIGKILL');
        } catch {}
      }, 700);
    };
    try {
      if (signal.aborted) throw new Error('本机实验已停止');
      const env = {
        PATH: `${path.dirname(run.executable)}${path.delimiter}/usr/bin${path.delimiter}/bin`,
        LANG: 'en_US.UTF-8',
        HOME: dir,
        TMPDIR: dir,
        TEMP: dir,
        TMP: dir,
        PYTHONNOUSERSITE: '1',
        PYTHONUNBUFFERED: '1',
      };
      // Electron itself is not implicitly selected as Node; the user binds an actual interpreter executable.
      child = spawn(run.executable, [task.entry, ...task.args], {
        cwd: dir,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        shell: false,
        detached: process.platform !== 'win32',
        windowsHide: true,
      });
      signal.addEventListener('abort', kill, { once: true });
      timer = setTimeout(() => {
        active.controller.abort();
      }, task.timeoutSeconds * 1000);
      child.stdout.on('data', (data) => {
        stdout = append(stdout, data);
        try {
          fs.writeFileSync(path.join(dir, 'stdout.log'), stdout);
        } catch {
          active.controller.abort();
        }
      });
      child.stderr.on('data', (data) => {
        stderr = append(stderr, data);
        try {
          fs.writeFileSync(path.join(dir, 'stderr.log'), stderr);
        } catch {
          active.controller.abort();
        }
      });
      const exit = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', (code, exitSignal) => resolve({ code, exitSignal }));
      });
      run.exitCode = exit.code;
      if (signal.aborted) throw new Error('本机实验已停止或超过时间限制');
      if (exit.code !== 0) throw new Error(`解释器退出 ${exit.code ?? exit.exitSignal}，请查看错误日志`);
      for (const file of task.outputs) {
        const target = path.join(dir, file);
        const stat = fs.lstatSync(target);
        if (
          !stat.isFile() ||
          stat.isSymbolicLink() ||
          stat.nlink !== 1 ||
          fs.realpathSync(target) !== target ||
          stat.size > 32 * 1024 * 1024
        )
          throw new Error(`产物无效、超过 32MB 或链接到其他目录：${file}`);
        const bytes = await fs.promises.readFile(target);
        if(signal.aborted)throw new Error('本机实验已停止');
        run.outputs.push({
          file,
          size: stat.size,
          sha256: digest(bytes),
          preview: /\.(txt|json|srt|vtt|html|css|js|md)$/.test(file) ? bytes.subarray(0, LIMIT).toString('utf8') : null,
        });
      }
      if(signal.aborted)throw new Error('本机实验已停止');
      run.status = 'completed';
    } catch (error) {
      run.status = signal.aborted ? 'stopped' : 'failed';
      run.error = error.message;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', kill);
      if (!aborted) clearTimeout(force);
      run.completedAt = new Date().toISOString();
      save();
    }
    return run;
  }
  close() {
    for (const active of this.active.values()) active.controller.abort();
  }
}
module.exports = { PluginLocal };

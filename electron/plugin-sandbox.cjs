// Short-lived Web execution: no Node or direct network, one result, and a bounded host RPC channel.
// Each call has a distinct origin, is cancellable while queued/running, and is destroyed when settled.
const { randomUUID } = require('node:crypto');
const { listShots } = require('./project-store.cjs');
const { readWorkspace, shotVideoConfig } = require('./workspace-store.cjs');
const { readSettings, SETTING_KEYS } = require('./playbook-store.cjs');
const { checkOutput, OUTPUT_LIMIT } = require('./plugin-manifest.cjs');

const SCHEME = 'donocraft-plugin';
const TIMEOUT_MS = 10000;
const CONCURRENCY = 2;
const SNAPSHOT_SCRIPT_LIMIT = 20000;
const SNAPSHOT_SHOT_LIMIT = 200;
const CSP = `default-src 'none'; script-src ${SCHEME}:`;
const PAGE = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><script src="index.js"></script>`;

class PluginRunError extends Error {}
const clip = (value, max = 200) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > max ? `${text.slice(0, max)}…` : text; };

// What a plugin with project.read sees of the open project: the script (clipped), each shot's text plan and the
// project settings. No ids, paths, media, memory, keys or anything of other projects.
function projectSnapshot(project) {
  const workspace = readWorkspace(project);
  const script = workspace.script || '';
  const { project: settings } = readSettings(project);
  return {
    script: script.slice(0, SNAPSHOT_SCRIPT_LIMIT),
    scriptCharacters: script.length,
    shots: listShots(project).slice(0, SNAPSHOT_SHOT_LIMIT).map((shot) => {
      const config = shotVideoConfig(workspace, shot.id);
      const range = workspace.scriptRanges[shot.id];
      return { number: shot.shotNumber, title: shot.title, description: workspace.descriptions[shot.id] || '',
        prompt: config?.prompt || '', aspectRatio: config?.aspectRatio || null, durationSeconds: config?.durationSeconds || null,
        scriptRange: range && range.end <= SNAPSHOT_SCRIPT_LIMIT ? { start: range.start, end: range.end } : null };
    }),
    settings: Object.fromEntries(SETTING_KEYS.map((key) => [key, settings.values[key] || ''])),
  };
}

class PluginSandbox {
  // openWindow() returns a new hidden window (BrowserWindow-like: loadURL, destroy, isDestroyed, webContents with
  // ipc, send, once/on, forcefullyCrashRenderer) set up as described above; forget(origin) clears what a call's
  // page stored. createElectronSandbox makes the real ones.
  constructor({ openWindow, forget = () => {}, timeoutMs = TIMEOUT_MS, concurrency = CONCURRENCY }) {
    this.openWindow = openWindow;
    this.forget = forget;
    this.timeoutMs = timeoutMs;
    this.concurrency = concurrency;
    this.running = 0;
    this.waiting = [];
    // One page per call, at its own origin (${SCHEME}://<token>), served by the sandbox protocol while the call runs.
    this.pages = new Map();
  }

  // The response for a request from a sandbox page: its page or its code, or nothing.
  serve(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    const file = /^\/(index\.html|index\.js)$/.exec(parsed.pathname)?.[1];
    if (parsed.protocol !== `${SCHEME}:` || parsed.search || !file || !this.pages.has(parsed.host)) return null;
    return file === 'index.html'
      ? { type: 'text/html; charset=utf-8', body: PAGE, headers: { 'Content-Security-Policy': CSP } }
      : { type: 'text/javascript; charset=utf-8', body: this.pages.get(parsed.host), headers: { 'Content-Security-Policy': CSP } };
  }

  // entry contains either a parsed tool or a parsed command. snapshot is the project view; canvas is an optional
  // command view. Neither is available unless the contribution declared the matching permission.
  async run(entry, input, snapshot = null, canvas = null, options = {}) {
    const contribution = entry.tool || entry.command || entry.driver;
    const parsed = contribution.parameters.safeParse(input);
    if (!parsed.success) throw new PluginRunError(`参数不符合要求：${parsed.error.issues[0].path.join('.') || '参数'} ${parsed.error.issues[0].message}`);
    await this.slot(options.signal);
    try {
      const isCommand = Boolean(entry.command || entry.driver);
      const message = isCommand
        ? { kind: entry.driver ? 'driver' : 'command', name: contribution.name, input: parsed.data,
            project: contribution.permissions.includes('project.read') ? snapshot : null,
            canvas: contribution.permissions.includes('canvas.read') ? canvas : null }
        : { tool: contribution.name, input: parsed.data, project: contribution.permissions.includes('project.read') ? snapshot : null };
      const text = await this.call(entry, message, options);
      if (text.length > OUTPUT_LIMIT * 2) throw new PluginRunError(`插件返回的结果超过 ${OUTPUT_LIMIT / 1024}KB`);
      try { return checkOutput(contribution, JSON.parse(text)); } catch (error) { throw new PluginRunError(clip(error.message)); }
    } finally {
      this.running -= 1;
      this.waiting.shift()?.();
    }
  }

  slot(signal) {
    if (signal?.aborted) return Promise.reject(new PluginRunError('插件调用已停止'));
    if (this.running < this.concurrency) { this.running += 1; return Promise.resolve(); }
    return new Promise((resolve, reject) => {
      const ready = () => { signal?.removeEventListener('abort', abort); this.running += 1; resolve(); };
      const abort = () => { this.waiting = this.waiting.filter(item => item !== ready); reject(new PluginRunError('插件调用已停止')); };
      this.waiting.push(ready);
      signal?.addEventListener('abort', abort, { once: true });
    });
  }

  call(entry, message, { signal, request, timeoutMs = this.timeoutMs } = {}) {
    if (signal?.aborted) return Promise.reject(new PluginRunError('插件调用已停止'));
    const token = randomUUID();
    this.pages.set(token, entry.code);
    let window;
    try { window = this.openWindow(); } catch (error) { this.pages.delete(token); throw error; }
    return new Promise((resolve, reject) => {
      let settled = false;
      // The first uncaught error of the page, so a plugin whose code failed to load says why.
      let pageError = null;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        contents.ipc.removeListener('plugin:request', onRequest);
        this.pages.delete(token);
        if (!window.isDestroyed()) {
          if (error) try { window.webContents.forcefullyCrashRenderer(); } catch {}
          window.destroy();
        }
        Promise.resolve().then(() => this.forget(`${SCHEME}://${token}`)).catch(() => {});
        if (error) reject(error); else resolve(value);
      };
      const abort = () => finish(new PluginRunError('插件调用已停止'));
      let requests = 0;
      const onRequest = async (event, call) => {
        if (settled) return;
        if (event.senderFrame !== contents.mainFrame) return;
        if (++requests > 32) return finish(new PluginRunError('插件宿主调用过多'));
        const id = call?.id;
        if (!Number.isInteger(id) || id < 1 || typeof call?.method !== 'string') return finish(new PluginRunError('插件宿主请求格式无效'));
        let response;
        try {
          if (!request) throw new Error('此运行环境未开放宿主能力');
          const data = await request(call.method, call.args);
          const text = JSON.stringify(data);
          if (text === undefined || Buffer.byteLength(text, 'utf8') > 256 * 1024) throw new Error('宿主结果过大或无效');
          response = { id, ok: true, data };
        } catch (error) { response = { id, ok: false, error: clip(error.message) }; }
        if (!settled && !signal?.aborted) contents.send('plugin:response', response);
      };
      const timer = setTimeout(() => finish(new PluginRunError(`插件运行超过 ${Math.round(timeoutMs / 1000)} 秒，已停止`)), timeoutMs);
      const contents = window.webContents;
      contents.ipc.on('plugin:request', onRequest);
      signal?.addEventListener('abort', abort, { once: true });
      contents.ipc.once('plugin:result', (_event, result) => {
        if (result?.ok === true && typeof result.output === 'string') finish(null, result.output);
        else if (pageError && /^插件没有注册 /.test(result?.error)) finish(new PluginRunError(`插件代码加载出错：${pageError}`));
        else {
          const error = new PluginRunError(clip(result?.error) || '插件执行失败');
          if (result?.registrationFailed) error.code = 'activation_failed';
          finish(error);
        }
      });
      contents.on('console-message', (details) => { if (!pageError && details?.level === 'error') pageError = clip(details.message, 160); });
      contents.on('render-process-gone', (_event, details) => finish(new PluginRunError(`插件进程意外退出（${clip(details?.reason, 40) || '未知原因'}）`)));
      contents.once('did-fail-load', (_event, _code, description) => finish(new PluginRunError(`插件页面没有加载：${clip(description, 80)}`)));
      contents.once('did-finish-load', () => {
        if (settled) return;
        if (pageError && /^Uncaught/.test(pageError)) {
          const error = new PluginRunError(`插件代码加载出错：${pageError}`);
          error.code = 'activation_failed';
          return finish(error);
        }
        contents.send('plugin:call', entry.manifest ? { ...message, registrations: {
          tools: entry.manifest.tools.map(item => item.name), commands: entry.manifest.contributes.commands.map(item => item.name), drivers: (entry.manifest.contributes.drivers || []).map(item => item.name),
        } } : message);
      });
      Promise.resolve(window.loadURL(`${SCHEME}://${token}/index.html`)).catch((error) => finish(new PluginRunError(`插件页面没有加载：${clip(error?.message, 80)}`)));
    });
  }
}

// The real sandbox. The scheme must be registered as privileged before the app is ready (main.cjs does it with
// the app's own schemes). The session is in memory only and denies every permission, and cancels every request
// that is not for a sandbox page.
function createElectronSandbox({ preloadPath, timeoutMs, concurrency } = {}) {
  const { BrowserWindow, session } = require('electron');
  const sandboxSession = session.fromPartition('plugin-sandbox', { cache: false });
  let sandbox;
  sandboxSession.protocol.handle(SCHEME, (request) => {
    const page = request.method === 'GET' ? sandbox.serve(request.url) : null;
    if (!page) return new Response(null, { status: 404 });
    return new Response(page.body, { headers: { 'Content-Type': page.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...page.headers } });
  });
  sandboxSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith(`${SCHEME}://`) }));
  sandboxSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  sandboxSession.setPermissionCheckHandler(() => false);
  sandboxSession.on('will-download', (event) => event.preventDefault());

  const openWindow = () => {
    const window = new BrowserWindow({
      show: false, width: 200, height: 200, skipTaskbar: true, focusable: false,
      webPreferences: {
        session: sandboxSession, preload: preloadPath, sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false,
        webSecurity: true, webgl: false, plugins: false, devTools: false, spellcheck: false, navigateOnDragDrop: false, backgroundThrottling: false,
        enableWebSQL: false, safeDialogs: true, disableDialogs: true, autoplayPolicy: 'user-gesture-required',
      },
    });
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.setAudioMuted(true);
    return window;
  };
  const forget = (origin) => sandboxSession.clearStorageData({ origin });
  sandbox = new PluginSandbox({ openWindow, forget, timeoutMs, concurrency });
  sandbox.dispose = () => sandboxSession.protocol.unhandle(SCHEME);
  return sandbox;
}

const SCHEME_PRIVILEGES = { scheme: SCHEME, privileges: { standard: true, secure: true } };

module.exports = { PluginSandbox, PluginRunError, createElectronSandbox, projectSnapshot, SCHEME_PRIVILEGES, TIMEOUT_MS, SNAPSHOT_SCRIPT_LIMIT, CSP };

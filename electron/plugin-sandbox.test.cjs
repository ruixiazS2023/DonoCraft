const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PluginSandbox, PluginRunError, projectSnapshot, SNAPSHOT_SCRIPT_LIMIT } = require('./plugin-sandbox.cjs');
const { parseManifest } = require('./plugin-manifest.cjs');
const { initializeProject } = require('./project-store.cjs');
const { createAgentShots, editAgentScript } = require('./workspace-store.cjs');
const { saveSettings } = require('./playbook-store.cjs');
const { dialoguePlugin, probePlugin } = require('./plugin-smoke-fixtures.cjs');

// A window whose page answers a call with page(message): a value to send back, 'hang' to never answer, 'crash'
// to lose its renderer, or 'no-load' to fail loading.
function fakeWindows(page) {
  const opened = [];
  const openWindow = () => {
    const contents = new EventEmitter();
    contents.ipc = new EventEmitter();
    contents.crashed = false;
    contents.forcefullyCrashRenderer = () => { contents.crashed = true; };
    contents.send = (channel, message) => {
      assert.equal(channel, 'plugin:call');
      window.sent = message;
      const answer = page(message);
      if (answer === 'crash') setImmediate(() => contents.emit('render-process-gone', {}, { reason: 'crashed' }));
      else if (answer !== 'hang') setImmediate(() => contents.ipc.emit('plugin:result', {}, answer));
    };
    const window = {
      webContents: contents, destroyed: false, url: null,
      isDestroyed() { return this.destroyed; },
      destroy() { this.destroyed = true; },
      async loadURL(url) {
        this.url = url;
        if (page(null) === 'no-load') { setImmediate(() => contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND')); return; }
        setImmediate(() => contents.emit('did-finish-load'));
      },
    };
    opened.push(window);
    return window;
  };
  return { opened, openWindow };
}

const dialogueEntry = () => { const { manifest, code } = dialoguePlugin(); return { tool: parseManifest(manifest).tools[0], code }; };
const probeEntry = (name) => { const { manifest, code } = probePlugin(); return { tool: parseManifest(manifest).tools.find((tool) => tool.name === name), code }; };
const answer = (output) => ({ ok: true, output: JSON.stringify(output) });

test('a call runs in a new window that serves only its own page and code, and is destroyed after', async () => {
  const { opened, openWindow } = fakeWindows((message) => message && answer({ checked: 2, limit: message.input.maxCharacters, long: [] }));
  const forgotten = [];
  const sandbox = new PluginSandbox({ openWindow, forget: (origin) => forgotten.push(origin) });
  const entry = dialogueEntry();
  let served;
  const original = sandbox.call.bind(sandbox);
  sandbox.call = (callEntry, message) => {
    const pending = original(callEntry, message);
    const url = opened.at(-1).url;
    served = { page: sandbox.serve(url), code: sandbox.serve(url.replace('index.html', 'index.js')), other: sandbox.serve(url.replace('index.html', 'other.js')),
      query: sandbox.serve(`${url}?x=1`), foreign: sandbox.serve(url.replace('donocraft-plugin:', 'https:')), guessed: sandbox.serve('donocraft-plugin://00000000-0000-0000-0000-000000000000/index.js') };
    return pending;
  };
  const output = await sandbox.run(entry, { maxCharacters: 12 }, { script: '甲：你好' });
  assert.deepEqual(output, { checked: 2, limit: 12, long: [] });
  assert.match(served.page.body, /<script src="index\.js"><\/script>/);
  assert.match(served.page.headers['Content-Security-Policy'], /^default-src 'none'; script-src donocraft-plugin:$/);
  assert.equal(served.code.body, entry.code);
  assert.deepEqual([served.other, served.query, served.foreign, served.guessed], [null, null, null, null]);
  assert.equal(sandbox.serve(opened[0].url), null, 'the page is gone once the call is done');
  assert.equal(opened[0].destroyed, true);
  await new Promise(setImmediate);
  assert.deepEqual(forgotten, [`donocraft-plugin://${new URL(opened[0].url).host}`], 'each call is its own origin, cleared after it');
  assert.deepEqual(opened[0].sent, { tool: 'dialogue_length_check', input: { maxCharacters: 12 }, project: { script: '甲：你好' } });
});

test('the project goes only to a tool that declared project.read; bad input never reaches a window', async () => {
  const { opened, openWindow } = fakeWindows((message) => message && answer({ project: message.project === null ? 'none' : 'given' }));
  const sandbox = new PluginSandbox({ openWindow });
  assert.deepEqual(await sandbox.run(probeEntry('probe_globals'), {}, { script: '秘密' }), { project: 'none' });
  assert.equal(opened[0].sent.project, null);
  await assert.rejects(sandbox.run(dialogueEntry(), { maxCharacters: 0 }, {}), (error) => error instanceof PluginRunError && /参数不符合要求：maxCharacters/.test(error.message));
  await assert.rejects(sandbox.run(dialogueEntry(), { maxCharacters: 5, path: '/etc' }, {}), /参数不符合要求/);
  assert.equal(opened.length, 1);
});

test('a plugin that hangs is stopped at the time limit; a crash, a failed load or an error comes back clipped', async () => {
  const cases = [
    ['hang', /插件运行超过 0 秒，已停止/],
    ['crash', /插件进程意外退出（crashed）/],
    ['no-load', /插件页面没有加载：ERR_FILE_NOT_FOUND/],
    [{ ok: false, error: `出错\n${'x'.repeat(400)}` }, (error) => error.message.length <= 202 && /^出错 x/.test(error.message)],
    [{ ok: true, output: 42 }, /插件执行失败/],
    ['load-error', /插件代码加载出错：Uncaught Error: boom/],
  ];
  for (const [behaviour, expected] of cases) {
    const { opened, openWindow } = fakeWindows((message) => {
      if (behaviour === 'load-error') {
        if (message) opened[0].webContents.emit('console-message', { level: 'error', message: 'Uncaught Error: boom' });
        return message && { ok: false, error: '插件没有注册 dialogue_length_check' };
      }
      return message || behaviour === 'no-load' ? behaviour : null;
    });
    const sandbox = new PluginSandbox({ openWindow, timeoutMs: 30 });
    await assert.rejects(sandbox.run(dialogueEntry(), { maxCharacters: null }, {}), expected);
    assert.equal(opened[0].destroyed, true, String(behaviour));
    if (behaviour === 'hang') assert.equal(opened[0].webContents.crashed, true, 'a hung renderer is killed');
    assert.equal(sandbox.pages.size, 0);
  }
});

test('output must fit its schema and size limit', async () => {
  for (const [output, expected] of [
    [answer({ checked: 'two', limit: 1, long: [] }), /不符合 outputSchema/],
    [answer({ text: 'x'.repeat(70000) }), /超过 64KB/],
    [{ ok: true, output: 'x'.repeat(200000) }, /超过 64KB/],
  ]) {
    const { openWindow } = fakeWindows((message) => message && output);
    const entry = output.output.includes('checked') ? dialogueEntry() : probeEntry('probe_huge');
    await assert.rejects(new PluginSandbox({ openWindow }).run(entry, entry.tool.name === 'probe_huge' ? {} : { maxCharacters: null }, {}), expected);
  }
});

test('at most two calls run at once; the rest wait for a slot, and a failure frees its slot', async () => {
  const pending = [];
  const openWindow = fakeWindows(() => 'hang').openWindow;
  let open = 0;
  let most = 0;
  const sandbox = new PluginSandbox({ openWindow: () => { open += 1; most = Math.max(most, open); const window = openWindow(); pending.push(window); const destroy = window.destroy.bind(window); window.destroy = () => { open -= 1; destroy(); }; return window; } });
  const runs = Array.from({ length: 5 }, () => sandbox.run(probeEntry('probe_globals'), {}, null).then(() => 'ok', () => 'failed'));
  const settle = async () => { for (let index = 0; index < 5; index += 1) await new Promise(setImmediate); };
  await settle();
  assert.equal(pending.length, 2);
  pending[0].webContents.ipc.emit('plugin:result', {}, answer({}));
  pending[1].webContents.emit('render-process-gone', {}, { reason: 'oom' });
  await settle();
  assert.equal(pending.length, 4);
  for (const window of pending.slice(2)) window.webContents.ipc.emit('plugin:result', {}, answer({}));
  await settle();
  pending[4].webContents.ipc.emit('plugin:result', {}, answer({}));
  assert.deepEqual(await Promise.all(runs), ['ok', 'failed', 'ok', 'ok', 'ok']);
  assert.equal(most, 2);
  assert.equal(sandbox.running, 0);
});

test('the project snapshot is the script, the shot plans and the settings, clipped, with no ids or paths', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-sandbox-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = await initializeProject(root);
  const script = `甲：开门。\n乙：等一下。\n${'旁白'.repeat(SNAPSHOT_SCRIPT_LIMIT)}\n丙：结尾。`;
  editAgentScript(project, [{ find: '', replace: script }]);
  createAgentShots(project, [
    { title: '开门', description: '甲推门', prompt: '推门特写', aspectRatio: '16:9', durationSeconds: 5, scriptQuote: '甲：开门。' },
    { title: '结尾', description: '丙收尾', prompt: '远景', aspectRatio: '9:16', durationSeconds: 8, scriptQuote: '丙：结尾。' },
  ]);
  saveSettings(project, { scope: 'project', expectedRevision: 0, values: { visualStyle: '冷色调', colorPalette: '', mood: '', cameraLanguage: '', continuityRules: '' } });

  const snapshot = projectSnapshot(project);
  assert.equal(snapshot.script.length, SNAPSHOT_SCRIPT_LIMIT);
  assert.equal(snapshot.scriptCharacters, script.length);
  assert.deepEqual(snapshot.shots, [
    { number: 'S01', title: '开门', description: '甲推门', prompt: '推门特写', aspectRatio: '16:9', durationSeconds: 5, scriptRange: { start: 0, end: 5 } },
    { number: 'S02', title: '结尾', description: '丙收尾', prompt: '远景', aspectRatio: '9:16', durationSeconds: 8, scriptRange: null },
  ]);
  assert.deepEqual(snapshot.settings, { visualStyle: '冷色调', colorPalette: '', mood: '', cameraLanguage: '', continuityRules: '' });
  const text = JSON.stringify(snapshot);
  assert.ok(!text.includes(root) && !text.includes(project.id), 'no paths or ids');
});

test('cancellation removes queued calls and destroys active windows without leaking concurrency slots', async () => {
  const { opened, openWindow } = fakeWindows(() => 'hang');
  const sandbox = new PluginSandbox({ openWindow, concurrency: 1, timeoutMs: 1000 });
  const first = new AbortController(), queued = new AbortController();
  const active = sandbox.run(dialogueEntry(), { maxCharacters: 10 }, null, null, { signal: first.signal });
  const waiting = sandbox.run(dialogueEntry(), { maxCharacters: 10 }, null, null, { signal: queued.signal });
  queued.abort();
  await assert.rejects(waiting, /已停止/);
  assert.equal(sandbox.waiting.length, 0);
  first.abort();
  await assert.rejects(active, /已停止/);
  assert.equal(sandbox.running, 0);
  assert.equal(opened[0].destroyed, true);
  assert.equal(sandbox.pages.size, 0);
});

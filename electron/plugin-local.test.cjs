const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { initializeProject } = require('./project-store.cjs'),
  { PluginHost } = require('./plugin-host.cjs'),
  { PluginStore } = require('./plugin-store.cjs'),
  { PluginLocal } = require('./plugin-local.cjs'),
  { studioSource } = require('./plugin-studio.cjs');
async function setup(t, task, script) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-local-'));
  const project = { ...(await initializeProject(path.join(root, 'project'))), sessionId: 'a' },
    src = studioSource();
  src.manifest.id = 'local.execution-test';
  src.manifest.resources.push(task.entry);
  src.files[task.entry] = script;
  src.manifest.contributes.localTasks = [task];
  const host = new PluginHost({
    store: new PluginStore(path.join(root, 'packages')),
    sandbox: {
      async run(entry, input) {
        return { text: input.input.map((i) => i.text).join('\n'), report: 'test' };
      },
    },
  });
  host.open(project);
  await host.draft(src.manifest, src.files);
  host.manage('install', 'a', src.manifest.id, src.manifest.version);
  const local = new PluginLocal({ host, root: path.join(root, 'bindings') });
  t.after(async () => {
    local.close();
    host.close();
    await Promise.allSettled([...local.active.values()].map((a) => a.promise));
    await delay(800);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, project, host, local, entry: local.catalog('a')[0] };
}
const task = {
  name: 'probe',
  title: '本机测试',
  purpose: 'run',
  interpreter: 'node',
  entry: 'probe.js',
  args: [],
  outputs: ['result.json'],
  timeoutSeconds: 5,
};
test('explicit process binding uses clean env, durable logs/input/artifacts and does not authorize another project', async (t) => {
  process.env.DONOCRAFT_FIXTURE_SECRET = 'must-not-inherit';
  t.after(() => delete process.env.DONOCRAFT_FIXTURE_SECRET);
  const f = await setup(
    t,
    task,
    "const fs=require('node:fs');fs.writeFileSync('result.json',JSON.stringify({secret:process.env.DONOCRAFT_FIXTURE_SECRET||null,home:process.env.HOME,input:JSON.parse(fs.readFileSync('input.json'))}));console.log('本机任务完成');",
  );
  assert.throws(() => f.local.start('a', f.entry.handle, { text: 'test' }), /绑定/);
  f.local.bind('a', f.entry.handle, process.execPath);
  const start = f.local.start('a', f.entry.handle, { text: '中文输入' }),
    run = await f.local.wait(start.id);
  assert.equal(run.status, 'completed', run.error);
  const result = JSON.parse(run.outputs[0].preview);
  assert.equal(result.secret, null);
  assert.equal(result.home, run.cwd);
  assert.equal(result.input.text, '中文输入');
  assert.match(f.local.list('a')[0].stdout, /完成/);
  assert.equal(run.outputs[0].sha256.length, 64);
  assert.equal(JSON.parse(f.local.readSource('a', 'latest').files['result.json']).input.text, '中文输入');
  const other = { ...(await initializeProject(path.join(f.root, 'other'))), sessionId: 'b' };
  f.host.open(other);
  f.host.manage('enable', 'b', 'local.execution-test', require('./plugin-studio.cjs').studioSource().manifest.version);
  assert.equal(f.local.catalog('b')[0].binding, null);
});
test('stop kills a normal process group and a delayed child cannot produce a late artifact', async (t) => {
  const f = await setup(
    t,
    { ...task, interpreter: 'sh', entry: 'probe.sh', outputs: [], timeoutSeconds: 10 },
    '(sleep 1; printf late > late.txt) &\nprintf ready\nwait\n',
  );
  f.local.bind('a', f.entry.handle, '/bin/sh');
  const started = f.local.start('a', f.entry.handle, {});
  for (let i = 0; i < 50 && !f.local.list('a')[0].stdout; i++) await delay(10);
  f.local.stop('a', started.id);
  const ended = await f.local.wait(started.id);
  assert.equal(ended.status, 'stopped');
  await delay(1200);
  assert.equal(fs.existsSync(path.join(ended.cwd, 'late.txt')), false);
});
test('local output links are refused and the Web runtime remains unchanged', async (t) => {
  const f = await setup(
    t,
    { ...task, interpreter: 'sh', entry: 'probe.sh', outputs: ['result.json'] },
    'ln -s /etc/hosts result.json\n',
  );
  f.local.bind('a', f.entry.handle, '/bin/sh');
  const run = await f.local.wait(f.local.start('a', f.entry.handle, {}).id);
  assert.equal(run.status, 'failed');
  assert.match(run.error, /链接|无效/);
  assert.equal(f.host.registry.list('view').length, 2);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createOfficialHost } = require('./host-runtime.cjs');
const cordis = () => import(pathToFileURL(path.join(__dirname, 'host-runtime/generated/cordis.mjs')).href);

test('默认 Dono 经本地官方服务组合创建，受控工具和编剧模板沿用现有宿主', async () => {
  const project = { id: 'A', rootPath: '/A', sessionId: 'session-a' };
  const calls = [];
  const pluginHost = {
    project, tools: value => { assert.equal(value, project); return ['tool']; },
    run: (...args) => { calls.push(args); return 'result'; },
    draft: (...args) => args, store: { source: (id, version) => ({ id, version }) },
  };
  const host = await createOfficialHost({ pluginHost,
    localTasks: { readSource: (...args) => args },
    createAgentRuntime: (current, options) => ({ project: current, options }),
  });
  const options = { queue: {}, assertCreate: () => { throw new Error('readonly'); }, plugins: 'cannot override', donoExtensions: 'cannot override' };
  const runtime = host.createDono(project, options);
  assert.equal(runtime.options.assertCreate, options.assertCreate);
  assert.equal(typeof runtime.options.donoExtensions.context, 'function');
  const api = runtime.options.plugins;
  assert.deepEqual(api.tools(), ['tool']);
  assert.equal(api.run('entry', {}, project, null), 'result');
  assert.equal(calls.length, 1);
  assert.equal(api.source('template:screenwriter').manifest.id, 'local.screenwriter-studio');
  assert.deepEqual(api.source('local-task:test'), ['session-a', 'test']);
  assert.deepEqual(api.source('local.example', '1.0.0'), { id: 'local.example', version: '1.0.0' });
  pluginHost.project = { rootPath: '/B', sessionId: 'session-b' };
  assert.throws(() => api.source('local-task:test'), /会话已切换/);
  await host.dispose();
  await host.dispose();
  assert.throws(() => host.createDono(project, options), /已关闭/);
  for (const call of [() => api.tools(), () => api.run('entry', {}, project, null),
    () => api.draft({}, {}), () => api.source('template:screenwriter')]) assert.throws(call, /已关闭/);
});

test('插件依赖卸载等待异步清理，旧服务不能继续被依赖方使用', async () => {
  const { Context } = await cordis();
  const root = new Context();
  const events = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = await root.plugin({ name: 'provider', apply(ctx) {
    ctx.provide('project', { read: () => 'A' });
  } });
  let read;
  await root.plugin({ name: 'consumer', inject: ['project'], apply(ctx) {
    read = () => ctx.project.read();
    ctx.effect(() => async () => { events.push('start'); await gate; events.push('end'); });
  } });
  assert.equal(read(), 'A');
  const disposing = provider.dispose();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, ['start']);
  release();
  await disposing;
  assert.deepEqual(events, ['start', 'end']);
  assert.throws(read);
  await root.fiber.dispose();
});

test('初始化失败会回收本轮已注册资源，不能留下半启用插件', async () => {
  const { Context } = await cordis();
  const root = new Context();
  let cleaned = false;
  const plugin = root.plugin({ name: 'broken', apply(ctx) {
    ctx.provide('temporary', {});
    ctx.effect(() => () => { cleaned = true; });
    throw new Error('controlled initialization failure');
  } });
  await assert.rejects(Promise.resolve(plugin), /controlled initialization failure/);
  await plugin.dispose();
  assert.equal(cleaned, true);
  assert.equal(root.get('temporary'), undefined);
  await root.fiber.dispose();
});

test('项目作用域停止后，迟到操作必须由现有会话/取消检查拒绝', async () => {
  const { Context } = await cordis();
  const root = new Context();
  let resume;
  const gate = new Promise(resolve => { resume = resolve; });
  let pending, writes = 0;
  const fiber = await root.plugin({ name: 'project-a', apply(ctx) {
    const controller = new AbortController();
    ctx.effect(() => () => controller.abort());
    pending = gate.then(() => { controller.signal.throwIfAborted(); writes++; });
  } });
  await fiber.dispose();
  resume();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(writes, 0);
  await root.fiber.dispose();
});


test('卸载清理失败会报告错误并继续清理其他资源、移除服务', async () => {
  const { Context } = await cordis();
  const root = new Context();
  const messages = [];
  root.logger.exporter({ export: message => messages.push(message) });
  let cleaned = false;
  const fiber = await root.plugin({ name: 'cleanup-failure', apply(ctx) {
    ctx.provide('temporary', {});
    ctx.effect(() => () => { cleaned = true; });
    ctx.effect(() => async () => { throw new Error('controlled cleanup failure'); });
  } });
  await fiber.dispose();
  assert.equal(cleaned, true);
  assert.equal(root.get('temporary'), undefined);
  assert.ok(messages.some(message => message.type === 'error' && message.args.some(arg => String(arg).includes('controlled cleanup failure'))));
  await root.fiber.dispose();
});

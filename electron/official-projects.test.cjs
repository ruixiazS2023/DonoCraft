const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createProjectState, createProjectServices } = require('./official-projects.cjs');
const { initializeProject } = require('./project-store.cjs');
const { defineProvider } = require('./generation-provider.cjs');

async function fixture(t, create) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'donocraft-scopes-'));
  const { Context } = await import(pathToFileURL(path.join(__dirname, 'host-runtime/generated/cordis.mjs')).href);
  const ctx = new Context(), state = createProjectState(), instances = [];
  const host = { project: null, open(project) { this.project = project; }, close() { this.project = null; } };
  const resources = createProjectServices(ctx, {
    state, models: { create() { throw new Error('no model calls in fixture'); } }, policy: { assertCreate() {} },
    settings: { providerSettings: { publicInfo: () => ({image:{},video:{},audio:{}}), mediaCredentials: () => [] }, recentProjects: { remember() {} } },
    extensions: { pluginHost: host, pluginLocal: { active: new Map(), close() {} }, pluginNodes: { scoped: () => ({}) }, pluginAgents: { active: new Map() }, pluginPreviews: { closeAll() {} }, pluginViews: { releaseAll() {} }, pluginEvents: { stop() {} }, settle: async () => {} },
    dono: { create(project, options) {
      if (create) return create(project, options);
      const runtime = { turn: null, async deliver() {}, async executeTurn() {}, async suspend() { this.suspended = true; }, resume(check) { check(); this.check = check; this.suspended = false; }, stopAll() { this.closed = true; } };
      instances.push(runtime); return runtime;
    } },
    desktop: { app: { isPackaged: false }, nativeImage: {}, emit() {}, notifyWorkspace() {}, onActive() {} },
  });
  t.after(async () => { await resources.dispose(); await ctx.fiber.dispose(); await fs.rm(dir, {recursive:true,force:true}); });
  return { resources, state, instances, project: name => initializeProject(path.join(dir, name)) };
}

test('A→B→A 撤销旧会话且复用后台资源，已提交远端模拟任务只执行一次', async t => {
  const f = await fixture(t), a = await f.project('a'), b = await f.project('b');
  const first = await f.resources.activate(a);
  const runtime = f.state.agentRuntimes.get(a.rootPath), oldCheck = runtime.check;
  const queue = f.state.queues.get(a.rootPath);
  let release, started = 0, signal;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = defineProvider({ id:'scope-remote',displayName:'fixture',model:'fixture',kinds:['video'],cost:{mode:'none'},sourceType:'generated',executionLocation:'remote',realGeneration:true,sendsAssets:false,
    async run(input, context) { started++; signal = context.signal; await Promise.race([gate, new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}))]); return {state:'succeeded'}; } });
  queue.refreshProviders([provider], {video:provider.id});
  const job = queue.enqueue({kind:'video',shot:'S01',script:'scope fixture'});
  await f.resources.activate(b);
  assert.equal(queue.stopped, false); assert.equal(signal.aborted, false);
  assert.throws(oldCheck, /会话已失效/);
  assert.equal(f.state.projectSessions.has(first.sessionId), false);
  const reopened = await f.resources.activate(a);
  assert.notEqual(reopened.sessionId, first.sessionId);
  assert.equal(f.state.agentRuntimes.get(a.rootPath), runtime); assert.equal(runtime.suspended, false);
  assert.throws(oldCheck, /会话已失效/);
  release();
  for (let i=0; i<100 && queue.list().find(item=>item.id===job).status!=='succeeded'; i++) await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(queue.list().find(item=>item.id===job).status,'succeeded'); assert.equal(started,1);
});

test('项目初始化中途失败回收已创建资源，不能缓存半启用项目', async t => {
  const f = await fixture(t, () => { throw new Error('controlled startup failure'); });
  await assert.rejects(f.resources.activate(await f.project('broken')), /controlled startup failure/);
  for (const key of ['queues','mediaLibraries','workflowRunners','agentRuntimes','projectFiles','projectSessions']) assert.equal(f.state[key].size, 0, key);
});

test('并发激活串行完成，最终仅最后一次会话仍有效', async t => {
  const f = await fixture(t), a = await f.project('a'), b = await f.project('b');
  const [first, last] = await Promise.all([f.resources.activate(a),f.resources.activate(b)]);
  assert.equal(f.state.projectSessions.size,1); assert.equal(f.state.activeProject.sessionId,last.sessionId);
  assert.equal(f.state.projectSessions.has(first.sessionId),false);
});

test('交互会话初始化失败也回收 Host 和 Dono 绑定', async t => {
  let suspended = false;
  const runtime = { async deliver(){},async executeTurn(){},stopAll(){},resume(){throw new Error('controlled binding failure');},async suspend(){suspended=true;} };
  const f = await fixture(t, () => runtime);
  await assert.rejects(f.resources.activate(await f.project('a')), /controlled binding failure/);
  assert.equal(suspended,true); assert.equal(f.state.projectSessions.size,0); assert.equal(f.state.activeProject,null);
});

test('退出与会话激活交错时不能重新发布活动会话', async t => {
  let f, closing;
  const runtime = { async deliver(){},async executeTurn(){},stopAll(){},resume(check){check();closing=f.resources.quiesce();},async suspend(){} };
  f = await fixture(t, () => runtime);
  await assert.rejects(f.resources.activate(await f.project('a')), /项目服务已关闭/);
  await closing;
  assert.equal(f.state.projectSessions.size,0); assert.equal(f.state.activeProject,null);
});

test('退出等待远端模拟调用取消收尾并保留结果记录到最终释放', async t => {
  const f = await fixture(t), project = await f.project('a');
  await f.resources.activate(project);
  let finish;
  const gate = new Promise(resolve=>{finish=resolve;});
  const provider = defineProvider({id:'quiesce-remote',displayName:'fixture',model:'fixture',kinds:['video'],cost:{mode:'none'},sourceType:'generated',executionLocation:'remote',realGeneration:true,sendsAssets:false,
    async run(input,context){await new Promise(resolve=>context.signal.addEventListener('abort',resolve,{once:true}));await gate;throw context.signal.reason;} });
  const queue = f.state.queues.get(project.rootPath);queue.refreshProviders([provider],{video:provider.id});
  const id=queue.enqueue({kind:'video',shot:'S01',script:'closing fixture'});
  let done=false; const closing=f.resources.quiesce().then(()=>{done=true;});
  await new Promise(resolve=>setImmediate(resolve)); assert.equal(done,false);
  finish();await closing;
  assert.equal(queue.list().find(item=>item.id===id).status,'reconciling');
  assert.equal(f.state.queues.get(project.rootPath),queue);
  await assert.rejects(f.resources.activate(project),/已关闭/);
});

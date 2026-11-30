const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
const { compileComposition, bundledComposition, loadComposition, saveRecovery, restoreOfficial } = require('./official-composition.cjs');
const { DEFAULT_WORKBENCH } = require('../shared/official-workbench.cjs');
const fresh = () => bundledComposition('default');
const row = (input, use) => input.plugins.find(item => item.use === use);
async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'dono-trusted-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
test('随包组合均完整，逆序声明按宿主依赖排序，不修改原声明', () => {
  for (const mode of ['default', 'recovery']) {
    const input = bundledComposition(mode); input.plugins.reverse();
    const before = structuredClone(input), plan = compileComposition(input);
    assert.deepEqual(input, before);
    const index = new Map(plan.plugins.map((entry, i) => [entry.service, i]));
    for (const entry of plan.plugins) for (const dependency of entry.requires) assert.ok(index.get(dependency) < index.get(entry.service));
    assert.ok(index.has('policy')); assert.equal(index.has('dono'), mode === 'default');
  }
});
test('必需策略、项目与核心服务不可删除，遗漏间接依赖亦拒绝', () => {
  for (const use of fresh().plugins.map(entry => entry.use)) {
    const input = fresh(); input.plugins = input.plugins.filter(entry => entry.use !== use);
    assert.throws(() => compileComposition(input), /必需服务|缺少依赖/);
  }
});
test('未知实现、重复服务、路径代码与依赖覆盖均不能进入受信组合', () => {
  for (const use of ['../evil.cjs','file:///tmp/code.mjs','https://example.com/a.js','third.party','__proto__']) {
    const input = fresh(); row(input, 'official.policy').use = use;
    assert.throws(() => compileComposition(input), /未登记/);
  }
  for (const extra of [{use:'official.policy'}, {use:'official.workbench.recovery'}]) {
    const input = fresh(); input.plugins.push(extra); assert.throws(() => compileComposition(input));
  }
  for (const extra of [{module:'/tmp/evil.cjs'}, {inject:[]}, {enabled:false}, {config:null}, {config:{assertCreate:false}}, {config:{__unsafe:true}}]) {
    const input = fresh(); Object.assign(row(input, 'official.policy'), extra); assert.throws(() => compileComposition(input));
  }
  for (const extra of [{api:2},{trusted:true},{plugins:[]},{id:'external.name'},{mode:'anything'}]) assert.throws(() => compileComposition({...fresh(),...extra}));
});
test('恢复组合不能启动 Dono 或用自定义工作台解除只读', () => {
  const recovery = () => bundledComposition('recovery');
  for (const use of ['official.dono','official.project-tools','official.screenwriting','official.dono-extensions']) {
    const input = recovery(); input.plugins.push({use}); assert.throws(() => compileComposition(input), /不能启动制作/);
  }
  const input = recovery(); row(input, 'official.workbench.recovery').config = {manifest:DEFAULT_WORKBENCH};
  assert.throws(() => compileComposition(input), /不允许覆盖/);
  row(input, 'official.workbench.recovery').use = 'official.workbench.default';
  assert.throws(() => compileComposition(input), /模式不匹配/);
});
test('默认组合可配置工作台名称/入口；不能指定未编译组件或恢复声明', () => {
  const input = fresh(), manifest = structuredClone(DEFAULT_WORKBENCH);
  manifest.navigation.reverse(); manifest.documents[0].title = '编剧文稿';
  row(input, 'official.workbench.default').config = {manifest};
  const plan = compileComposition(input), workbench = plan.plugins.find(entry => entry.service === 'workbench').config.manifest;
  assert.equal(workbench.navigation[0].id, 'script'); assert.equal(workbench.documents[0].title, '编剧文稿');
  manifest.mainView = '/tmp/custom.js'; assert.throws(() => compileComposition(input));
  manifest.mainView = 'recovery'; manifest.mode = 'recovery'; assert.throws(() => compileComposition(input), /模式不匹配/);
});
test('磁盘组合启动、故障标记和恢复互相独立，恢复不删除凭据或作品', async t => {
  const directory = await fixture(t), file = path.join(directory,'official-composition.json');
  assert.equal(loadComposition(directory).plan.mode,'default');
  const input = fresh(); input.id = 'official.custom'; await fs.writeFile(file,JSON.stringify(input));
  assert.equal(loadComposition(directory).plan.id,'official.custom');
  await fs.writeFile(path.join(directory,'credentials'),'keep'); await fs.writeFile(path.join(directory,'project.db'),'content');
  saveRecovery(directory);
  assert.equal(loadComposition(directory).plan.mode,'recovery'); assert.equal(loadComposition(directory).issue,'previous-startup-failure');
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),input);
  restoreOfficial(directory); assert.equal(loadComposition(directory).plan.mode,'default');
  for (const [name,value] of [['credentials','keep'],['project.db','content']]) assert.equal(await fs.readFile(path.join(directory,name),'utf8'),value);
});
test('错误、旧格式、过大或符号链接配置均使用固定恢复组合，保留原配置', async t => {
  const directory = await fixture(t), file = path.join(directory,'official-composition.json');
  const missingPolicy = fresh(); missingPolicy.plugins = missingPolicy.plugins.filter(entry => entry.use !== 'official.policy');
  for (const content of ['{',JSON.stringify({id:'default'}),JSON.stringify(missingPolicy),' '.repeat(65537),JSON.stringify({...fresh(),module:'evil'})]) {
    await fs.writeFile(file,content);
    const {plan,issue} = loadComposition(directory); assert.equal(plan.mode,'recovery'); assert.equal(issue,'invalid-composition');
    assert.equal(await fs.readFile(file,'utf8'),content);
  }
  await fs.unlink(file); const target=path.join(directory,'external.json'); await fs.writeFile(target,JSON.stringify(fresh()));
  await fs.symlink(target,file); assert.equal(loadComposition(directory).issue,'invalid-composition');
});

test('已解析组合可重新序列化，恢复提供者不被当作自定义覆盖',()=>{
 const {compositionInput}=require('./official-composition.cjs');
 for(const mode of ['default','recovery'])assert.equal(compileComposition(compositionInput(compileComposition(bundledComposition(mode)))).mode,mode);
});

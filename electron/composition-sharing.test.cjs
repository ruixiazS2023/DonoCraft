const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {PluginSharing,exportBundle,verifyBundle,hash,readBundleFile}=require('./plugin-sharing.cjs');
const {PluginStore}=require('./plugin-store.cjs'),{PluginHost,projectKey}=require('./plugin-host.cjs');
const {initializeProject}=require('./project-store.cjs'),{readWorkspace}=require('./workspace-store.cjs');
const {installStudioComposition}=require('./plugin-studio.cjs');
const {bundledComposition,loadComposition}=require('./official-composition.cjs');
const {recoverCompositionInstall}=require('./composition-packages.cjs');
async function fixture(t){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'dono-combo-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const create=async name=>{
  const directory=path.join(root,name),project={...await initializeProject(path.join(directory,'project')),sessionId:name};
  const host=new PluginHost({store:new PluginStore(path.join(directory,'plugin-packages')),sandbox:{async run(entry,input){return{text:input.input.map(item=>item.text).join('\n'),report:'fixture'};}}});host.open(project);t.after(()=>host.close());
  let active=bundledComposition('default'),allowed=true;
  const sharing=new PluginSharing({host,composition:{directory,getCurrent:()=>active},assertCurrent:()=>{if(!allowed)throw new Error('授权已撤销');}});
  return{directory,host,project,sharing,setActive:value=>active=value,revoke:()=>allowed=false};
 };
 const author=await create('author');await installStudioComposition(author.host,'author');
 const bundle=author.sharing.export('local.studio-layouts','0.1.0');bundle.composition.manifest.id='official.shared-studio';bundle.composition.sha256=hash(bundle.composition.manifest);
 return{root,author,bundle,create,...await create('target')};
}
test('同一v2格式分享完整组合或纯配置，不导出凭据/授权/作品，旧v1及篡改拒绝',async t=>{
 const f=await fixture(t);fs.writeFileSync(path.join(f.author.directory,'credentials'),'private-secret');
 const bundle=f.bundle;assert.equal(bundle.version,2);assert.equal(bundle.packages.length,2);assert.ok(!JSON.stringify(bundle).includes(f.root));assert.ok(!JSON.stringify(bundle).includes('private-secret'));
 const pure=f.author.sharing.export();assert.equal(pure.packages.length,0);assert.equal(pure.root,undefined);verifyBundle(pure);
 for(const patch of [b=>b.version=1,b=>b.composition.sha256='0'.repeat(64),b=>{b.composition.manifest.plugins[0].use='file:///tmp/code';b.composition.sha256=hash(b.composition.manifest);},b=>b.profile={credentials:'secret'}]){
  const value=structuredClone(bundle);patch(value);assert.throws(()=>verifyBundle(value));
 }
});
test('完整安装先测试再启用，组合重启生效，恢复仅撤销选择/配置并保留版本和作品',async t=>{
 const f=await fixture(t),original=readWorkspace(f.project);
 const summary=f.sharing.inspect(f.bundle);assert.equal(summary.composition.id,'official.shared-studio');
 const result=await f.sharing.import(f.bundle,'target');assert.equal(result.restartRequired,true);assert.equal(f.host.registry.list('workspace').length,3);
 assert.equal(loadComposition(f.directory).plan.id,'official.shared-studio');assert.deepEqual(f.sharing.compositionStatus(),{canRestore:true,pendingRestart:true,conflict:false});
 f.sharing.restoreComposition();assert.equal(loadComposition(f.directory).plan.id,'official.default');
 assert.equal(f.host.store.projects[projectKey(f.project)],undefined);assert.equal(Object.keys(f.host.store.plugins).length,2);assert.deepEqual(readWorkspace(f.project),original);
 assert.equal(f.sharing.compositionStatus().canRestore,false);
});
test('纯组合导入复用同一预览与安装事务，不带插件源码',async t=>{
 const f=await fixture(t),pure={...f.bundle,packages:[]};delete pure.root;
 await f.sharing.import(pure,'target');assert.equal(Object.keys(f.host.store.plugins).length,0);assert.equal(loadComposition(f.directory).plan.id,'official.shared-studio');
});
test('启用失败与配置写入失败撤销正式选择并保留上次恢复点',async t=>{
 const f=await fixture(t);await f.sharing.import({...f.bundle,packages:[],root:undefined},'target');
 const before=fs.readFileSync(path.join(f.directory,'composition-install.json'),'utf8'),config=fs.readFileSync(path.join(f.directory,'official-composition.json'),'utf8');
 const refresh=f.host.refresh.bind(f.host);let fail=true;f.host.refresh=()=>{refresh();if(fail){fail=false;throw new Error('controlled activation failure');}};
 await assert.rejects(f.sharing.import(f.bundle,'target'),/activation failure/);assert.deepEqual(f.host.store.projects[projectKey(f.project)],{});
 assert.equal(fs.readFileSync(path.join(f.directory,'composition-install.json'),'utf8'),before);assert.equal(fs.readFileSync(path.join(f.directory,'official-composition.json'),'utf8'),config);
 const commit=f.sharing.compositions.commit;f.sharing.compositions.commit=()=>{throw new Error('controlled config write failure');};
 await assert.rejects(f.sharing.import(f.bundle,'target'),/config write/);f.sharing.compositions.commit=commit;
 assert.deepEqual(f.host.store.projects[projectKey(f.project)],{});assert.equal(f.host.registry.list('workspace').length,0);
});
test('临时测试期间撤销会话或授权，拒绝正式写入并可重新安装',async t=>{
 for(const revoke of ['session','license']){
  const f=await fixture(t);let release,entered;const ready=new Promise(resolve=>entered=resolve);
  const sandbox=f.host.sandbox;sandbox.run=async(entry,input)=>{entered();await new Promise(resolve=>release=resolve);return{text:input.input.map(item=>item.text).join('\n'),report:'fixture'};};
  const pending=f.sharing.import(f.bundle,'target');await ready;
  if(revoke==='session')f.host.close();else f.revoke();
  release();sandbox.run=async(entry,input)=>({text:input.input.map(item=>item.text).join('\n'),report:'fixture'});
  await assert.rejects(pending);assert.equal(Object.keys(f.host.store.plugins).length,0);assert.equal(fs.existsSync(path.join(f.directory,'composition-install.json')),false);assert.equal(f.sharing.busy,false);
 }
});
test('安装中断启动时恢复原选择/配置，保留其他项目与缓存，不重跑插件',async t=>{
 const f=await fixture(t);await f.sharing.import(f.bundle,'target');
 const key=projectKey(f.project),other='a'.repeat(64);f.host.store.projects[other]={};f.host.store.save();
 const record=f.sharing.compositions.begin({},bundledComposition('default'),hash(f.bundle));
 f.host.store.projects[key]={};f.host.store.save();fs.writeFileSync(path.join(f.directory,'official-composition.json'),JSON.stringify(bundledComposition('default')));
 recoverCompositionInstall(f.directory);
 const recovered=new PluginStore(path.join(f.directory,'plugin-packages'));assert.deepEqual(recovered.projects[key],record.previous.selection);assert.deepEqual(recovered.projects[other],{});assert.equal(loadComposition(f.directory).plan.id,'official.shared-studio');
 assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,'composition-install.json'))).phase,'installed');
});
test('恢复中断会继续恢复并清除故障标记，配置冲突/缺版本/坏恢复记录不冒充成功',async t=>{
 const f=await fixture(t);await f.sharing.import(f.bundle,'target');
 const file=path.join(f.directory,'composition-install.json'),record=JSON.parse(fs.readFileSync(file));
 fs.writeFileSync(file,JSON.stringify({...record,phase:'restoring'}));fs.writeFileSync(path.join(f.directory,'official-recovery.json'),'{}');recoverCompositionInstall(f.directory);
 assert.equal(fs.existsSync(file),false);assert.equal(loadComposition(f.directory).plan.mode,'default');
 const another=await f.create('another');await another.sharing.import(f.bundle,'another');
 fs.writeFileSync(path.join(another.directory,'official-composition.json'),JSON.stringify(bundledComposition('default')));assert.equal(another.sharing.compositionStatus().conflict,true);assert.throws(()=>another.sharing.restoreComposition(),/变化/);
 fs.writeFileSync(file,'{bad');assert.throws(()=>recoverCompositionInstall(f.directory),/无法读取/);assert.equal(fs.readFileSync(file,'utf8'),'{bad');
});
test('分享文件读取拒绝符号链接及超大文件，格式校验不执行文件',async t=>{
 const f=await fixture(t),file=path.join(f.root,'bundle.json');fs.writeFileSync(file,JSON.stringify(f.bundle));assert.equal(readBundleFile(file).version,2);
 const link=path.join(f.root,'link.json');fs.symlinkSync(file,link);assert.throws(()=>readBundleFile(link));fs.writeFileSync(file,' '.repeat(4*1024*1024+1));assert.throws(()=>readBundleFile(file));
});
test('复制后测试记录写入失败可重试，不留下阻塞同版本的半安装索引',async t=>{
 const f=await fixture(t),record=f.host.store.recordTest.bind(f.host.store);let fail=true;
 f.host.store.recordTest=(...args)=>{if(fail){fail=false;throw new Error('controlled test receipt write');}return record(...args);};
 await assert.rejects(f.sharing.import(f.bundle,'target'),/receipt write/);assert.equal(Object.keys(f.host.store.plugins).length,0);assert.equal(f.sharing.blocked,false);
 await f.sharing.import(f.bundle,'target');assert.equal(f.host.registry.list('workspace').length,3);
});
test('缺少上次版本或恢复记录损坏时保留现状，重启不自动执行脚本',async t=>{
 const f=await fixture(t);await f.sharing.import(f.bundle,'target');await f.sharing.import({...f.bundle,packages:[],root:undefined},'target');
 const file=path.join(f.directory,'composition-install.json'),before=fs.readFileSync(file,'utf8');
 fs.unlinkSync(path.join(f.host.store.dir('local.screenwriter-studio','0.6.0'),'manifest.json'));
 assert.throws(()=>f.sharing.restoreComposition(),/文件|不见|无效/);assert.equal(fs.readFileSync(file,'utf8'),before);
});

test('恢复界面仍可读取上次组合，选择键顺序不产生伪冲突',async t=>{
 const f=await fixture(t);await f.sharing.import(f.bundle,'target');
 const key=projectKey(f.project);f.host.store.projects[key]=Object.fromEntries(Object.entries(f.host.store.projects[key]).reverse());f.host.store.save();
 const {compositionInput,compileComposition}=require('./official-composition.cjs');f.setActive(compositionInput(compileComposition(bundledComposition('recovery'))));
 assert.equal(f.sharing.compositionStatus().canRestore,true);f.sharing.restoreComposition();
});
test('重复导入同包不覆盖安装前恢复点，保留可回退的首次状态',async t=>{
 const f=await fixture(t);await f.sharing.import(f.bundle,'target');
 const file=path.join(f.directory,'composition-install.json'),before=fs.readFileSync(file,'utf8');
 assert.equal((await f.sharing.import(f.bundle,'target')).alreadyInstalled,true);assert.equal(fs.readFileSync(file,'utf8'),before);
 f.sharing.restoreComposition();assert.equal(f.host.store.projects[projectKey(f.project)],undefined);
});

const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path');
const {DEFAULT_WORKBENCH,RECOVERY_WORKBENCH,parseWorkbench,allowRecoveryChannel}=require('../shared/official-workbench.cjs');
const {workbenchPlugin}=require('./official-workbench.cjs');
test('受信工作台声明可改变入口顺序与名称，保留编译组件身份',()=>{
 const value=structuredClone(DEFAULT_WORKBENCH);value.navigation.reverse();value.documents[0].title='编剧文稿';
 const result=parseWorkbench(value);assert.equal(result.navigation[0].id,'script');assert.equal(result.documents[0].title,'编剧文稿');
 assert.equal(DEFAULT_WORKBENCH.documents[0].title,'项目剧本');
});
test('声明拒绝未知模块、重复入口和组合主视图不匹配',()=>{
 for(const value of [{...DEFAULT_WORKBENCH,mainView:'file:///tmp/code.js'},{...DEFAULT_WORKBENCH,module:'attacker'},
  {...DEFAULT_WORKBENCH,navigation:[DEFAULT_WORKBENCH.navigation[0],DEFAULT_WORKBENCH.navigation[0]]},{...RECOVERY_WORKBENCH,mainView:'dono'}])assert.throws(()=>parseWorkbench(value));
});
test('恢复模式只有受限读取/备份/已有成果导出，不能安装插件或执行制作',()=>{
 for(const channel of ['project:backup','media:export-video','workspace:read','application:restore-official'])assert.equal(allowRecoveryChannel(channel),true,channel);
 for(const channel of ['jobs:enqueue','agent:send','plugins:install','plugins:local-start','workspace:workflow','memory:delete','provider-settings:save'])assert.equal(allowRecoveryChannel(channel),false,channel);
});
test('工作台由真实 Cordis 服务发布并随作用域释放',async()=>{
 const {Context}=await import(require('node:url').pathToFileURL(path.join(__dirname,'host-runtime/generated/cordis.mjs')).href);
 const root=new Context();await root.plugin(workbenchPlugin(RECOVERY_WORKBENCH));assert.equal(root.workbench.mainView,'recovery');assert.equal(root.workbench.mode,'recovery');
 await root.fiber.dispose();assert.equal(root.get('workbench'),undefined);
});

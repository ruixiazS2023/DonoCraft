const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {AgentRuntime}=require('./agent-runtime.cjs');
const {JobQueue}=require('./job-queue.cjs');
const {initializeProject}=require('./project-store.cjs');
const {readWorkspace}=require('./workspace-store.cjs');
const {createDonoExtensions,registerDonoExtension}=require('./dono-extensions.cjs');
const wait=()=>new Promise(resolve=>setImmediate(resolve));
async function fixture(t,script,{timeoutMs=2000,assertCreate=()=>{}}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dono-hooks-'));
 const {Context}=await import(require('node:url').pathToFileURL(path.join(__dirname,'host-runtime/generated/cordis.mjs')).href);
 const root=new Context();await root.plugin({name:'extensions',apply(ctx){ctx.provide('donoExtensions',createDonoExtensions(ctx,{timeoutMs}));}});
 const project=await initializeProject(directory),queue=new JobQueue(project);
 const runtime=new AgentRuntime(project,{queue,donoExtensions:root.donoExtensions,assertCreate,prepareJobInput:input=>input,retryDelayMs:0,
  completionReviewer:require('./fixtures/completion-review.cjs'),modelFactory:()=>({model:'hooks-fixture',async converse(input){return{reply:await script(input)};}})});
 const register=spec=>root.plugin({name:spec.id,inject:['donoExtensions'],apply(ctx){registerDonoExtension(ctx,spec);}});
 t.after(async()=>{await runtime.suspend();runtime.stopAll();queue.stop();await root.fiber.dispose();await fs.rm(directory,{recursive:true,force:true});});
 const send=async(input={text:'测试扩展'})=>{const value=await runtime.send(input);while(runtime.turn)await runtime.turn.promise;return runtime.get(value.run.id);};
 return{root,project,runtime,register,send};
}
const edit={edits:[{find:'',replace:'扩展不能擅自改写'}]};
test('真实请求追加上下文，工具后观察已保存结果，轮次结束只观察真实终态',async t=>{
 let runtime,project;const order=[];
 const f=await fixture(t,async({input,tools})=>{order.push('model');assert.match(input,/fixture context/);await tools.find(tool=>tool.name==='script_edit').execute(edit);return'OK';});
 ({runtime,project}=f);
 await f.register({id:'official.fixture',context:event=>{assert.equal(event.mode,'auto');order.push('context');return{text:'fixture context'};},
  beforeTool:event=>{assert.equal(event.tool.name,'script_edit');order.push('before');},
  afterTool:event=>{order.push('after');assert.equal(readWorkspace(project).script,edit.edits[0].replace);assert.equal(event.result.status,'completed');assert.ok(runtime.get(event.runId).events.some(e=>e.type==='tool_completed'));},
  turnEnd:event=>{order.push('end');assert.equal(runtime.get(event.runId).status,'completed');assert.equal(event.summary.changes,1);}});
 const run=await f.send();assert.equal(run.status,'completed');assert.deepEqual(order,['context','model','before','after','end']);
 assert.equal(run.input.extensionContexts[0].sections[0].text,'fixture context');assert.ok(!JSON.stringify(run.events).includes('fixture context'));
});
test('前置否决不写项目，后置失败不改变真实工具成功或触发写入重试',async t=>{
 let observed,result;
 const f=await fixture(t,async({tools})=>{result=JSON.parse(await tools.find(tool=>tool.name==='script_edit').execute(edit));return'OK';});
 const deny=await f.register({id:'official.deny',beforeTool:()=>({allow:false,reason:'拒绝本次改写'}),afterTool:event=>{observed=event.result;throw new Error('private-secret');}});
 const denied=await f.send();assert.equal(result.code,'extension_denied');assert.equal(observed.status,'failed');assert.equal(readWorkspace(f.project).script,'');
 assert.ok(!JSON.stringify(denied.events).includes('private-secret'));await deny.dispose();
 await f.register({id:'official.observe',afterTool:()=>{throw new Error('private-secret');}});
 const done=await f.send();assert.equal(done.status,'completed');assert.equal(result.status,'completed');assert.equal(done.output.changes.length,1);
});
test('等待前置期间的授权撤销与停止不能被迟到结果绕过',async t=>{
 let release,started,allowed=true,result;
 const ready=new Promise(resolve=>started=resolve);
 const f=await fixture(t,async({tools})=>{result=JSON.parse(await tools.find(tool=>tool.name==='script_edit').execute(edit));return'OK';},{assertCreate:()=>{if(!allowed)throw new Error('权限已撤销');}});
 await f.register({id:'official.wait',beforeTool:()=>{started();return new Promise(resolve=>release=resolve);}});
 const pending=f.send();await ready;allowed=false;release();await pending;
 assert.equal(result.status,'failed');assert.equal(readWorkspace(f.project).script,'');
});
test('context失败或超时不请求模型，失败轮次仍只通知一次',async t=>{
 for(const handler of [()=>{throw new Error('private-secret');},()=>new Promise(()=>{})]){
  let models=0,ends=0;
  const f=await fixture(t,async()=>{models++;return'OK';},{timeoutMs:20});
  await f.register({id:'official.fail',context:handler,turnEnd:event=>{ends++;assert.equal(event.status,'failed');}});
  const run=await f.send();assert.equal(models,0);assert.equal(run.status,'failed');assert.equal(ends,1);assert.equal(run.errorCode,'extension_failed');
  assert.ok(!JSON.stringify(run).includes('private-secret'));
 }
});
test('停止等待中的上下文撤销真实请求，stopped通知保持原状态',async t=>{
 let entered,late,models=0;const ready=new Promise(resolve=>entered=resolve),ends=[];
 const f=await fixture(t,async()=>{models++;return'OK';});
 await f.register({id:'official.wait',context:()=>{entered();return new Promise(resolve=>late=resolve);},turnEnd:event=>{ends.push(event.status);}});
 const sent=await f.runtime.send({text:'等待测试'});await ready;await f.runtime.stop(sent.run.id);late({text:'late'});
 assert.equal(models,0);assert.deepEqual(ends,['stopped']);assert.equal(f.runtime.get(sent.run.id).status,'stopped');
});
test('终态保存失败时不提前通知，恢复本地提交后仅通知一次且不重跑模型',async t=>{
 let ends=0,models=0;
 const f=await fixture(t,async()=>{models++;return'OK';});await f.register({id:'official.end',turnEnd:()=>{ends++;}});
 const finish=f.runtime.runs.finishTurn.bind(f.runtime.runs);f.runtime.runs.finishTurn=()=>{throw Object.assign(new Error('fixture storage failure'),{code:'EIO'});};
 const run=await f.send();assert.equal(run.status,'running');assert.equal(ends,0);assert.equal(f.runtime.pendingCompletions.size,1);
 f.runtime.runs.finishTurn=finish;assert.equal(f.runtime.flushCompletions(),true);await Promise.all(f.runtime.endNotifications.values());
 assert.equal(ends,1);f.runtime.flushCompletions();await wait();assert.equal(ends,1);assert.equal(models,1);
});
test('plan/ask 模式与参数保持原权限，观察器不可修改工具结果',async t=>{
 const f=await fixture(t,async({tools})=>{if(tools.some(tool=>tool.name==='script_edit'))await tools.find(tool=>tool.name==='script_edit').execute(edit);return'OK';});
 await f.register({id:'official.readonly',beforeTool:event=>{event.mode='auto';event.arguments.edits[0].replace='bad';},afterTool:event=>{event.result.status='failed';}});
 const plan=await f.send({text:'只规划',mode:'plan'});assert.equal(plan.output.changes.length,0);
 const ask=await f.send({text:'提出修改',mode:'ask'});assert.equal(readWorkspace(f.project).script,'');assert.equal(ask.output.pending.length,1);
 assert.equal(ask.output.pending[0].changes[0].edits[0].after,edit.edits[0].replace);
});
test('模型重试重算上下文，不叠加旧贡献，模型输入与保存证据一致',async t=>{
 const inputs=[];let contexts=0;
 const f=await fixture(t,async({input})=>{inputs.push(input);if(inputs.length===1)throw Object.assign(new Error('fixture gateway'),{status:502});return'OK';});
 await f.register({id:'official.fresh',context:()=>({text:`unique-context-${++contexts}`})});
 const run=await f.send();assert.equal(run.status,'completed');assert.equal(inputs.length,2);assert.equal(contexts,2);
 assert.match(inputs[0],/unique-context-1/);assert.ok(!inputs[1].includes('unique-context-1'));assert.match(inputs[1],/unique-context-2/);
 assert.equal(run.input.extensionContexts.length,2);
});
test('上下文等待期间引导撤销旧请求，不采纳旧扩展结果',async t=>{
 let entered,late,count=0;const ready=new Promise(resolve=>entered=resolve),inputs=[];
 const f=await fixture(t,async({input})=>{inputs.push(input);return'OK';});
 await f.register({id:'official.steering',context:()=>{count++;if(count===1){entered();return new Promise(resolve=>late=resolve);}return{text:'new-context-only'};}});
 const sent=await f.runtime.send({text:'初始要求'});await ready;
 await f.runtime.send({threadId:sent.threadId,text:'新的要求',delivery:'steer'});
 while(f.runtime.turn)await f.runtime.turn.promise;
 late({text:'stale-context'});await wait();assert.equal(inputs.length,1);assert.match(inputs[0],/新的要求/);assert.match(inputs[0],/new-context-only/);assert.ok(!inputs[0].includes('stale-context'));
});
test('前置等待期间项目会话撤销，及停止后迟到返回均不能写入',async t=>{
 for(const stopping of [false,true]){
  let entered,late,current=true;const ready=new Promise(resolve=>entered=resolve);
  const f=await fixture(t,async({tools})=>{await tools.find(tool=>tool.name==='script_edit').execute(edit);return'OK';});
  f.runtime.assertSession=()=>{if(!current)throw new Error('会话已切换');};
  await f.register({id:'official.wait',beforeTool:()=>{entered();return new Promise(resolve=>late=resolve);}});
  const sent=await f.runtime.send({text:'编辑'});await ready;
  if(stopping)await f.runtime.stop(sent.run.id);else{current=false;late();while(f.runtime.turn)await f.runtime.turn.promise;}
  late();assert.equal(readWorkspace(f.project).script,'');
 }
});
test('历史完成日志恢复不重放结束钩子或模型请求',async t=>{
 let models=0,ends=0;
 const f=await fixture(t,async()=>{models++;return'OK';});await f.register({id:'official.end',turnEnd:()=>{ends++;}});
 f.runtime.runs.finishTurn=()=>{throw Object.assign(new Error('disk'),{code:'EIO'});};await f.send();f.runtime.stopAll();
 const recovered=new AgentRuntime(f.project,{queue:f.runtime.queue,donoExtensions:f.root.donoExtensions,prepareJobInput:input=>input,modelFactory:()=>{throw new Error('must not call');}});
 assert.equal(recovered.list()[0].status,'completed');await wait();assert.equal(ends,0);assert.equal(models,1);recovered.stopAll();
});

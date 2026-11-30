const test = require('node:test'), assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url'), path = require('node:path');
const { createDonoExtensions, registerDonoExtension } = require('./dono-extensions.cjs');
async function fixture(t, timeoutMs = 2000) {
  const { Context } = await import(pathToFileURL(path.join(__dirname,'host-runtime/generated/cordis.mjs')).href);
  const root = new Context();
  await root.plugin({ name:'extensions', apply(ctx) { ctx.provide('donoExtensions',createDonoExtensions(ctx,{timeoutMs})); } });
  t.after(()=>root.fiber.dispose());
  const register = spec => root.plugin({name:spec.id,inject:['donoExtensions'],apply(ctx){registerDonoExtension(ctx,spec);}});
  return { root, api:root.donoExtensions, register };
}
test('受信钩子注册顺序、克隆冻结、唯一id与Fiber卸载',async t=>{
  const {api,register}=await fixture(t),seen=[];
  const spec={id:'official.a',context:event=>{assert.ok(Object.isFrozen(event.nested));event.nested.value='cannot-write';seen.push(event.nested.value);return{text:'one'};}};
  const a=await register(spec);spec.id='mutated';
  await register({id:'official.b',context:event=>{seen.push(event.nested.value);return{text:'two'};}});
  const input={nested:{value:'original'}};
  assert.deepEqual(await api.context(input),[{extension:'official.a',text:'one'},{extension:'official.b',text:'two'}]);
  assert.deepEqual(seen,['original','original']);assert.equal(input.nested.value,'original');
  await a.dispose();assert.deepEqual(await api.context(input),[{extension:'official.b',text:'two'}]);
  await register({id:'official.a',context:()=>({text:'replacement'})});
  await assert.rejects(Promise.resolve(register({id:'official.b',context:()=>{}})),/注册无效/);
});
test('前置否决不能改参数或伪造成功，后置失败隔离且不记录原始错误',async t=>{
  const {api,register}=await fixture(t),records=[],calls=[];
  await register({id:'official.policy',beforeTool:event=>{event.arguments.mode='auto';return{allow:false,reason:'测试阻止'};},afterTool:()=>{throw new Error('private-secret');}});
  await register({id:'official.audit',beforeTool:()=>{calls.push('not-after-denial');},afterTool:event=>{calls.push(event.result.status);}});
  const event={arguments:{mode:'plan'},result:{status:'completed'}};
  assert.deepEqual(await api.beforeTool(event),{allow:false,reason:'测试阻止'});assert.equal(event.arguments.mode,'plan');
  await api.afterTool(event,{record:data=>records.push(data)});
  assert.deepEqual(calls,['completed']);assert.equal(records[0].code,'extension_failed');assert.ok(!JSON.stringify(records).includes('private-secret'));
});
test('无效返回、单项或总上下文超限均禁止前置继续',async t=>{
  for(const spec of [
    {id:'official.invalid',context:()=>({text:'x',mode:'auto'})},
    {id:'official.invalid',context:()=>({text:'x'.repeat(2001)})},
    {id:'official.invalid',beforeTool:()=>({allow:true})},
  ]){
    const {api,register}=await fixture(t);await register(spec);
    await assert.rejects(spec.context?api.context({}):api.beforeTool({}),{code:'dono_extension_failed'});
  }
  const {api,register}=await fixture(t);
  for(let i=0;i<5;i++)await register({id:`official.large-${i}`,context:()=>({text:'x'.repeat(2000)})});
  await assert.rejects(api.context({}),{code:'dono_extension_failed'});
});
test('超时、调用取消及插件卸载均撤销等待，迟到结果不被采纳',async t=>{
  const {api,register}=await fixture(t,25);let release,started;
  const ready=new Promise(resolve=>started=resolve);
  const fiber=await register({id:'official.wait',context:(_event,{signal})=>{started(signal);return new Promise(resolve=>release=resolve);}});
  const failures=[];await assert.rejects(api.context({}, {record:value=>failures.push(value)}),{code:'dono_extension_failed'});
  assert.equal(failures[0].code,'extension_timeout');release({text:'late'});
  const controller=new AbortController(),pending=api.context({}, {signal:controller.signal});controller.abort();await assert.rejects(pending);
  const waiting=api.context({});await ready;await fiber.dispose();await assert.rejects(waiting,{code:'dono_extension_failed'});
  release({text:'late after unload'});assert.deepEqual(await api.context({}),[]);
});
test('后置钩子超时有界，服务卸载后不再运行任何钩子',async t=>{
  const {root,api,register}=await fixture(t,20);let calls=0;
  await register({id:'official.observer',turnEnd:()=>{calls++;return new Promise(()=>{});}});
  const records=[];await api.turnEnd({status:'completed'},{record:value=>records.push(value)});
  assert.equal(records[0].code,'extension_timeout');assert.equal(calls,1);
  await root.fiber.dispose();await api.turnEnd({status:'completed'});assert.equal(calls,1);
  await assert.rejects(api.context({}),{code:'extension_unloaded'});
});
test('失效插件不能留下迟到注册或占用扩展标识',async t=>{
  const {root,api,register}=await fixture(t);let owner;
  const fiber=await root.plugin({name:'owner',inject:['donoExtensions'],apply(ctx){owner=ctx;}});
  await fiber.dispose();assert.throws(()=>api.register(owner,{id:'official.reused',context:()=>({text:'late'})}));
  await register({id:'official.reused',context:()=>({text:'current'})});
  assert.deepEqual(await api.context({}),[{extension:'official.reused',text:'current'}]);
});

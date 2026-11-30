const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const sharp = require('sharp');
const { MaxTurnsExceededError } = require('@openai/agents');
const { AgentModelError, classifyModelError, createAgentModelAdapter } = require('./agent-model.cjs');
const { schemas } = require('./agent-specialists.cjs');

class APIConnectionTimeoutError extends Error {}

test('vendor errors become a kind, a status and a code; the message never leaves the adapter', () => {
  const cases = [
    [Object.assign(new Error('bad key sk-secret at https://gateway.example/v1'), { status: 401, code: 'invalid_api_key' }), 'refused', false],
    [Object.assign(new Error('forbidden'), { status: 403 }), 'refused', false],
    [Object.assign(new Error('no model'), { status: 404 }), 'not_found', false],
    [Object.assign(new Error('slow down'), { status: 429 }), 'rate_limited', false],
    [Object.assign(new Error('upstream'), { status: 503, code: 'bad code with spaces' }), 'service', true],
    [new APIConnectionTimeoutError('timed out'), 'network', true],
    [new TypeError('terminated'), 'broken_stream', true],
    [new MaxTurnsExceededError('too many turns'), 'step_limit', false],
    [new Error('socket hang up sk-secret'), 'unknown', false],
  ];
  for (const [error, kind, transient] of cases) {
    const classified = classifyModelError(error);
    assert.ok(classified instanceof AgentModelError);
    assert.deepEqual([classified.kind, classified.transient], [kind, transient], error.message);
    assert.ok(!/sk-secret|gateway/.test(JSON.stringify(classified.cause)));
  }
  assert.deepEqual(classifyModelError(cases[0][0]).cause, { kind: 'refused', error: 'Error', status: 401, code: 'invalid_api_key' });
  assert.equal(classifyModelError(cases[4][0]).cause.code, null, 'a code that is not a plain identifier is dropped');
  const once = classifyModelError(cases[4][0]);
  assert.equal(classifyModelError(once), once, 'an adapter error passes through unchanged');
});

test('the model adapter needs a configured supported Agent model', () => {
  assert.throws(() => createAgentModelAdapter(null), /请先在模型配置中设置 Dono/);
  assert.throws(() => createAgentModelAdapter({ providerId: 'other', apiKey: 'k', model: 'm' }), /请先在模型配置中设置 Dono/);
  assert.throws(() => createAgentModelAdapter({ providerId: 'constructor', apiKey: 'k', model: 'm' }), /请先在模型配置中设置 Dono/);
  const adapter = createAgentModelAdapter({ providerId: 'openai', apiKey: 'test-key', baseUrl: 'http://127.0.0.1:9/v1', model: 'agent-test-v1' });
  assert.equal(adapter.model, 'agent-test-v1');
  assert.deepEqual(['converse', 'summarize', 'close'].map((name) => typeof adapter[name]), ['function', 'function', 'function']);
});

test('the real SDK sends image content in a Responses request and consumes its streamed reply', async t => {
  let received;
  const reply = '看到一张参考图。';
  const item = { id: 'msg-local', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: reply, annotations: [] }] };
  const response = { id: 'resp-local', object: 'response', created_at: 0, status: 'completed', model: 'agent-test-v1', output: [item],
    usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0, cache_write_tokens_details: { ephemeral_5m_input_tokens: 0 } }, output_tokens_details: { reasoning_tokens: 0 } } };
  const server = http.createServer(async (request, result) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received = { url: request.url, body: JSON.parse(Buffer.concat(chunks).toString()) };
    result.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const event of [
      { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: reply },
      { type: 'response.completed', response },
    ]) result.write(`data: ${JSON.stringify(event)}\n\n`);
    result.end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const adapter = createAgentModelAdapter({ providerId: 'openai', apiKey: 'local-test-key', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'agent-test-v1' });
  t.after(() => adapter.close());
  const image = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#ff0000' } }).png().toBuffer();
  const events = [];
  let usage;
  const result = await adapter.converse({ instructions: '描述图片', input: '这张参考图是什么颜色？', images: [`data:image/png;base64,${image.toString('base64')}`], tools: [], maxSteps: 1, signal: new AbortController().signal, onEvent: event => events.push(event), onUsage: value => { usage = value; } });
  assert.equal(received.url, '/v1/responses');
  const content = received.body.input.find(item => item.role === 'user').content;
  assert.deepEqual(content.map(item => item.type), ['input_text', 'input_image']);
  assert.match(content[1].image_url, /^data:image\/png;base64,/);
  assert.equal(result.reply, reply);
  assert.deepEqual(usage, { requests: 1, inputTokens: 10, outputTokens: 10, totalTokens: 20, cachedInputTokens: 0 });
  assert.ok(events.some(event => event.type === 'output' && event.delta === reply));
});

test('the real SDK runs a specialist with strict structured output and no tools or handoffs', async t => {
  let received;
  const proposal = { summary: '补齐场景', issues: [], edits: [{ find: '', replace: '# 雨夜\n\n## 站台\n\n她在等车。' }] };
  const server = http.createServer(async (request, result) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    received = JSON.parse(Buffer.concat(chunks).toString());
    result.writeHead(200, { 'content-type': 'application/json' });
    result.end(JSON.stringify({ id: 'resp-specialist', object: 'response', created_at: 0, status: 'completed', model: 'agent-test-v1',
      output: [{ id: 'msg-specialist', type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: JSON.stringify(proposal), annotations: [] }] }],
      usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20, input_tokens_details: { cached_tokens: 0, cache_write_tokens_details: { ephemeral_5m_input_tokens: 0 } }, output_tokens_details: { reasoning_tokens: 0 } } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const adapter = createAgentModelAdapter({ providerId: 'openai', apiKey: 'local-test-key', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'agent-test-v1' });
  t.after(() => adapter.close());
  let usage;
  const output = await adapter.specialize({ name: 'DonoCraft 编剧', instructions: '只做提案', input: '写一场雨夜站台', schema: schemas.screenwriter, signal: new AbortController().signal, onUsage: value => { usage = value; } });
  assert.deepEqual(output, proposal);
  assert.deepEqual(received.tools, []);
  assert.equal(received.text.format.type, 'json_schema');
  assert.equal(received.text.format.strict, true);
  assert.equal(received.max_output_tokens, 6000);
  assert.deepEqual(usage, { requests: 1, inputTokens: 10, outputTokens: 10, totalTokens: 20, cachedInputTokens: 0 });
});

test('real SDK executes a streamed tool once when a gateway omits terminal output, then consumes the final reply', async t => {
  const requests=[], reply='修改提案已保存。';
  const call={id:'fc-local',type:'function_call',status:'completed',name:'record_change',call_id:'call-local',arguments:'{"title":"打开报告"}'};
  const message={id:'msg-local',type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:reply,annotations:[]}]};
  const server=http.createServer(async(request,result)=>{
    const chunks=[];for await(const chunk of request)chunks.push(chunk);requests.push(JSON.parse(Buffer.concat(chunks)));
    const item=requests.length===1?call:message;
    const response={id:`r-${requests.length}`,object:'response',status:'completed',model:'agent-test-v1',output:[],usage:{input_tokens:10,output_tokens:5,total_tokens:15,input_tokens_details:{cached_tokens:0},output_tokens_details:{reasoning_tokens:0}}};
    result.writeHead(200,{'content-type':'text/event-stream'});
    for(const event of [{type:'response.created',response:{...response,status:'in_progress'}},{type:'response.output_item.added',output_index:0,item},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response}])result.write(`data: ${JSON.stringify(event)}\n\n`);
    result.end();
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>{server.closeAllConnections();return new Promise(r=>server.close(r));});
  const adapter=createAgentModelAdapter({providerId:'openai',apiKey:'test-key',baseUrl:`http://127.0.0.1:${server.address().port}/v1`,model:'agent-test-v1'});t.after(()=>adapter.close());
  let writes=0,usage;
  const result=await adapter.converse({instructions:'执行一次然后回复',input:'修改标题',tools:[{name:'record_change',description:'record',parameters:require('zod').z.object({title:require('zod').z.string()}),execute:async args=>{assert.equal(args.title,'打开报告');writes++;return JSON.stringify({status:'completed'});}}],maxSteps:2,signal:new AbortController().signal,onUsage:value=>{usage=value;}});
  assert.equal(writes,1);assert.equal(requests.length,2);assert.equal(result.reply,reply);assert.ok(requests[1].input.some(item=>item.type==='function_call_output'&&item.call_id==='call-local'));assert.equal(usage.requests,2);
});

test('custom Chat Completions uses each selected connection key and vendor model through the real SDK', async t => {
  const requests = [];
  const server = http.createServer(async (request, result) => {
    const chunks = []; for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks)); requests.push({ url: request.url, key: request.headers.authorization, model: body.model, thinking: body.thinking });
    result.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of [
      { id: 'chat-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: '测试完成' }, finish_reason: null }] },
      { id: 'chat-1', object: 'chat.completion.chunk', created: 0, model: body.model, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    ]) result.write(`data: ${JSON.stringify(chunk)}\n\n`);
    result.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  for (const [apiKey, model] of [['team-fixture-key', 'deepseek/chat'], ['personal-fixture-key', 'qwen/chat']]) {
    const adapter = createAgentModelAdapter({ providerId: 'custom', protocol: 'chat', apiKey, model, baseUrl: `http://127.0.0.1:${server.address().port}/v1` });
    try { assert.equal((await adapter.converse({ instructions: 'test', input: 'test', tools: [], maxSteps: 1, signal: new AbortController().signal, onEvent: () => {} })).reply, '测试完成'); }
    finally { adapter.close(); }
  }
  assert.ok(requests.every(request => request.thinking === undefined));
  assert.deepEqual(requests.map(({ thinking, ...request }) => request), [ { url: '/v1/chat/completions', key: 'Bearer team-fixture-key', model: 'deepseek/chat' }, { url: '/v1/chat/completions', key: 'Bearer personal-fixture-key', model: 'qwen/chat' } ]);
});
